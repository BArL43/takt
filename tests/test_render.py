import json
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from app import LocalServer, ROOT
from editor.render import EditError, Options, find_ffmpeg, render
from editor.timeline import parse_srt

DEMO = ROOT / "example/source.mp4"
SRT = (ROOT / "example/source.srt").read_text(encoding="utf-8")


class IntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        try:
            cls.ffmpeg = find_ffmpeg()
        except EditError as exc:
            raise unittest.SkipTest(str(exc))

    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="Монтаж 'тест' ")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def ff(self, *args):
        return subprocess.run([self.ffmpeg, "-nostdin", "-hide_banner", "-xerror", *args],
                              capture_output=True, check=True, timeout=60)

    def test_http_edit_play_and_download(self):
        with LocalServer(0, self.root) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            base = f"http://127.0.0.1:{server.server_port}"

            def request(path, data=None, **headers):
                req = Request(base + path, data, {"X-Editor": "local", **headers})
                return urlopen(req, timeout=60)

            def post_options(srt):
                data = dict(title="Выше облаков", style="sun", srt=srt)
                with request("/jobs", json.dumps(data).encode()) as response:
                    return json.load(response)["url"]

            try:
                with self.assertRaises(HTTPError) as error:
                    post_options("invalid")
                self.assertEqual(error.exception.code, 400)
                with request(post_options(SRT), DEMO.read_bytes()) as response:
                    result = json.load(response)
                self.assertEqual((result["before"], result["after"], result["cuts"]), (8, 6, 1))
                self.assertEqual(result["ranges"], [[78, 138]])
                with request(result["subtitles"] + "?download") as response:
                    cues = parse_srt(response.read().decode())
                    self.assertIn("attachment", response.headers["Content-Disposition"])
                self.assertEqual([(c.start, c.end) for c in cues], [(0, 2200), (2200, 3900), (4000, 5900)])
                with request(result["video"], Range="bytes=0-15") as response:
                    self.assertEqual(response.status, 206)
                    self.assertEqual(response.read()[4:8], b"ftyp")
                with request(result["video"] + "?download") as response:
                    self.assertIn("attachment", response.headers["Content-Disposition"])
                    clip = self.root / "download.mp4"
                    clip.write_bytes(response.read())
                self.assertFalse(list(self.root.glob("*/source")))
            finally:
                server.shutdown()
                thread.join()
        log = self.ff("-i", clip, "-af", "silencedetect=n=-35dB:d=0.2",
                      "-progress", "pipe:1", "-f", "null", "-")
        self.assertIn(b"frame=180\n", log.stdout)
        for marker in (b"720x1280", b"Video: h264", b"Audio: aac", b"silence_duration: 0.4"):
            self.assertIn(marker, log.stderr)
        # The bright caption box disappears in the 3.9–4.0 s gap and returns at 4.0.
        frames = self.ff("-i", clip, "-vf",
                         "select='eq(n,116)+eq(n,117)+eq(n,120)',crop=720:100:0:960,format=gray",
                         "-fps_mode", "passthrough", "-f", "rawvideo", "-").stdout
        self.assertEqual(len(frames), 3 * 72000)
        bright = [sum(x > 230 for x in frames[n:n + 72000]) for n in range(0, len(frames), 72000)]
        self.assertGreater(bright[0], 3000)
        self.assertLess(bright[1], 100)
        self.assertGreater(bright[2], 3000)

    def test_two_cuts_on_real_audio(self):
        src = self.root / "two.mp4"
        self.ff("-i", DEMO, "-c:v", "copy", "-af", "volume=0:enable='between(t,5.6,6.8)'",
                "-c:a", "aac", src)
        srt = "1\n00:00:07,000 --> 00:00:07,800\nПосле двух пауз"
        result = render(src, self.root / "out", Options("Две паузы", "mint", srt))
        self.assertEqual(len(result.cuts), 2)
        self.assertAlmostEqual(result.output_frames / 30, 5.2, delta=0.1)
        cue, = parse_srt(result.subtitles.read_text(encoding="utf-8"))
        self.assertEqual(cue.start, round(result.output_frames * 1000 / 30) - 1000)
        self.assertEqual(cue.end - cue.start, 800)
        pcm = self.ff("-i", result.video, "-vn", "-ac", "1", "-ar", "48000",
                      "-f", "s16le", "-").stdout
        # AAC may include one final partial packet padded to 1024 samples.
        self.assertAlmostEqual(len(pcm) // 2, result.output_frames * 1600, delta=1024)

    def test_keep_pauses_with_subtitles(self):
        result = render(DEMO, self.root / "out", Options("Такт", srt=SRT, trim=False))
        self.assertFalse(result.cuts)
        self.assertEqual(result.output_frames, result.source_frames)
        self.assertEqual(parse_srt(result.subtitles.read_text(encoding="utf-8")), parse_srt(SRT))

    def test_no_audio_no_srt(self):
        src = self.root / "no audio.mp4"
        self.ff("-i", DEMO, "-an", "-t", "1", "-r", "25", "-c:v", "libx264", src)
        result = render(src, self.root / "out", Options("Без звука", "paper"))
        self.assertFalse(result.has_audio)
        self.assertIsNone(result.subtitles)
        self.assertEqual(result.output_frames, 30)
        with self.assertRaises(EditError):
            render(src, self.root / "out", Options("Повтор"))

    def test_short_silent_audio_preserves_all_frames(self):
        src = self.root / "quiet.mp4"
        self.ff("-i", DEMO, "-af", "volume=0,atrim=end=1", "-t", "2", "-c:v", "libx264", src)
        result = render(src, self.root / "out", Options("Тихий ролик", "mint"))
        self.assertTrue(result.has_audio)
        self.assertEqual(result.cuts, [])
        self.assertEqual(result.output_frames, 60)

    def test_invalid_video_no_export(self):
        src = self.root / "bad.mov"
        src.write_bytes(b"not a video")
        with self.assertRaises(EditError):
            render(src, self.root / "out", Options("Тест"))
        self.assertEqual(list(self.root.iterdir()), [src])
