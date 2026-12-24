"""Review decisions must survive changes to padding and the final render."""
import unittest
from decimal import Decimal as D

from editor.timeline import Cue, EditError, PauseSettings, retime, review_pauses


class PlanTests(unittest.TestCase):
    def plan(self, intervals, **overrides):
        return review_pauses(300, [(D(a), D(b)) for a, b in intervals], PauseSettings(**overrides))

    def test_one_pause_can_be_kept_without_disabling_all_cuts(self):
        plan = self.plan([("1", "2"), ("4", "6")], keep=(1000,))
        self.assertEqual(plan.cuts, [(126, 174)])
        self.assertEqual(plan.output_frames, 252)
        self.assertEqual([p.id_ms for p in plan.pauses], [1000, 4000])
        self.assertEqual(retime([Cue(7000, 7800, "три")], 300, plan.cuts), [Cue(5400, 6200, "три")])

    def test_handle_changes_do_not_move_a_manual_decision(self):
        plan = self.plan([("1", "2"), ("4", "6")], padding_ms=300, keep=(4000,))
        self.assertEqual(plan.cuts, [(39, 51)])
        self.assertEqual(plan.pauses[1].first, 129)
        self.assertEqual(plan.pauses[1].last, 171)

    def test_short_pauses_with_overlapping_handles_are_ignored(self):
        self.assertEqual(self.plan([("1", "1.5")], minimum_ms=400, padding_ms=300).cuts, [])
        self.assertEqual(self.plan([("1", "1.5")], minimum_ms=400, padding_ms=100).cuts,
                         [(33, 42)])

    def test_minimum_duration_is_applied_to_full_pause(self):
        plan = self.plan([("1.5", "2.49999"), ("4", "5")], minimum_ms=1000)
        self.assertEqual(plan.cuts, [(126, 144)])

    def test_trailing_audio_pad_does_not_add_a_fake_candidate(self):
        self.assertEqual(self.plan([("9.95", "121")]).pauses, [])
        self.assertEqual(self.plan([("0", "121")]).pauses, [])

    def test_invalid_threshold_or_interval_cannot_be_injected(self):
        for changes in ({"threshold_db": "-35"}, {"threshold_db": -100},
                        {"padding_ms": True}, {"padding_ms": 0}, {"padding_ms": 901},
                        {"minimum_ms": 399}, {"minimum_ms": 9000},
                        {"keep": (True,)}, {"keep": (-1,)}, {"keep": (1000, 1000)}):
            with self.subTest(changes=changes), self.assertRaises(EditError):
                PauseSettings(**changes)

    def test_exact_frame_rounding_at_trailing_edge(self):
        # A 1.0 s final pause begins on an exact fraction of a second.
        self.assertEqual(self.plan([("9", "10")], padding_ms=350).cuts, [(281, 300)])


if __name__ == "__main__":
    unittest.main()
