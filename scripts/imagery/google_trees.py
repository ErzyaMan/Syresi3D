"""Detect tree crowns on Google satellite z19 tiles for one local-metre square.

Canopy mask = green, dark and textured pixels (tree crowns, shrubs, forest),
minus traced/OSM buildings, water, sand, roads and streams. Points are packed into
the mask via distance-transform peaks (same idea as trees.py), so every tree
gets a crown radius from the canopy blob. Existing trees.json records inside
the square are replaced; records outside are kept.

Usage:
  python scripts/imagery/google_trees.py --bbox -2000 -1700 -2000 -1700 \
      --preview data/imagery/work/sq_trees_preview.png

--open-dark-frac N (default 0 = off) keeps peaks outside wood landuse
polygons only when at least fraction N of a small box around the peak is dark
canopy/shadow; open meadows then get isolated real trees instead of grass
patches that happen to pass the green mask. Add landuse wood polygons first.
On z20 the dark share is measured on morphologically opened dark cores
(disc radius 0.65 m) inside a 3 m box, with dark plowed soil of mapped
farmland (plus a half-cell edge margin) excluded: ground speckle, moss and
stubble shadows vanish under the opening while real crowns and their shadows
stay. On z19 the strict dark texture mask is counted directly.
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None

CENTER = (55.0730777, 46.4077069)
MPLAT = 111320.0
MPLON = 111320.0 * math.cos(math.radians(CENTER[0]))
PROJECT = Path(__file__).resolve().parents[2]
GOOGLE = PROJECT / 'data' / 'imagery' / 'google'
DATA = PROJECT / 'src' / 'data'

ROAD_WIDTHS = {
    'tertiary': 7,
    'unclassified': 5.5,
    'residential': 5,
    'service': 3.5,
    'track': 2.5,
}


def lon_to_tile_x(lon: float, z: int) -> float:
    return (lon + 180.0) / 360.0 * (1 << z)


def lat_to_tile_y(lat: float, z: int) -> float:
    phi = math.radians(lat)
    return (0.5 - math.log(math.tan(math.pi / 4 + phi / 2)) / (2 * math.pi)) * (1 << z)


def load(name: str):
    with open(DATA / name, encoding='utf-8') as f:
        return json.load(f)


def point_in_ring(x: float, z: float, ring) -> bool:
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, zi = ring[i]
        xj, zj = ring[j]
        if (zi > z) != (zj > z) and x < (xj - xi) * (z - zi) / (zj - zi) + xi:
            inside = not inside
        j = i
    return inside


def stitch(xmin: float, xmax: float, zmin: float, zmax: float, zoom: int):
    lon_w = CENTER[1] + xmin / MPLON
    lon_e = CENTER[1] + xmax / MPLON
    lat_n = CENTER[0] - zmin / MPLAT
    lat_s = CENTER[0] - zmax / MPLAT
    tx0f, ty0f = lon_to_tile_x(lon_w, zoom), lat_to_tile_y(lat_n, zoom)
    tx1f, ty1f = lon_to_tile_x(lon_e, zoom), lat_to_tile_y(lat_s, zoom)
    tx0, ty0 = math.floor(tx0f), math.floor(ty0f)
    tx1, ty1 = math.floor(tx1f), math.floor(ty1f)
    ts = 256
    canvas = np.zeros(((ty1 - ty0 + 1) * ts, (tx1 - tx0 + 1) * ts, 3), dtype=np.uint8)
    missing = 0
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            fp = GOOGLE / f'z{zoom}' / str(tx) / f'{ty}.jpg'
            if fp.exists() and fp.stat().st_size > 2000:
                im = np.asarray(Image.open(fp).convert('RGB'))
                if im.shape[0] == ts and im.shape[1] == ts:
                    canvas[(ty - ty0) * ts:(ty - ty0 + 1) * ts, (tx - tx0) * ts:(tx - tx0 + 1) * ts] = im
                else:
                    missing += 1
            else:
                missing += 1
    bx0 = tx0f * ts - tx0 * ts
    by0 = ty0f * ts - ty0 * ts
    bx1 = tx1f * ts - tx0 * ts
    by1 = ty1f * ts - ty0 * ts
    x0, y0 = round(bx0), round(by0)
    w = round(bx1) - x0
    h = round(by1) - y0
    img = canvas[y0:y0 + h, x0:x0 + w]
    return img, (tx0, ty0, tx0f, ty0f, tx1f, ty1f)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--bbox', type=float, nargs=4, required=True)
    ap.add_argument('--zoom', type=int, default=19)
    ap.add_argument('--trees', default=str(DATA / 'trees.json'))
    ap.add_argument('--preview', default=None)
    ap.add_argument('--mask-out', default=None)
    ap.add_argument('--open-dark-frac', type=float, default=0.0)
    ap.add_argument('--spacing-factor', type=float, default=0.95,
                    help='crown spacing as a fraction of the crown radius (default 0.95)')
    ap.add_argument('--empty', action='store_true',
                    help='clear trees inside the bbox (verified square with no tree crowns)')
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()
    xmin, xmax, zmin, zmax = args.bbox
    zoom = args.zoom
    if args.empty:
        trees_path = Path(args.trees)
        data = json.loads(trees_path.read_text(encoding='utf-8'))
        kept = [t for t in data['trees'] if not (xmin <= t[0] <= xmax and zmin <= t[1] <= zmax)]
        removed = len(data['trees']) - len(kept)
        if not args.dry_run:
            data['trees'] = kept
            data['count'] = len(kept)
            trees_path.write_text(json.dumps(data, separators=(',', ':')), encoding='utf-8')
        print(f'empty square: removed {removed} old trees, total {len(kept)} -> {trees_path}')
        return

    rgb, (tx0, ty0, tx0f, ty0f, tx1f, ty1f) = stitch(xmin, xmax, zmin, zmax, zoom)
    h, w = rgb.shape[:2]
    mpp_x = (xmax - xmin) / w
    mpp_y = (zmax - zmin) / h
    mpp = (mpp_x + mpp_y) / 2.0
    print(f'bbox {xmin},{zmin}..{xmax},{zmax}: image {w}x{h}, mpp {mpp_x:.4f}/{mpp_y:.4f}')

    def to_px(x: float, z: float) -> tuple[float, float]:
        lon = CENTER[1] + x / MPLON
        lat = CENTER[0] - z / MPLAT
        return (
            (lon_to_tile_x(lon, zoom) - tx0f) * 256.0,
            (lat_to_tile_y(lat, zoom) - ty0f) * 256.0,
        )

    # --- Canopy mask ------------------------------------------------------
    rgb_f = rgb.astype(np.float32) / 255.0
    R = rgb_f[..., 0]
    G = rgb_f[..., 1]
    B = rgb_f[..., 2]
    gray = 0.299 * R + 0.587 * G + 0.114 * B
    exg = 2 * G - R - B
    v = np.maximum(np.maximum(R, G), B)
    # Texture windows are set in metres (1.2 m / 2.56 m), so z19 and z20 tiles
    # see the same physical neighbourhood; fixed 7/15 px only matched z19.
    win = max(3, int(round(1.2 / mpp)) | 1)
    mean = cv2.boxFilter(gray, -1, (win, win))
    mean2 = cv2.boxFilter(gray * gray, -1, (win, win))
    std = np.sqrt(np.maximum(mean2 - mean * mean, 0))
    win2 = max(5, int(round(2.56 / mpp)) | 1)
    mean_w = cv2.boxFilter(gray, -1, (win2, win2))
    mean2_w = cv2.boxFilter(gray * gray, -1, (win2, win2))
    std_wide = np.sqrt(np.maximum(mean2_w - mean_w * mean_w, 0))
    del R, G, B, mean, mean2, mean_w, mean2_w, rgb_f

    # Green crowns plus dark/brown autumnal and conifer canopy: the second term
    # catches textured, darker crowns that carry little green excess, while
    # requiring a wide texture window so rough meadow is not mistaken for trees.
    green = (exg > 0.03) & (std > 0.03) & (v < 0.58)
    dark = (gray < 0.30) & (std_wide > 0.105) & (std > 0.05)
    cand = green | dark
    # On z20 the shaded closed canopy inside traced wood carries almost no local
    # texture (the z19 thresholds above see only lit crown tops), so fill the
    # continuous dark crown surface inside wood polygons. Open ground is not
    # touched: it keeps the strict green/dark test plus the open-area filter.
    open_core = None
    open_core_box = 0
    if zoom >= 20:
        try:
            wood_areas = load('landuse.json')['areas']
        except FileNotFoundError:
            wood_areas = []
        wood_mask = np.zeros((h, w), dtype=np.uint8)
        for a in wood_areas:
            if a.get('kind') != 'wood':
                continue
            pts = np.array([[int(round(px)), int(round(py))]
                            for px, py in (to_px(x, z) for x, z in a['ring'])], dtype=np.int32)
            if len(pts) >= 3:
                cv2.fillPoly(wood_mask, [pts], 255)
        deep = (gray < 0.30) & (std_wide > 0.02) & (std > 0.01) & (wood_mask > 0)
        cand |= deep
        del deep, wood_mask
        # On z20 one pixel is 8-9 cm: moss patches, clods, mowing stripes and
        # stubble shadows are dark and textured enough to pass the strict z19
        # dark test, so counting those pixels in the open-area filter lets
        # dense speckle survive. Instead, measure dark canopy/shadow support
        # as compact dark cores: pixels darker than 0.18 that survive a 0.65 m
        # morphological opening (real crowns and their shadows, not thin
        # ground texture), excluding dark plowed soil of mapped farmland and
        # a half-cell (1.25 m) margin around the 2.5 m rasterised field edge.
        if args.open_dark_frac > 0:
            farm_mask = np.zeros((h, w), dtype=np.uint8)
            for a in wood_areas:
                if a.get('kind') != 'farmland':
                    continue
                pts = np.array([[int(round(px)), int(round(py))]
                                for px, py in (to_px(x, z) for x, z in a['ring'])], dtype=np.int32)
                if len(pts) >= 3:
                    cv2.fillPoly(farm_mask, [pts], 255)
            edge_k = max(3, int(round(2 * 1.25 / mpp)) | 1)
            farm_mask = cv2.dilate(farm_mask, cv2.getStructuringElement(
                cv2.MORPH_ELLIPSE, (edge_k, edge_k)))
            open_core = ((gray < 0.18) & (farm_mask == 0)).astype(np.uint8)
            del farm_mask
            core_k = max(3, int(round(2 * 0.65 / mpp)) | 1)
            open_core = cv2.morphologyEx(open_core, cv2.MORPH_OPEN, cv2.getStructuringElement(
                cv2.MORPH_ELLIPSE, (core_k, core_k)))
            open_core_box = max(1, int(round(1.5 / mpp)))  # 3 m across
    del exg, std, std_wide, v, gray
    mask = cand.astype(np.uint8) * 255
    del cand
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))
    num, labels, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    min_area_px = int(round(10.0 / (mpp * mpp)))
    keep = np.zeros(num, dtype=np.uint8)
    keep[1:] = (stats[1:, cv2.CC_STAT_AREA] >= min_area_px).astype(np.uint8)
    mask = keep[labels] * 255
    del labels, stats, keep

    # --- Exclude buildings, water, roads and streams ----------------------
    excluded = np.zeros((h, w), dtype=np.uint8)

    def rasterize_ring(ring, target, value):
        pts = np.array([[int(round(px)), int(round(py))] for px, py in (to_px(x, z) for x, z in ring)], dtype=np.int32)
        if len(pts) >= 3:
            cv2.fillPoly(target, [pts], value)

    def fill_ring(ring):
        rasterize_ring(ring, excluded, 255)

    def line_px(pts, width_m):
        arr = np.array([[int(round(px)), int(round(py))] for px, py in (to_px(x, z) for x, z in pts)], dtype=np.int32)
        if len(arr) >= 2:
            cv2.polylines(excluded, [arr], False, 255, max(2, int(round(width_m / mpp))))

    for name, key in [('extra-buildings.json', 'buildings'), ('greenhouses.json', 'greenhouses')]:
        try:
            d = load(name)
        except FileNotFoundError:
            continue
        for o in d.get(key, []):
            fill_ring(o['ring'])
    village = load('village.json')

    def proj(lat, lon):
        return ((lon - CENTER[1]) * MPLON, (CENTER[0] - lat) * MPLAT)

    for b in village['buildings']:
        fill_ring([proj(lat, lon) for lat, lon in b['ring']])
    try:
        extra_water = load('water.json')
    except FileNotFoundError:
        extra_water = {'areas': []}
    # Effective water = remaining OSM water (areas replaced via `replaces` are
    # dropped) + traced areas, with traced island holes carved back out as land
    # so trees may grow on islands but never on real water.
    replaced = set(extra_water.get('replaces', []))
    water_excl = np.zeros((h, w), dtype=np.uint8)
    for wa in village['waterAreas']:
        if wa.get('id') in replaced:
            continue
        for ring in wa['rings']:
            rasterize_ring([proj(lat, lon) for lat, lon in ring], water_excl, 255)
    for a in extra_water.get('areas', []):
        rasterize_ring(a.get('ring', []), water_excl, 255)
    for island in extra_water.get('islands', []):
        rasterize_ring(island.get('ring', []), water_excl, 0)
    excluded = np.maximum(excluded, water_excl)
    # Traced sand (beaches, spits, banks) is bare ground: no tree crowns on it.
    try:
        sand_data = load('sand.json')
    except FileNotFoundError:
        sand_data = {'areas': []}
    sand_rings = [sa.get('ring', []) for sa in sand_data.get('areas', []) if len(sa.get('ring', [])) >= 3]
    for ring in sand_rings:
        fill_ring(ring)
    for r in village['roads']:
        line_px([proj(lat, lon) for lat, lon in r['line']], ROAD_WIDTHS.get(r.get('highway', ''), 4.0) + 2.0)
    for st in village['streams']:
        line_px([proj(lat, lon) for lat, lon in st['line']], 2.0)
    # Extra tracks (Yandex-traced and Google-traced square by square) are local metres.
    try:
        extra_tracks = load('tracks.json')
    except FileNotFoundError:
        extra_tracks = {'tracks': []}
    for t in extra_tracks.get('tracks', []):
        width_m = t.get('width') or {'forest': 2.2, 'field': 2.6, 'dirt': 2.4}.get(t.get('kind', ''), 2.5)
        line_px(t.get('line', []), float(width_m) + 2.0)
    excluded = cv2.dilate(excluded, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
    mask[excluded > 0] = 0
    del excluded

    cover = (mask > 0).mean()
    print(f'canopy mask coverage: {cover * 100:.1f}%  ({cover * (xmax - xmin) * (zmax - zmin) / 1e4:.2f} ha)')

    # --- Pack points into the canopy mask ---------------------------------
    dist = cv2.distanceTransform(mask, cv2.DIST_L2, 5)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
    local_max = cv2.dilate(dist, kernel)
    pe = 1.1
    peaks = np.argwhere((dist >= local_max - 1e-6) & (dist * mpp >= pe))
    order = np.argsort(-dist[peaks[:, 0], peaks[:, 1]])
    peaks = peaks[order]
    print(f'candidate peaks: {len(peaks)}')

    blocked = np.zeros((h, w), dtype=np.uint8)
    wood_rings = []
    farm_rings = []
    if args.open_dark_frac > 0:
        try:
            areas = load('landuse.json')['areas']
        except FileNotFoundError:
            areas = []
        wood_rings = [a['ring'] for a in areas if a.get('kind') == 'wood']
        # Crop fields carry no trees: drop peaks inside farmland polygons.
        farm_rings = [a['ring'] for a in areas if a.get('kind') == 'farmland']
        dark_box = max(2, int(round(3.0 / mpp)))
        open_kept = 0
        open_dropped = 0
        farm_dropped = 0
    trees: list[tuple[float, float, float, float, int]] = []
    max_r = 6.0
    sand_dropped = 0
    for py, px in peaks:
        if blocked[py, px]:
            continue
        x = xmin + (px + 0.5) * mpp_x
        z = zmin + (py + 0.5) * mpp_y
        # Classify at the stored 0.1 m precision so rounding cannot push a
        # kept point across a polygon edge.
        xr, zr = round(x, 1), round(z, 1)
        if any(point_in_ring(xr, zr, ring) for ring in sand_rings):
            sand_dropped += 1
            continue
        # Farmland polygons exclude trees outright, even where a wood ring
        # overhangs the coarse OSM field edge.
        if farm_rings and any(point_in_ring(xr, zr, ring) for ring in farm_rings):
            farm_dropped += 1
            continue
        if wood_rings and not any(point_in_ring(xr, zr, ring) for ring in wood_rings):
            if open_core is not None:
                y0, y1 = max(0, py - open_core_box), min(h, py + open_core_box + 1)
                x0, x1 = max(0, px - open_core_box), min(w, px + open_core_box + 1)
                frac = float(open_core[y0:y1, x0:x1].mean())
            else:
                y0, y1 = max(0, py - dark_box), min(h, py + dark_box + 1)
                x0, x1 = max(0, px - dark_box), min(w, px + dark_box + 1)
                frac = float(dark[y0:y1, x0:x1].mean())
            if frac < args.open_dark_frac:
                open_dropped += 1
                continue
            open_kept += 1
        edt_m = float(dist[py, px]) * mpp
        radius = min(max_r, max(1.6, edt_m * 1.15))
        # One tree per isolated crown blob; dense forest gets points spaced by crown size.
        spacing_px = max(1.2 / mpp, radius * args.spacing_factor / mpp)
        cv2.circle(blocked, (int(px), int(py)), int(round(spacing_px)), 255, -1)
        jitter = ((int(px) * 73856093) ^ (int(py) * 19349663)) & 1023
        r = radius * (0.88 + 0.24 * jitter / 1023.0)
        height = 3.2 + r * 2.1 + 2.2 * (((jitter >> 3) & 255) / 255.0)
        # Conifers every 7th jitter class (forest look, matches trees.py ~14%).
        variant = 1 if (jitter % 7) == 0 else 0
        trees.append((x, z, r, height, variant))
    if args.open_dark_frac > 0:
        print(f'open-area filter: kept {open_kept}, dropped {open_dropped}, farmland dropped {farm_dropped}')
    print(f'sand dropped: {sand_dropped}')
    print(f'trees detected: {len(trees)}')

    # --- Preview ------------------------------------------------------------
    if args.mask_out:
        vis = rgb.copy()
        vis[mask > 0] = (0.55 * vis[mask > 0] + 0.45 * np.array([0, 255, 80])).astype(np.uint8)
        Image.fromarray(vis).save(args.mask_out)
        print('mask preview ->', args.mask_out)
    if args.preview:
        vis = rgb.copy()
        for x, z, r, height, variant in trees:
            px, py = to_px(x, z)
            col = (255, 40, 40) if variant == 0 else (255, 190, 40)
            cv2.circle(vis, (int(round(px)), int(round(py))), max(2, int(round(r / mpp))), col, max(1, int(round(1.0 / mpp))))
        Image.fromarray(vis).save(args.preview)
        print('tree preview ->', args.preview)
    if args.dry_run:
        return

    # --- Merge into trees.json ---------------------------------------------
    trees_path = Path(args.trees)
    data = json.loads(trees_path.read_text(encoding='utf-8'))
    kept = []
    removed = 0
    for t in data['trees']:
        if xmin <= t[0] <= xmax and zmin <= t[1] <= zmax:
            removed += 1
        else:
            kept.append(t)
    for x, z, r, height, variant in trees:
        kept.append([round(x, 1), round(z, 1), round(r, 1), round(height, 1), variant])
    data['trees'] = kept
    data['count'] = len(kept)
    data['source'] = (
        'tree crowns detected on Yandex satellite z18 (village) and Google satellite z19 '
        '(square-by-square retrace), point-packed by canopy distance transform'
    )
    trees_path.write_text(json.dumps(data, separators=(',', ':')), encoding='utf-8')
    print(f'replaced {removed} old trees with {len(trees)} new; total {len(kept)} -> {trees_path}')


if __name__ == '__main__':
    main()
