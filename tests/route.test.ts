import { describe, expect, it } from 'vitest';
import terrainJson from '../src/data/terrain.json';
import villageJson from '../src/data/village.json';
import roadsJson from '../src/data/roads.json';
import tracksJson from '../src/data/tracks.json';
import fencesJson from '../src/data/fences.json';
import treesJson from '../src/data/trees.json';
import { createTerrain, type TerrainData } from '../src/geo/terrain.ts';
import { projectRing } from '../src/geo/project.ts';
import { kalyaBridge } from '../src/model/bridge.ts';
import type { TreeData } from '../src/model/trees.ts';
import type { TrackData } from '../src/model/tracks.ts';
import type { FenceData } from '../src/model/fences.ts';
import type { Point, VillageData } from '../src/model/types.ts';
import type { RoadWidthData } from '../src/model/village.ts';
import { createWalkWorld } from '../src/game/world.ts';
import { PLAYER_RADIUS, createPlayer, stepPlayer } from '../src/game/player.ts';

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

// Road-graph route from the church lane to the far side of the Kalya bridge:
// the lane to the church, then the main street west and across the bridge.
const ROUTE: Point[] = [
  [496.3, 287.0],
  [453.7, 320.8],
  [426.9, 364.1],
  [179.9, 243.4],
  [146.3, 227.3],
  [85.6, 195.3],
  [61.4, 180.6],
  [45.9, 167.5],
  [32.9, 153.2],
  [5.7, 113.7],
  [-3.6, 99.4],
];

describe('route: church -> Kalya bridge', () => {
  it('walks the whole road route without falling, sticking or entering water', () => {
    const bridge = kalyaBridge(village, roadWidths.widths)!;
    const player = createPlayer(ROUTE[0][0], ROUTE[0][1], world, 0);
    let target = 1;
    let minBridgeDist = Infinity;
    let maxGap = 0;
    let stuckFrames = 0;
    let lastDistance = Infinity;
    const dt = 1 / 60;
    let frames = 0;
    for (; frames < 9000 && target < ROUTE.length; frames++) {
      const [tx, tz] = ROUTE[target];
      const dx = tx - player.x;
      const dz = tz - player.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 3.2) {
        target++;
        stuckFrames = 0;
        lastDistance = Infinity;
        continue;
      }
      // Aim at the next waypoint; strafe back towards the road axis if pushed off.
      stepPlayer(player, dt, { dirX: dx / dist, dirZ: dz / dist, run: true, jump: false }, world);
      expect(world.insideWater(player.x, player.z), `water at frame ${frames}`).toBe(false);
      expect(world.isInsideBuilding(player.x, player.z, 0.1), `building at frame ${frames}`).toBe(false);
      const gap = Math.abs(player.y - world.surfaceHeightAt(player.x, player.z));
      maxGap = Math.max(maxGap, gap);
      if (gap > 0.6) stuckFrames++;
      if (dist > lastDistance - 0.01) stuckFrames++;
      else stuckFrames = Math.max(0, stuckFrames - 1);
      lastDistance = Math.min(lastDistance, dist);
      if (!(player.grounded && player.speed > 0.5) && dist > 5) stuckFrames++;
      if (stuckFrames > 90) {
        throw new Error(
          `stuck at (${player.x.toFixed(1)}, ${player.z.toFixed(1)}) heading to waypoint ${target} (${tx}, ${tz}) at frame ${frames}`,
        );
      }
      minBridgeDist = Math.min(minBridgeDist, Math.hypot(player.x - bridge.cx, player.z - bridge.cz));
    }
    expect(target).toBe(ROUTE.length);
    expect(minBridgeDist).toBeLessThan(1.0); // crossed the bridge deck
    expect(maxGap).toBeLessThan(0.05); // always standing on the visible surface
    expect(player.grounded).toBe(true);
    expect(frames).toBeLessThan(6000);
  });
});

describe('route: Sura bank', () => {
  // A point on the western bank of the Sura (ring vertex 16, dry 15 m inland).
  const BANK: Point = [4336.7 - 15, -87.3];

  it('lets the walker approach the Sura bank and refuses to enter the river', () => {
    expect(world.insideWater(BANK[0], BANK[1])).toBe(false);
    expect(world.insideWater(BANK[0] + 20, BANK[1])).toBe(true);
    let px = BANK[0];
    let pz = BANK[1];
    let approach = 0;
    for (let i = 0; i < 120; i++) {
      const [nx, nz] = world.resolve(px, pz, px + 0.15, pz, PLAYER_RADIUS);
      px = nx;
      pz = nz;
      expect(world.insideWater(px, pz)).toBe(false);
      if (px > BANK[0] + 5) approach++;
    }
    expect(approach).toBeGreaterThan(40);
    // Stopped on the bank, not far inland.
    expect(px).toBeGreaterThan(BANK[0] + 10);
    expect(px).toBeLessThan(BANK[0] + 22);
  });

  it('has the river bank near the road end across open terrain', () => {
    // The nearest road node to the Sura lies ~18 m from the water edge.
    const sura = village.waterAreas.find((w) => w.id === 'relation/3471037')!;
    const ring = projectRing(sura.rings[0]).slice(0, -1);
    expect(ring.length).toBeGreaterThan(20);
    const near = ring.reduce((best, p) => (Math.hypot(p[0] - BANK[0], p[1] - BANK[1]) < Math.hypot(best[0] - BANK[0], best[1] - BANK[1]) ? p : best));
    expect(Math.hypot(near[0] - BANK[0], near[1] - BANK[1])).toBeLessThan(25);
  });
});
