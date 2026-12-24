"""Build two allow-listed, reproducible ZIPs without exporting local settings."""
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]


def group(directory, names):
    return tuple(Path(directory, name) for name in names.split())


SPEECH = group("real-speech", """
    README.md compare.html compare.css compare.js
    before.mp4 before.srt after.mp4 after.srt keep-second.mp4 keep-second.srt
""")
ONLINE = group("web/online", """
    plan.js engine.js worker.js trial.js examples.json
    LiberationSans-Bold.ttf LiberationSerif-Regular.ttf OFL.txt
""")
PROJECT = (
    *group(".", "app.py local_jobs.py README.md .gitignore showcase.html"),
    *group("editor", "__init__.py __main__.py checks.py media.py render.py timeline.py titles.py"),
    *group("web", "logo.svg mark.svg grain.svg index.html style.css editor.js player.js cues.js services.js browser.js timeline.js"),
    *ONLINE,
    *group("example", "source.mp4 source.srt ready/result.mp4 ready/result.srt"),
    *SPEECH,
    *group("docs", "architecture.md verification.md cover.jpg share.jpg editor.png showcase.css showcase.js takt-demo.mp4"),
    *group("tools", "__init__.py package.py site.py verify_speech.py"),
    *group("tests", """
        test_cli.py test_jobs.py test_logic.py test_media.py test_plan.py test_render.py
        test_speech.py test_distribution.py web.mjs online.mjs browser.cjs edge_cases.cjs showcase.cjs hosted.cjs
    """),
)


def build(destination: Path, files: tuple[Path, ...], prefix: str):
    with TemporaryDirectory(dir=destination.parent) as scratch:
        temp = Path(scratch) / "bundle.zip"
        with ZipFile(temp, "w") as archive:
            for path in sorted(files):
                source = ROOT / path
                if source.resolve() != source or not source.is_file():
                    raise ValueError(f"Ожидался обычный файл {path}")
                item = ZipInfo((Path(prefix) / path).as_posix(), (2026, 12, 24, 0, 0, 0))
                item.create_system = 3
                item.external_attr = 0o100644 << 16
                item.compress_type = ZIP_STORED if path.suffix in {".mp4", ".jpg", ".png"} else ZIP_DEFLATED
                archive.writestr(item, source.read_bytes())
        with ZipFile(temp) as archive:
            if archive.testzip() is not None or len(set(archive.namelist())) != len(files):
                raise ValueError("Архив не прошёл проверку.")
        temp.replace(destination)


if __name__ == "__main__":
    for target, files, prefix in (("takt.zip", PROJECT, "takt"),
                                  ("real-speech/comparison.zip", SPEECH, "")):
        build(ROOT / target, files, prefix)
        print(f"{target} · {len(files)} файлов · {(ROOT/target).stat().st_size/1048576:.2f} МиБ")
