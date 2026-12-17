"""Measure real road widths from Yandex satellite tiles.

For every OSM road the centreline is sampled every ~2.5 m. At each station a
cross-section profile (+/- 9 m) is classified into road surface (low green
excess, not dark shadow) vs vegetation/ground, and the contiguous road band
around the centreline gives the local width. The per-road median is clamped
to the plausible range for its highway class. Stations near junctions,
buildings and water are skipped.

Usage:
  python scripts/imagery/roads.py --out src/data/roads.json --preview data/imagery/roads_preview.jpg
"""

from __future__ import annotations

import argparse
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
PROFILE_HALF = 9.0
PROFILE_STEP = 0.3

CLASS_RANGES = {
    "tertiary": (4.0, 9.0),
    "unclassified": (3.5, 8.0),
    "residential": (3.0, 7.5),
    "service": (2.5, 6.0),
    "track": (2.0, 5.0),
}
DEFAULT_WIDTHS = {
    "tertiary": 7.0,
    "unclassified": 5.5,
    "residential": 5.0,
    "service": 3.5,
    "track": 2.5,
}


def project(lat: float, lon: float) -> tuple[float, float]:
    return ((lon - CENTER[1]) * METERS_PER_DEG_LON, (CENTER[0] - lat) * METERS_PER_DEG_LAT)


def unproject(x: float, z: float) -> tuple[float, float]:
    return (CENTER[0] - z / METERS_PER_DEG_LAT, CENTER[1] + x / METERS_PER_DEG_LON)


def point_in_ring(x: float, z: float, ring: list[list[float]]) -> bool:
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, zi = ring[i]
        xj, zj = ring[j]
        if (zi > z) != (zj > z) and x < (xj - xi) * (z - zi) / (zj - zi) + xi:
            inside = not inside
        j = i
    return inside


def tiles_available(z: int, south: float, west: float, north: float, east: float, tile_dir: Path) -> bool:
    tx0 = int(math.floor(lon_to_tile_x(west, z)))
    tx1 = int(math.floor(lon_to_tile_x(east, z)))
    ty0 = int(math.floor(lat_to_tile_y(north, z)))
    ty1 = int(math.floor(lat_to_tile_y(south, z)))
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            if not (tile_dir / f"z{z}" / str(tx) / f"{ty}.jpg").exists():
                return False
    return True


def sample_bilinear(rgb: np.ndarray, px: float, py: float) -> np.ndarray | None:
    h, w = rgb.shape[:2]
    if px < 0 or py < 0 or px >= w - 1 or py >= h - 1:
        return None
    x0, y0 = int(px), int(py)
    tx, ty = px - x0, py - y0
    c = (
        rgb[y0, x0].astype(np.float32) * (1 - tx) * (1 - ty)
        + rgb[y0, x0 + 1].astype(np.float32) * tx * (1 - ty)
        + rgb[y0 + 1, x0].astype(np.float32) * (1 - tx) * ty
        + rgb[y0 + 1, x0 + 1].astype(np.float32) * tx * ty
    )
    if c.max() <= 1.0:  # missing tile (black fill)
        return None
    return c / 255.0


def sample_line(line: list[tuple[float, float]], spacing: float, margin: float) -> list[tuple[float, float, float, float, float]]:
    """Return stations (x, z, nx, nz, distance) along a polyline with end margins excluded."""
    segs = []
    total = 0.0
    for i in range(len(line) - 1):
        dx = line[i + 1][0] - line[i][0]
        dz = line[i + 1][1] - line[i][1]
        length = math.hypot(dx, dz)
        if length > 1e-6:
            segs.append((line[i][0], line[i][1], dx / length, dz / length, length))
            total += length
    stations = []
    if total <= margin * 2 + spacing:
        return stations
    d = margin
    while d <= total - margin:
        acc = 0.0
        for x, z, ux, uz, length in segs:
            if acc + length >= d:
                t = d - acc
                stations.append((x + ux * t, z + uz * t, -uz, ux, d))
                break
            acc += length
        d += spacing
    return stations


