"""Run local FFmpeg processes and retain just the measurements needed for editing."""
from __future__ import annotations

import hashlib
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, replace
from decimal import Decimal
from pathlib import Path

from .timeline import (
    DETECTION_MS, FPS, MAX_SECONDS, THRESHOLDS,
    EditError, PauseSettings, Plan, review_pauses,
)

AUDIO_RATE = 48000
SAMPLES = AUDIO_RATE // FPS
VIDEO_CLOCK = f"fps={FPS}:start_time=0"
# Respect missing packet timestamps in both passes, while allowing millisecond
# container timestamp rounding (e.g. WebM). The default 100 ms can drift by
# several video frames before a gap is repaired.
AUDIO_CLOCK = f"aresample={AUDIO_RATE}:async=1:first_pts=0:min_hard_comp=0.005"
TIMEOUT = 300
MAX_UPLOAD = 150 * 1024 * 1024


class Cancelled(EditError):
    """The caller stopped a running analysis or encode."""


@dataclass(frozen=True)
class Progress:
    stage: str
    frames: int
    total: int | None


Callback = Callable[[Progress], None]


@dataclass(frozen=True)
class Analysis:
    frames: int
    has_audio: bool
    peaks: tuple[int, ...]
    silences: dict[int, list[tuple[Decimal, Decimal]]]
    digest: bytes

    def plan(self, settings: PauseSettings = PauseSettings()) -> Plan:
        plan = review_pauses(self.frames, self.silences[settings.threshold_db], settings)
        if settings.threshold_db == min(THRESHOLDS):
            return plan
        # Flag unstable silence boundaries for a human listening check. This
        # comparison does not claim to classify speech, breath or room noise.
        quiet = self.silences[min(THRESHOLDS)]
        reviewed = []
        for p in plan.pauses:
            stable = any(a*1000 <= p.id_ms + 100 and b*1000 >= p.end_ms - 100 for a, b in quiet)
            reviewed.append(replace(p, sensitive=not stable))
        return Plan(self.frames, reviewed)


def find_ffmpeg() -> str:
    local = Path(__file__).resolve().parents[1] / ".local-ffmpeg"
    name = os.environ.get("FFMPEG") or shutil.which("ffmpeg")
    if not name and local.is_file():
        name = local.read_text(encoding="utf-8").strip()
    binary = shutil.which(name) if name else None
    if not binary:
        raise EditError("FFmpeg не найден. Укажите путь к исполняемому файлу в FFMPEG.")
    return str(Path(binary).resolve())


def check_stop(cancel: threading.Event | None):
    if cancel is not None and cancel.is_set():
        raise Cancelled("Обработка отменена.")


def fingerprint(source: Path, cancel: threading.Event | None) -> bytes:
    """The server can discard the uploaded original between review and export."""
    if not source.is_file() or not 0 < source.stat().st_size <= MAX_UPLOAD:
        raise EditError("Выберите существующий непустой файл до 150 МиБ.")
    digest = hashlib.sha256()
    with source.open("rb") as stream:
        while block := stream.read(1024 * 1024):
            check_stop(cancel)
            digest.update(block)
    return digest.digest()


def _stop(process):
    if process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=1)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


