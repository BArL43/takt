"""Single-user loopback adapter. Use python3 app.py to start."""
import argparse
import json
import re
import tempfile
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from editor.checks import check_ffmpeg
from editor.render import EditError, inspect_media
from local_jobs import JOB_URL, JobError, Jobs, describe, parse_settings

ROOT = Path(__file__).resolve().parent
STATIC = {
    "/showcase.html": ("showcase.html", "text/html; charset=utf-8"),
    "/README.md": ("README.md", "text/plain; charset=utf-8"),
    "/docs/editor.png": ("docs/editor.png", "image/png"),
    "/docs/cover.jpg": ("docs/cover.jpg", "image/jpeg"),
    "/docs/takt-demo.mp4": ("docs/takt-demo.mp4", "video/mp4"),
    "/docs/showcase.css": ("docs/showcase.css", "text/css; charset=utf-8"),
    "/docs/showcase.js": ("docs/showcase.js", "text/javascript; charset=utf-8"),
    **{f"/web/{name}.svg": (f"web/{name}.svg", "image/svg+xml")
       for name in ("logo", "grain", "mark")},
    "/real-speech/README.md": ("real-speech/README.md", "text/plain; charset=utf-8"),
    "/real-speech/compare.html": ("real-speech/compare.html", "text/html; charset=utf-8"),
    "/real-speech/compare.css": ("real-speech/compare.css", "text/css; charset=utf-8"),
    "/real-speech/compare.js": ("real-speech/compare.js", "text/javascript; charset=utf-8"),
    **{f"/real-speech/{stem}.{ext}": (f"real-speech/{stem}.{ext}", mime)
       for stem in ("before", "after", "keep-second")
       for ext, mime in (("mp4", "video/mp4"), ("srt", "text/plain; charset=utf-8"))},
    "/logo.svg": ("web/logo.svg", "image/svg+xml"),
    "/grain.svg": ("web/grain.svg", "image/svg+xml"),
    "/speech/source.mp4": ("real-speech/before.mp4", "video/mp4"),
    "/speech/source.srt": ("real-speech/before.srt", "text/plain; charset=utf-8"),
    "/mark.svg": ("web/mark.svg", "image/svg+xml"),
    "/": ("web/index.html", "text/html; charset=utf-8"),
    "/style.css": ("web/style.css", "text/css"),
    **{f"/{name}.js": (f"web/{name}.js", "text/javascript; charset=utf-8")
       for name in ("editor", "player", "services", "cues", "timeline")},
    "/example/source.mp4": ("example/source.mp4", "video/mp4"),
    "/example/source.srt": ("example/source.srt", "text/plain; charset=utf-8"),
    "/example/result.mp4": ("example/ready/result.mp4", "video/mp4"),
    "/example/result.srt": ("example/ready/result.srt", "text/plain; charset=utf-8"),
}


def byte_range(header, size):
    if not header:
        return 0, size
    match = re.fullmatch(r"bytes=(\d*)-(\d*)", header)
    if not match or not any(match.groups()):
        raise ValueError
    left, right = match.groups()
    start = int(left) if left else max(0, size - int(right))
    end = min(size, int(right) + 1) if left and right else size
    if start >= end:
        raise ValueError
    return start, end


class LocalServer(ThreadingHTTPServer):
    daemon_threads = False
    request_queue_size = 16

    def __init__(self, port, directory):
        super().__init__(("127.0.0.1", port), Handler)
        self.directory = directory
        self.jobs = Jobs(directory)
        self.next_cleanup = 0

    def cleanup(self):
        self.jobs.cleanup()
        self.next_cleanup = time.monotonic() + 30

    def service_actions(self):
        if time.monotonic() > self.next_cleanup:
            self.cleanup()

    def server_close(self):
        if hasattr(self, "jobs"):
            self.jobs.stop()
        super().server_close()


