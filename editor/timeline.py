"""Time in source SRT is in milliseconds. Cuts are half-open CFR frame ranges."""
import re
from dataclasses import dataclass
from decimal import Decimal
from math import ceil, floor

FPS = 30
MAX_SECONDS = 120
THRESHOLDS = (-42, -35, -28)
DETECTION_MS = 400


class EditError(ValueError):
    """A user-facing input or rendering error."""


@dataclass(frozen=True)
class Cue:
    start: int
    end: int
    text: str


STAMP = r"(\d{1,2}):([0-5]\d):([0-5]\d)[,.](\d{3})"
TIMING = re.compile(STAMP + r"\s*-->\s*" + STAMP, re.ASCII)


def _ms(h, m, s, ms):
    return ((int(h) * 60 + int(m)) * 60 + int(s)) * 1000 + int(ms)


def parse_srt(source: str) -> list[Cue]:
    source = source.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n").strip()
    if not source:
        return []
    result = []
    for number, block in enumerate(re.split(r"\n[ \t]*\n+", source), 1):
        lines = block.strip().split("\n")
        if lines[0].strip().isdigit():
            lines.pop(0)
        match = TIMING.fullmatch(lines[0].strip()) if lines else None
        text = "\n".join(line.strip() for line in lines[1:]).strip()
        if not match or not text or "\0" in text:
            raise EditError(f"Проверьте таймкоды и текст в блоке SRT №{number}.")
        times = match.groups()
        start, end = _ms(*times[:4]), _ms(*times[4:])
        if start >= end:
            raise EditError(f"В блоке SRT №{number} конец должен быть позже начала.")
        if len(text) > 120:
            raise EditError(f"Разделите блок SRT №{number} на реплики до 120 символов.")
        result.append(Cue(start, end, text))
    return sorted(result, key=lambda c: c.start)


def stamp(t: int) -> str:
    seconds, ms = divmod(t, 1000)
    minutes, seconds = divmod(seconds, 60)
    hours, minutes = divmod(minutes, 60)
    return f"{hours:02}:{minutes:02}:{seconds:02},{ms:03}"


def write_srt(cues: list[Cue]) -> str:
    return "\n".join(f"{n}\n{stamp(c.start)} --> {stamp(c.end)}\n{c.text}\n"
                     for n, c in enumerate(cues, 1))


@dataclass(frozen=True)
class PauseSettings:
    """User choices in milliseconds, independent of the player and FFmpeg."""
    minimum_ms: int = 800
    padding_ms: int = 200
    threshold_db: int = -35
    keep: tuple[int, ...] = ()

    def __post_init__(self):
        if type(self.minimum_ms) is not int or not DETECTION_MS <= self.minimum_ms <= 3000:
            raise EditError("Длина паузы должна быть от 0,4 до 3 секунд.")
        if type(self.padding_ms) is not int or not 100 <= self.padding_ms <= 500:
            raise EditError("Запас должен быть от 0,1 до 0,5 секунды.")
        if type(self.threshold_db) is not int or self.threshold_db not in THRESHOLDS:
            raise EditError("Неизвестный порог тишины.")
        if (not isinstance(self.keep, tuple) or len(self.keep) > MAX_SECONDS * 1000 // DETECTION_MS
                or any(type(t) is not int or not 0 <= t < MAX_SECONDS * 1000 for t in self.keep)
                or len(set(self.keep)) != len(self.keep)):
            raise EditError("Проверьте список сохранённых пауз.")


@dataclass(frozen=True)
class Pause:
    # Start of the original silence is a stable ID even if the handle changes.
    id_ms: int
    end_ms: int
    first: int
    last: int
    kept: bool
    sensitive: bool = False


@dataclass(frozen=True)
class Plan:
    frames: int
    pauses: list[Pause]

    @property
    def cuts(self) -> list[tuple[int, int]]:
        return [(p.first, p.last) for p in self.pauses if not p.kept]

    @property
    def output_frames(self) -> int:
        return self.frames - sum(end - start for start, end in self.cuts)


def review_pauses(frames: int, silences: list[tuple[Decimal, Decimal]],
                  settings: PauseSettings) -> Plan:
    """Merge, clip, keep handles at speech boundaries and round cuts inwards."""
    ranges = []
    duration = Decimal(frames) / FPS
    for start, end in sorted(silences):
        start, end = max(Decimal(0), start), min(duration, end)
        if end <= start:
            continue
        if ranges and start <= ranges[-1][1]:
            ranges[-1] = (ranges[-1][0], max(end, ranges[-1][1]))
        else:
            ranges.append((start, end))

    pad = Decimal(settings.padding_ms) / 1000
    pauses = []
    for start, end in ranges:
        if (end - start) * 1000 < settings.minimum_ms:
            continue
        first = ceil((start + pad) * FPS) if start else 0
        last = floor((end - pad) * FPS) if end < duration else frames
        if first < last and last - first < frames:
            key = round(start * 1000)
            pauses.append(Pause(key, round(end * 1000), first, last, key in settings.keep))
    return Plan(frames, pauses)


def plan_cuts(frames: int, silences: list[tuple[Decimal, Decimal]]) -> list[tuple[int, int]]:
    """Default policy for clients that do not need individual decisions."""
    return review_pauses(frames, silences, PauseSettings()).cuts


def retime(cues: list[Cue], frames: int, cuts: list[tuple[int, int]]) -> list[Cue]:
    # Common clock: 1000 ticks per frame and FPS ticks per millisecond.
    # Both endpoints inside one cut collapse to the very same instant.
    def project(ms):
        t = min(max(0, ms * FPS), frames * 1000)
        removed = sum(max(0, min(t, end * 1000) - start * 1000) for start, end in cuts)
        return (t - removed + FPS // 2) // FPS

    result = []
    for cue in cues:
        start, end = project(cue.start), project(cue.end)
        if end > start:
            result.append(Cue(start, end, cue.text))
    return result
