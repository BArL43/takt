"""Measure both James edits. The image mask is specific to this test clip."""
import math
import subprocess
import sys
from array import array
from dataclasses import dataclass
from pathlib import Path

from editor.media import find_ffmpeg
from editor.timeline import parse_srt

FIXTURE = Path(__file__).resolve().parents[1] / "real-speech"
BEFORE = FIXTURE / "before.mp4"
WIDTH = 720
HEIGHT = 56


@dataclass(frozen=True)
class Measurement:
    first_frame: int
    last_exclusive: int
    boundary_error_ms: float
    lag_samples: int
    similarity: float


def decode(path, *args):
    return subprocess.check_output([find_ffmpeg(), "-nostdin", "-v", "error", "-xerror",
                                    "-i", str(path), *args, "-"], timeout=60)


def audio(path):
    pcm = array("h", decode(path, "-vn", "-ac", "1", "-ar", "48000", "-f", "s16le"))
    if sys.byteorder != "little":
        pcm.byteswap()
    return pcm


def similarity(x, y):
    # Normalized dot product of two short PCM windows.
    energy = sum(i*i for i in x) * sum(j*j for j in y)
    return sum(i*j for i, j in zip(x, y)) / math.sqrt(energy) if energy else 0.0


def lag(before, after, original, edited):
    """Find the strongest waveform match around the predicted sample offset."""
    center = (original.start + original.end) * 24  # milliseconds to 48 kHz
    offset = round((original.start - edited.start) * 30 / 1000) * 1600
    left = center - 12000
    new_left = left - offset
    # Short decimated windows are enough to search ±50 ms, then resolve
    # individual samples either side of the strongest candidate.
    x = before[left:left+24000:16]

    def score(shift):
        start = new_left + shift
        return similarity(x, after[start:start+24000:16])

    coarse = max(range(-2400, 2401, 48), key=score)
    best = max(range(coarse-47, coarse+48), key=score)
    return best, similarity(before[left:left+24000], after[new_left+best:new_left+best+24000])


def boundaries(frames, cue):
    """Identify both the white caption box and the dark letter shapes, without OCR."""
    ref = frames[round((cue.start + cue.end) * .015)]
    bright = [i for i in range(0, len(ref), 7) if ref[i] > 245]
    if len(bright) < 150:
        raise ValueError("В контрольной области не найдена светлая подложка.")
    xmin, xmax = min(i % WIDTH for i in bright), max(i % WIDTH for i in bright)
    ymin, ymax = min(bright)//WIDTH, max(bright)//WIDTH
    dark = [i for i in range(ymin*WIDTH, (ymax+1)*WIDTH, 5)
            if xmin <= i % WIDTH <= xmax and ref[i] < 40]
    if len(dark) < 20:
        raise ValueError("На подложке не найден тёмный текст.")
    # Sparse templates keep this test quick even on a Python-only installation.
    white = bright[::max(1, len(bright)//480)]
    black = dark[::max(1, len(dark)//360)]
    hits = []
    for k, frame in enumerate(frames):
        fill = sum(frame[i] > 235 for i in white) / len(white)
        if fill > .8 and fill * sum(frame[i] < 75 for i in black) / len(black) > .8:
            hits.append(k)
    if not hits or len(hits) != hits[-1]-hits[0]+1:
        raise ValueError("Не удалось однозначно определить границы реплики.")
    return hits[0], hits[-1]+1


def verify(video, subtitles, *, expected_frames=401):
    before = parse_srt(BEFORE.with_suffix(".srt").read_text(encoding="utf-8"))
    after = parse_srt(subtitles.read_text(encoding="utf-8"))
    if [c.text for c in before] != [c.text for c in after]:
        raise ValueError("Состав реплик изменился.")
    x, y = audio(BEFORE), audio(video)
    raw = memoryview(decode(video, "-an", "-vf", "crop=720:56:0:992,format=gray",
                            "-f", "rawvideo"))
    size = WIDTH*HEIGHT
    frames = [raw[i:i+size] for i in range(0, len(raw), size)]
    if len(frames) != expected_frames or len(raw) % size:
        raise ValueError(f"Ожидалось кадров — {expected_frames}, получено — {len(raw) // size}.")
    rows = []
    for original, cue in zip(before, after):
        a, b = boundaries(frames, cue)
        err = max(abs(a*1000/30-cue.start), abs(b*1000/30-cue.end))
        shift, score = lag(x, y, original, cue)
        rows.append(Measurement(a, b, err, shift, score))
    return rows


def report(stem, label, frames, folder=FIXTURE):
    print(f"{label} · {frames} кадр.")
    rows = verify(folder / f"{stem}.mp4", folder / f"{stem}.srt", expected_frames=frames)
    print("№  Кадры [от, до)   Ошибка титров   Сдвиг при 48 кГц   Сходство звука")
    for i, row in enumerate(rows, 1):
        print(f"{i}  [{row.first_frame:3}, {row.last_exclusive:3})   {row.boundary_error_ms:9.2f} мс"
              f"       {row.lag_samples:5} отсч.        {row.similarity:.4f}")
    if len(rows) != 8 or any(r.boundary_error_ms >= 1000 / 30 or abs(r.lag_samples) > 48
                             or r.similarity <= .90 for r in rows):
        raise SystemExit("Проверьте синхронизацию.")
    print(f"Максимальное отклонение титров {max(r.boundary_error_ms for r in rows):.2f} мс. "
          f"Максимальный сдвиг звука {max(abs(r.lag_samples) for r in rows)} отсч.\n")


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hosted", type=Path, help="Папка с выгрузками tests/hosted.cjs")
    directory = parser.parse_args().hosted
    if directory:
        report("speech", "Веб-редактор · три склейки", 401, directory)
        report("keep", "Веб-редактор · сохранена вторая пауза", 421, directory)
    else:
        report("after", "Три склейки", 401)
        report("keep-second", "Сохранена вторая пауза", 421)
