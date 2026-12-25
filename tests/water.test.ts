import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import terrainJson from '../src/data/terrain.json';
import villageJson from '../src/data/village.json';
import waterJson from '../src/data/water.json';
import landuseJson from '../src/data/landuse.json';
import { projectRing } from '../src/geo/project.ts';
import { createTerrain, type TerrainData } from '../src/geo/terrain.ts';
import { pointInRing } from '../src/model/ground.ts';
import type { LanduseData } from '../src/model/landuse.ts';
import {
  localToLatLon,
  mergeWaterAreas,
  type ExtraWaterArea,
  type ExtraWaterData,
} from '../src/model/water.ts';
import { buildVillage } from '../src/model/village.ts';
import { createWalkWorld } from '../src/game/world.ts';
import type { LatLon, Point, VillageData } from '../src/model/types.ts';

const village = villageJson as unknown as VillageData;
const extraWater = waterJson as unknown as ExtraWaterData;
const terrain = createTerrain(terrainJson as unknown as TerrainData);

// Work squares that hold traced water: oxbows in the floodplain square,
// row-1 floodplain squares, the south reach of the Sura and the east-bank rest.
const WATER_SQUARES = [
  { xmin: 2100, xmax: 2700, zmin: 200, zmax: 700 },
  { xmin: 2500, xmax: 4000, zmin: -2000, zmax: -1700 },
  { xmin: 2500, xmax: 4000, zmin: -1700, zmax: 2800 },
  { xmin: 4000, xmax: 5500, zmin: -2000, zmax: 2800 },
];

function ringArea(ring: Point[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x0, z0] = ring[i];
    const [x1, z1] = ring[(i + 1) % ring.length];
    sum += x0 * z1 - x1 * z0;
  }
  return Math.abs(sum) / 2;
}

function bounds(ring: Point[]): { minX: number; maxX: number; minZ: number; maxZ: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of ring) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  return { minX, maxX, minZ, maxZ };
}

function insideSquares(ring: Point[], tolerance = 0.01): boolean {
  return ring.every(([x, z]) =>
    WATER_SQUARES.some(
      (s) =>
        x >= s.xmin - tolerance &&
        x <= s.xmax + tolerance &&
        z >= s.zmin - tolerance &&
        z <= s.zmax + tolerance,
    ),
  );
}

function centroid(ring: Point[]): Point {
  let x = 0;
  let z = 0;
  for (const p of ring) {
    x += p[0];
    z += p[1];
  }
  return [x / ring.length, z / ring.length];
}

// Area centroid (works for crescent-shaped sandbars whose vertex mean lies outside).
function areaCentroid(ring: Point[]): Point {
  let a = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x0, z0] = ring[i];
    const [x1, z1] = ring[(i + 1) % ring.length];
    const cross = x0 * z1 - x1 * z0;
    a += cross;
    cx += (x0 + x1) * cross;
    cz += (z0 + z1) * cross;
  }
  a /= 2;
  return [cx / (6 * a), cz / (6 * a)];
}

// Point well inside `ring` (with a clearance margin) and outside every hole.
function interiorPoint(ring: Point[], holes: Point[][], margin = 2): Point {
  const b = bounds(ring);
  const step = Math.max(1, Math.min(10, Math.min(b.maxX - b.minX, b.maxZ - b.minZ) / 12));
  const wet = (x: number, z: number): boolean =>
    pointInRing([x, z], ring) && !holes.some((h) => pointInRing([x, z], h));
  for (let z = b.minZ + step / 2; z < b.maxZ; z += step) {
    for (let x = b.minX + step / 2; x < b.maxX; x += step) {
      if (
        wet(x, z) &&
        wet(x - margin, z) &&
        wet(x + margin, z) &&
        wet(x, z - margin) &&
        wet(x, z + margin)
      ) {
        return [x, z];
      }
    }
  }
  throw new Error('no interior point');
}

// Fraction of samples of `ring` that fall inside any of the projected rings.
// Sampling stays at 0.5 m for small ponds and coarsens for large lake rings so
// the check covers the whole outline without blowing the test time budget.
function fractionInside(ring: Point[], containers: Point[][]): number {
  const b = bounds(ring);
  const step = Math.max(0.5, Math.sqrt(((b.maxX - b.minX) * (b.maxZ - b.minZ)) / 60000));
  const half = step / 2;
  let inside = 0;
  let total = 0;
  for (let x = b.minX + half; x < b.maxX; x += step) {
    for (let z = b.minZ + half; z < b.maxZ; z += step) {
      const p: Point = [x, z];
      if (!pointInRing(p, ring)) continue;
      total++;
      if (
        containers.some((c) => {
          const cb = bounds(c);
          return x >= cb.minX && x <= cb.maxX && z >= cb.minZ && z <= cb.maxZ && pointInRing(p, c);
        })
      ) {
        inside++;
      }
    }
  }
  return total === 0 ? 0 : inside / total;
}

