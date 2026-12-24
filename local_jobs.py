"""In-memory job lifecycle for the loopback app. The editor has no HTTP state."""
from __future__ import annotations

import re
import secrets
import shutil
import threading
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import BinaryIO

from editor.media import Analysis, Cancelled, MAX_UPLOAD, Progress, check_stop, inspect_media
from editor.render import Options, render
from editor.timeline import EditError, FPS, PauseSettings

JOB_URL = r"/jobs/([a-f0-9]{32})"
LIFETIME = 3600


class JobError(EditError):
    def __init__(self, status: int, message: str):
        self.status = status
        super().__init__(message)


def parse_settings(data) -> PauseSettings:
    fields = {"minimum_ms", "padding_ms", "threshold_db", "keep"}
    if not isinstance(data, dict) or data.keys() - fields or not isinstance(data.get("keep", []), list):
        raise EditError("Проверьте настройки пауз.")
    return PauseSettings(**{**data, "keep": tuple(data.get("keep", []))})


def describe(analysis: Analysis, settings: PauseSettings, *, peaks=False) -> dict:
    plan = analysis.plan(settings)
    return {
        "before": plan.frames / FPS, "after": plan.output_frames / FPS,
        "frames": plan.frames, "fps": FPS, "audio": analysis.has_audio,
        "pauses": [asdict(p) for p in plan.pauses], "ranges": plan.cuts,
        **({"peaks": analysis.peaks} if peaks else {}),
    }


@dataclass
class Job:
    options: Options | None  # None for analysis-only jobs
    analysis: Analysis | None
    state: str = "pending"
    progress: Progress = Progress("upload", 0, None)
    updated: float = field(default_factory=time.monotonic)
    cancel: threading.Event = field(default_factory=threading.Event)

    def status(self):
        return {"state": self.state, **asdict(self.progress)}


class Jobs:
    """Serialize heavy work, while status, preview and cancellation remain responsive."""

    def __init__(self, directory: Path):
        self.directory = directory
        self._lock = threading.RLock()
        self._slot = threading.Lock()
        self._jobs: dict[str, Job] = {}

    def _get(self, key: str) -> Job:
        if key not in self._jobs:
            raise JobError(410, "Задание устарело. Откройте ролик заново.")
        return self._jobs[key]

    def measured(self, key: str) -> Analysis:
        with self._lock:
            job = self._get(key)
            if job.state != "done" or job.analysis is None:
                raise JobError(409, "Для этих настроек нужен завершённый анализ.")
            job.updated = time.monotonic()
            return job.analysis

    def reserve(self, params: dict) -> str:
        action = params.pop("action", "render")
        analysis = options = None
        if action == "render":
            if "analysis" in params:
                ref = params.pop("analysis")
                match = isinstance(ref, str) and re.fullmatch(JOB_URL, ref)
                if not match:
                    raise EditError("Неверная ссылка на анализ.")
                analysis = self.measured(match[1])
            allowed = {"title", "style", "srt", "trim", "layout", "position", "title_seconds"}
            pauses = parse_settings(params.pop("pauses", {}))
            if params.keys() - allowed or "title" not in params:
                raise EditError("Проверьте настройки монтажа и заголовок.")
            options = Options(**params, pauses=pauses)
            options.validate()
        elif action != "analyze" or params:
            raise EditError("Неизвестный тип задания.")
        with self._lock:
            if len(self._jobs) >= 256:
                raise JobError(429, "Слишком много заданий за час. Освободите место или перезапустите редактор.")
            key = secrets.token_hex(16)
            self._jobs[key] = Job(options, analysis)
        return f"/jobs/{key}"

    def status(self, key: str, *, cancel=False) -> dict:
        with self._lock:
            job = self._get(key)
            if cancel and job.state in ("pending", "running"):
                job.cancel.set()
                if job.state == "pending":
                    job.state = "cancelled"
                    job.analysis = job.options = None
            return job.status()

    def _claim(self, key: str) -> Job:
        with self._lock:
            job = self._get(key)
            if job.state != "pending":
                raise JobError(409, "Задание уже запущено или завершено.")
            if not self._slot.acquire(blocking=False):
                raise JobError(409, "Идёт другая обработка. Повторите через несколько секунд.")
            job.state = "running"
            return job

    def process(self, key: str, stream: BinaryIO, length: int) -> dict:
        if not 0 < length <= MAX_UPLOAD:
            raise EditError("Выберите непустой ролик до 150 МиБ.")

        def chunks():
            remaining = length
            while remaining:
                chunk = stream.read(min(remaining, 1024 * 1024))
                if not chunk:
                    raise EditError("Загрузка прервалась.")
                remaining -= len(chunk)
                yield chunk

        try:
            job = self._claim(key)
        except JobError:
            # Finish the bounded local upload, so the client receives the HTTP
            # error instead of a connection reset in the middle of send().
            for _ in chunks():
                pass
            raise

        def progress(value: Progress):
            with self._lock:
                job.progress = value

        folder = self.directory / key
        source = folder / "source"
        completed = False
        try:
            folder.mkdir(mode=0o700)
            with source.open("xb") as out:
                for chunk in chunks():
                    if not job.cancel.is_set():
                        out.write(chunk)
            check_stop(job.cancel)
            if job.options is None:
                measured = inspect_media(source, progress=progress, cancel=job.cancel)
                data = describe(measured, PauseSettings(), peaks=True)
            else:
                measured = None
                result = render(source, folder / "ready", job.options, analysis=job.analysis,
                                progress=progress, cancel=job.cancel)
                data = {
                    "before": result.source_frames / FPS, "after": result.output_frames / FPS,
                    "cuts": len(result.cuts), "ranges": result.cuts, "audio": result.has_audio,
                    "cues": result.cue_count, "video": f"/jobs/{key}/result.mp4",
                    "subtitles": f"/jobs/{key}/result.srt" if result.subtitles else None,
                }
            source.unlink()
            with self._lock:
                check_stop(job.cancel)
                job.analysis = measured
                job.state = "done"
                completed = True
            return data
        except Cancelled as exc:
            raise JobError(409, str(exc)) from exc
        finally:
            if not completed or job.options is None:
                shutil.rmtree(folder, ignore_errors=True)
            with self._lock:
                job.options = None
                job.updated = time.monotonic()
                if not completed:
                    job.analysis = None
                    job.state = "cancelled" if job.cancel.is_set() else "failed"
            self._slot.release()

    def cleanup(self):
        """Expire only directories allocated by this instance, never caller-owned data."""
        with self._lock:
            cutoff = time.monotonic() - LIFETIME
            expired = [key for key, job in self._jobs.items()
                       if job.state != "running" and job.updated < cutoff]
            for key in expired:
                del self._jobs[key]
        for key in expired:
            shutil.rmtree(self.directory / key, ignore_errors=True)

    def stop(self):
        with self._lock:
            for job in self._jobs.values():
                job.cancel.set()
