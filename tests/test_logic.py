import unittest
from decimal import Decimal as D

from app import byte_range
from editor.render import Options
from editor.timeline import Cue, EditError, parse_srt, plan_cuts, retime, write_srt
from editor.titles import build_track


class TimelineTests(unittest.TestCase):
    def test_handles_and_rounding(self):
        self.assertEqual(plan_cuts(300, [(D("1.01"), D("3.99"))]), [(37, 113)])
        self.assertEqual(plan_cuts(300, [(D("1"), D("1.799"))]), [])
        self.assertEqual(plan_cuts(300, [(D("1"), D("1.8"))]), [(36, 48)])

    def test_edges_and_full_silence(self):
        self.assertEqual(plan_cuts(300, [(D(8), D(11)), (D(0), D(1))]), [(0, 24), (246, 300)])
        self.assertEqual(plan_cuts(300, [(D(0), D(11))]), [])
        self.assertEqual(plan_cuts(300, []), [])

    def test_union_before_padding(self):
        self.assertEqual(plan_cuts(300, [(D(3), D(6)), (D(2), D(4))]), [(66, 174)])

    def test_deleted_truncated_crossing_and_late_cues(self):
        cuts = [(30, 60), (90, 150)]
        cues = [Cue(0, 1000, "до"), Cue(900, 1350, "слева"),
                Cue(1000, 2000, "убрать"), Cue(1500, 2100, "справа"),
                Cue(900, 5500, "через обе"), Cue(5000, 6000, "после"),
                Cue(6900, 9999, "край"), Cue(7000, 8000, "за кадром")]
        self.assertEqual(retime(cues, 210, cuts), [
            Cue(0, 1000, "до"), Cue(900, 1000, "слева"),
            Cue(1000, 1100, "справа"), Cue(900, 2500, "через обе"),
            Cue(2000, 3000, "после"), Cue(3900, 4000, "край")])

    def test_no_accumulated_ms_rounding(self):
        cuts = [(n, n + 31) for n in range(30, 3001, 100)]
        self.assertEqual(retime([Cue(101000, 102000, "a")], 3300, cuts),
                         [Cue(70000, 71000, "a")])

    def test_utf8_bom_crlf_and_optional_index(self):
        text = "\ufeff3\r\n00:00:00,012 --> 00:00:02.050\r\nРаз\r\nдва\r\n\r\n00:00:03,000 --> 00:00:04,000\r\nтри"
        cues = parse_srt(text)
        self.assertEqual(cues, [Cue(12, 2050, "Раз\nдва"), Cue(3000, 4000, "три")])
        self.assertEqual(parse_srt(write_srt(cues)), cues)
        self.assertEqual(parse_srt(""), [])

    def test_bad_inputs(self):
        for text in ("1", "broken", "00:00:03,100 --> 00:00:03,090\nX",
                     "00:60:01,000 --> 00:00:02,000\nX", "00:00:01,000 --> 00:00:02,000"):
            with self.subTest(text=text), self.assertRaises(EditError):
                parse_srt(text)
        for options in (Options("   "), Options("x", "bad"), Options("x" * 49)):
            with self.assertRaises(EditError):
                options.validate()

    def test_ass_commands_are_literal(self):
        text = r"{\pos(0,0)}text\Nend"
        track = build_track(text, "sun", [Cue(0, 1000, text)])
        self.assertNotIn(r"\pos", track)
        self.assertEqual(track.count("Dialogue:"), 2)

    def test_ranges(self):
        self.assertEqual(byte_range("bytes=5-10", 10), (5, 10))
        self.assertEqual(byte_range("bytes=-2", 10), (8, 10))
        self.assertEqual(byte_range("bytes=4-", 10), (4, 10))
        for value in ("bytes=7-2", "bytes=10-", "bytes=-", "foo"):
            with self.assertRaises(ValueError):
                byte_range(value, 10)
