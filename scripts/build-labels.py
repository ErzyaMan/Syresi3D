"""Build src/data/labels.json: names of rivers, lakes, streets and landmarks.

Sources: OSM names already present in src/data/village.json (roads, water,
streams, church). Coordinates are projected into the local x/z metric frame.
Labels are rendered as an HTML overlay in the 3D scene (src/scene/labels.ts).

Usage:
  python scripts/build-labels.py --village src/data/village.json --out src/data/labels.json
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

CENTER = (55.0730777, 46.4077069)
METERS_PER_DEG_LAT = 111320.0
METERS_PER_DEG_LON = 111320.0 * math.cos(math.radians(CENTER[0]))


def project(lat: float, lon: float) -> tuple[float, float]:
    return ((lon - CENTER[1]) * METERS_PER_DEG_LON, (CENTER[0] - lat) * METERS_PER_DEG_LAT)


def polyline_length(pts: list[tuple[float, float]]) -> float:
    return sum(math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]) for i in range(len(pts) - 1))


def point_at(pts: list[tuple[float, float]], frac: float) -> tuple[float, float, float]:
    """Point at a fraction of the polyline length and the tangent angle (radians, screen-friendly)."""
    total = polyline_length(pts)
    target = max(0.0, min(1.0, frac)) * total
    acc = 0.0
    for i in range(len(pts) - 1):
        dx = pts[i + 1][0] - pts[i][0]
        dz = pts[i + 1][1] - pts[i][1]
        seg = math.hypot(dx, dz)
        if seg > 1e-6 and acc + seg >= target:
            t = (target - acc) / seg
            angle = math.atan2(dz, dx)
            if angle > math.pi / 2:
                angle -= math.pi
            elif angle <= -math.pi / 2:
                angle += math.pi
            return pts[i][0] + dx * t, pts[i][1] + dz * t, angle
        acc += seg
    return pts[-1][0], pts[-1][1], 0.0


def centroid(pts: list[tuple[float, float]]) -> tuple[float, float]:
    return sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)


def point_in_ring(x: float, z: float, ring: list[tuple[float, float]]) -> bool:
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


def dist_to_ring(x: float, z: float, ring: list[tuple[float, float]]) -> float:
    best = float("inf")
    n = len(ring)
    for i in range(n):
        x0, z0 = ring[i]
        x1, z1 = ring[(i + 1) % n]
        dx, dz = x1 - x0, z1 - z0
        seg2 = dx * dx + dz * dz
        t = 0.0 if seg2 < 1e-12 else max(0.0, min(1.0, ((x - x0) * dx + (z - z0) * dz) / seg2))
        d = math.hypot(x - (x0 + dx * t), z - (z0 + dz * t))
        if d < best:
            best = d
    return best


def polygon_centroid(ring: list[tuple[float, float]]) -> tuple[float, float]:
    a = 0.0
    cx = 0.0
    cz = 0.0
    n = len(ring)
    for i in range(n):
        x0, z0 = ring[i]
        x1, z1 = ring[(i + 1) % n]
        cr = x0 * z1 - x1 * z0
        a += cr
        cx += (x0 + x1) * cr
        cz += (z0 + z1) * cr
    if abs(a) < 1e-9:
        return centroid(ring)
    return cx / (3.0 * a), cz / (3.0 * a)


def interior_point(
    ring: list[tuple[float, float]], holes: list[list[tuple[float, float]]] | None = None
) -> tuple[float, float]:
    """Point on water: polygon centroid when it sits well inside the banks,
    otherwise the grid sample with the largest clearance from the banks."""
    holes = holes or []

    def ok(x: float, z: float) -> bool:
        return point_in_ring(x, z, ring) and not any(point_in_ring(x, z, h) for h in holes)

    cx, cz = polygon_centroid(ring)
    xs = [p[0] for p in ring]
    zs = [p[1] for p in ring]
    step = max(1.0, max(max(xs) - min(xs), max(zs) - min(zs)) / 120.0)
    best = None
    best_d = -1.0
    z = min(zs) + step / 2
    while z < max(zs):
        x = min(xs) + step / 2
        while x < max(xs):
            if ok(x, z):
                d = dist_to_ring(x, z, ring)
                for h in holes:
                    d = min(d, dist_to_ring(x, z, h))
                if d > best_d:
                    best_d = d
                    best = (x, z)
            x += step
        z += step
    if ok(cx, cz) and dist_to_ring(cx, cz, ring) >= 0.5 * best_d:
        return cx, cz
    if best is not None:
        return best
    return cx, cz


def ring_label_point(
    ring: list[tuple[float, float]], frac: float, holes: list[list[tuple[float, float]]] | None = None
) -> tuple[float, float]:
    """Point at arc-length fraction `frac` of a bank ring, moved inward along the
    bank normal to the centre of the channel (largest clearance from the banks)."""
    holes = holes or []
    n = len(ring)
    per = [
        math.hypot(ring[(i + 1) % n][0] - ring[i][0], ring[(i + 1) % n][1] - ring[i][1])
        for i in range(n)
    ]
    total = sum(per)
    target = max(0.0, min(1.0, frac)) * total
    acc = 0.0
    px = pz = tx = tz = 0.0
    for i in range(n):
        if acc + per[i] >= target and per[i] > 1e-9:
            t = (target - acc) / per[i]
            x0, z0 = ring[i]
            x1, z1 = ring[(i + 1) % n]
            px, pz = x0 + (x1 - x0) * t, z0 + (z1 - z0) * t
            tx, tz = (x1 - x0) / per[i], (z1 - z0) / per[i]
            break
        acc += per[i]

    def ok(x: float, z: float) -> bool:
        return point_in_ring(x, z, ring) and not any(point_in_ring(x, z, h) for h in holes)

    nx, nz = tz, -tx
    if not ok(px + 3.0 * nx, pz + 3.0 * nz):
        nx, nz = -nx, -nz
    best = (px, pz)
    best_d = -1.0
    s = 3.0
    while s <= 120.0:
        x, z = px + s * nx, pz + s * nz
        if ok(x, z):
            d = dist_to_ring(x, z, ring)
            for h in holes:
                d = min(d, dist_to_ring(x, z, h))
            if d > best_d:
                best_d = d
                best = (x, z)
        s += 3.0
    return best


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--village", default="src/data/village.json")
    ap.add_argument("--water", default="", help="extra floodplain water JSON (default: water.json next to village)")
    ap.add_argument("--out", default="src/data/labels.json")
    args = ap.parse_args()
    village = json.loads(Path(args.village).read_text(encoding="utf-8"))
    water_path = Path(args.water) if args.water else Path(args.village).with_name("water.json")
    extra_water = json.loads(water_path.read_text(encoding="utf-8")) if water_path.exists() else {"areas": []}
    replaced = set(extra_water.get("replaces", []))
    labels: list[dict] = []

    # Village name at the centre of the built-up area.
    xs, zs = [], []
    for b in village["buildings"]:
        ring = [project(lat, lon) for lat, lon in b["ring"]]
        cx, cz = centroid(ring)
        xs.append(cx)
        zs.append(cz)
    labels.append({
        "id": "place-syresi",
        "kind": "place",
        "text": "Сыреси",
        "x": round(sum(xs) / len(xs), 1),
        "z": round(sum(zs) / len(zs) - 120, 1),
        "minDist": 350,
        "maxDist": 12000,
        "priority": 100,
        "size": "large",
    })

    # Church landmark.
    for b in village["buildings"]:
        if b.get("kind") == "church":
            ring = [project(lat, lon) for lat, lon in b["ring"]]
            cx, cz = centroid(ring)
            labels.append({
                "id": "poi-church",
                "kind": "poi",
                "text": b.get("name") or "Церковь",
                "x": round(cx, 1),
                "z": round(cz, 1),
                "minDist": 0,
                "maxDist": 2600,
                "priority": 90,
                "size": "normal",
            })

    # Named streets: one or two labels along the named way.
    seen_streets: dict[str, list[tuple[float, float]]] = {}
    for road in village["roads"]:
        name = road.get("name")
        if not name:
            continue
        pts = [project(lat, lon) for lat, lon in road["line"]]
        labels.append({
            "id": f"street-{road['id']}",
            "kind": "street",
            "text": name,
            "x": 0,
            "z": 0,
            "line": [[round(x, 1), round(z, 1)] for x, z in pts],
            "frac": 0.5,
            "minDist": 0,
            "maxDist": 1900,
            "priority": 50,
            "size": "small",
        })
        seen_streets.setdefault(name, []).extend(pts)

    def building_centroid(bid: int) -> tuple[float, float]:
        for b in village["buildings"]:
            if b["id"] == bid:
                ring = [project(lat, lon) for lat, lon in b["ring"]]
                return centroid(ring)
        raise SystemExit(f"building {bid} not found in {args.village}")

    # School landmark (OSM building 397063196, two storeys, name added locally).
    sx, sz = building_centroid(397063196)
    labels.append({
        "id": "poi-school",
        "kind": "poi",
        "text": "Школа",
        "x": round(sx, 1),
        "z": round(sz, 1),
        "minDist": 0,
        "maxDist": 2600,
        "priority": 85,
        "size": "normal",
    })

    # Landmarks reported by residents and checked against Google satellite
    # imagery; most are not tagged in OSM. Fractions of the shared OSM
    # building 397063197 are laid out left to right (west to east).
    old_club = building_centroid(1175000212)
    kindergarten = building_centroid(1175000199)
    shop = building_centroid(1175000234)
    local_pois = [
        ("poi-old-club", "Старый клуб", old_club[0], old_club[1], 68, 1500, "normal"),
        ("poi-administration", "Администрация", 578.8, 425.8, 66, 1400, "normal"),
        ("poi-medpunkt", "Медпункт", 586.7, 430.1, 64, 1400, "normal"),
        ("poi-shop-east", "Магазин", 552.4, 400.7, 65, 1400, "normal"),
        ("poi-village-club", "Сельский клуб", 544.6, 395.3, 63, 1400, "normal"),
        ("poi-fire-station", "Пожарная часть", 536.8, 389.9, 62, 1400, "small"),
        ("poi-kindergarten", "Детский сад", kindergarten[0], kindergarten[1], 60, 1400, "normal"),
        ("poi-shop", "Магазин", shop[0], shop[1], 58, 1200, "normal"),
        ("poi-wwii-monument", "Памятник ВОВ", 477.0, 420.8, 57, 1200, "normal"),
        ("poi-bus-stop", "Остановка", 490.6, 384.2, 56, 1100, "small"),
        ("poi-playground", "Детская площадка", 496.4, 372.4, 54, 1100, "small"),
    ]
    for pid, text, x, z, priority, max_dist, size in local_pois:
        labels.append({
            "id": pid,
            "kind": "poi",
            "text": text,
            "x": round(x, 1),
            "z": round(z, 1),
            "minDist": 0,
            "maxDist": max_dist,
            "priority": priority,
            "size": size,
        })

    # Kalya bridge: road 337559896 crosses stream 337559877.
    bridge_road = next((r for r in village["roads"] if r["id"] == 337559896), None)
    bridge_stream = next((s for s in village["streams"] if s["id"] == 337559877), None)
    if bridge_road and bridge_stream:
        road_pts = [project(lat, lon) for lat, lon in bridge_road["line"]]
        stream_pts = [project(lat, lon) for lat, lon in bridge_stream["line"]]
        hit = None
        for i in range(len(road_pts) - 1):
            a, b = road_pts[i], road_pts[i + 1]
            for j in range(len(stream_pts) - 1):
                c, d = stream_pts[j], stream_pts[j + 1]
                den = (b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0])
                if abs(den) < 1e-9:
                    continue
                t = ((c[0] - a[0]) * (d[1] - c[1]) - (c[1] - a[1]) * (d[0] - c[0])) / den
                u = ((c[0] - a[0]) * (b[1] - a[1]) - (c[1] - a[1]) * (b[0] - a[0])) / den
                if 0 <= t <= 1 and 0 <= u <= 1:
                    hit = (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
                    break
            if hit:
                break
        if hit:
            labels.append({
                "id": "poi-bridge-kalya",
                "kind": "poi",
                "text": "Мост через Калю",
                "x": round(hit[0], 1),
                "z": round(hit[1], 1),
                "minDist": 0,
                "maxDist": 2400,
                "priority": 75,
                "size": "normal",
            })

    # Unnamed ponds and oxbows inside the mapped area get a generic label.
    def ring_area(ring: list[tuple[float, float]]) -> float:
        return abs(sum(ring[i][0] * ring[(i + 1) % len(ring)][1] - ring[(i + 1) % len(ring)][0] * ring[i][1] for i in range(len(ring)))) / 2

    for water in village["waterAreas"]:
        if water["id"] in replaced or water.get("name") or len(water["rings"]) != 1:
            continue
        ring = [project(lat, lon) for lat, lon in water["rings"][0]]
        area = ring_area(ring)
        if area < 200:
            continue
        cx, cz = centroid(ring)
        oxbow = area >= 15000
        labels.append({
            "id": f"lake-unnamed-{water['id']}",
            "kind": "lake",
            "text": "Старица" if oxbow else "Пруд",
            "x": round(cx, 1),
            "z": round(cz, 1),
            "minDist": 0,
            "maxDist": 4200,
            "priority": 35,
            "size": "normal" if oxbow else "small",
        })

    # Extra water bodies traced from satellite outside OSM (local metre rings).
    for area in extra_water.get("areas", []):
        if area.get("name") or area.get("kind") == "river":
            continue
        ring = [(float(p[0]), float(p[1])) for p in area["ring"]]
        if len(ring) < 3:
            continue
        area_m2 = ring_area(ring + [ring[0]])
        if area_m2 < 200:
            continue
        cx, cz = interior_point(ring)
        oxbow = area.get("kind") == "oxbow" or area_m2 >= 15000
        labels.append({
            "id": f"lake-unnamed-{area['id']}",
            "kind": "lake",
            "text": "Старица" if oxbow else "Пруд",
            "x": round(cx, 1),
            "z": round(cz, 1),
            "minDist": 0,
            "maxDist": 4200,
            "priority": 35,
            "size": "normal" if oxbow else "small",
        })

    # Named water bodies (lakes, oxbows, backwaters).
    for water in village["waterAreas"]:
        if water["id"] in replaced:
            continue
        name = water.get("name")
        if not name:
            continue
        rings = [[project(lat, lon) for lat, lon in ring] for ring in water["rings"]]
        main_ring = max(rings, key=len)
        cx, cz = centroid(main_ring)
        labels.append({
            "id": f"lake-{water['id']}",
            "kind": "lake",
            "text": name,
            "x": round(cx, 1),
            "z": round(cz, 1),
            "minDist": 0,
            "maxDist": 4200,
            "priority": 60,
            "size": "normal",
        })

    # Named traced water bodies and river names repeated along the channel.
    for area in extra_water.get("areas", []):
        name = area.get("name")
        ring = [(float(p[0]), float(p[1])) for p in area["ring"]]
        if not name or len(ring) < 3:
            continue
        if area.get("kind") == "river":
            holes = [
                [(float(p[0]), float(p[1])) for p in isl["ring"]]
                for isl in extra_water.get("islands", [])
                if isl.get("area") == area["id"]
            ]
            rid = "sura" if area["id"] == "w-sura" else area["id"]
            for k, frac in enumerate((0.035, 0.11, 0.27, 0.45, 0.63, 0.82)):
                x, z = ring_label_point(ring, frac, holes)
                labels.append({
                    "id": f"river-{rid}-{k}",
                    "kind": "river",
                    "text": name,
                    "x": round(x, 1),
                    "z": round(z, 1),
                    "minDist": 0,
                    "maxDist": 9000,
                    "priority": 80,
                    "size": "large",
                })
            continue
        cx, cz = interior_point(ring)
        labels.append({
            "id": f"lake-{area['id']}",
            "kind": "lake",
            "text": name,
            "x": round(cx, 1),
            "z": round(cz, 1),
            "minDist": 0,
            "maxDist": 4200,
            "priority": 60,
            "size": "normal",
        })

    # Streams and small rivers: place labels on the stretch that crosses the
    # village core (ways run far beyond the map edge, so clip to the core box).
    core_x0, core_x1, core_z0, core_z1 = -1300.0, 1500.0, -1200.0, 1500.0
    stream_ways: dict[str, list[list[tuple[float, float]]]] = {}
    for stream in village["streams"]:
        name = stream.get("name")
        if not name:
            continue
        pts = [project(lat, lon) for lat, lon in stream["line"]]
        stream_ways.setdefault(name, []).append(pts)
    for name, ways in stream_ways.items():
        best: list[tuple[float, float]] = []
        best_len = 0.0
        for pts in ways:
            clipped = [p for p in pts if core_x0 <= p[0] <= core_x1 and core_z0 <= p[1] <= core_z1]
            if len(clipped) >= 2:
                # Include the original end points so the sub-line spans the core.
                i0 = pts.index(clipped[0])
                i1 = pts.index(clipped[-1])
                sub = pts[i0:i1 + 1]
                length = polyline_length(sub)
                if length > best_len:
                    best_len, best = length, sub
        if best_len < 25.0:
            # Fall back to the middle of the longest way.
            best = max(ways, key=polyline_length)
        for k, frac in enumerate((0.5,) if best_len < 700 else (0.3, 0.7)):
            x, z, angle = point_at(best, frac)
            labels.append({
                "id": f"stream-{name}-{k}",
                "kind": "stream",
                "text": name,
                "x": round(x, 1),
                "z": round(z, 1),
                "minDist": 0,
                "maxDist": 2600,
                "priority": 45,
                "size": "small",
                "angleHint": round(angle, 3),
            })

    payload = {
        "source": "OSM names (roads, water areas, streams, church) projected to local x/z; rendered as HTML overlay labels",
        "labels": labels,
    }
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"labels: {len(labels)} -> {out}")
    for item in labels:
        print(f"  {item['kind']:7} {item['text']} at ({item['x']}, {item['z']})")


if __name__ == "__main__":
    main()
