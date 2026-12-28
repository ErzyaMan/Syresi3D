import { describe, expect, it } from 'vitest';
import terrainJson from '../src/data/terrain.json';
import villageJson from '../src/data/village.json';
import extraJson from '../src/data/extra-buildings.json';
import greenhouseJson from '../src/data/greenhouses.json';
import gardensJson from '../src/data/gardens.json';
import yardsJson from '../src/data/yards.json';
import sandJson from '../src/data/sand.json';
import roofsJson from '../src/data/roofs.json';
import roadsJson from '../src/data/roads.json';
import tracksJson from '../src/data/tracks.json';
import fencesJson from '../src/data/fences.json';
import landuseJson from '../src/data/landuse.json';
import waterJson from '../src/data/water.json';
import { projectRing } from '../src/geo/project.ts';
import { createTerrain, type TerrainData } from '../src/geo/terrain.ts';
import { pointInRing } from '../src/model/ground.ts';
import { buildExtras, type ExtraBuildingData, type GreenhouseData } from '../src/model/extras.ts';
import { PATCH_PALETTES, patchColor, type PatchData } from '../src/model/patches.ts';
import type { FenceData } from '../src/model/fences.ts';
import type { LanduseData } from '../src/model/landuse.ts';
import type { TrackData } from '../src/model/tracks.ts';
import type { Point, VillageData } from '../src/model/types.ts';
import { mergeWaterAreas, type ExtraWaterData } from '../src/model/water.ts';
import {
  buildVillage,
  FLOOR_LIFT,
  FOUNDATION_DEPTH,
  footprintGroundRange,
  type RoadSurfaceData,
  type RoadWidthData,
  type RoofData,
} from '../src/model/village.ts';
import { createWalkWorld } from '../src/game/world.ts';

const terrain = createTerrain(terrainJson as unknown as TerrainData);
const village = villageJson as unknown as VillageData;
const extraBuildings = extraJson as unknown as ExtraBuildingData;
const greenhouses = greenhouseJson as unknown as GreenhouseData;
const gardens = gardensJson as unknown as PatchData;
const yards = yardsJson as unknown as PatchData;
const sand = sandJson as unknown as PatchData;

