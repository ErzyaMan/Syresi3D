import { describe, expect, it } from 'vitest';
import terrainJson from '../src/data/terrain.json';
import villageJson from '../src/data/village.json';
import roadsJson from '../src/data/roads.json';
import tracksJson from '../src/data/tracks.json';
import fencesJson from '../src/data/fences.json';
import treesJson from '../src/data/trees.json';
import { projectRing } from '../src/geo/project.ts';
import { createTerrain, type TerrainData } from '../src/geo/terrain.ts';
import { pointInRing } from '../src/model/ground.ts';
import type { RoadWidthData } from '../src/model/village.ts';
import type { TrackData } from '../src/model/tracks.ts';
import type { FenceData } from '../src/model/fences.ts';
import type { TreeData } from '../src/model/trees.ts';
import type { Point, VillageData } from '../src/model/types.ts';
import {
  createWalkWorld,
  FENCE_HALF_THICKNESS,
  ROAD_Y,
  TREE_TRUNK_RADIUS,
  TRACK_Y,
} from '../src/game/world.ts';

const terrain = createTerrain(terrainJson as unknown as TerrainData);
const village = villageJson as unknown as VillageData;
const roadWidths = roadsJson as unknown as RoadWidthData;
const tracks = tracksJson as unknown as TrackData;
const fences = fencesJson as unknown as FenceData;
const trees = treesJson as unknown as TreeData;

const world = createWalkWorld({
  terrain,
  village,
  roadWidths,
  tracks,
  fences,
  trees: trees.trees,
});

function distanceToRing(x: number, z: number, ring: Point[]): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [ax, az] = ring[i];
    const [bx, bz] = ring[(i + 1) % ring.length];
    const dx = bx - ax;
    const dz = bz - az;
    const len2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2));
    best = Math.min(best, Math.hypot(x - (ax + dx * t), z - (az + dz * t)));
  }
  return best;
}

const R = 0.34;

describe('walk world: surface', () => {
  it('lifts roads and tracks onto their ribbon height', () => {
    // Midpoint of the asphalt lane to the church (way 337559906).
    const road = village.roads.find((r) => r.id === 337559906)!;
    const pts = projectRing(road.line);
    const mx = (pts[0][0] + pts[1][0]) / 2;
    const mz = (pts[0][1] + pts[1][1]) / 2;
    expect(world.surfaceHeightAt(mx, mz)).toBeCloseTo(terrain.heightAt(mx, mz) + ROAD_Y, 5);

    const track = tracks.tracks[0];
    const lx = (track.line[0][0] + track.line[1][0]) / 2;
    const lz = (track.line[0][1] + track.line[1][1]) / 2;
    expect(world.surfaceHeightAt(lx, lz)).toBeGreaterThan(terrain.heightAt(lx, lz) + TRACK_Y * 0.8);

    // Far from any road the surface is the bare terrain.
    const far = [1500, -900] as Point;
    expect(world.surfaceHeightAt(far[0], far[1])).toBeCloseTo(terrain.heightAt(far[0], far[1]), 6);
  });
});

describe('walk world: collisions', () => {
  it('pushes a circle out of every building footprint', () => {
    let checked = 0;
    for (const b of village.buildings) {
      const ring = projectRing(b.ring).slice(0, -1);
      if (ring.length < 3) continue;
      const cx = ring.reduce((s, p) => s + p[0], 0) / ring.length;
      const cz = ring.reduce((s, p) => s + p[1], 0) / ring.length;
      const [x, z] = world.resolve(cx, cz, cx, cz, R);
      expect(world.isInsideBuilding(x, z, 0)).toBe(false);
      const boundary = distanceToRing(x, z, ring);
      expect(boundary).toBeGreaterThan(R - 0.02);
      checked++;
      if (checked >= 24) break;
    }
    expect(checked).toBeGreaterThan(10);
  });

  it('keeps the player outside fence panels', () => {
    for (let i = 0; i < 12; i++) {
      const [x0, z0, x1, z1] = fences.segments[i];
      const mx = (x0 + x1) / 2;
      const mz = (z0 + z1) / 2;
      const [x, z] = world.resolve(mx, mz, mx, mz, R);
      const d = distanceToRing(x, z, [
        [x0, z0],
        [x1, z1],
      ]);
      expect(d).toBeGreaterThanOrEqual(R + FENCE_HALF_THICKNESS - 0.02);
    }
  });

  it('keeps the player outside tree trunks', () => {
    let checked = 0;
    for (const [tx, tz, , , variant] of trees.trees) {
      // Skip trees near buildings or fences so the result is the trunk alone.
      if (world.isInsideBuilding(tx, tz, 2.5)) continue;
      if (fences.segments.some(([x0, z0, x1, z1]) => distanceToRing(tx, tz, [[x0, z0], [x1, z1]]) < 2.5)) continue;
      const [x, z] = world.resolve(tx, tz, tx, tz, R);
      const minDist = R + TREE_TRUNK_RADIUS * (variant === 1 ? 1.15 : 1);
      expect(Math.hypot(x - tx, z - tz)).toBeGreaterThanOrEqual(minDist - 0.03);
      checked++;
      if (checked >= 20) break;
    }
    expect(checked).toBeGreaterThan(10);
  });

  it('refuses to walk into water', () => {
    // First pond with a usable interior point.
    const pond = village.waterAreas.find((w) => w.id === 'way/337559872') ?? village.waterAreas[0];
    const ring = projectRing(pond.rings[0]).slice(0, -1);
    // Find a ray from an interior point to the bank along +x.
    let start = ring[0];
    scan: for (let z = -200; z <= 200; z += 2) {
      for (let x = -200; x <= 200; x += 2) {
        if (pointInRing([x, z], ring)) {
          start = [x, z];
          break scan;
        }
      }
    }
    // Step along +x until outside, then 3 m further.
    let out: Point = start;
    for (let k = 1; k < 400; k++) {
      const candidate: Point = [start[0] + k * 0.25, start[1]];
      if (!world.insideWater(candidate[0], candidate[1])) {
        out = [candidate[0] + 2, candidate[1]];
        break;
      }
    }
    expect(world.insideWater(out[0], out[1])).toBe(false);
    // Walk straight at the pond for 60 substeps of 0.15 m.
    let px = out[0];
    let pz = out[1];
    for (let i = 0; i < 60; i++) {
      const [nx, nz] = world.resolve(px, pz, px - 0.15, pz, R);
      px = nx;
      pz = nz;
      expect(world.insideWater(px, pz)).toBe(false);
    }
  });

  it('has a free spawn on the lane by the church', () => {
    const [x, z] = world.resolve(496, 287, 496, 287, R);
    expect(Math.hypot(x - 496, z - 287)).toBeLessThan(0.01);
    expect(world.insideWater(496, 287)).toBe(false);
    expect(world.isInsideBuilding(496, 287, 0.2)).toBe(false);
  });

  it('marks building interiors for camera collision checks', () => {
    const b = village.buildings[0];
    const ring = projectRing(b.ring).slice(0, -1);
    const cx = ring.reduce((s, p) => s + p[0], 0) / ring.length;
    const cz = ring.reduce((s, p) => s + p[1], 0) / ring.length;
    expect(world.isInsideBuilding(cx, cz)).toBe(true);
    expect(world.isInsideBuilding(cx + 500, cz + 500)).toBe(false);
  });
});
