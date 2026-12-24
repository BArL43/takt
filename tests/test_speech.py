"""End-to-end alignment on the eight utterances in the CC0 speech fixture."""
import tempfile
import unittest
from pathlib import Path

from editor.render import Options, render, find_ffmpeg, EditError, inspect_media
from editor.timeline import PauseSettings
from tools.verify_speech import BEFORE, verify


class SpeechTests(unittest.TestCase):
    def setUp(self):
        try:
            find_ffmpeg()
        except EditError as exc:
            self.skipTest(str(exc))

    def check_edit(self, frames, first_frames, keep_second=False):
        with tempfile.TemporaryDirectory() as tmp:
            analysis = inspect_media(BEFORE)
            keep = (analysis.plan().pauses[1].id_ms,) if keep_second else ()
            srt = BEFORE.with_suffix(".srt").read_text(encoding="utf-8")
            options = Options("Джеймс об учёбе", srt=srt, pauses=PauseSettings(keep=keep))
            result = render(BEFORE, Path(tmp) / "result", options, analysis=analysis)
            self.assertEqual(result.output_frames, frames)
            report = verify(result.video, result.subtitles, expected_frames=frames)
            self.assertEqual(len(report), 8)
            self.assertEqual([cue.first_frame for cue in report], first_frames)
            for cue in report:
                self.assertLess(cue.boundary_error_ms, 1000 / 30)
                self.assertLessEqual(abs(cue.lag_samples), 48)
                self.assertGreater(cue.similarity, 0.90)

    def test_exported_audio_and_burned_text_agree_with_srt(self):
        self.check_edit(401, [9, 39, 126, 190, 223, 294, 327, 354])

    def test_preserving_english_keeps_later_captions_and_audio_in_sync(self):
        self.check_edit(421, [9, 39, 126, 190, 243, 314, 347, 374], keep_second=True)