def measure_road(road: dict, village: dict, tile_dir: Path) -> tuple[float | None, int, list[float], float, list[tuple[float, float]]]:
    line = [project(lat, lon) for lat, lon in road["line"]]
    if len(line) < 2:
        return None, 0, [], 0.0, []
    total = sum(math.hypot(line[i + 1][0] - line[i][0], line[i + 1][1] - line[i][1]) for i in range(len(line) - 1))
    lats = [p[0] for p in road["line"]]
    lons = [p[1] for p in road["line"]]
    pad_lat, pad_lon = 0.00012, 0.00022  # ~13-14 m
    south, west, north, east = min(lats) - pad_lat, min(lons) - pad_lon, max(lats) + pad_lat, max(lons) + pad_lon
    z = 19 if tiles_available(19, south, west, north, east, tile_dir) else 18
    rgb, ox, oy = read_region(z, south, west, north, east, tile_dir)

    # Buildings as exclusion circles.
    keep_out: list[tuple[float, float, float]] = []
    for b in village["buildings"]:
        ring = [project(lat, lon) for lat, lon in b["ring"]]
        cx = sum(p[0] for p in ring) / len(ring)
        cz = sum(p[1] for p in ring) / len(ring)
        radius = max(math.hypot(p[0] - cx, p[1] - cz) for p in ring)
        keep_out.append((cx, cz, radius + 5.0))
    waters = []
    for wa in village["waterAreas"]:
        for ring in wa["rings"]:
            wires = [project(lat, lon) for lat, lon in ring]
            xs = [p[0] for p in wires]
            zs = [p[1] for p in wires]
            waters.append((min(xs), max(xs), min(zs), max(zs), wires))

    stations = sample_line(line, 2.5, 8.0)
    widths: list[float] = []
    samples: list[tuple[float, float]] = []
    offsets = np.arange(-PROFILE_HALF, PROFILE_HALF + 0.001, PROFILE_STEP)
    for cx, cz, nx, nz, dist in stations:
        if any(math.hypot(cx - bx, cz - bz) < br for bx, bz, br in keep_out):
            continue
        skip = False
        for minx, maxx, minz, maxz, wires in waters:
            if minx <= cx <= maxx and minz <= cz <= maxz and point_in_ring(cx, cz, wires):
                skip = True
                break
        if skip:
            continue
        roadlike = np.zeros(len(offsets), dtype=np.uint8)
        valid = np.zeros(len(offsets), dtype=bool)
        for k, off in enumerate(offsets):
            lat, lon = unproject(cx + nx * off, cz + nz * off)
            px, py = lonlat_px(z, lat, lon, ox, oy)
            c = sample_bilinear(rgb, px, py)
            if c is None:
                continue
            valid[k] = True
            r, g, b = float(c[0]), float(c[1]), float(c[2])
            exg = 2 * g - r - b
            v = max(r, g, b)
            # Road surface: low green excess (asphalt gray or dirt tan) and not black shadow.
            if exg < 0.075 and v > 0.30:
                roadlike[k] = 1
        if valid.mean() < 0.8 or roadlike[valid].sum() < 2:
            continue
        # Close small gaps (shadows, cracks) up to ~1 m, then pick runs overlapping the centre window.
        closed = roadlike.copy()
        gap = 3
        for k in range(len(closed)):
            if not closed[k]:
                left = k - 1
                while left >= 0 and not closed[left] and k - left <= gap:
                    left -= 1
                right = k + 1
                while right < len(closed) and not closed[right] and right - k <= gap:
                    right += 1
                if left >= 0 and right < len(closed) and closed[left] and closed[right]:
                    closed[k] = 1
        runs = []
        k = 0
        while k < len(closed):
            if closed[k]:
                start = k
                while k < len(closed) and closed[k]:
                    k += 1
                end = k - 1
                o0, o1 = offsets[start], offsets[end]
                if o1 >= -3.5 and o0 <= 3.5:
                    runs.append((o1 - o0 + PROFILE_STEP, o0, o1))
            else:
                k += 1
        if not runs:
            continue
        # Prefer the run closest to the centreline containing offset 0; else the widest near centre.
        centre_runs = [r for r in runs if r[1] <= 0.5 and r[2] >= -0.5]
        chosen = max(centre_runs) if centre_runs else max(runs)
        width, o0, o1 = chosen
        # A band that reaches the profile ends is bare soil/field, not a bounded road.
        if o0 <= -PROFILE_HALF + 0.9 or o1 >= PROFILE_HALF - 0.9:
            continue
        if 1.0 <= width <= 11.0:
            widths.append(float(width))
            samples.append((dist, float(width)))
    if len(widths) < 4:
        return None, len(widths), widths, total, samples
    return float(np.median(widths)), len(widths), widths, total, samples


