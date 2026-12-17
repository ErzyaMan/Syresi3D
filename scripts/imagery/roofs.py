"""Measure real roof colours from downloaded Yandex satellite tiles.

For every OSM building the footprint is projected to z19 tile pixels (z18
fallback where z19 tiles are missing), eroded to stay off the eaves and
foliage, and the median colour of roof pixels (minus strongly green vegetation
outliers) is stored as a hex colour.

Usage:
  python scripts/imagery/roofs.py --out src/data/roofs.json \
      --preview data/imagery/roofs_preview.jpg
"""

from __future__ import annotations

import argparse
import colorsys
import json
import math
from pathlib import Path

import cv2
import numpy as np

from tiles import TILE, lonlat_px, read_region
from yandex import lat_to_tile_y, lon_to_tile_x

CENTER = (55.0730777, 46.4077069)
METERS_PER_DEG_LAT = 111320.0
METERS_PER_DEG_LON = 111320.0 * math.cos(math.radians(CENTER[0]))


def ground_resolution(lat: float, zoom: int) -> float:
    phi = math.radians(lat)
    earth_a = 6378137.0
    e = 0.0818191908426215
    s = math.sin(phi)
    return 2 * math.pi * earth_a * math.cos(phi) / (math.sqrt(1 - e * e * s * s) * (1 << zoom) * TILE)


def normalize_roof_color(rgb: np.ndarray) -> str:
    r, g, b = (float(c) / 255.0 for c in rgb)
    h, s, v = colorsys.rgb_to_hsv(r, g, b)
    # Satellite imagery is hazy and desaturated; lift saturation a little and
    # keep brightness in a range that reads well under scene lighting.
    s = min(0.85, s * 1.15 + 0.02)
    v = min(0.78, max(0.24, v * 1.02))
    r, g, b = colorsys.hsv_to_rgb(h, s, v)
    return "#{:02x}{:02x}{:02x}".format(round(r * 255), round(g * 255), round(b * 255))


def tile_available(z: int, lat: float, lon: float, tile_dir: Path) -> bool:
    tx = int(math.floor(lon_to_tile_x(lon, z)))
    ty = int(math.floor(lat_to_tile_y(lat, z)))
    return (tile_dir / f"z{z}" / str(tx) / f"{ty}.jpg").exists()


