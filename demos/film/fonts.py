"""Unpack the pinned Fontsource faces for Blender and Skia."""
import sys
from pathlib import Path

from fontTools.ttLib import TTFont

base = Path(__file__).parent / "node_modules" / "@fontsource"
out = Path(sys.argv[1]) / "fonts"
out.mkdir(exist_ok=True, parents=True)
for face, weights in [
    ("inter", ["400-normal", "500-normal", "600-normal", "700-normal"]),
    ("instrument-serif", ["400-italic", "400-normal"]),
    ("ibm-plex-mono", ["400-normal", "500-normal"]),
]:
    for weight in weights:
        font = TTFont(base / face / "files" / f"{face}-latin-{weight}.woff")
        font.flavor = None
        font.save(out / f"{face}-{weight}.ttf")
