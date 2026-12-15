"""Bundles captured tree files into gtow_viewer/data/preload.js so the viewer opens with them
already loaded (without it, the viewer's "папка" button loads a folder by hand).

  python build_preload.py "C:/Users/<you>/Downloads/GTOW_capture"
"""
import json
import sys
from pathlib import Path

src = Path(sys.argv[1] if len(sys.argv) > 1 else ".")
trees = []
for f in sorted(src.glob("*.json")):
    if f.name.startswith("_"):
        continue
    try:
        t = json.loads(f.read_text(encoding="utf-8"))
    except Exception as e:
        print("skip", f.name, e)
        continue
    if isinstance(t, dict) and "nodes" in t and "gametype" in t:
        trees.append(t)
out = Path(__file__).resolve().parent.parent / "gtow_viewer" / "data" / "preload.js"
out.write_text("window.GTOW_PRELOAD = " + json.dumps(trees, ensure_ascii=False, separators=(",", ":")) + ";\n", encoding="utf-8")
print(f"{len(trees)} trees -> {out}")