const replaced = new Set(extraWater.replaces ?? []);
const OSM_ACTIVE_IDS = new Set(village.waterAreas.filter((w) => !replaced.has(w.id)).map((w) => w.id));
const OSM_WATER = village.waterAreas
  .filter((w) => !replaced.has(w.id))
  .flatMap((w) => w.rings.map((r) => projectRing(r).slice(0, -1)));
const TRACED_HOLES = new Map<string, Point[][]>();
for (const island of extraWater.islands ?? []) {
  const list = TRACED_HOLES.get(island.area) ?? [];
  list.push(island.ring);
  TRACED_HOLES.set(island.area, list);
}

describe('traced floodplain water data', () => {
  it('lists the Sura channel, two forest lakes (Истокё, Култома) and four oxbow lakes with valid rings', () => {
    expect(extraWater.count).toBe(extraWater.areas.length);
    expect(extraWater.areas.length).toBe(7);
    expect(extraWater.kinds).toEqual({ river: 1, pond: 2, oxbow: 4 });
    const ids = new Set<string>();
    const counts: Record<string, number> = {};
    for (const area of extraWater.areas) {
      expect(ids.has(area.id), `duplicate id ${area.id}`).toBe(false);
      ids.add(area.id);
      const kind = area.kind ?? '';
      expect(['river', 'pond', 'oxbow'], `${area.id} kind`).toContain(kind);
      counts[kind] = (counts[kind] ?? 0) + 1;
      expect(area.ring.length, `${area.id} ring`).toBeGreaterThanOrEqual(8);
      for (const [x, z] of area.ring) {
        expect(Number.isFinite(x) && Number.isFinite(z), `${area.id} finite`).toBe(true);
      }
      expect(insideSquares(area.ring), `${area.id} outside water squares`).toBe(true);
      const areaM2 = ringArea(area.ring);
      if (kind === 'river') {
        expect(area.id).toBe('w-sura');
        expect(area.name).toBe('Сура');
        expect(area.ring.length).toBeGreaterThanOrEqual(500);
        expect(areaM2, `${area.id} area`).toBeGreaterThan(500000);
      } else if (kind === 'pond' && area.id === 'w-forest-pond') {
        expect(area.name).toBe('Истокё');
        expect(areaM2, `${area.id} area`).toBeGreaterThanOrEqual(5000);
        expect(areaM2, `${area.id} area`).toBeLessThanOrEqual(8000);
        const b = bounds(area.ring);
        expect(b.minX).toBeGreaterThanOrEqual(2688);
        expect(b.maxX).toBeLessThanOrEqual(2826);
        expect(b.minZ).toBeGreaterThanOrEqual(-1730);
        expect(b.maxZ).toBeLessThanOrEqual(-1632);
      } else if (kind === 'pond') {
        // Lake Kultoma is re-traced from the Google z19 water mask: its north
        // tip reaches z -1200 in q67 (OSM way/337559881 stopped at z -1163 by
        // the projection) and the south bays widen east of x 3176.
        expect(area.id).toBe('w-kultoma');
        expect(area.name).toBe('Култома');
        expect(area.ring.length).toBeGreaterThanOrEqual(100);
        expect(areaM2, `${area.id} area`).toBeGreaterThanOrEqual(55000);
        expect(areaM2, `${area.id} area`).toBeLessThanOrEqual(63000);
        const b = bounds(area.ring);
        expect(b.minX).toBeGreaterThanOrEqual(2990);
        expect(b.minX).toBeLessThanOrEqual(2995);
        expect(b.maxX).toBeGreaterThanOrEqual(3188);
        expect(b.maxX).toBeLessThanOrEqual(3196);
        expect(b.minZ).toBeGreaterThanOrEqual(-1202);
        expect(b.minZ).toBeLessThanOrEqual(-1198);
        expect(b.maxZ).toBeGreaterThanOrEqual(-620);
        expect(b.maxZ).toBeLessThanOrEqual(-615);
      } else {
        expect(areaM2, `${area.id} area`).toBeGreaterThanOrEqual(150);
        expect(areaM2, `${area.id} area`).toBeLessThanOrEqual(1000);
      }
    }
    expect(counts).toEqual(extraWater.kinds);
    expect(extraWater.areas.some((a) => a.kind === 'oxbow')).toBe(true);
  });

  it('replaces the four wrong/coarse OSM water areas and carves the islands back out as land', () => {
    const osmIds = new Set(village.waterAreas.map((w) => w.id));
    expect(extraWater.replaces).toEqual([
      'relation/3471037',
      'relation/1539384',
      'way/337559873',
      'way/337559881',
    ]);
    for (const id of extraWater.replaces ?? []) {
      expect(osmIds.has(id), `${id} missing from OSM`).toBe(true);
    }
    const islands = extraWater.islands ?? [];
    expect(islands.length).toBe(8);
    const islandIds = new Set<string>();
    for (const island of islands) {
      expect(islandIds.has(island.id), `duplicate island ${island.id}`).toBe(false);
      islandIds.add(island.id);
      expect(island.ring.length, `${island.id} ring`).toBeGreaterThanOrEqual(4);
      for (const [x, z] of island.ring) {
        expect(Number.isFinite(x) && Number.isFinite(z), `${island.id} finite`).toBe(true);
      }
      expect(ringArea(island.ring), `${island.id} area`).toBeGreaterThanOrEqual(20);
      expect(ringArea(island.ring), `${island.id} area`).toBeLessThanOrEqual(600);
      const parent = extraWater.areas.find((a) => a.id === island.area);
      expect(parent, `${island.id} parent ${island.area}`).toBeDefined();
      expect(pointInRing(centroid(island.ring), parent!.ring), `${island.id} outside parent`).toBe(true);
    }
    // Four q20 islets plus the southern sandbars and east-bank islets/rocks.
    expect(islands.filter((i) => i.area === 'w-sura').length).toBe(8);
  });

  it('does not duplicate remaining OSM water or cover other traced water', () => {
    for (const area of extraWater.areas) {
      expect(OSM_ACTIVE_IDS.has(area.id), `${area.id} collides with active OSM id`).toBe(false);
      expect(replaced.has(area.id), `${area.id} was a replaced OSM id`).toBe(false);
      if (area.kind === 'oxbow' || area.kind === 'pond') {
        expect(fractionInside(area.ring, OSM_WATER), `${area.id} overlaps remaining OSM water`).toBeLessThanOrEqual(0.02);
      }
      for (const other of extraWater.areas) {
        if (other === area) continue;
        const c = centroid(other.ring);
        expect(pointInRing(c, area.ring), `${area.id} covers ${other.id}`).toBe(false);
      }
    }
  });

  it('projects local metres back to the village coordinate frame', () => {
    for (const [x, z] of [
      [0, 0],
      [2150, 305],
      [-500, 900],
    ] as Point[]) {
      const [px, pz] = projectRing([localToLatLon([x, z])])[0];
      expect(Math.abs(px - x)).toBeLessThan(0.01);
      expect(Math.abs(pz - z)).toBeLessThan(0.01);
    }
  });
});

