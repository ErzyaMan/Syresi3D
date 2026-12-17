"""Georeferenced satellite crop of a local-metre box with an optional grid and
optional vector overlays (existing OSM buildings, roads, water, streams).

Local coordinates match src/geo/project.ts: x is east, z is south (metres from
the village centre). Only for local tracing; crops live in data/imagery/ which
is git-ignored and never published.

Usage:
  python scripts/imagery/crop.py --z 19 --xmin 300 --xmax 600 --zmin 150 --zmax 450 \
      --out data/imagery/work/pilot.png [--grid 50] [--scale 2] [--overlay]
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
import google as google_tiles  # noqa: E402
import yandex as yandex_tiles  # noqa: E402
from yandex import lat_to_tile_y, lon_to_tile_x  # noqa: E402

SOURCE = "yandex"


def tile_px(x: float, z: float, zoom: int) -> tuple[float, float]:
    lat, lon = local_to_latlon(x, z)
    if SOURCE == "google":
        return google_tiles.lon_to_tile_x(lon, zoom) * 256.0, google_tiles.lat_to_tile_y(lat, zoom) * 256.0
    return lon_to_tile_x(lon, zoom) * 256.0, lat_to_tile_y(lat, zoom) * 256.0

CENTER_LAT = 55.0730777
CENTER_LON = 46.4077069
METERS_PER_DEG_LAT = 111320.0
METERS_PER_DEG_LON = 111320.0 * math.cos(math.radians(CENTER_LAT))


def local_to_latlon(x: float, z: float) -> tuple[float, float]:
    return CENTER_LAT - z / METERS_PER_DEG_LAT, CENTER_LON + x / METERS_PER_DEG_LON


def local_to_tile_px(x: float, z: float, zoom: int) -> tuple[float, float]:
    lat, lon = local_to_latlon(x, z)
    return lon_to_tile_x(lon, zoom) * 256.0, lat_to_tile_y(lat, zoom) * 256.0


def stitch_region(zoom: int, tx0: int, tx1: int, ty0: int, ty1: int, tile_dir: Path) -> np.ndarray:
    w = (tx1 - tx0) * 256
    h = (ty1 - ty0) * 256
    canvas = np.zeros((h, w, 3), dtype=np.uint8)
    missing = 0
    for ty in range(ty0, ty1):
        for tx in range(tx0, tx1):
            path = tile_dir / f"z{zoom}" / str(tx) / f"{ty}.jpg"
            if not path.exists():
                path.parent.mkdir(parents=True, exist_ok=True)
                fetcher = google_tiles.fetch_tile if SOURCE == "google" else yandex_tiles.fetch_tile
                fetcher(tx, ty, zoom, path)
            if not path.exists():
                missing += 1
                continue
            try:
                img = np.asarray(Image.open(path).convert("RGB"), dtype=np.uint8)
            except Exception:
                missing += 1
                continue
            canvas[(ty - ty0) * 256:(ty - ty0 + 1) * 256, (tx - tx0) * 256:(tx - tx0 + 1) * 256] = img
    if missing:
        print(f"warning: {missing} missing tiles in region")
    return canvas


def make_crop(zoom: int, xmin: float, xmax: float, zmin: float, zmax: float,
              tile_dir: Path, scale: float = 1.0) -> tuple[Image.Image, dict]:
    # Affine fit from three local points to tile pixel space.
    p0 = tile_px(xmin, zmin, zoom)
    px = tile_px(xmax, zmin, zoom)
    pz = tile_px(xmin, zmax, zoom)
    ax = (px[0] - p0[0]) / (xmax - xmin)
    ay = (px[1] - p0[1]) / (xmax - xmin)
    bx = (pz[0] - p0[0]) / (zmax - zmin)
    by = (pz[1] - p0[1]) / (zmax - zmin)
    # Bounding box in tile pixel space.
    corners = [p0, px, pz, (p0[0] + px[0] - p0[0] + pz[0] - p0[0], p0[1] + px[1] - p0[1] + pz[1] - p0[1])]
    sx_min = min(c[0] for c in corners)
    sx_max = max(c[0] for c in corners)
    sy_min = min(c[1] for c in corners)
    sy_max = max(c[1] for c in corners)
    tx0 = int(math.floor(sx_min / 256))
    tx1 = int(math.floor(sx_max / 256)) + 1
    ty0 = int(math.floor(sy_min / 256))
    ty1 = int(math.floor(sy_max / 256)) + 1
    region = stitch_region(zoom, tx0, tx1, ty0, ty1, tile_dir)
    region_img = Image.fromarray(region)

    width = int(round((xmax - xmin) * scale))
    height = int(round((zmax - zmin) * scale))
    # Output pixel (i, j) centre -> local coords -> tile px -> region px.
    out = np.zeros((height, width, 3), dtype=np.uint8)
    xs = xmin + (np.arange(width) + 0.5) / scale
    zs = zmin + (np.arange(height) + 0.5) / scale
    src_x = (p0[0] + ax * (xs - xmin)) - tx0 * 256
    src_y = (p0[1] + by * (zs - zmin)) - ty0 * 256
    # Neutral background where tiles are missing (black canvas).
    xi = np.clip(np.round(src_x).astype(np.int32), 0, region_img.width - 1)
    yi = np.clip(np.round(src_y).astype(np.int32), 0, region_img.height - 1)
    arr = np.asarray(region_img)
    out = arr[yi[:, None], xi[None, :]]
    meta = {
        "zoom": zoom,
        "xmin": xmin,
        "xmax": xmax,
        "zmin": zmin,
        "zmax": zmax,
        "scale": scale,
        "tileAx": ax, "tileAy": ay, "tileBx": bx, "tileBy": by,
        "tileP0": p0,
    }
    return Image.fromarray(out), meta


def draw_grid(img: Image.Image, xmin: float, xmax: float, zmin: float, zmax: float,
              scale: float, step: float) -> None:
    draw = ImageDraw.Draw(img, "RGBA")
    x = math.ceil(xmin / step) * step
    while x <= xmax:
        px = (x - xmin) * scale
        major = int(round(x)) % (step * 2) == 0
        draw.line([(px, 0), (px, img.height)], fill=(255, 255, 255, 110 if major else 60), width=1)
        draw.text((px + 3, 3), f"{int(round(x))}", fill=(255, 255, 0, 235))
        draw.text((px + 3, img.height - 14), f"{int(round(x))}", fill=(255, 255, 0, 235))
        x += step
    z = math.ceil(zmin / step) * step
    while z <= zmax:
        py = (z - zmin) * scale
        major = int(round(z)) % (step * 2) == 0
        draw.line([(0, py), (img.width, py)], fill=(255, 255, 255, 110 if major else 60), width=1)
        draw.text((3, py + 2), f"{int(round(z))}", fill=(255, 255, 0, 235))
        draw.text((img.width - 34, py + 2), f"{int(round(z))}", fill=(255, 255, 0, 235))
        z += step


def draw_overlay(img: Image.Image, xmin: float, zmin: float, scale: float, village_path: Path,
                 tracks_path: Path | None) -> None:
    draw = ImageDraw.Draw(img, "RGBA")
    v = json.loads(village_path.read_text(encoding="utf-8"))

    def to_px(x: float, z: float) -> tuple[float, float]:
        return ((x - xmin) * scale, (z - zmin) * scale)

    def proj(lat: float, lon: float) -> tuple[float, float]:
        return (lon - CENTER_LON) * METERS_PER_DEG_LON, (CENTER_LAT - lat) * METERS_PER_DEG_LAT

    for area in v.get("waterAreas", []):
        for ring in area.get("rings", []):
            pts = [to_px(*proj(lat, lon)) for lat, lon in ring]
            if len(pts) >= 3:
                draw.polygon(pts, fill=(60, 140, 255, 70), outline=(60, 200, 255, 180))
    for s in v.get("streams", []):
        pts = [to_px(*proj(lat, lon)) for lat, lon in s.get("line", [])]
        if len(pts) >= 2:
            draw.line(pts, fill=(0, 190, 255, 230), width=2)
    colors = {"asphalt": (255, 80, 80, 220), "gravel": (255, 170, 60, 220), "dirt": (200, 130, 70, 220)}
    for r in v.get("roads", []):
        pts = [to_px(*proj(lat, lon)) for lat, lon in r.get("line", [])]
        if len(pts) >= 2:
            draw.line(pts, fill=colors.get(r.get("surface"), (255, 90, 220, 220)), width=2)
    for b in v.get("buildings", []):
        pts = [to_px(*proj(lat, lon)) for lat, lon in b.get("ring", [])]
        if len(pts) >= 3:
            col = (90, 255, 120, 220) if b.get("kind") != "church" else (255, 255, 60, 240)
            draw.polygon(pts, outline=col)
            cx = sum(p[0] for p in pts) / len(pts)
            cy = sum(p[1] for p in pts) / len(pts)
            label = str(b.get("id", ""))[-4:]
            draw.text((cx - 10, cy - 5), label, fill=col)
    if tracks_path and tracks_path.exists():
        tr = json.loads(tracks_path.read_text(encoding="utf-8"))
        for t in tr.get("tracks", []):
            pts = [to_px(x, z) for x, z in t.get("line", [])]
            if len(pts) >= 2:
                draw.line(pts, fill=(255, 255, 0, 200), width=2)

    # Satellite-traced layers (local metres): gardens, yards, sand, greenhouses, extra buildings.
    data_dir = village_path.parent

    def load(name: str) -> dict:
        path = data_dir / name
        return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}

    def draw_poly(ring: list[list[float]], fill: tuple[int, int, int, int], outline: tuple[int, int, int, int]) -> None:
        pts = [to_px(x, z) for x, z in ring]
        if len(pts) >= 3:
            draw.polygon(pts, fill=fill, outline=outline)

    patch_styles = {
        "gardens.json": ({"allotment": (90, 170, 80, 45), "tilled": (150, 95, 55, 90), "rough": (150, 135, 90, 70)}, (255, 220, 120, 180)),
        "yards.json": ({"earth": (190, 160, 115, 80), "concrete": (200, 200, 200, 80), "lawn": (120, 190, 110, 50)}, (230, 210, 170, 180)),
        "sand.json": ({"beach": (240, 210, 110, 90), "spit": (240, 210, 110, 90), "bank": (240, 210, 110, 90)}, (255, 240, 120, 220)),
    }
    for name, (fills, outline) in patch_styles.items():
        for area in load(name).get("areas", []):
            draw_poly(area.get("ring", []), fills.get(area.get("kind"), (200, 200, 200, 50)), outline)
    for gh in load("greenhouses.json").get("greenhouses", []):
        draw_poly(gh.get("ring", []), (0, 220, 255, 50), (0, 255, 255, 230))
    for b in load("extra-buildings.json").get("buildings", []):
        ring = b.get("ring", [])
        draw_poly(ring, (255, 60, 255, 35), (255, 80, 255, 235))
        pts = [to_px(x, z) for x, z in ring]
        if pts:
            cx = sum(p[0] for p in pts) / len(pts)
            cy = sum(p[1] for p in pts) / len(pts)
            draw.text((cx - 8, cy - 5), str(b.get("id", ""))[2:9], fill=(255, 140, 255, 240))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--z", type=int, default=19)
    ap.add_argument("--dir", default="data/imagery")
    ap.add_argument("--source", choices=["yandex", "google"], default="yandex")
    ap.add_argument("--xmin", type=float, required=True)
    ap.add_argument("--xmax", type=float, required=True)
    ap.add_argument("--zmin", type=float, required=True)
    ap.add_argument("--zmax", type=float, required=True)
    ap.add_argument("--scale", type=float, default=1.0)
    ap.add_argument("--grid", type=float, default=0)
    ap.add_argument("--overlay", action="store_true")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    global SOURCE
    SOURCE = args.source
    tile_dir = Path(args.dir) / "google" if args.source == "google" else Path(args.dir)
    img, meta = make_crop(args.z, args.xmin, args.xmax, args.zmin, args.zmax, tile_dir, args.scale)
    if args.overlay:
        root = Path(__file__).resolve().parents[2]
        draw_overlay(img, args.xmin, args.zmin, args.scale, root / "src/data/village.json", root / "src/data/tracks.json")
    if args.grid > 0:
        draw_grid(img, args.xmin, args.xmax, args.zmin, args.zmax, args.scale, args.grid)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    img.save(out)
    out.with_suffix(".json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    print(f"crop {img.width}x{img.height} -> {out}")


if __name__ == "__main__":
    main()
