"""Exercise the actual loopback API, including two simultaneous requests."""
import http.client
import json
import os
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from app import LocalServer, ROOT
from editor.render import EditError, find_ffmpeg

SPEECH = (ROOT / "real-speech/before.mp4").read_bytes()
DEMO = (ROOT / "example/source.mp4").read_bytes()
SRT = (ROOT / "real-speech/before.srt").read_text(encoding="utf-8")


class JobTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.server = LocalServer(0, self.root)
        runner = threading.Thread(target=self.server.serve_forever, args=(0.02,), daemon=True)
        runner.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(runner.join)
        self.addCleanup(self.server.shutdown)

    def ask(self, method, path, body=None, status=200, **headers):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=40)
        try:
            if isinstance(body, (dict, list)):
                body = json.dumps(body).encode()
            conn.request(method, path, body, {"X-Editor": "local", **headers})
            response = conn.getresponse()
            data = response.read()
            self.assertEqual(response.status, status, data[:200])
            if method == "HEAD":
                self.assertEqual(data, b"")
                return
            if response.getheader("Content-Type", "").startswith("application/json"):
                return json.loads(data)
            return data
        finally:
            conn.close()

    def start(self, **options):
        return self.ask("POST", "/jobs", options, 201)["url"]

    def need_ffmpeg(self):
        try:
            find_ffmpeg()
        except EditError as exc:
            self.skipTest(str(exc))

    def test_measure_replan_and_export_with_one_pause_kept(self):
        self.need_ffmpeg()
        review = self.start(action="analyze")
        info = self.ask("POST", review, SPEECH)
        self.assertEqual(info["ranges"], [[164, 178], [231, 251], [382, 394]])
        self.assertEqual(len(info["peaks"]), 447)
        self.assertEqual(info["fps"], 30)
        self.assertEqual([p["sensitive"] for p in info["pauses"]], [False, True, False])
        self.assertNotIn("digest", info)
        self.assertEqual(list(self.root.glob("*/source")), [])
        quiet = self.ask("POST", review + "/plan", {"threshold_db": -42})
        self.assertEqual(len(quiet["pauses"]), 2)
        self.assertFalse(any(p["sensitive"] for p in quiet["pauses"]))
        choice = {"keep": [info["pauses"][1]["id_ms"]]}
        plan = self.ask("POST", review + "/plan", choice)
        self.assertEqual(plan["ranges"], [[164, 178], [382, 394]])
        self.assertTrue(plan["pauses"][1]["kept"])
        self.assertEqual(plan["after"], 421 / 30)
        edit = self.start(title="Диалект", srt=SRT, analysis=review, pauses=choice,
                          layout="fit", title_seconds=3)
        result = self.ask("POST", edit, SPEECH)
        self.assertEqual(result["ranges"], plan["ranges"])
        self.assertEqual(result["after"], plan["after"])
        self.assertEqual(self.ask("GET", edit)["state"], "done")
        self.assertIn(b"00:00:12,453", self.ask("GET", result["subtitles"]))
        self.ask("POST", edit, SPEECH, 409)
        self.assertEqual(list(self.root.glob("*/source")), [])
        self.assertEqual(list(self.root.rglob("*.json")), [])

    def test_wrong_file_or_incomplete_reference_does_not_use_old_cuts(self):
        self.need_ffmpeg()
        job = self.start(action="analyze")
        self.ask("POST", "/jobs", {"title": "Не готово", "analysis": job}, 409)
        self.ask("POST", job, DEMO)
        edit = self.start(title="Чужой анализ", analysis=job)
        self.ask("POST", edit, SPEECH, 400)
        self.assertEqual(self.ask("GET", edit)["state"], "failed")
        self.ask("GET", edit + "/result.mp4", status=404)
        self.assertEqual(list(self.root.glob("*/source")), [])

    def test_cancel_pending_and_running_job_and_release_encoder(self):
        self.need_ffmpeg()
        pending = self.start(action="analyze")
        self.assertEqual(self.ask("DELETE", pending)["state"], "cancelled")
        self.ask("POST", pending, DEMO, 409)
        edit = self.start(title="Проба")
        next_job = self.start(action="analyze")
        outcome = []
        worker = threading.Thread(target=lambda: outcome.append(self.ask("POST", edit, SPEECH, 409)))
        worker.start()
        self.addCleanup(worker.join)
        end = time.monotonic() + 8
        while time.monotonic() < end:
            status = self.ask("GET", edit)
            if status["stage"] == "encoding":
                break
            time.sleep(0.01)
        self.assertEqual((status["state"], status["total"]), ("running", 401))
        self.ask("POST", next_job, b"busy", 409)
        self.ask("DELETE", edit)
        worker.join(10)
        self.assertEqual(len(outcome), 1)
        self.assertEqual(self.ask("GET", edit)["state"], "cancelled")
        self.assertFalse(list(self.root.rglob("*.mp4")))
        self.assertEqual(self.ask("POST", next_job, DEMO)["after"], 6)

    def test_untrusted_origin_and_invalid_parameters(self):
        for body in ([], b"bad", {"action": "wrong"}, {"title": "X", "pauses": []},
                     {"title": "X", "pauses": {"keep": [True]}},
                     {"title": "X", "analysis": "/etc/password"},
                     {"title": "X", "position": 101}, {"title": "X", "layout": "other"},
                     {"title": "X", "typo": 3}):
            with self.subTest(body=body):
                self.ask("POST", "/jobs", body, 400)
        self.ask("POST", "/jobs", {"title": "X", "analysis": "/jobs/" + "a"*32}, 410)
        self.ask("POST", "/jobs", {}, 403, Origin="http://other.invalid")
        self.ask("POST", "/jobs", {}, 403, **{"X-Editor": ""})
        self.ask("GET", "/", status=403, Host="other.invalid")
        self.ask("GET", "/../app.py", status=404)
        self.ask("GET", "/example/source.mp4", status=416, Range="bytes=99999999-")
        self.ask("DELETE", "/jobs/" + "0"*32, status=403, Origin="null")

    def test_portfolio_allowlist_does_not_expose_source_files(self):
        for name in ("showcase.html", "docs/takt-demo.mp4", "docs/cover.jpg", "docs/editor.png",
                     "docs/showcase.js", "docs/showcase.css", "web/logo.svg", "web/mark.svg",
                     "real-speech/compare.html", "real-speech/compare.js", "real-speech/compare.css",
                     "real-speech/keep-second.mp4", "real-speech/keep-second.srt"):
            with self.subTest(name=name):
                self.assertTrue(self.ask("GET", "/"+name))
        for name in (".local-ffmpeg", ".checks", "app.py", "tools/package.py", "takt.zip"):
            self.ask("GET", "/"+name, status=404)

    def test_housekeeping_never_deletes_unrelated_directories(self):
        unknown = self.root / "pictures"
        unknown.mkdir()
        os.utime(unknown, (0, 0))
        self.server.cleanup()
        self.assertTrue(unknown.exists())

    def test_expiry_removes_results_and_invalidates_analysis(self):
        self.need_ffmpeg()
        review = self.start(action="analyze")
        self.ask("POST", review, DEMO)
        edit = self.start(title="Проверка срока хранения", analysis=review,
                          srt="1\n00:00:00,200 --> 00:00:01,000\nНачало")
        result = self.ask("POST", edit, DEMO)
        files = result["video"], result["subtitles"]
        for url in files:
            self.ask("HEAD", url + "?download")
        with patch("local_jobs.LIFETIME", 0):
            self.server.cleanup()
        self.ask("POST", review + "/plan", {}, 410)
        self.ask("POST", "/jobs", {"title": "Снова", "analysis": review}, 410)
        for url in files:
            self.ask("HEAD", url + "?download", status=404)
        self.assertEqual(list(self.root.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