def measure_building(ring: list[list[float]], z: int, tile_dir: Path) -> tuple[str, tuple[int, int, int]] | None:
    lats = [p[0] for p in ring]
    lons = [p[1] for p in ring]
    clat, clon = sum(lats) / len(lats), sum(lons) / len(lons)
    pad_lat = 0.00003
    pad_lon = 0.00005
    rgb, ox, oy = read_region(z, min(lats) - pad_lat, min(lons) - pad_lon, max(lats) + pad_lat, max(lons) + pad_lon, tile_dir)
    mpp = ground_resolution(clat, z)
    pts = np.array(
        [[int(round(x)), int(round(y))] for x, y in (lonlat_px(z, lat, lon, ox, oy) for lat, lon in ring)],
        dtype=np.int32,
    )
    if len(pts) < 3:
        return None
    x0 = max(int(pts[:, 0].min()) - 2, 0)
    y0 = max(int(pts[:, 1].min()) - 2, 0)
    x1 = min(int(pts[:, 0].max()) + 3, rgb.shape[1])
    y1 = min(int(pts[:, 1].max()) + 3, rgb.shape[0])
    if x1 - x0 < 3 or y1 - y0 < 3:
        return None
    roi = rgb[y0:y1, x0:x1]
    local = pts - np.array([x0, y0], dtype=np.int32)
    mask = np.zeros((roi.shape[0], roi.shape[1]), dtype=np.uint8)
    cv2.fillPoly(mask, [local], 255)
    # Erode to avoid walls, eaves, shadows and overhanging branches.
    erode_px = max(1, int(round(0.9 / mpp)))
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (erode_px * 2 + 1, erode_px * 2 + 1))
    inner = cv2.erode(mask, kernel)
    if inner.sum() < 255 * max(8, int(round(2.0 / (mpp * mpp)))):
        inner = mask
    pixels = roi[inner > 0].astype(np.float32) / 255.0
    if len(pixels) < 6:
        return None
    r, g, b = pixels[:, 0], pixels[:, 1], pixels[:, 2]
    exg = 2 * g - r - b
    v = np.maximum(np.maximum(r, g), b)
    keep = (exg < 0.075) & (v > 0.10)
    if keep.sum() >= max(6, int(len(pixels) * 0.35)):
        pixels = pixels[keep]
    else:
        if float((exg >= 0.075).mean()) > 0.7:
            return None
        pixels = pixels[v > 0.10]
        if len(pixels) < 6:
            return None
    # Median per channel is robust to small bright/dark patches inside the roof.
    rgb_med = np.median(pixels, axis=0) * 255.0
    return normalize_roof_color(rgb_med), (int(round(rgb_med[0])), int(round(rgb_med[1])), int(round(rgb_med[2])))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default="data/imagery")
    ap.add_argument("--village", default="src/data/village.json")
    ap.add_argument("--out", default="src/data/roofs.json")
    ap.add_argument("--preview", default=None)
    args = ap.parse_args()

    tile_dir = Path(args.dir)
    village = json.loads(Path(args.village).read_text(encoding="utf-8"))
    colors: dict[str, str] = {}
    missing = 0
    used_zoom = {18: 0, 19: 0}
    houses = [b for b in village["buildings"] if b["kind"] != "church"]
    for b in houses:
        ring = b["ring"]
        lats = [p[0] for p in ring]
        lons = [p[1] for p in ring]
        clat, clon = sum(lats) / len(lats), sum(lons) / len(lons)
        result = None
        for z in (19, 18):
            if not tile_available(z, clat, clon, tile_dir):
                continue
            result = measure_building(ring, z, tile_dir)
            if result is not None:
                used_zoom[z] += 1
                break
        if result is None:
            missing += 1
            continue
        colors[str(b["id"])] = result[0]

    payload = {
        "source": "median roof colour per OSM building measured on Yandex satellite imagery (z19, z18 fallback)",
        "methods": "footprint eroded 0.9 m, vegetation outliers removed, HSV saturation x1.15 + 0.02 and brightness clamped 0.24..0.78",
        "count": len(colors),
        "colors": colors,
    }
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    print(f"measured roof colours: {len(colors)} / {len(houses)} houses, missing {missing}, zoom usage {used_zoom}")

    hues = []
    for hex_color in colors.values():
        c = [int(hex_color[i:i + 2], 16) / 255.0 for i in (1, 3, 5)]
        h, s, v = colorsys.rgb_to_hsv(*c)
        hues.append((round(h * 360), round(s, 2), round(v, 2)))
    if hues:
        neutral = sum(1 for _, s, _ in hues if s < 0.2)
        red = sum(1 for h, s, _ in hues if s >= 0.2 and (h < 45 or h > 330))
        blue = sum(1 for h, s, _ in hues if s >= 0.2 and 180 <= h <= 260)
        green = sum(1 for h, s, _ in hues if s >= 0.2 and 70 <= h < 180)
        other = len(hues) - neutral - red - blue - green
        print(f"hue classes: neutral {neutral}, red/brown {red}, blue {blue}, green {green}, other {other}")

    if args.preview:
        # Village core overview from z19 tiles at quarter resolution, roofs tinted
        # with their measured colours.
        south, west, north, east = 55.064, 46.398, 55.077, 46.418
        z = 19
        img, ox, oy = read_region(z, south, west, north, east, tile_dir)
        scale = 0.25
        small = cv2.resize(img, (int(img.shape[1] * scale), int(img.shape[0] * scale)), interpolation=cv2.INTER_AREA)
        small = cv2.cvtColor(small, cv2.COLOR_RGB2BGR)
        overlay = small.copy()
        for b in houses:
            color = colors.get(str(b["id"]))
            if color is None:
                continue
            pts = np.array(
                [[int(round(x * scale)), int(round(y * scale))] for x, y in (lonlat_px(z, lat, lon, ox, oy) for lat, lon in b["ring"])],
                dtype=np.int32,
            )
            bgr = (int(color[5:7], 16), int(color[3:5], 16), int(color[1:3], 16))
            cv2.fillPoly(overlay, [pts], bgr)
            cv2.polylines(overlay, [pts], True, (255, 255, 255), 1)
        blended = cv2.addWeighted(small, 0.4, overlay, 0.6, 0)
        Path(args.preview).parent.mkdir(parents=True, exist_ok=True)
        cv2.imwrite(args.preview, blended)
        print(f"preview -> {args.preview} ({blended.shape[1]}x{blended.shape[0]})")


if __name__ == "__main__":
    main()
