import { describe, expect, it } from 'vitest';
import terrainJson from '../src/data/terrain.json';
import villageJson from '../src/data/village.json';
import waterJson from '../src/data/water.json';
import { projectRing } from '../src/geo/project.ts';
import { createTerrain, type TerrainData } from '../src/geo/terrain.ts';
import { pointInRing } from '../src/model/ground.ts';
import landuseJson from '../src/data/landuse.json';
import type { LanduseData } from '../src/model/landuse.ts';
import { localToLatLon, mergeWaterAreas, type ExtraWaterData } from '../src/model/water.ts';
import { buildVillage } from '../src/model/village.ts';
import { createWalkWorld } from '../src/game/world.ts';
import type { Point, VillageData } from '../src/model/types.ts';

const village = villageJson as unknown as VillageData;
const extraWater = waterJson as unknown as ExtraWaterData;
const terrain = createTerrain(terrainJson as unknown as TerrainData);

const FLOODPLAIN_SQUARES = [{ xmin: 2100, xmax: 2700, zmin: 200, zmax: 700 }];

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
    FLOODPLAIN_SQUARES.some(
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

// Fraction of 0.5 m samples of `ring` that fall inside any of the projected rings.
function fractionInside(ring: Point[], containers: Point[][]): number {
  const b = bounds(ring);
  let inside = 0;
  let total = 0;
  for (let x = b.minX + 0.25; x < b.maxX; x += 0.5) {
    for (let z = b.minZ + 0.25; z < b.maxZ; z += 0.5) {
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

const OSM_WATER = village.waterAreas.flatMap((w) => w.rings.map((r) => projectRing(r).slice(0, -1)));

describe('extra floodplain water data', () => {
  it('lists the traced oxbow lakes with valid rings inside the floodplain square', () => {
    expect(extraWater.count).toBe(extraWater.areas.length);
    expect(extraWater.areas.length).toBeGreaterThanOrEqual(3);
    const ids = new Set<string>();
    for (const area of extraWater.areas) {
      expect(ids.has(area.id), `duplicate id ${area.id}`).toBe(false);
      ids.add(area.id);
      expect(['oxbow', 'pond'], `${area.id} kind`).toContain(area.kind);
      expect(area.ring.length, `${area.id} ring`).toBeGreaterThanOrEqual(8);
      for (const [x, z] of area.ring) {
        expect(Number.isFinite(x) && Number.isFinite(z), `${area.id} finite`).toBe(true);
      }
      expect(insideSquares(area.ring), `${area.id} outside floodplain square`).toBe(true);
      const areaM2 = ringArea(area.ring);
      expect(areaM2, `${area.id} area`).toBeGreaterThanOrEqual(300);
      expect(areaM2, `${area.id} area`).toBeLessThanOrEqual(10000);
    }
    expect(extraWater.areas.some((a) => a.id === 'w-old-bed-south')).toBe(true);
  });

  it('does not duplicate OSM water or cover other traced oxbows', () => {
    const osmIds = new Set(village.waterAreas.map((w) => w.id));
    for (const area of extraWater.areas) {
      expect(osmIds.has(area.id), `${area.id} collides with OSM id`).toBe(false);
      expect(fractionInside(area.ring, OSM_WATER), `${area.id} overlaps OSM water`).toBeLessThanOrEqual(0.02);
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
  it('appends closed rings to a copy without mutating the OSM data', () => {
    const before = village.waterAreas.length;
    const merged = mergeWaterAreas(village, extraWater);
    expect(village.waterAreas.length).toBe(before);
    expect(merged.waterAreas.length).toBe(before + extraWater.areas.length);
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
    }
    expect(mergeWaterAreas(village, null)).toBe(village);
    expect(mergeWaterAreas(village, { ...extraWater, areas: [] })).toBe(village);
  });

  it('makes the oxbows blocking water, lowers landuse under them and builds water meshes', () => {
    const merged = mergeWaterAreas(village, extraWater);
    const world = createWalkWorld({ terrain, village: merged });
    const landuse = landuseJson as unknown as LanduseData;
    const model = buildVillage(merged, terrain, undefined, { landuse });
    const water = model.group.getObjectByName('water');
    expect(water).toBeDefined();
    const land = (model.group.getObjectByName('landuse') as import('three').Mesh).geometry.getAttribute('position');
    for (const area of extraWater.areas) {
      const c = centroid(area.ring);
      expect(world.insideWater(c[0], c[1]), `${area.id} not water in walk world`).toBe(true);
      const [rx, rz] = world.resolve(c[0], c[1], c[0] + 5, c[1], 0.34);
      expect(Math.hypot(rx - (c[0] + 5), rz - c[1]), `${area.id} walk blocked`).toBeGreaterThan(0.1);
      const mesh = water!.getObjectByName(`water:${area.id}`) as import('three').Mesh | undefined;
      expect(mesh, `${area.id} water mesh`).toBeDefined();
      const surface = mesh!.position.y;
      // Wetland / wood fills must dip below the water surface inside each oxbow.
      const b = bounds(area.ring);
      let covers = 0;
      for (let i = 0; i < land.count; i++) {
        const x = land.getX(i);
        const z = land.getZ(i);
        if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ && pointInRing([x, z], area.ring)) {
          covers++;
          expect(land.getY(i), `${area.id} landuse above water`).toBeLessThan(surface);
        }
      }
      if (area.id === 'w-old-bed-south') expect(covers, 'wetland fill over old bed').toBeGreaterThan(0);
    }
  });
});
