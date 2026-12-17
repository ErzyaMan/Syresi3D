"""Yandex satellite tile helpers.

Yandex satellite tiles use ellipsoidal Mercator (EPSG:3395 formulas) mapped onto
the standard 2^z x 2^z world square, so tile y differs from Web Mercator by
~3.7 tiles at z=12 near 55 N. Verified against OSM building outlines.

Usage:
  python scripts/imagery/yandex.py --zoom 18 --south 55.050 --west 46.380 \
      --north 55.086 --east 46.445 --out data/imagery
"""

from __future__ import annotations

import argparse
import math
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

E = 0.0818191908426215
TILE_URL = "https://core-sat.maps.yandex.net/tiles?l=sat&v=3.1285&x={x}&y={y}&z={z}&lang=ru_RU"
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0 Safari/537.36"
    ),
    "Referer": "https://yandex.ru/maps/",
}


def lon_to_tile_x(lon: float, z: int) -> float:
    return (lon + 180.0) / 360.0 * (1 << z)


def lat_to_tile_y(lat: float, z: int) -> float:
    phi = math.radians(lat)
    s = math.sin(phi)
    y = math.log(math.tan(math.pi / 4 + phi / 2)) + E / 2 * math.log((1 - E * s) / (1 + E * s))
    return (0.5 - y / (2 * math.pi)) * (1 << z)


def tile_x_to_lon(x: float, z: int) -> float:
    return x / (1 << z) * 360.0 - 180.0


def tile_y_to_lat(y: float, z: int) -> float:
    n = 1 << z
    # Inverse of lat_to_tile_y, solved by fixed-point iteration (converges in a few steps).
    value = (0.5 - y / n) * 2 * math.pi
    phi = math.atan(math.sinh(value))
    for _ in range(8):
        s = math.sin(phi)
        phi = math.atan(math.sinh(value - E / 2 * math.log((1 - E * s) / (1 + E * s))))
    return math.degrees(phi)


def tile_range(south: float, west: float, north: float, east: float, z: int) -> tuple[int, int, int, int]:
    x0 = math.floor(lon_to_tile_x(west, z))
    x1 = math.floor(lon_to_tile_x(east - 1e-12, z)) + 1
    y0 = math.floor(lat_to_tile_y(north, z))
    y1 = math.floor(lat_to_tile_y(south, z)) + 1
    return x0, x1, y0, y1


def fetch_tile(x: int, y: int, z: int, dest: Path) -> bool:
    if dest.exists() and dest.stat().st_size > 2000:
        return True
    url = TILE_URL.format(x=x, y=y, z=z)
    for attempt in range(6):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=30) as resp:
                data = resp.read()
            if len(data) > 2000:
                dest.write_bytes(data)
                return True
        except Exception:
            pass
        time.sleep(0.4 * (attempt + 1))
    return False


def download_region(south: float, west: float, north: float, east: float, z: int, out: Path,
                    workers: int = 6, pause: float = 0.03) -> tuple[int, int, int, int]:
    x0, x1, y0, y1 = tile_range(south, west, north, east, z)
    jobs = [(x, y) for y in range(y0, y1) for x in range(x0, x1)]
    print(f"tiles z={z}: x {x0}..{x1 - 1}, y {y0}..{y1 - 1} = {len(jobs)} tiles")

    def work(job: tuple[int, int]) -> bool:
        x, y = job
        dest = out / f"z{z}" / str(x) / f"{y}.jpg"
        dest.parent.mkdir(parents=True, exist_ok=True)
        time.sleep(pause)
        return fetch_tile(x, y, z, dest)

    failed = []
    with ThreadPoolExecutor(max_workers=workers) as pool:
        for (x, y), ok in zip(jobs, pool.map(work, jobs)):
            if not ok:
                failed.append((x, y))
    if failed:
        print(f"failed tiles: {len(failed)}: {failed[:10]}")
    good = sum(
        1
        for y in range(y0, y1)
        for x in range(x0, x1)
        if (out / f"z{z}" / str(x) / f"{y}.jpg").exists()
        and (out / f"z{z}" / str(x) / f"{y}.jpg").stat().st_size > 2000
    )
    print(f"downloaded {good}/{len(jobs)} tiles")
    return x0, x1, y0, y1


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--zoom", type=int, default=18)
    ap.add_argument("--south", type=float, required=True)
    ap.add_argument("--west", type=float, required=True)
    ap.add_argument("--north", type=float, required=True)
    ap.add_argument("--east", type=float, required=True)
    ap.add_argument("--out", default="data/imagery")
    ap.add_argument("--workers", type=int, default=6)
    args = ap.parse_args()
    download_region(args.south, args.west, args.north, args.east, args.zoom, Path(args.out), args.workers)


if __name__ == "__main__":
    main()
