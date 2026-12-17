"""On-demand tile mosaic reader for downloaded Yandex satellite tiles.

Loads only the tiles intersecting a lat/lon bounding box and returns a uint8
RGB array plus its pixel origin in global tile-pixel coordinates at zoom z.
Keeps memory low compared with stitching the whole region.

Usage (example):
  from tiles import read_region, lonlat_to_local_px
  rgb, ox, oy = read_region(19, south, west, north, east, Path("data/imagery"))
"""

from __future__ import annotations

import math
from pathlib import Path

import numpy as np
from PIL import Image

from yandex import lat_to_tile_y, lon_to_tile_x

TILE = 256


def read_region(z: int, south: float, west: float, north: float, east: float,
                tile_dir: Path) -> tuple[np.ndarray, float, float]:
    """Return (rgb, origin_px_x, origin_px_y) covering the bbox at zoom z.

    Pixels are in global tile-pixel space: px = lon_to_tile_x(lon, z) * 256.
    Tiles that are missing stay black; callers can check coverage separately.
    """
    fx0 = lon_to_tile_x(west, z)
    fx1 = lon_to_tile_x(east, z)
    fy0 = lat_to_tile_y(north, z)
    fy1 = lat_to_tile_y(south, z)
    tx0, tx1 = int(math.floor(fx0)), int(math.floor(fx1))
    ty0, ty1 = int(math.floor(fy0)), int(math.floor(fy1))
    px0 = tx0 * TILE
    py0 = ty0 * TILE
    width = (tx1 - tx0 + 1) * TILE
    height = (ty1 - ty0 + 1) * TILE
    canvas = np.zeros((height, width, 3), dtype=np.uint8)
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            path = tile_dir / f"z{z}" / str(tx) / f"{ty}.jpg"
            if not path.exists():
                continue
            try:
                img = np.asarray(Image.open(path).convert("RGB"), dtype=np.uint8)
            except Exception:
                continue
            if img.shape[:2] != (TILE, TILE):
                continue
            x = (tx - tx0) * TILE
            y = (ty - ty0) * TILE
            canvas[y:y + TILE, x:x + TILE] = img
    return canvas, float(px0), float(py0)


def lonlat_px(z: int, lat: float, lon: float, ox: float, oy: float) -> tuple[float, float]:
    """Lat/lon -> local pixel coordinates inside a region returned by read_region."""
    return lon_to_tile_x(lon, z) * TILE - ox, lat_to_tile_y(lat, z) * TILE - oy


def region_for_lonlat(z: int, lat: float, lon: float, half_m: float,
                      tile_dir: Path) -> tuple[np.ndarray, float, float] | None:
    """Read a square tile-aligned region of roughly +/- half_m metres around a point."""
    dlat = half_m / 111320.0
    dlon = half_m / (111320.0 * math.cos(math.radians(lat)))
    return read_region(z, lat - dlat, lon - dlon, lat + dlat, lon + dlon, tile_dir)


def has_tiles(z: int, lat: float, lon: float, tile_dir: Path) -> bool:
    tx = int(math.floor(lon_to_tile_x(lon, z)))
    ty = int(math.floor(lat_to_tile_y(lat, z)))
    return (tile_dir / f"z{z}" / str(tx) / f"{ty}.jpg").exists()