describe('merging extra water into the village data', () => {
  const square = (minX: number, minZ: number, maxX: number, maxZ: number): Point[] => [
    [minX, minZ],
    [maxX, minZ],
    [maxX, maxZ],
    [minX, maxZ],
  ];
  const closed = (ring: Point[]): LatLon[] => {
    const out = ring.map(localToLatLon);
    out.push(out[0]);
    return out;
  };

  it('drops replaced OSM water, attaches island holes and appends traced areas without mutating OSM data', () => {
    const before = village.waterAreas.length;
    const replacedCount = (extraWater.replaces ?? []).filter((id) => village.waterAreas.some((w) => w.id === id)).length;
    const merged = mergeWaterAreas(village, extraWater);
    expect(village.waterAreas.length).toBe(before);
    expect(merged.waterAreas.length).toBe(before - replacedCount + extraWater.areas.length);
    for (const id of extraWater.replaces ?? []) {
      expect(merged.waterAreas.some((w) => w.id === id), `${id} still present`).toBe(false);
    }
    for (const osm of village.waterAreas) {
      if (replaced.has(osm.id)) continue;
      expect(merged.waterAreas.some((w) => w.id === osm.id), `${osm.id} dropped`).toBe(true);
    }
    for (const area of extraWater.areas) {
      const added = merged.waterAreas.find((w) => w.id === area.id);
      expect(added, `${area.id} missing`).toBeDefined();
      expect(added!.rings.length).toBe(1);
      const ring = added!.rings[0];
      expect(ring.length).toBe(area.ring.length + 1);
      expect(ring[0]).toEqual(ring[ring.length - 1]);
      const back = projectRing(ring).slice(0, -1);
      back.forEach(([x, z], i) => {
        expect(Math.abs(x - area.ring[i][0])).toBeLessThan(0.01);
        expect(Math.abs(z - area.ring[i][1])).toBeLessThan(0.01);
      });
      const expectedHoles = (extraWater.islands ?? []).filter((i) => i.area === area.id).length;
      expect(added!.holes?.length ?? 0, `${area.id} holes`).toBe(expectedHoles);
      for (const hole of added!.holes ?? []) {
        expect(hole.length).toBeGreaterThanOrEqual(5);
        expect(hole[0]).toEqual(hole[hole.length - 1]);
      }
    }
    expect(extraWater.areas.find((a) => a.id === 'w-forest-pond')?.name).toBe('Истокё');
    expect(extraWater.areas.find((a) => a.id === 'w-kultoma')?.name).toBe('Култома');
    expect(mergeWaterAreas(village, null)).toBe(village);
    expect(mergeWaterAreas(village, { source: 'test', areas: [] })).toBe(village);
  });

  it('supports replaces and holes on synthetic data', () => {
    const mini = {
      ...village,
      waterAreas: [
        { id: 'osm-a', rings: [closed(square(-10, -10, 10, 10))] },
        { id: 'osm-b', rings: [closed(square(20, 20, 40, 40))] },
      ],
    } as VillageData;
    const merged = mergeWaterAreas(mini, {
      source: 'test',
      replaces: ['osm-a'],
      areas: [{ id: 'traced-c', ring: square(50, 50, 60, 60) }],
      islands: [
        { id: 'islet-b', area: 'osm-b', ring: square(25, 25, 30, 30) },
        { id: 'islet-c', area: 'traced-c', ring: square(52, 52, 54, 54) },
      ],
    });
    expect(merged.waterAreas.map((w) => w.id)).toEqual(['osm-b', 'traced-c']);
    expect(merged.waterAreas[0].holes?.length).toBe(1);
    expect(merged.waterAreas[1].holes?.length).toBe(1);
    expect(mini.waterAreas[0].holes).toBeUndefined();
  });

  it('makes traced water blocking, keeps island holes walkable, lowers landuse under water and builds water meshes', () => {
    const merged = mergeWaterAreas(village, extraWater);
    const world = createWalkWorld({ terrain, village: merged });
    const landuse = landuseJson as unknown as LanduseData;
    const model = buildVillage(merged, terrain, undefined, { landuse });
    const water = model.group.getObjectByName('water') as THREE.Mesh | undefined;
    expect(water).toBeDefined();

    const surfaces = new Map<string, number>();
    for (const area of extraWater.areas) {
      const mesh = water!.getObjectByName(`water:${area.id}`) as THREE.Mesh | undefined;
      expect(mesh, `${area.id} water mesh`).toBeDefined();
      surfaces.set(area.id, mesh!.position.y);
      const holes = TRACED_HOLES.get(area.id) ?? [];
      const p = interiorPoint(area.ring, holes);
      expect(
        world.insideWater(p[0], p[1]),
        `${area.id} not water in walk world at ${p[0].toFixed(1)},${p[1].toFixed(1)}`,
      ).toBe(true);
      const [rx, rz] = world.resolve(p[0], p[1], p[0] + 1.5, p[1], 0.34);
      expect(Math.hypot(rx - (p[0] + 1.5), rz - p[1]), `${area.id} walk blocked`).toBeGreaterThan(0.1);
    }

    // Traced islands are land cut out of the river and must not block walking.
    for (const island of extraWater.islands ?? []) {
      const c = areaCentroid(island.ring);
      expect(world.insideWater(c[0], c[1]), `${island.id} treated as water`).toBe(false);
    }

    // Landuse vertices inside any traced water (but not on a land island) sit below the water surface.
    const land = (model.group.getObjectByName('landuse') as THREE.Mesh).geometry.getAttribute('position');
    const prepared = extraWater.areas.map((area) => ({
      id: area.id,
      ring: area.ring,
      b: bounds(area.ring),
      holes: TRACED_HOLES.get(area.id) ?? [],
      surface: surfaces.get(area.id)!,
    }));
    let pondCovered = 0;
    for (let i = 0; i < land.count; i++) {
      const x = land.getX(i);
      const y = land.getY(i);
      const z = land.getZ(i);
      for (const area of prepared) {
        if (x < area.b.minX || x > area.b.maxX || z < area.b.minZ || z > area.b.maxZ) continue;
        if (!pointInRing([x, z], area.ring)) continue;
        if (area.holes.some((h) => pointInRing([x, z], h))) continue;
        expect(y, `${area.id} landuse above water at ${x},${z}`).toBeLessThan(area.surface);
        if (area.id === 'w-forest-pond') pondCovered++;
      }
    }
    expect(pondCovered, 'landuse fill over the forest pond').toBeGreaterThan(0);
  }, 60000);
});
