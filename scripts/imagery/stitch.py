"""Stitch downloaded Yandex tiles into one georeferenced image.

Usage:
  python scripts/imagery/stitch.py --zoom 18 --x0 164844 --x1 164893 \
      --y0 83035 --y1 83082 --dir data/imagery --out data/imagery/ya18_region.jpg
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image

from yandex import tile_x_to_lon, tile_y_to_lat

TILE = 256


def stitch(z: int, x0: int, x1: int, y0: int, y1: int, tile_dir: Path,
           out: Path, quality: int = 90) -> dict:
    width = (x1 - x0) * TILE
    height = (y1 - y0) * TILE
    canvas = np.zeros((height, width, 3), dtype=np.uint8)
    missing = 0
    for ty in range(y0, y1):
        for tx in range(x0, x1):
            path = tile_dir / f"z{z}" / str(tx) / f"{ty}.jpg"
            if not path.exists():
                missing += 1
                continue
            try:
                img = np.asarray(Image.open(path).convert("RGB"), dtype=np.uint8)
            except Exception:
                missing += 1
                continue
            if img.shape[:2] != (TILE, TILE):
                missing += 1
                continue
            px = (tx - x0) * TILE
            py = (ty - y0) * TILE
            canvas[py:py + TILE, px:px + TILE] = img
    out.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(canvas).save(out, quality=quality, subsampling=1)
    meta = {
        "zoom": z,
        "x0": x0,
        "x1": x1,
        "y0": y0,
        "y1": y1,
        "width": width,
        "height": height,
        "west": tile_x_to_lon(x0, z),
        "east": tile_x_to_lon(x1, z),
        "north": tile_y_to_lat(y0, z),
        "south": tile_y_to_lat(y1, z),
        "missingTiles": missing,
    }
    out.with_suffix(".json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    print(f"stitched {width}x{height}, missing {missing} -> {out}")
    return meta


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--zoom", type=int, required=True)
    ap.add_argument("--x0", type=int, required=True)
    ap.add_argument("--x1", type=int, required=True)
    ap.add_argument("--y0", type=int, required=True)
    ap.add_argument("--y1", type=int, required=True)
    ap.add_argument("--dir", default="data/imagery")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    stitch(args.zoom, args.x0, args.x1, args.y0, args.y1, Path(args.dir), Path(args.out))


if __name__ == "__main__":
    main()