const HEX = /^#[0-9a-f]{6}$/i;
const PILOT = { xmin: 300, xmax: 600, zmin: 150, zmax: 450 };
const WEST = { xmin: 0, xmax: 300, zmin: 150, zmax: 450 };
const EAST = { xmin: 600, xmax: 900, zmin: 150, zmax: 450 };
const SOUTH_EAST = { xmin: 600, xmax: 900, zmin: 450, zmax: 750 };
const SOUTH_OUTER = { xmin: 600, xmax: 900, zmin: 750, zmax: 1050 };
const SOUTH_EAST_OUTER = { xmin: 900, xmax: 1200, zmin: 750, zmax: 1050 };
const SOUTH_FIELDS = { xmin: 300, xmax: 600, zmin: 750, zmax: 1050 };
const SOUTH = { xmin: 300, xmax: 600, zmin: 450, zmax: 750 };
const NORTH = { xmin: 300, xmax: 600, zmin: -150, zmax: 150 };
const NORTH_WEST = { xmin: 0, xmax: 300, zmin: -150, zmax: 150 };
const WEST_OUTER = { xmin: -300, xmax: 0, zmin: -150, zmax: 150 };
const WEST_FIELDS = { xmin: -300, xmax: 0, zmin: 150, zmax: 450 };
const SOUTH_OUTER_2 = { xmin: 600, xmax: 900, zmin: 1050, zmax: 1350 };
const SOUTH_EAST_OUTER_2 = { xmin: 900, xmax: 1200, zmin: 1050, zmax: 1350 };
const SOUTH_WEST = { xmin: 0, xmax: 300, zmin: 450, zmax: 750 };
const SOUTH_WEST_OUTER = { xmin: -300, xmax: 0, zmin: 450, zmax: 750 };
const SOUTH_WEST_FARM = { xmin: -300, xmax: 0, zmin: 750, zmax: 1050 };
const SOUTH_WEST_FIELDS = { xmin: 0, xmax: 300, zmin: 750, zmax: 1050 };
const NORTH_WEST_OUTER = { xmin: -300, xmax: 0, zmin: -450, zmax: -150 };
const SQUARES = [
  PILOT,
  WEST,
  EAST,
  SOUTH_EAST,
  SOUTH_OUTER,
  SOUTH_EAST_OUTER,
  SOUTH_FIELDS,
  SOUTH,
  NORTH,
  NORTH_WEST,
  WEST_OUTER,
  WEST_FIELDS,
  SOUTH_OUTER_2,
  SOUTH_EAST_OUTER_2,
  SOUTH_WEST,
  SOUTH_WEST_OUTER,
  SOUTH_WEST_FARM,
  SOUTH_WEST_FIELDS,
  NORTH_WEST_OUTER,
];
// Sura floodplain squares (outside the village grid) where beaches, sandbars and
// sand spits are traced: oxbows, row-1 q18/q20 floodplain, east-bank bluff.
const FLOODPLAIN_SQUARES = [
  { xmin: 3500, xmax: 3850, zmin: 400, zmax: 1500 },
  { xmin: 3700, xmax: 4950, zmin: -850, zmax: 500 },
  { xmin: 3100, xmax: 3400, zmin: -2000, zmax: -1700 },
  { xmin: 3700, xmax: 4000, zmin: -2000, zmax: -1700 },
  { xmin: 4000, xmax: 4300, zmin: -2000, zmax: -1700 },
  { xmin: 4000, xmax: 4300, zmin: -1700, zmax: -1400 },
  { xmin: 4800, xmax: 4950, zmin: -950, zmax: -500 },
  // Row-3 Sura NE-bank beach (q72/q73, z -1400..-1100).
  { xmin: 4300, xmax: 4600, zmin: -1400, zmax: -1100 },
  { xmin: 4600, xmax: 4900, zmin: -1400, zmax: -1100 },
  // Row-4 Sura banks (q98, z -1100..-800): NE beach and SW point bar.
  { xmin: 4600, xmax: 4900, zmin: -1100, zmax: -800 },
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

type Square = { xmin: number; xmax: number; zmin: number; zmax: number };

function insideSquares(ring: Point[], squares: Square[], tolerance = 0.01): boolean {
  // Every vertex must lie in one of the traced squares (adjacent squares share an edge).
  return ring.every(([x, z]) =>
    squares.some(
      (s) =>
        x >= s.xmin - tolerance &&
        x <= s.xmax + tolerance &&
        z >= s.zmin - tolerance &&
        z <= s.zmax + tolerance,
    ),
  );
}

function insidePilot(ring: Point[], tolerance = 0.01): boolean {
  return insideSquares(ring, SQUARES, tolerance);
}

// Projected OSM footprints with bounds, built once to keep the sampling below fast.
const OSM_FOOTPRINTS = village.buildings.map((b) => {
  const ring = projectRing(b.ring).slice(0, -1);
  return { ring, ...bounds(ring) };
});

// Fraction of `ring` samples (0.5 m grid) that fall inside any OSM footprint.
function osmOverlap(ring: Point[]): number {
  const b = bounds(ring);
  let inside = 0;
  let total = 0;
  for (let x = b.minX + 0.25; x < b.maxX; x += 0.5) {
    for (let z = b.minZ + 0.25; z < b.maxZ; z += 0.5) {
      const p: Point = [x, z];
      if (!pointInRing(p, ring)) continue;
      total++;
      if (
        OSM_FOOTPRINTS.some(
          (f) => x >= f.minX && x <= f.maxX && z >= f.minZ && z <= f.maxZ && pointInRing(p, f.ring),
        )
      ) {
        inside++;
      }
    }
  }
  return total === 0 ? 0 : inside / total;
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

describe('extra buildings data (pilot square)', () => {
  it('lists outbuildings traced from satellite with valid footprints and roofs', () => {
    expect(extraBuildings.count).toBe(extraBuildings.buildings.length);
    expect(extraBuildings.buildings.length).toBeGreaterThanOrEqual(20);
    const ids = new Set<string>();
    for (const b of extraBuildings.buildings) {
      expect(ids.has(b.id), `duplicate id ${b.id}`).toBe(false);
      ids.add(b.id);
      expect(['barn', 'shed', 'garage', 'house']).toContain(b.kind);
      expect(b.ring.length).toBeGreaterThanOrEqual(4);
      expect(insidePilot(b.ring), `${b.id} outside pilot`).toBe(true);
      const area = ringArea(b.ring);
      expect(area, `${b.id} area`).toBeGreaterThanOrEqual(12);
      expect(area, `${b.id} area`).toBeLessThanOrEqual(260);
      expect(HEX.test(b.roofColor), `${b.id} roofColor`).toBe(true);
      expect(HEX.test(b.wallColor ?? '#999999'), `${b.id} wallColor`).toBe(true);
      expect(b.eaveHeight ?? 2.5).toBeGreaterThanOrEqual(1.8);
      expect(b.eaveHeight ?? 2.5).toBeLessThanOrEqual(4.5);
      expect(b.roofPitch ?? 0.34).toBeGreaterThanOrEqual(0.2);
      expect(b.roofPitch ?? 0.34).toBeLessThanOrEqual(0.6);
    }
  });

  it('does not duplicate OSM footprints', () => {
    for (const b of extraBuildings.buildings) {
      expect(osmOverlap(b.ring), `${b.id} overlaps OSM`).toBeLessThanOrEqual(0.02);
    }
  }, 20000);

  it('keeps traced structures disjoint from each other', () => {
    const all = [
      ...extraBuildings.buildings.map((b) => ({ id: b.id, ring: b.ring })),
      ...greenhouses.greenhouses.map((g) => ({ id: g.id, ring: g.ring })),
    ];
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        const a = bounds(all[i].ring);
        const b = bounds(all[j].ring);
        const boxesApart = a.maxX < b.minX || b.maxX < a.minX || a.maxZ < b.minZ || b.maxZ < a.minZ;
        if (boxesApart) continue;
        const c = centroid(all[j].ring);
        const d = centroid(all[i].ring);
        expect(pointInRing(c, all[i].ring), `${all[i].id} contains centre of ${all[j].id}`).toBe(false);
        expect(pointInRing(d, all[j].ring), `${all[j].id} contains centre of ${all[i].id}`).toBe(false);
      }
    }
  });
});