class Handler(BaseHTTPRequestHandler):
    timeout = 45

    def log_message(self, *args):
        pass  # Avoid logging job URLs.

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; object-src 'none'")
        super().end_headers()

    def reply(self, status, data):
        raw = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(raw)

    def allowed(self):
        host = self.headers.get("Host")
        port = self.server.server_port
        return host in (f"127.0.0.1:{port}", f"localhost:{port}") and (
            self.headers.get("Origin", f"http://{host}") == f"http://{host}")

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        if not self.allowed():
            return self.reply(403, {})
        route = self.path.partition("?")[0]
        if match := re.fullmatch(JOB_URL, route):
            try:
                return self.reply(200, self.server.jobs.status(match[1]))
            except JobError as exc:
                return self.reply(exc.status, {"error": str(exc)})
        match = re.fullmatch(r"/jobs/([a-f0-9]{32})/(result\.(mp4|srt))", route)
        if match:
            key, file, ext = match.groups()
            path = self.server.directory / key / "ready" / file
            mime = "video/mp4" if ext == "mp4" else "text/plain; charset=utf-8"
        elif route in STATIC:
            file, mime = STATIC[route]
            path = ROOT / file
        else:
            return self.reply(404, {})
        try:
            stream = path.open("rb")
        except FileNotFoundError:
            return self.reply(404, {"error": "Файл больше недоступен."})
        with stream:
            size = stream.seek(0, 2)
            header = self.headers.get("Range")
            try:
                start, end = byte_range(header, size)
            except ValueError:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.end_headers()
                return
            self.send_response(206 if header else 200)
            if header:
                self.send_header("Content-Range", f"bytes {start}-{end - 1}/{size}")
            self.send_header("Content-Type", mime)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(end - start))
            if urlsplit(self.path).query == "download":
                self.send_header("Content-Disposition", f'attachment; filename="{path.name}"')
            self.end_headers()
            if self.command == "HEAD":
                return
            stream.seek(start)
            remaining = end - start
            try:
                while remaining:
                    block = stream.read(min(remaining, 256 * 1024))
                    if not block:
                        break
                    self.wfile.write(block)
                    remaining -= len(block)
            except (BrokenPipeError, ConnectionResetError):
                pass  # Browsers cancel ranges when seeking.

    def read_options(self, length):
        if not 0 < length <= 512 * 1024:
            raise EditError("Слишком большой или пустой запрос с настройками.")
        params = json.loads(self.rfile.read(length).decode("utf-8"))
        if not isinstance(params, dict):
            raise EditError("Проверьте настройки.")
        return params

    def do_DELETE(self):
        self.mutate()

    def do_POST(self):
        self.mutate()

    def mutate(self):
        if not self.allowed() or self.headers.get("X-Editor") != "local":
            return self.reply(403, {"error": "Откройте редактор на локальном адресе."})
        jobs = self.server.jobs
        try:
            length = int(self.headers.get("Content-Length", "0"))
            job = re.fullmatch(JOB_URL, self.path)
            if self.command == "DELETE":
                if job:
                    return self.reply(200, jobs.status(job[1], cancel=True))
            elif self.path == "/jobs":
                return self.reply(201, {"url": jobs.reserve(self.read_options(length))})
            elif match := re.fullmatch(JOB_URL + "/plan", self.path):
                settings = parse_settings(self.read_options(length))
                return self.reply(200, describe(jobs.measured(match[1]), settings))
            elif job:
                return self.reply(200, jobs.process(job[1], self.rfile, length))
            return self.reply(404, {})
        except JobError as exc:
            self.reply(exc.status, {"error": str(exc)})
        except EditError as exc:
            self.reply(400, {"error": str(exc)})
        except (ValueError, RecursionError):
            self.reply(400, {"error": "Проверьте формат данных и кодировку UTF-8."})
        except (ConnectionResetError, BrokenPipeError):
            pass
        except OSError:
            self.reply(500, {"error": "Ошибка чтения или записи. Проверьте место на диске."})


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--check", action="store_true", help="Проверить FFmpeg без запуска сервера")
    args = parser.parse_args()
    try:
        version = check_ffmpeg()
        if args.check:
            print(f"FFmpeg · {version}")
            print("Фильтры ass, silencedetect и кодеки libx264, aac доступны.")
            demo = inspect_media(ROOT / "example/source.mp4")
            if demo.plan().cuts != [(78, 138)]:
                raise EditError("Проверьте версию FFmpeg. Тестовая пауза не распознана.")
            print("Проверка пройдена. Пример распознан, 240 кадров → 180.")
            raise SystemExit(0)
        if not 0 <= args.port <= 65535:
            parser.error("Порт должен быть от 0 до 65535.")
        with tempfile.TemporaryDirectory(prefix="takt-") as folder:
            with LocalServer(args.port, Path(folder)) as server:
                print(f"Такт · http://127.0.0.1:{server.server_port} · Ctrl+C для выхода", flush=True)
                server.serve_forever()
    except KeyboardInterrupt:
        pass
    except (OSError, EditError) as exc:
        raise SystemExit(str(exc))
