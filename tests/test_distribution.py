"""The portfolio archive should be portable and free of developer-only files."""
import re
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

from tools.package import build, PROJECT, SPEECH
from tools.site import build_site


class DistributionTests(unittest.TestCase):
    def test_site_is_standalone_with_public_links_and_no_editor_server(self):
        with tempfile.TemporaryDirectory() as tmp:
            site = Path(tmp) / "dist"
            build_site(site)
            seen = {p.relative_to(site).as_posix() for p in site.rglob("*") if p.is_file()}
            self.assertTrue({"index.html", "docs/share.jpg", "docs/takt-demo.mp4",
                             "editor/index.html", "services.js", "online/worker.js",
                             "online/engine.js", "online/plan.js", "online/trial.js",
                             "online/OFL.txt", "online/LiberationSans-Bold.ttf",
                             "online/LiberationSerif-Regular.ttf", "online/examples.json",
                             "real-speech/keep-second.srt", "real-speech/compare.html"} <= seen)
            adapter = (site / "services.js").read_text(encoding="utf-8")
            self.assertNotIn("/jobs", adapter)
            self.assertIn("integrity:hashes", adapter)
            self.assertIn("new Worker(", adapter)
            self.assertNotIn("web/services.js", seen)
            self.assertFalse(any(name.endswith((".py", ".zip", ".md")) or name.startswith(".")
                                 for name in seen))
            for page in (site / "index.html", site / "real-speech/compare.html"):
                html = page.read_text(encoding="utf-8")
                self.assertNotIn("127.0.0.1", html)
                for asset in re.findall(r'(?:src|href|poster)="([^"#]+)', html):
                    if not asset.startswith("https://"):
                        self.assertTrue((page.parent / asset).is_file(), asset)
            home = (site / "index.html").read_text(encoding="utf-8")
            self.assertIn('id="openEditor"', home)
            self.assertIn("https://github.com/BArL43/takt/archive/refs/heads/main.zip", home)
            self.assertIn('property="og:image"', home)
            private = site / "my-notes.txt"
            private.write_text("test")
            with self.assertRaises(ValueError):
                build_site(site)
            self.assertEqual(private.read_text(), "test")

    def test_zip_includes_local_links_but_not_machine_paths(self):
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / "demo.zip"
            build(target, PROJECT, "takt")
            with ZipFile(target) as archive:
                self.assertIsNone(archive.testzip())
                names = set(archive.namelist())
                self.assertTrue({"takt/app.py", "takt/web/index.html", "takt/showcase.html",
                                 "takt/web/browser.js", "takt/web/online/engine.js", "takt/tests/hosted.cjs",
                                 "takt/docs/takt-demo.mp4", "takt/tests/test_logic.py"} <= names)
                for name in names:
                    parts = Path(name).parts
                    self.assertEqual(parts[0], "takt")
                    self.assertFalse(set(parts) & {".checks", ".local-ffmpeg", "__pycache__", ".."})
                    self.assertFalse(name.endswith((".pyc", ".zip")))
                    if name.endswith((".md", ".py", ".js", ".cjs", ".css", ".html")):
                        text = archive.read(name).decode()
                        self.assertNotIn("/" + "Users/", text)
                html = archive.read("takt/showcase.html").decode()
                for file in re.findall(r'(?:src|href)="([^"#]+)"', html):
                    if not file.startswith("http"):
                        self.assertIn("takt/" + file, names)

    def test_speech_bundle_has_every_local_asset(self):
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / "speech.zip"
            build(target, SPEECH, "")
            with ZipFile(target) as archive:
                names = set(archive.namelist())
                self.assertIn("real-speech/compare.html", names)
                for line in re.findall(r'(?:src|href)="([^"#]+)"',
                                       archive.read("real-speech/compare.html").decode()):
                    if not line.startswith("http"):
                        self.assertIn("real-speech/" + line, names)
