"""Exercise the editor API with real decoded frames, audio and file output."""
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path

from editor import render as engine
from editor.timeline import EditError, PauseSettings, parse_srt
from tools.verify_speech import audio, lag

ROOT = Path(__file__).resolve().parents[1]
BALLOON = ROOT / "example/source.mp4"
JAMES = ROOT / "real-speech/before.mp4"


class MediaTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        try:
            cls.ffmpeg = engine.find_ffmpeg()
        except EditError as exc:
            raise unittest.SkipTest(str(exc))

    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="Такт [тест] ")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.out = self.root / "выпуск"

    def ff(self, *args):
        return subprocess.check_output([self.ffmpeg, "-nostdin", "-v", "error", *args], timeout=45)

    def inspect(self, source):
        return engine.inspect_media(source)

    def test_waveform_matches_decoded_silence_and_duration(self):
        inspection = self.inspect(BALLOON)
        self.assertEqual(inspection.frames, 240)
        self.assertEqual(inspection.plan().cuts, [(78, 138)])
        self.assertEqual(len(inspection.peaks), 240)
        self.assertEqual(max(inspection.peaks[80:130]), 0)
        self.assertGreater(max(inspection.peaks[15:40]), 30)
        self.assertGreater(max(inspection.peaks[160:200]), 30)

    def test_real_speech_thresholds_and_selective_export(self):
        inspection = self.inspect(JAMES)
        self.assertEqual(inspection.frames, 447)
        plan = inspection.plan()
        self.assertEqual(plan.cuts, [(164, 178), (231, 251), (382, 394)])
        self.assertEqual(len(inspection.plan(PauseSettings(threshold_db=-42)).pauses), 2)
        self.assertGreater(len(inspection.plan(PauseSettings(threshold_db=-28)).pauses), 3)
        protected = PauseSettings(keep=(plan.pauses[1].id_ms,))
        srt = JAMES.with_suffix(".srt").read_text(encoding="utf-8")
        progress = []
        result = engine.render(JAMES, self.out, engine.Options("Шеффилд", srt=srt, pauses=protected),
                               analysis=inspection, progress=progress.append)
        self.assertEqual(result.cuts, [(164, 178), (382, 394)])
        self.assertEqual(result.output_frames, 421)
        cues = parse_srt(result.subtitles.read_text(encoding="utf-8"))
        self.assertEqual([c.start for c in cues[-4:]], [8073, 10453, 11553, 12453])
        self.assertEqual({p.stage for p in progress}, {"encoding"})
        self.assertEqual(progress[-1].frames, 421)
        self.assertEqual(progress[-1].total, 421)

    def test_missing_audio_packets_preserve_the_video_clock(self):
        # Remove three AAC packets at 1 s without closing the 64 ms gap in their PTS.
        source = self.root / "packet gap.mp4"
        self.ff("-i", BALLOON, "-c:v", "copy", "-af",
                "aselect='not(between(t,1.0,1.055))'", "-c:a", "aac", source)
        report = self.inspect(source)
        start, end = report.silences[-35][0]
        self.assertAlmostEqual(float(start), 2.4, delta=.01)
        self.assertAlmostEqual(float(end), 4.8, delta=.01)
        srt = BALLOON.with_suffix(".srt").read_text(encoding="utf-8")
        result = engine.render(source, self.out, engine.Options("Горы", srt=srt), analysis=report)
        cue = parse_srt(result.subtitles.read_text(encoding="utf-8"))[-1]
        delta, score = lag(audio(BALLOON), audio(result.video), parse_srt(srt)[-1], cue)
        self.assertLessEqual(abs(delta), 48)
        self.assertGreater(score, .8)

    def test_analysis_cannot_apply_to_other_video(self):
        inspection = self.inspect(BALLOON)
        with self.assertRaises(EditError):
            engine.render(JAMES, self.out, engine.Options("Другой"), analysis=inspection)
        self.assertFalse(self.out.exists())

    def test_abort_during_real_encode_leaves_no_outputs(self):
        inspection = self.inspect(JAMES)
        stop = threading.Event()
        def abort(update):
            if update.stage == "encoding" and update.frames > 0:
                stop.set()
        with self.assertRaises(engine.Cancelled):
            engine.render(JAMES, self.out, engine.Options("Отмена"), analysis=inspection,
                          progress=abort, cancel=stop)
        self.assertEqual(list(self.root.iterdir()), [])

    def test_focus_selects_opposite_edges_and_fit_preserves_both(self):
        source = self.root / "две половины.mp4"
        # A red left half, blue right half. Read a thin strip at mid-height.
        self.ff("-f", "lavfi", "-i", "color=red:s=640x360:d=0.5",
                "-vf", "drawbox=x=320:w=320:h=360:c=blue:t=fill", "-c:v", "libx264", source)
        analysis = self.inspect(source)
        for mode, pos, left, right in [("crop", 0, True, True), ("crop", 100, False, False),
                                        ("fit", 50, True, False)]:
            with self.subTest(mode=mode, pos=pos):
                options = engine.Options("Проверка", position=pos, layout=mode)
                clip = engine.render(source, self.root / str(pos), options, analysis=analysis)
                pixels = self.ff("-i", clip.video, "-vf", "crop=720:4:0:640,format=rgb24",
                                 "-frames:v", "1", "-f", "rawvideo", "-")
                self.assertEqual(pixels[180] > pixels[182], left)
                self.assertEqual(pixels[1980] > pixels[1982], right)

    def test_header_can_disappear_after_three_seconds(self):
        clip = engine.render(BALLOON, self.out, engine.Options("Заголовок", title_seconds=3))
        pixels = self.ff("-i", clip.video, "-vf",
                         "select='eq(n,89)+eq(n,90)',crop=300:50:210:150,format=rgb24",
                         "-fps_mode", "passthrough", "-f", "rawvideo", "-")
        self.assertEqual(len(pixels), 90000)
        def yellows(buf):
            return sum(r > 240 and 185 < g < 240 and b < 130
                       for r, g, b in zip(buf[0::3], buf[1::3], buf[2::3]))
        self.assertGreater(yellows(pixels[:45000]), 2000)
        self.assertLess(yellows(pixels[45000:]), 200)

    def test_invalid_choices_rejected_before_transcode(self):
        for params in [{"layout": "filter"}, {"position": 101}, {"position": "1"},
                       {"position": False}, {"title_seconds": -1}, {"pauses": {}}]:
            with self.subTest(params=params), self.assertRaises(EditError):
                engine.Options("Пример", **params).validate()