describe('greenhouses data (pilot square)', () => {
  it('has pale roofed greenhouses with valid rings and heights', () => {
    expect(greenhouses.count).toBe(greenhouses.greenhouses.length);
    expect(greenhouses.greenhouses.length).toBeGreaterThanOrEqual(3);
    for (const g of greenhouses.greenhouses) {
      expect(['film', 'polycarbonate', 'glass']).toContain(g.kind);
      expect(g.ring.length).toBeGreaterThanOrEqual(4);
      expect(insidePilot(g.ring), `${g.id} outside pilot`).toBe(true);
      expect(HEX.test(g.roofColor)).toBe(true);
      expect(ringArea(g.ring)).toBeGreaterThanOrEqual(10);
      expect(ringArea(g.ring)).toBeLessThanOrEqual(130);
      expect(g.height ?? 2.2).toBeGreaterThanOrEqual(1.5);
      expect(g.height ?? 2.2).toBeLessThanOrEqual(2.8);
      expect(osmOverlap(g.ring), `${g.id} overlaps OSM`).toBeLessThanOrEqual(0.02);
    }
  });
});

describe('gardens, yards and sand data (pilot square)', () => {
  it('gardens match their kind counts and avoid OSM house centres', () => {
    expect(gardens.areas.length).toBe(gardens.count);
    const counts: Record<string, number> = {};
    for (const area of gardens.areas) {
      expect(PATCH_PALETTES.gardens[area.kind], `${area.id} kind ${area.kind}`).toBeDefined();
      counts[area.kind] = (counts[area.kind] ?? 0) + 1;
      expect(area.ring.length).toBeGreaterThanOrEqual(4);
      expect(insidePilot(area.ring), `${area.id} outside pilot`).toBe(true);
      expect(ringArea(area.ring), `${area.id} area`).toBeGreaterThanOrEqual(40);
      for (const b of village.buildings) {
        const footprint = projectRing(b.ring).slice(0, -1);
        const c = centroid(footprint);
        expect(pointInRing(c, area.ring), `${area.id} covers OSM ${b.id}`).toBe(false);
      }
    }
    expect(counts).toEqual(gardens.kinds);
    expect(gardens.areas.some((a) => a.kind === 'tilled')).toBe(true);
    expect(gardens.areas.some((a) => a.kind === 'allotment')).toBe(true);
  });

  it('yards match their kind counts and stay inside the pilot square', () => {
    expect(yards.areas.length).toBe(yards.count);
    const counts: Record<string, number> = {};
    for (const area of yards.areas) {
      expect(PATCH_PALETTES.yards[area.kind], `${area.id} kind ${area.kind}`).toBeDefined();
      counts[area.kind] = (counts[area.kind] ?? 0) + 1;
      expect(insidePilot(area.ring), `${area.id} outside pilot`).toBe(true);
      expect(ringArea(area.ring)).toBeGreaterThanOrEqual(20);
    }
    expect(counts).toEqual(yards.kinds);
  });

  it('sand holds the traced village banks and floodplain beaches, staying out of effective water', () => {
    expect(sand.areas.length).toBe(sand.count);
    expect(sand.count).toBeGreaterThanOrEqual(1);
    const counts: Record<string, number> = {};
    for (const area of sand.areas) {
      expect(PATCH_PALETTES.sand[area.kind], `${area.id} kind ${area.kind}`).toBeDefined();
      counts[area.kind] = (counts[area.kind] ?? 0) + 1;
      expect(area.ring.length).toBeGreaterThanOrEqual(4);
      expect(insideSquares(area.ring, [...SQUARES, ...FLOODPLAIN_SQUARES]), `${area.id} outside traced squares`).toBe(true);
      expect(ringArea(area.ring), `${area.id} area`).toBeGreaterThanOrEqual(40);
    }
    expect(counts).toEqual(sand.kinds);
    expect(sand.areas.some((a) => a.kind === 'spit')).toBe(true);
    expect(sand.areas.some((a) => a.kind === 'beach')).toBe(true);
    expect(sand.areas.some((a) => a.kind === 'bank')).toBe(true);
    // Row-1 floodplain patches: q18 shoreline bars, q20 peninsula/islets, east-bank bluff.
    for (const id of [
      's-sura-bar-q18-1',
      's-sura-bar-q18-2',
      's-sura-bar-q18-3',
      's-pen-q20-tip',
      's-pen-q20-flat',
      's-islet-q20-north',
      's-sura-bluff-ne',
    ]) {
      expect(sand.areas.some((a) => a.id === id), `${id} missing`).toBe(true);
    }

    // Sand patches must stay on land: effective water is the merged set of
    // remaining OSM water areas plus traced water areas, with island holes cut out.
    const mergedWater = mergeWaterAreas(village, waterJson as unknown as ExtraWaterData);
    const waterAreas = mergedWater.waterAreas.map((w) => ({
      rings: w.rings.map((r) => {
        const ring = projectRing(r).slice(0, -1);
        return { ring, ...bounds(ring) };
      }),
      holes: (w.holes ?? []).map((h) => {
        const ring = projectRing(h).slice(0, -1);
        return { ring, ...bounds(ring) };
      }),
    }));
    const inEffectiveWater = (p: Point): boolean =>
      waterAreas.some(
        (w) =>
          w.rings.some(
            (r) => p[0] >= r.minX && p[0] <= r.maxX && p[1] >= r.minZ && p[1] <= r.maxZ && pointInRing(p, r.ring),
          ) && !w.holes.some((h) => p[0] >= h.minX && p[0] <= h.maxX && p[1] >= h.minZ && p[1] <= h.maxZ && pointInRing(p, h.ring)),
      );
    for (const area of sand.areas) {
      const b = bounds(area.ring);
      let inside = 0;
      let total = 0;
      for (let x = b.minX + 0.5; x < b.maxX; x += 1) {
        for (let z = b.minZ + 0.5; z < b.maxZ; z += 1) {
          const p: Point = [x, z];
          if (!pointInRing(p, area.ring)) continue;
          total++;
          if (inEffectiveWater(p)) inside++;
        }
      }
      expect(total === 0 ? 0 : inside / total, `${area.id} inside effective water`).toBeLessThanOrEqual(0.02);
    }

    expect(patchColor('sand', 'beach', 's1')).not.toBeNull();
    expect(patchColor('sand', 'spit', 's1')).not.toBeNull();
    expect(patchColor('sand', 'bank', 's1')).not.toBeNull();
    expect(patchColor('sand', 'unknown', 's1')).toBeNull();
    expect(patchColor('gardens', 'tilled', 'g1')).not.toBe(patchColor('gardens', 'allotment', 'g1'));
  }, 30000);
});

