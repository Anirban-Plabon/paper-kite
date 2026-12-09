"""Build step (developer machine): Inter WOFF2 -> TTF, so Qt widgets and the editor share one
bundled font. Uses fonttools + Brotli from the fixed library list.
Usage: python convert_fonts.py SRC_WEB_DIR OUT_DIR"""
import sys
from pathlib import Path

from fontTools.ttLib import TTFont

WEIGHTS = ["Regular", "Italic", "Medium", "SemiBold", "Bold", "BoldItalic"]
src, out = Path(sys.argv[1]), Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
for w in WEIGHTS:
    f = TTFont(str(src / f"Inter-{w}.woff2"))
    f.flavor = None
    f.save(str(out / f"Inter-{w}.ttf"))
print("fonts:", ", ".join(WEIGHTS))
