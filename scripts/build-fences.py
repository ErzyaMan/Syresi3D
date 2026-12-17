"""Reconstruct front-yard fences from house footprints and the street network.

There is no cadastral or OSM fence data for Syresi, so each house gets one
straight 1.7 m fence panel between its footprint and the nearest street it
faces, parallel to that street. Segments that would land on another building,
on a carriageway or in water are skipped. Output: src/data/fences.json in
local metres (x east, z south from the village centre).

Usage:
  python scripts/build-fences.py
"""

from __future__ import annotations

import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CENTER = (55.0730777, 46.4077069)
M_LAT = 111320.0
M_LON = 111320.0 * math.cos(math.radians(CENTER[0]))
STREETS = {"tertiary", "unclassified", "residential", "service"}


def project(lat: float, lon: float) -> tuple[float, float]:
    return ((lon - CENTER[1]) * M_LON, (CENTER[0] - lat) * M_LAT)


def ring_area(ring: list[tuple[float, float]]) -> float:
    a = 0.0
    for i in range(len(ring)):
        x1, z1 = ring[i]
        x2, z2 = ring[(i + 1) % len(ring)]
        a += x1 * z2 - x2 * z1
    return abs(a) / 2


def point_in_ring(x: float, z: float, ring: list[tuple[float, float]]) -> bool:
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, zi = ring[i]
        xj, zj = ring[j]
        if (zi > z) != (zj > z) and x < (xj - xi) * (z - zi) / (zj - zi) + xi:
            inside = not inside
        j = i
    return inside


def nearest_on_segments(px: float, pz: float, segs: list[tuple[float, float, float, float, float, float]]):
    best = None
    for x0, z0, x1, z1, ux, uz in segs:
        dx, dz = x1 - x0, z1 - z0
        l2 = dx * dx + dz * dz
        if l2 < 1e-9:
            continue
        t = max(0.0, min(1.0, ((px - x0) * dx + (pz - z0) * dz) / l2))
        qx, qz = x0 + dx * t, z0 + dz * t
        d = math.hypot(px - qx, pz - qz)
        if best is None or d < best[0]:
            best = (d, qx, qz, ux, uz)
    return best


def main() -> None:
    village = json.loads((ROOT / "src/data/village.json").read_text(encoding="utf-8"))
    street_segs = []
    for road in village["roads"]:
        if road["highway"] not in STREETS:
            continue
        pts = [project(lat, lon) for lat, lon in road["line"]]
        for i in range(len(pts) - 1):
            x0, z0 = pts[i]
            x1, z1 = pts[i + 1]
            L = math.hypot(x1 - x0, z1 - z0)
            if L > 0.5:
                street_segs.append((x0, z0, x1, z1, (x1 - x0) / L, (z1 - z0) / L))

    buildings = []
    for b in village["buildings"]:
        ring = [project(lat, lon) for lat, lon in b["ring"]]
        if len(ring) > 1 and ring[0] == ring[-1]:
            ring = ring[:-1]
        if len(ring) < 3:
            continue
        cx = sum(p[0] for p in ring) / len(ring)
        cz = sum(p[1] for p in ring) / len(ring)
        buildings.append((b, ring, cx, cz, ring_area(ring)))

    waters = []
    for wa in village["waterAreas"]:
        for ring in wa["rings"]:
            pts = [project(lat, lon) for lat, lon in ring]
            xs = [p[0] for p in pts]
            zs = [p[1] for p in pts]
            waters.append((min(xs), max(xs), min(zs), max(zs), pts))

    def in_water(x: float, z: float) -> bool:
        for x0, x1, z0, z1, ring in waters:
            if x0 <= x <= x1 and z0 <= z <= z1 and point_in_ring(x, z, ring):
                return True
        return False

    def hits_building(x: float, z: float, own) -> bool:
        for other, ring, _, _, _ in buildings:
            if other is own:
                continue
            if point_in_ring(x, z, ring):
                return True
        return False

    segments = []
    for b, ring, cx, cz, area in buildings:
        if b.get("kind") == "church" or area < 18 or area > 260:
            continue
        near = nearest_on_segments(cx, cz, street_segs)
        if near is None:
            continue
        dist, qx, qz, ux, uz = near
        if not (5.0 <= dist <= 30.0):
            continue
        nx, nz = (qx - cx) / dist, (qz - cz) / dist
        tx, tz = -nz, nx
        # Footprint extents along the street tangent and toward the street.
        along = [(x - cx) * tx + (z - cz) * tz for x, z in ring]
        toward = [(x - cx) * nx + (z - cz) * nz for x, z in ring]
        half_len = max(3.0, min(9.0, (max(along) - min(along)) / 2 + 1.5))
        offset = max(toward) + 4.0
        fx, fz = cx + nx * offset, cz + nz * offset
        if offset + 1.0 >= dist - 2.0:
            offset = max(max(toward) + 1.5, dist - 5.0)
            fx, fz = cx + nx * offset, cz + nz * offset
        x0, z0 = fx - tx * half_len, fz - tz * half_len
        x1, z1 = fx + tx * half_len, fz + tz * half_len
        pts = [(x0, z0), ((x0 + x1) / 2, (z0 + z1) / 2), (x1, z1)]
        if any(in_water(x, z) or hits_building(x, z, b) for x, z in pts):
            continue
        # Keep clear of every carriageway.
        if any(nearest_on_segments(x, z, street_segs)[0] < 3.5 for x, z in (pts[0], pts[2])):
            continue
        segments.append([round(x0, 1), round(z0, 1), round(x1, 1), round(z1, 1)])

    payload = {
        "source": "front-yard fence panels reconstructed from house footprints facing the nearest street (no cadastral fence data available); local metres x east, z south",
        "height": 1.7,
        "segments": segments,
    }
    out = ROOT / "src/data/fences.json"
    out.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"fences: {len(segments)} segments -> {out}")


if __name__ == "__main__":
    main()
