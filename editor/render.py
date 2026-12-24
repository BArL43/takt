"""Synchronous, transport-independent editor. Call render() in a worker."""
from __future__ import annotations

import tempfile
import threading
from dataclasses import dataclass
from pathlib import Path

from .media import (
    AUDIO_CLOCK, SAMPLES, VIDEO_CLOCK, Analysis, Callback, Cancelled,
    check_stop, find_ffmpeg, fingerprint, inspect_media, run_ffmpeg,
)
from .timeline import FPS, EditError, PauseSettings, parse_srt, retime, write_srt
from .titles import STYLES, build_track

__all__ = ["Cancelled", "EditError", "Options", "Result", "find_ffmpeg", "inspect_media", "render"]


@dataclass(frozen=True)
class Options:
    title: str
    style: str = "sun"
    srt: str = ""
    trim: bool = True
    pauses: PauseSettings = PauseSettings()
    layout: str = "crop"
    position: int = 50
    title_seconds: int = 0

    def validate(self):
        if not isinstance(self.title, str) or not 1 <= len(self.title.strip()) <= 48 or "\0" in self.title:
            raise EditError("Введите заголовок от 1 до 48 символов.")
        if not isinstance(self.style, str) or self.style not in STYLES:
            raise EditError("Выберите стиль из списка.")
        if not isinstance(self.srt, str) or len(self.srt.encode()) > 131072:
            raise EditError("Нужен SRT в UTF-8 до 128 КиБ.")
        if not isinstance(self.trim, bool):
            raise EditError("Проверьте настройку пауз.")
        if not isinstance(self.pauses, PauseSettings):
            raise EditError("Проверьте настройки пауз.")
        if self.layout not in ("crop", "fit"):
            raise EditError("Выберите способ кадрирования.")
        if type(self.position) is not int or not 0 <= self.position <= 100:
            raise EditError("Положение кадра должно быть от 0 до 100.")
        if type(self.title_seconds) is not int or self.title_seconds not in (0, 3):
            raise EditError("Выберите длительность заголовка.")
        return parse_srt(self.srt)


@dataclass(frozen=True)
class Result:
    video: Path
    subtitles: Path | None
    source_frames: int
    output_frames: int
    cuts: list[tuple[int, int]]
    has_audio: bool
    cue_count: int


def _framing(options: Options) -> str:
    crop = "crop='min(iw,ih*9/16/sar)':'min(ih,iw*16/9*sar)'"
    if options.layout == "crop":
        offset = f":(iw-ow)*{options.position}/100:(ih-oh)*{options.position}/100"
        return f"{crop}{offset},scale=720:1280,setsar=1"
    # Crop a separate low-resolution copy for the background. Keep the full
    # foreground in display aspect ratio, even with non-square source pixels.
    return (
        "split=2[bg][fg];"
        f"[bg]{crop},scale=180:320,setsar=1,gblur=sigma=12,scale=720:1280[matte];"
        "[fg]scale='min(720,2*round(640*dar))':'min(1280,2*round(360/dar))',setsar=1[subject];"
        "[matte][subject]overlay=(W-w)/2:(H-h)/2,setsar=1"
    )


def render(source: Path, destination: Path, options: Options, *,
           analysis: Analysis | None = None, progress: Callback | None = None,
           cancel: threading.Event | None = None) -> Result:
    """Publish a complete export directory atomically. Do not overwrite a previous result."""
    cues = options.validate()
    source = Path(source).resolve()
    destination = Path(destination).resolve()
    if destination.exists():
        raise EditError("Папка результата уже существует. Выберите новую папку.")
    if analysis is None:
        analysis = inspect_media(source, progress=progress, cancel=cancel)
    elif fingerprint(source, cancel) != analysis.digest:
        raise EditError("Видео отличается от проанализированного. Выберите файл заново.")
    frames = analysis.frames
    audio = analysis.has_audio
    cuts = analysis.plan(options.pauses).cuts if options.trim else []
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        work = Path(tmp)
        mapped = retime(cues, frames, cuts)
        length = frames - sum(end - start for start, end in cuts)
        title = " ".join(options.title.split())
        (work / "text.ass").write_text(build_track(title, options.style, mapped, options.title_seconds), encoding="utf-8")
        out = work / "export"
        out.mkdir()
        if mapped:
            (out / "result.srt").write_text(write_srt(mapped), encoding="utf-8")

        # n is the same integer on both branches: a frame or a block of 1600 samples.
        remove = "+".join(f"between(n,{a},{b - 1})" for a, b in cuts) or "0"
        keep = f"'not({remove})'"
        vf = (f"{VIDEO_CLOCK},select={keep},setpts=N/({FPS}*TB),"
              f"{_framing(options)},ass=text.ass,format=yuv420p")
        args = ["-map", "0:V:0", "-vf", vf, "-c:v", "libx264", "-crf", "20", "-preset", "veryfast"]
        if audio:
            af = (f"{AUDIO_CLOCK},apad=whole_len={frames*SAMPLES},atrim=end_sample={frames*SAMPLES},"
                  f"asetnsamples=n={SAMPLES}:p=1,aselect={keep},asetpts=N/SR/TB")
            args.extend(["-map", "0:a:0", "-af", af, "-c:a", "aac", "-b:a", "128k", "-ac", "2"])
        args.extend(["-map_metadata", "-1", "-map_chapters", "-1",
                     "-movflags", "+faststart", "export/result.mp4"])
        count, _ = run_ffmpeg(work, source, args, total=length, progress=progress, cancel=cancel)
        if count != length:
            raise EditError("Число кадров после монтажа не совпало с расчётом.")
        check_stop(cancel)
        out.rename(destination)
    return Result(destination / "result.mp4", destination / "result.srt" if mapped else None,
                  frames, length, cuts, audio, len(mapped))
