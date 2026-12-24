"""Build the portfolio and WebAssembly editor. No Python service is deployed."""
from pathlib import Path
from shutil import copyfile
from tempfile import TemporaryDirectory

from .package import ROOT, SPEECH, ONLINE, group


ASSETS = (
    *group("web", "logo.svg mark.svg grain.svg"),
    *group("example", "source.mp4 source.srt"),
    *group("docs", "cover.jpg share.jpg editor.png showcase.css showcase.js takt-demo.mp4"),
    *(item for item in SPEECH if item.suffix in {".html", ".css", ".js", ".mp4", ".srt"}),
)
SITE = {
    Path("index.html"): Path("showcase.html"),
    **{p: p for p in ASSETS},
    Path("editor/index.html"): Path("web/index.html"),
    Path("services.js"): Path("web/browser.js"),
    **{p.relative_to("web"): p for p in ONLINE + group("web", """
       logo.svg mark.svg grain.svg style.css editor.js player.js cues.js timeline.js
    """)},
}


def build_site(destination: Path):
    """Keep unrelated files out of a directory intended for public hosting."""
    if destination.is_symlink():
        raise ValueError("Для сборки нужна отдельная папка.")
    destination.mkdir(parents=True, exist_ok=True)
    for entry in destination.rglob("*"):
        if entry.is_symlink() or (not entry.is_dir() and entry.relative_to(destination) not in SITE):
            raise ValueError(f"Посторонний файл в каталоге сайта — {entry.name}")
    with TemporaryDirectory(dir=destination.parent) as tmp:
        for name, relative in SITE.items():
            source, target = ROOT / relative, destination / name
            if source.resolve() != source or not source.is_file():
                raise ValueError(f"Ожидался обычный файл {relative}")
            target.parent.mkdir(parents=True, exist_ok=True)
            copyfile(source, Path(tmp) / "asset")
            (Path(tmp) / "asset").replace(target)


if __name__ == "__main__":
    build_site(ROOT / "dist")
    print(f"dist/index.html · {len(SITE)} файлов")
