import json
import os
import re
import struct
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.types import Scope


class NoCacheStaticFiles(StaticFiles):
    # Forces the browser to revalidate index.html/app.js/styles.css on every load instead
    # of silently serving a stale cached copy after we edit them on disk.
    async def get_response(self, path: str, scope: Scope):
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "no-cache"
        return response

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
IMAGES_DIR = DATA_DIR / "images"
WEB_DIR = BASE_DIR / "web"
CONFIG_PATH = DATA_DIR / "config.json"
INDEX_PATH = DATA_DIR / "index.json"

KEY_RE = re.compile(r"^[a-z0-9_]+$")
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"

DEFAULT_CONFIG = {
    "tournament_types": [
        {"id": "classic", "label": "Classic"},
        {"id": "pko", "label": "PKO"},
    ],
    "field_sizes": [1000, 500, 200, 100],
    "phases": [
        {"id": "100left", "label": "100% left"},
        {"id": "75left", "label": "75% left"},
        {"id": "50left", "label": "50% left"},
        {"id": "25left", "label": "25% left"},
        {"id": "15left", "label": "15% left"},
        {"id": "10left", "label": "осталось 10%"},
        {"id": "5left", "label": "осталось 5%"},
        {"id": "3tables", "label": "3 стола"},
        {"id": "2tables", "label": "2 стола"},
        {"id": "final_table", "label": "Финальный стол"},
    ],
    "table_sizes": [2, 3, 4, 5, 6, 7, 8],
    "positions_by_table_size": {
        "2": ["SB", "BB"],
        "3": ["BTN", "SB", "BB"],
        "4": ["CO", "BTN", "SB", "BB"],
        "5": ["HJ", "CO", "BTN", "SB", "BB"],
        "6": ["LJ", "HJ", "CO", "BTN", "SB", "BB"],
        "7": ["UTG1", "LJ", "HJ", "CO", "BTN", "SB", "BB"],
        "8": ["UTG", "UTG1", "LJ", "HJ", "CO", "BTN", "SB", "BB"],
    },
    "lines": [{"id": "open", "label": "Открывающее действие"}],
    "stack_sets": [],
}


def atomic_write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(dir=str(path.parent), prefix=".tmp_", suffix=".json")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        os.replace(tmp_path, path)
    except Exception:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
        raise


def read_json(path: Path, default):
    if not path.exists():
        return default
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def png_dimensions(data: bytes):
    if len(data) < 24 or data[:8] != PNG_SIGNATURE:
        return None
    if data[12:16] != b"IHDR":
        return None
    width, height = struct.unpack(">II", data[16:24])
    return width, height


def rebuild_index() -> dict:
    old_index = read_json(INDEX_PATH, {})
    new_index = {}
    if IMAGES_DIR.exists():
        for png_path in sorted(IMAGES_DIR.glob("*.png")):
            key = png_path.stem
            if not KEY_RE.match(key):
                continue
            data = png_path.read_bytes()
            dims = png_dimensions(data)
            if dims is None:
                continue
            width, height = dims
            old_entry = old_index.get(key, {})
            mtime = datetime.fromtimestamp(png_path.stat().st_mtime, tz=timezone.utc)
            new_index[key] = {
                "file": f"{key}.png",
                "width": width,
                "height": height,
                "note": old_entry.get("note", ""),
                "updated_at": mtime.isoformat(),
            }
    if new_index != old_index:
        atomic_write_json(INDEX_PATH, new_index)
    return new_index


DATA_DIR.mkdir(parents=True, exist_ok=True)
IMAGES_DIR.mkdir(parents=True, exist_ok=True)
WEB_DIR.mkdir(parents=True, exist_ok=True)

app = FastAPI()


@app.on_event("startup")
def on_startup():
    if not CONFIG_PATH.exists():
        atomic_write_json(CONFIG_PATH, DEFAULT_CONFIG)
    rebuild_index()


@app.get("/api/config")
def get_config():
    return read_json(CONFIG_PATH, DEFAULT_CONFIG)


@app.put("/api/config")
async def put_config(request: Request):
    try:
        payload = await request.json()
    except json.JSONDecodeError:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="Config must be a JSON object")
    atomic_write_json(CONFIG_PATH, payload)
    return payload


@app.get("/api/charts")
def get_charts():
    return read_json(INDEX_PATH, {})


def validate_key(key: str) -> str:
    if not KEY_RE.match(key):
        raise HTTPException(status_code=400, detail="Invalid chart key")
    return key


@app.put("/api/charts/{key}")
async def put_chart(key: str, request: Request):
    validate_key(key)
    body = await request.body()
    if not body or body[:8] != PNG_SIGNATURE:
        raise HTTPException(status_code=400, detail="Body must be a PNG image")
    dims = png_dimensions(body)
    if dims is None:
        raise HTTPException(status_code=400, detail="Malformed PNG image")
    width, height = dims

    image_path = IMAGES_DIR / f"{key}.png"
    fd, tmp_path = tempfile.mkstemp(dir=str(IMAGES_DIR), prefix=".tmp_", suffix=".png")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(body)
        os.replace(tmp_path, image_path)
    except Exception:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
        raise

    index = read_json(INDEX_PATH, {})
    old_entry = index.get(key, {})
    index[key] = {
        "file": f"{key}.png",
        "width": width,
        "height": height,
        "note": old_entry.get("note", ""),
        "updated_at": datetime.now(tz=timezone.utc).isoformat(),
    }
    atomic_write_json(INDEX_PATH, index)
    return index[key]


@app.delete("/api/charts/{key}")
def delete_chart(key: str):
    validate_key(key)
    index = read_json(INDEX_PATH, {})
    if key not in index:
        raise HTTPException(status_code=404, detail="Chart not found")
    image_path = IMAGES_DIR / f"{key}.png"
    if image_path.exists():
        image_path.unlink()
    del index[key]
    atomic_write_json(INDEX_PATH, index)
    return JSONResponse(content={"deleted": key})


app.mount("/images", StaticFiles(directory=str(IMAGES_DIR)), name="images")
app.mount("/", NoCacheStaticFiles(directory=str(WEB_DIR), html=True), name="web")