describe('extras rendering and collisions', () => {
  const details = {
    roofs: roofsJson as unknown as RoofData,
    roadWidths: roadsJson as unknown as RoadWidthData,
    roadSurfaces: roadsJson as unknown as RoadSurfaceData,
    tracks: tracksJson as unknown as TrackData,
    fences: fencesJson as unknown as FenceData,
    landuse: landuseJson as unknown as LanduseData,
    extraBuildings,
    greenhouses,
    gardens,
    yards,
    sand,
  };
  const model = buildVillage(village, terrain, undefined, details);

  it('builds meshes for all traced structures and draped patches', () => {
    const extras = buildExtras(extraBuildings, greenhouses, terrain);
    expect(extras.buildingCount).toBe(extraBuildings.buildings.length);
    expect(extras.greenhouseCount).toBe(greenhouses.greenhouses.length);
    expect(extras.meshes.map((m) => m.name)).toEqual([
      'extra-walls',
      'extra-roofs',
      'greenhouse-walls',
      'greenhouse-roofs',
    ]);
    expect(model.extras).not.toBeNull();
    expect(model.gardens).not.toBeNull();
    expect(model.yards).not.toBeNull();
    expect(model.sand).not.toBeNull();
    expect(model.buildings.length).toBeGreaterThan(300);
  });

  it('places traced roofs above the terrain and walls into the ground', () => {
    const sample = extraBuildings.buildings.find((b) => b.id === 'x-barn-sw')!;
    const single = buildExtras({ source: 'test', buildings: [sample] }, undefined, terrain);
    const range = footprintGroundRange(terrain, sample.ring);
    const yRange = (mesh: import('three').Mesh | undefined): { min: number; max: number } => {
      const pos = mesh!.geometry.getAttribute('position');
      let min = Infinity;
      let max = -Infinity;
      for (let i = 1; i < pos.count * 3; i += 3) {
        const y = pos.array[i] as number;
        if (y < min) min = y;
        if (y > max) max = y;
      }
      return { min, max };
    };
    const roof = yRange(single.group!.getObjectByName('extra-roofs') as import('three').Mesh);
    const walls = yRange(single.group!.getObjectByName('extra-walls') as import('three').Mesh);
    expect(roof.min).toBeGreaterThanOrEqual(range.max + FLOOR_LIFT + 2);
    expect(walls.min).toBeLessThanOrEqual(range.min - FOUNDATION_DEPTH + 0.001);
    expect(walls.max).toBeLessThan(roof.max);

    const gh = buildExtras(undefined, { source: 'test', greenhouses: [greenhouses.greenhouses[0]] }, terrain);
    expect(gh.greenhouseCount).toBe(1);
    expect(gh.group).not.toBeNull();

    const gardensPos = model.gardens!.geometry.getAttribute('position');
    expect(gardensPos.count).toBeGreaterThan(100);
    const gardensColor = model.gardens!.geometry.getAttribute('color');
    expect(gardensColor.count).toBe(gardensPos.count);
  });

  it('blocks walking into extra buildings and greenhouses but not garden beds', () => {
    const world = createWalkWorld({ terrain, village, extraBuildings, greenhouses });
    const barn = extraBuildings.buildings.find((b) => b.id === 'x-barn-sw')!;
    const [cx, cz] = centroid(barn.ring);
    expect(world.isInsideBuilding(cx, cz)).toBe(true);
    const b = bounds(barn.ring);
    const sx = b.minX - 1.5;
    const sz = cz;
    expect(world.isInsideBuilding(sx, sz)).toBe(false);
    const [mx, mz] = world.resolve(sx, sz, cx, cz, 0.34);
    expect(world.isInsideBuilding(mx, mz, 0.2)).toBe(false);
    expect(Math.hypot(mx - sx, mz - sz)).toBeGreaterThan(0.5);

    const film = greenhouses.greenhouses.find((g) => g.id === 'gh-long-white')!;
    const [gx, gz] = centroid(film.ring);
    expect(world.isInsideBuilding(gx, gz)).toBe(true);

    const plot = gardens.areas.find((a) => a.id === 'g-tilled-1')!;
    const [px, pz] = centroid(plot.ring);
    expect(world.isInsideBuilding(px, pz)).toBe(false);
  });
});
