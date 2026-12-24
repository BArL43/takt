"""Read FFmpeg capabilities locally. No installation, probing the network or ffprobe."""
import subprocess

from .media import find_ffmpeg
from .timeline import EditError

FILTERS = set("""
    fps crop scale setsar split gblur overlay select setpts ass format
    silencedetect astats ametadata aresample apad atrim asetnsamples aselect asetpts
""".split())
ENCODERS = {"libx264", "aac"}


def check_ffmpeg() -> str:
    binary = find_ffmpeg()

    def query(flag):
        try:
            return subprocess.run([binary, "-hide_banner", flag], stdin=subprocess.DEVNULL,
                                  capture_output=True, text=True, errors="replace",
                                  timeout=10, check=True).stdout
        except (subprocess.SubprocessError, OSError) as exc:
            raise EditError("FFmpeg не отвечает. Проверьте путь в FFMPEG.") from exc

    version = query("-version").splitlines()
    for flag, required in (("-filters", FILTERS), ("-encoders", ENCODERS)):
        available = {row[1] for line in query(flag).splitlines() if len(row := line.split()) > 1}
        missing = sorted(required - available)
        if missing:
            raise EditError("Выберите сборку FFmpeg с поддержкой " + ", ".join(missing) + ".")
    return version[0] if version else "FFmpeg"
