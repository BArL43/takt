import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from editor.media import find_ffmpeg
from editor.timeline import EditError, parse_srt

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'real-speech/before.mp4'


class CommandTests(unittest.TestCase):
    def invoke(self, *args, code=0, **env):
        try:
            ffmpeg = find_ffmpeg()
        except EditError as exc:
            if code == 0:
                self.skipTest(str(exc))
            ffmpeg = ""
        proc = subprocess.run([sys.executable, *args], cwd=ROOT, text=True, timeout=40,
                              capture_output=True, env={**os.environ, "FFMPEG": ffmpeg, **env})
        self.assertEqual(proc.returncode, code, proc.stderr)
        self.assertNotIn("Traceback", proc.stderr)
        return proc.stdout if not code else proc.stderr

    def test_check_before_demo(self):
        output = self.invoke("app.py", "--check")
        for label in ("FFmpeg", "ass", "libx264", "aac", "silencedetect"):
            self.assertIn(label, output)
        error = self.invoke("app.py", "--check", FFMPEG="/no/such/ffmpeg", code=1)
        self.assertIn("FFMPEG", error)

    def test_cli_explains_and_exports_a_real_clip(self):
        plan = json.loads(self.invoke("-m", "editor", SOURCE, "--analyze"))
        self.assertEqual(plan["source_frames"], 447)
        self.assertEqual(plan["output_frames"], 401)
        self.assertEqual(plan["pauses"][1]["index"], 2)
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / "Диалект"
            report = json.loads(self.invoke("-m", "editor", SOURCE, "--output", folder,
                                           "--title", "Английский", "--srt", SOURCE.with_suffix(".srt"),
                                           "--keep", "2", "--position", "40"))
            self.assertEqual(report["output_frames"], 421)
            self.assertTrue(Path(report["video"]).is_file())
            cues = parse_srt(Path(report["subtitles"]).read_text(encoding="utf-8"))
            self.assertEqual(cues[-1].start, 12453)
            error = self.invoke("-m", "editor", SOURCE, "--output", folder, "--title", "Повтор", code=1)
            self.assertIn("существует", error)
            self.assertTrue(Path(report["video"]).is_file())

    def test_cli_rejects_bad_pause_number(self):
        try:
            find_ffmpeg()
        except EditError as exc:
            self.skipTest(str(exc))
        error = self.invoke("-m", "editor", SOURCE, "--analyze", "--keep", "90", code=1)
        self.assertIn("пауз", error)
