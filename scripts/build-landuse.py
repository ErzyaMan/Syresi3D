"""Extract land-use polygons (fields, woods, wetlands, village land) from an OSM map extract.

Reads data/raw/map_full.xml (api.openstreetmap.org/api/0.6/map call around the
village) and writes src/data/landuse.json with local metre coordinates.

Usage:
  python scripts/build-landuse.py --raw data/raw/map_full.xml --out src/data/landuse.json
"""

from __future__ import annotations

import argparse
import json
import math
import xml.etree.ElementTree as ET
from pathlib import Path

CENTER = (55.0730777, 46.4077069)
METERS_PER_DEG_LAT = 111320.0
METERS_PER_DEG_LON = 111320.0 * math.cos(math.radians(CENTER[0]))

KINDS = ("farmland", "residential", "farmyard", "cemetery", "wood", "wetland", "scrub", "grassland")


def project(lat: float, lon: float) -> tuple[float, float]:
    return ((lon - CENTER[1]) * METERS_PER_DEG_LON, (CENTER[0] - lat) * METERS_PER_DEG_LAT)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw", default="data/raw/map_full.xml")
    ap.add_argument("--out", default="src/data/landuse.json")
    args = ap.parse_args()

    root = ET.parse(args.raw).getroot()
    nodes = {n.get("id"): (float(n.get("lat")), float(n.get("lon"))) for n in root.findall("node")}

    areas = []
    for way in root.findall("way"):
        tags = {t.get("k"): t.get("v") for t in way.findall("tag")}
        kind = tags.get("landuse") or tags.get("natural")
        if kind not in KINDS:
            continue
        refs = [nd.get("ref") for nd in way.findall("nd")]
        if len(refs) < 4 or refs[0] != refs[-1]:
            continue  # only closed polygons
        if any(r not in nodes for r in refs):
            continue
        ring = [project(*nodes[r]) for r in refs[:-1]]  # drop closing duplicate
        if len(ring) < 3:
            continue
        # Signed area to drop degenerate polygons.
        s = 0.0
        for i in range(len(ring)):
            x0, z0 = ring[i]
            x1, z1 = ring[(i + 1) % len(ring)]
            s += x0 * z1 - x1 * z0
        if abs(s) / 2 < 100:  # < 100 m^2
            continue
        entry = {
            "id": f"way/{way.get('id')}",
            "kind": kind,
            "ring": [[round(x, 1), round(z, 1)] for x, z in ring],
        }
        if tags.get("name"):
            entry["name"] = tags["name"]
        areas.append(entry)

    counts: dict[str, int] = {}
    for a in areas:
        counts[a["kind"]] = counts.get(a["kind"], 0) + 1
    payload = {
        "source": "OpenStreetMap landuse/natural polygons via api.openstreetmap.org/api/0.6/map, local metres",
        "count": len(areas),
        "kinds": counts,
        "areas": areas,
    }
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"landuse areas: {len(areas)} {counts} -> {out} ({out.stat().st_size / 1024:.0f} kB)")


if __name__ == "__main__":
    main()