PROFILE_STEP_M = 4.0


def road_profile(total: float, samples: list[tuple[float, float]], fallback: float, lo: float, hi: float) -> list[float]:
    """Width every PROFILE_STEP_M metres along the road, smoothed and clamped to its class range."""
    n = int(total // PROFILE_STEP_M) + 1
    if n < 2:
        return []
    raw: list[float] = []
    for i in range(n):
        d = i * PROFILE_STEP_M
        near = [(abs(ds - d), w) for ds, w in samples if abs(ds - d) <= 9.0]
        if near:
            near.sort()
            closest = [w for _, w in near[:4]]
            raw.append(float(np.median(closest)))
        else:
            raw.append(fallback)
    # Moving average over neighbours so width changes gradually (no jumps at houses/junctions).
    for _ in range(2):
        sm = list(raw)
        for i in range(n):
            a = raw[max(0, i - 1)]
            b = raw[i]
            c = raw[min(n - 1, i + 1)]
            sm[i] = (a + 2 * b + c) / 4.0
        raw = sm
    return [round(min(hi, max(lo, w)), 1) for w in raw]


# Paved asphalt route: Октябрьская улица (tertiary ways 337559891,
# 337559896 (bridge), 397063198, 397063199), its southern continuation
# 163106425 + 1472946584 (the main road exits the village to the south-west),
# the paved service lane 1175000211 linking Октябрьская to the parallel
# street and the paved lane 337559906 leading from Октябрьская to the church.
# Everything else is unpaved: dirt service lane 1175000266 (borrowed as grass
# in OSM; drawn brown so it reads as a dirt road), other service roads and tracks.
ASPHALT_ROADS = {
    "337559891",
    "337559896",
    "337559906",
    "397063198",
    "397063199",
    "163106425",
    "1472946584",
    "1175000211",
}
GRASS_ROADS: set[str] = set()
DIRT_ROADS = {"1175000266"}


def road_surface(road: dict) -> str:
    rid = str(road["id"])
    hw = road.get("highway", "")
    if rid in ASPHALT_ROADS:
        return "asphalt"
    if rid in GRASS_ROADS:
        return "grass"
    if rid in DIRT_ROADS:
        return "dirt"
    if hw in ("tertiary", "unclassified", "residential"):
        return "gravel"
    return "dirt"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default="data/imagery")
    ap.add_argument("--village", default="src/data/village.json")
    ap.add_argument("--out", default="src/data/roads.json")
    ap.add_argument("--preview", default=None)
    args = ap.parse_args()

    tile_dir = Path(args.dir)
    village = json.loads(Path(args.village).read_text(encoding="utf-8"))
    widths: dict[str, float] = {}
    profiles: dict[str, list[float]] = {}
    stats = []
    fallback = 0
    for road in village["roads"]:
        if road["highway"] not in DEFAULT_WIDTHS:
            continue
        raw, n, all_widths, total, samples = measure_road(road, village, tile_dir)
        default = DEFAULT_WIDTHS[road["highway"]]
        lo, hi = CLASS_RANGES[road["highway"]]
        if raw is None:
            fallback += 1
            stats.append((road["id"], road["highway"], default, 0, 0.0, all_widths, "default"))
            continue
        value = round(min(hi, max(lo, raw)), 1)
        widths[str(road["id"])] = value
        profile = road_profile(total, samples, value, lo, hi)
        if len(profile) >= 2:
            profiles[str(road["id"])] = profile
        stats.append((road["id"], road["highway"], value, n, raw, all_widths, "measured"))

    payload = {
        "source": "road width per OSM way measured on Yandex satellite cross-sections (z19, z18 fallback); widths = per-road median, profiles = smoothed width every 4 m along the road, clamped per highway class",
        "count": len(widths),
        "widths": widths,
        "profileStep": PROFILE_STEP_M,
        "profiles": profiles,
        "surfaces": {str(r["id"]): road_surface(r) for r in village["roads"]},
    }
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    print(f"measured widths: {len(widths)} roads, fallback default: {fallback}")
    from collections import Counter

    print("by class:", dict(Counter(r["highway"] for r in village["roads"])))
    for rid, hw, value, n, raw, all_widths, kind in sorted(stats, key=lambda s: (s[1], s[0])):
        if kind == "measured":
            print(f"  {str(rid):>12} {hw:13} -> {value:4.1f} m  (stations {n:3d}, raw median {raw:4.1f})")
        else:
            print(f"  {str(rid):>12} {hw:13} -> default {value:4.1f} m (no clean stations)")

    if args.preview:
        # Render the village core overview with measured road widths in red bars.
        south, west, north, east = 55.056, 46.388, 55.080, 46.430
        z = 19
        img, ox, oy = read_region(z, south, west, north, east, tile_dir)
        scale = 0.25
        small = cv2.resize(img, (int(img.shape[1] * scale), int(img.shape[0] * scale)), interpolation=cv2.INTER_AREA)
        small = cv2.cvtColor(small, cv2.COLOR_RGB2BGR)
        for road in village["roads"]:
            w = widths.get(str(road["id"]), DEFAULT_WIDTHS.get(road["highway"], 4.0))
            pts = [project(lat, lon) for lat, lon in road["line"]]
            normals = []
            for i in range(len(pts) - 1):
                dx = pts[i + 1][0] - pts[i][0]
                dz = pts[i + 1][1] - pts[i][1]
                length = math.hypot(dx, dz) or 1.0
                normals.append((-dz / length, dx / length))
            for i in range(len(pts) - 1):
                p0, p1 = pts[i], pts[i + 1]
                n0 = normals[i]
                n1 = normals[min(i + 1, len(normals) - 1)] if i + 1 < len(pts) - 1 else normals[i]
                quad_w = [
                    (p0[0] + n0[0] * w / 2, p0[1] + n0[1] * w / 2),
                    (p0[0] - n0[0] * w / 2, p0[1] - n0[1] * w / 2),
                    (p1[0] - n1[0] * w / 2, p1[1] - n1[1] * w / 2),
                    (p1[0] + n1[0] * w / 2, p1[1] + n1[1] * w / 2),
                ]
                pix = []
                for x, zz in quad_w:
                    lat, lon = unproject(x, zz)
                    px, py = lonlat_px(z, lat, lon, ox, oy)
                    if -10 <= px * scale <= small.shape[1] + 10 and -10 <= py * scale <= small.shape[0] + 10:
                        pix.append([int(round(px * scale)), int(round(py * scale))])
                if len(pix) == 4:
                    cv2.fillPoly(small, [np.array(pix, dtype=np.int32)], (0, 140, 255))
        Path(args.preview).parent.mkdir(parents=True, exist_ok=True)
        cv2.imwrite(args.preview, small)
        print(f"preview -> {args.preview}")


if __name__ == "__main__":
    main()
