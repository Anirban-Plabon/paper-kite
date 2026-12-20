"""Rebuild offline editor assets. Only bundled assets ship in the Python wheel."""

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

WEB = Path(__file__).resolve().parent
OUT = WEB.parent / "paperkite" / "static"
MODULES = Path(os.environ.get("NODE_PATH", WEB / "node_modules")).resolve()
ESBUILD = MODULES / ".bin" / ("esbuild.cmd" if os.name == "nt" else "esbuild")
# The native executable can also run in an offline install without npm postinstall hooks.
NATIVE = MODULES / "@esbuild/linux-x64/bin/esbuild"
if sys.platform == "linux" and NATIVE.exists():
    ESBUILD = NATIVE


def build(*args):
    subprocess.run(
        [
            str(ESBUILD),
            "--target=chrome83",
            "--charset=utf8",
            "--minify",
            "--legal-comments=inline",
            *map(str, args),
        ],
        cwd=WEB,
        check=True,
    )


def assets():
    fonts = OUT / "fonts"
    fonts.mkdir(exist_ok=True)
    for name in ("InterVariable", "InterVariable-Italic"):
        shutil.copyfile(MODULES / f"inter-ui/variable/{name}.woff2", fonts / f"{name}.woff2")
    for font in (MODULES / "katex/dist/fonts").glob("*.woff2"):
        shutil.copyfile(font, fonts / font.name)
    css = (MODULES / "katex/dist/katex.min.css").read_text("utf-8")
    css = re.sub(r',url\(fonts/[^)]+\.(?:woff|ttf)\) format\("[^"]+"\)', "", css)
    (OUT / "katex.css").write_text(css, "utf-8")
    licenses = []
    packages = json.loads((WEB / "package-lock.json").read_text("utf-8"))["packages"]
    for path, package in sorted(packages.items()):
        if not path or "esbuild" in path or "@types/" in path:
            continue
        location = MODULES / path.removeprefix("node_modules/")
        if not location.is_dir():
            continue
        for filename in sorted(location.iterdir()):
            if (
                re.fullmatch(r"(licen[cs]e|copying)([.\-].+)?", filename.name, re.IGNORECASE)
                and filename.is_file()
            ):
                licenses.append(
                    f"{path.removeprefix('node_modules/')} {package['version']}\n\n"
                    + filename.read_text("utf-8", errors="replace").strip()
                )
                break
    (OUT / "THIRD_PARTY.txt").write_text(
        "\n\n---------------------------------------\n\n".join(licenses), "utf-8"
    )
    build(MODULES / "mermaid/dist/mermaid.min.js", f"--outfile={OUT / 'mermaid.js'}")


def editor():
    icons = {}
    # Let the workspace theme color the same kite as the desktop icon.
    kite = (OUT / "kite.svg").read_text("utf-8")
    icons["paper-kite"] = kite.split(">", 1)[1].split("</svg>")[0]
    for name in (WEB / "icons.txt").read_text("utf-8").split():
        raw = (MODULES / f"lucide-static/icons/{name}.svg").read_text("utf-8")
        icons[name] = " ".join(raw.split(">", 2)[2].split("</svg>")[0].split())
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "icons.json"
        path.write_text(json.dumps(icons), "utf-8")
        build("main.js", "--bundle", f"--alias:kite-icons={path}", f"--outfile={OUT / 'editor.js'}")


if __name__ == "__main__":
    if "--editor" not in sys.argv:
        assets()
    if "--assets" not in sys.argv:
        editor()
