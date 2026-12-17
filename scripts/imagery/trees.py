"""Extract point trees from a stitched Yandex satellite image.

Canopy mask = green, dark and textured pixels (tree crowns, shrubs, forest),
minus OSM buildings, water and roads with small safety margins. Points are
packed into the mask via distance-transform peaks so every tree gets a crown
radius from the canopy blob and trees never stack on top of each other.

Usage:
  python scripts/imagery/trees.py --image data/imagery/ya18_region.jpg \
      --out src/data/trees.json --preview data/imagery/trees_preview.png
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from yandex import E, lat_to_tile_y, lon_to_tile_x, tile_x_to_lon, tile_y_to_lat

Image.MAX_IMAGE_PIXELS = None

CENTER = (55.0730777, 46.4077069)
METERS_PER_DEG_LAT = 111320.0
METERS_PER_DEG_LON = 111320.0 * math.cos(math.radians(CENTER[0]))
EARTH_A = 6378137.0

ROAD_WIDTHS = {
    "tertiary": 7,
    "unclassified": 5.5,
    "residential": 5,
    "service": 3.5,
    "track": 2.5,
}


def project(lat: float, lon: float) -> tuple[float, float]:
    return ((lon - CENTER[1]) * METERS_PER_DEG_LON, (CENTER[0] - lat) * METERS_PER_DEG_LAT)


def ground_resolution(lat: float, zoom: int) -> float:
    """Metres per image pixel on the ellipsoidal Mercator at a given latitude."""
    phi = math.radians(lat)
    s = math.sin(phi)
    return 2 * math.pi * EARTH_A * math.cos(phi) / (math.sqrt(1 - E * E * s * s) * (1 << zoom) * 256)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--image", default="data/imagery/ya18_region.jpg")
    ap.add_argument("--meta", default=None)
    ap.add_argument("--village", default="src/data/village.json")
    ap.add_argument("--water", default="", help="extra floodplain water JSON (default: water.json next to village)")
    ap.add_argument("--out", default="src/data/trees.json")
    ap.add_argument("--preview", default=None)
    ap.add_argument("--scale", type=float, default=0.4, help="working resolution relative to the stitched image")
    args = ap.parse_args()

    image_path = Path(args.image)
    meta_path = Path(args.meta) if args.meta else image_path.with_suffix(".json")
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    z = meta["zoom"]
    x0, y0 = meta["x0"], meta["y0"]

    pil = Image.open(image_path).convert("RGB")
    if args.scale != 1.0:
        pil = pil.resize((round(pil.width * args.scale), round(pil.height * args.scale)), Image.BOX)
    rgb = np.asarray(pil, dtype=np.uint8)
    h, w = rgb.shape[:2]
    del pil
    print(f"working image {w}x{h}")

    def to_px(lat: float, lon: float) -> tuple[float, float]:
        tx = lon_to_tile_x(lon, z)
        ty = lat_to_tile_y(lat, z)
        return ((tx - x0) * 256 * args.scale, (ty - y0) * 256 * args.scale)

    # Approximate metres per working pixel at the region centre.
    centre_lat = (meta["north"] + meta["south"]) / 2
    mpp = ground_resolution(centre_lat, z) / args.scale
    print(f"metres per working pixel: {mpp:.3f}")

    # --- Canopy mask ------------------------------------------------------
    rgb_f = rgb.astype(np.float32) / 255.0
    R = rgb_f[..., 0]
    G = rgb_f[..., 1]
    B = rgb_f[..., 2]
    gray = 0.299 * R + 0.587 * G + 0.114 * B
    exg = 2 * G - R - B
    v = np.maximum(np.maximum(R, G), B)
    win = 7
    mean = cv2.boxFilter(gray, -1, (win, win))
    mean2 = cv2.boxFilter(gray * gray, -1, (win, win))
    std = np.sqrt(np.maximum(mean2 - mean * mean, 0))
    del R, G, B, gray, mean, mean2, rgb_f

    cand = (exg > 0.025) & (std > 0.046) & (v < 0.56)
    del exg, std, v
    mask = cand.astype(np.uint8) * 255
    del cand
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))
    # Drop tiny specks (garden beds, JPEG noise): below ~12 m^2.
    num, labels, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    min_area_px = int(round(12.0 / (mpp * mpp)))
    keep = np.zeros(num, dtype=np.uint8)
    keep[1:] = (stats[1:, cv2.CC_STAT_AREA] >= min_area_px).astype(np.uint8)
    mask = keep[labels] * 255
    del labels, stats, keep

    # --- Exclude OSM buildings, water and roads ---------------------------
    village = json.loads(Path(args.village).read_text(encoding="utf-8"))
    water_path = Path(args.water) if args.water else Path(args.village).with_name("water.json")
    extra_water = json.loads(water_path.read_text(encoding="utf-8")) if water_path.exists() else {"areas": []}
    excluded = np.zeros((h, w), dtype=np.uint8)

    def poly(points: list[tuple[float, float]], value: int = 255) -> None:
        pts = np.array([[int(round(x)), int(round(y))] for x, y in points], dtype=np.int32)
        if len(pts) >= 3:
            cv2.fillPoly(excluded, [pts], value)

    for b in village["buildings"]:
        poly([to_px(lat, lon) for lat, lon in b["ring"]])
    for wa in village["waterAreas"]:
        for ring in wa["rings"]:
            poly([to_px(lat, lon) for lat, lon in ring])
    # Extra water traced from satellite (local metres around the village centre).
    for area in extra_water.get("areas", []):
        ring = area.get("ring", [])
        if len(ring) < 3:
            continue
        poly([
            to_px(
                CENTER[0] - z / METERS_PER_DEG_LAT,
                CENTER[1] + x / METERS_PER_DEG_LON,
            )
            for x, z in ring
        ])
    excluded = cv2.dilate(excluded, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))

    roads = np.zeros((h, w), dtype=np.uint8)
    for road in village["roads"]:
        pts = np.array(
            [[int(round(x)), int(round(y))] for x, y in (to_px(lat, lon) for lat, lon in road["line"])],
            dtype=np.int32,
        )
        if len(pts) < 2:
            continue
        width_m = ROAD_WIDTHS.get(road["highway"], 4.0) + 2.0
        thickness = max(2, int(round(width_m / mpp)))
        cv2.polylines(roads, [pts], False, 255, thickness)
    for st in village["streams"]:
        pts = np.array(
            [[int(round(x)), int(round(y))] for x, y in (to_px(lat, lon) for lat, lon in st["line"])],
            dtype=np.int32,
        )
        if len(pts) >= 2:
            cv2.polylines(roads, [pts], False, 255, max(2, int(round(2.0 / mpp))))
    mask[excluded > 0] = 0
    mask[roads > 0] = 0
    del excluded, roads

    cover = (mask > 0).mean()
    print(f"canopy mask coverage: {cover * 100:.1f}%  ({cover * w * h * mpp * mpp / 1e6:.2f} km^2)")

    # --- Pack tree points into the canopy mask ----------------------------
    dist = cv2.distanceTransform(mask, cv2.DIST_L2, 5)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
    local_max = cv2.dilate(dist, kernel)
    peaks = np.argwhere((dist >= local_max - 1e-6) & (dist * mpp >= 1.0))
    order = np.argsort(-dist[peaks[:, 0], peaks[:, 1]])
    peaks = peaks[order]
    print(f"candidate peaks: {len(peaks)}")

    blocked = np.zeros((h, w), dtype=np.uint8)
    trees: list[tuple[float, float, float, float]] = []  # x, z, crown radius, height (metres)
    max_r = 6.0
    for py, px in peaks:
        if blocked[py, px]:
            continue
        edt_m = float(dist[py, px]) * mpp
        radius = min(max_r, max(1.3, edt_m * 1.15))
        spacing_px = max(1.0, radius * 0.78 / mpp)
        cv2.circle(blocked, (int(px), int(py)), int(round(spacing_px)), 255, -1)
        # Pixel centre -> full-resolution image pixel -> lat/lon -> local metres.
        fx = (px + 0.5) / args.scale
        fy = (py + 0.5) / args.scale
        lon = tile_x_to_lon(x0 + fx / 256.0, z)
        lat = tile_y_to_lat(y0 + fy / 256.0, z)
        x, zz = project(lat, lon)
        # Deterministic size variation from the position hash.
        jitter = ((int(px) * 73856093) ^ (int(py) * 19349663)) & 1023
        r = radius * (0.88 + 0.24 * jitter / 1023.0)
        height = 3.2 + r * 2.1 + 2.2 * (((jitter >> 3) & 255) / 255.0)
        trees.append((x, zz, r, height))

    print(f"trees: {len(trees)}")

    # --- Write compact JSON -------------------------------------------------
    payload = {
        "source": "tree crowns detected on Yandex satellite imagery (z18), point-packed by canopy distance transform",
        "units": "m",
        "format": "x, z (metres from village centre), crown radius, height, variant (0 deciduous, 1 conifer)",
        "count": len(trees),
        "trees": [],
    }
    variant_rng = np.random.default_rng(20261217)
    conifer = variant_rng.random(len(trees)) < 0.14
    for (x, zz, r, height), is_conifer in zip(trees, conifer):
        payload["trees"].append([round(x, 1), round(zz, 1), round(r, 1), round(height, 1), 1 if is_conifer else 0])
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {out_path} ({out_path.stat().st_size / 1024:.0f} kB)")

    # --- Preview ------------------------------------------------------------
    if args.preview:
        small = cv2.resize(rgb, (w // 4, h // 4), interpolation=cv2.INTER_AREA)
        small = cv2.cvtColor(small, cv2.COLOR_RGB2BGR)
        sx = (w // 4) / w
        for x, zz, r, height in trees:
            # Inverse of project -> back to working pixels.
            lat = CENTER[0] - zz / METERS_PER_DEG_LAT
            lon = CENTER[1] + x / METERS_PER_DEG_LON
            px, py = to_px(lat, lon)
            c = (int(round(px * sx)), int(round(py * sx)))
            if 0 <= c[0] < small.shape[1] and 0 <= c[1] < small.shape[0]:
                cv2.circle(small, c, max(1, int(round(r / mpp * sx))), (0, 0, 255), 1)
        Path(args.preview).parent.mkdir(parents=True, exist_ok=True)
        cv2.imwrite(args.preview, small)
        print(f"preview -> {args.preview}")


if __name__ == "__main__":
    main()