def run_ffmpeg(work: Path, source: Path, args: list[str], *, total: int | None,
               progress: Callback | None, cancel: threading.Event | None) -> tuple[int, str]:
    """Use a file for FFmpeg progress so cancellation never waits on a pipe read."""
    stage = "encoding" if total is not None else "analyzing"
    if progress:
        progress(Progress(stage, 0, total))
    check_stop(cancel)
    cmd = [
        find_ffmpeg(), "-hide_banner", "-nostdin", "-nostats", "-xerror", "-n",
        "-progress", "pipe:1", "-stats_period", "0.2",
        "-protocol_whitelist", "file", "-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm",
        "-i", str(source), *args,
    ]
    stats = work / "progress.txt"
    log = work / "ffmpeg.log"
    started = time.monotonic()
    frames = 0
    with stats.open("wb") as stdout, log.open("wb") as stderr, stats.open("rb") as reader:
        process = subprocess.Popen(cmd, cwd=work, stdin=subprocess.DEVNULL,
                                   stdout=stdout, stderr=stderr,
                                   env={**os.environ, "AV_LOG_FORCE_NOCOLOR": "1"})
        pending = b""
        try:
            while True:
                try:
                    process.wait(timeout=0.1)
                except subprocess.TimeoutExpired:
                    if time.monotonic() - started > TIMEOUT:
                        raise EditError("FFmpeg не уложился в 5 минут. Попробуйте более короткий ролик.")
                lines = (pending + reader.read()).split(b"\n")
                pending = lines.pop()
                for line in lines:
                    if line.startswith(b"frame="):
                        frames = int(line.split(b"=", 1)[1])
                        if progress:
                            progress(Progress(stage, frames, total))
                check_stop(cancel)
                if process.returncode is not None:
                    break
        finally:
            _stop(process)
    report = log.read_text(encoding="utf-8", errors="replace")
    if process.returncode:
        if any(code in report for code in ("No such filter", "Unknown encoder", "Filter not found")):
            raise EditError("Сборка FFmpeg не поддерживает нужный фильтр или кодек. Запустите app.py --check.")
        if "No space left on device" in report:
            raise EditError("Не хватило места на диске. Освободите место и повторите сборку.")
        if stage == "analyzing":
            raise EditError("Не удалось прочитать видео. Проверьте формат файла и наличие видеодорожки.")
        raise EditError("Ошибка экспорта. Проверьте кодеки FFmpeg и попробуйте другой файл.")
    return frames, report


def _silences(report: str) -> dict[int, list[tuple[Decimal, Decimal]]]:
    """Each named silencedetect filter has an independent start/end stream."""
    result = {db: [] for db in THRESHOLDS}
    starts = {}
    pattern = (r"^\[(?:Parsed_)?silencedetect@db(\d+)[^\]]*\]\s+"
               r"silence_(start|end):\s*([\d.Ee+-]+)")
    for level, kind, seconds in re.findall(pattern, report, re.M):
        db = -int(level)
        if db not in result:
            continue
        if kind == "start":
            starts[db] = Decimal(seconds)
        elif db in starts:
            result[db].append((starts.pop(db), Decimal(seconds)))
    return result


def _peaks(path: Path, frames: int) -> tuple[int, ...]:
    """One peak per output-rate source frame, shared by all browser views."""
    data = path.read_text(encoding="ascii")
    values = re.findall(r"^lavfi\.astats\.Overall\.Peak_level=(\S+)", data, re.M)
    levels = [float(s) for s in values[:frames]]
    if len(levels) < frames:
        raise EditError("FFmpeg вернул неполную шкалу звука. Проверьте аудиодорожку.")
    highest = max(levels)
    if highest < -80:
        return (0,) * frames
    return tuple(round(100 * 10 ** ((db - highest) / 40)) for db in levels)


def inspect_media(source: Path, *, progress: Callback | None = None,
                  cancel: threading.Event | None = None) -> Analysis:
    """Measure once, then try multiple policies without decoding the video again."""
    source = Path(source).resolve()
    digest = fingerprint(source, cancel)
    # Pad shorter audio, and cap the pass at the first second past the limit.
    detectors = [
        f"silencedetect@db{-db}=n={db}dB:d={DETECTION_MS / 1000}" for db in THRESHOLDS
    ]
    audio = ",".join([
        AUDIO_CLOCK, f"apad=whole_len={(MAX_SECONDS + 1) * AUDIO_RATE}", *detectors,
        f"asetnsamples=n={SAMPLES}",
        "astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=Peak_level",
        "ametadata=print:key=lavfi.astats.Overall.Peak_level:file=levels.txt",
    ])
    with tempfile.TemporaryDirectory(prefix="takt-analysis-") as tmp:
        work = Path(tmp)
        frames, report = run_ffmpeg(work, source, [
            "-map", "0:V:0", "-map", "0:a:0?", "-t", str(MAX_SECONDS + 1),
            "-vf", VIDEO_CLOCK, "-af", audio, "-f", "null", "-",
        ], total=None, progress=progress, cancel=cancel)
        if not frames:
            raise EditError("Нет видеокадров для монтажа.")
        if frames > FPS * MAX_SECONDS:
            raise EditError(f"Выберите ролик не длиннее {MAX_SECONDS} секунд.")
        levels = work / "levels.txt"
        has_audio = levels.is_file()
        peaks = _peaks(levels, frames) if has_audio else ()
        silences = _silences(report)
        return Analysis(frames, has_audio, peaks, silences, digest)
