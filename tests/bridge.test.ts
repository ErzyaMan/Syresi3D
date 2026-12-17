import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import terrainJson from '../src/data/terrain.json';
import villageJson from '../src/data/village.json';
import roadsJson from '../src/data/roads.json';
import tracksJson from '../src/data/tracks.json';
import fencesJson from '../src/data/fences.json';
import treesJson from '../src/data/trees.json';
import { createTerrain, type TerrainData } from '../src/geo/terrain.ts';
import { projectRing } from '../src/geo/project.ts';
import {
  BRIDGE_LIFT,
  BRIDGE_RAIL_THICKNESS,
  STREAM_UNDER_BRIDGE_Y,
  bridgePoint,
  bridgeRails,
  kalyaBridge,
  submergeStreamAtBridge,
} from '../src/model/bridge.ts';
import { ROAD_Y, buildVillage, STREAM_Y, type RoadWidthData } from '../src/model/village.ts';
import type { TreeData } from '../src/model/trees.ts';
import type { TrackData } from '../src/model/tracks.ts';
import type { FenceData } from '../src/model/fences.ts';
import type { VillageData } from '../src/model/types.ts';
import { createWalkWorld } from '../src/game/world.ts';
import { PLAYER_RADIUS, createPlayer, stepPlayer } from '../src/game/player.ts';

const terrain = createTerrain(terrainJson as unknown as TerrainData);
const village = villageJson as unknown as VillageData;
const roadWidths = roadsJson as unknown as RoadWidthData;
const tracks = tracksJson as unknown as TrackData;
const fences = fencesJson as unknown as FenceData;
const trees = treesJson as unknown as TreeData;

const bridge = kalyaBridge(village, roadWidths.widths)!;
const world = createWalkWorld({ terrain, village, roadWidths, tracks, fences, trees: trees.trees });

describe('Kalya bridge definition', () => {
  it('sits where road 337559896 crosses stream 337559877', () => {
    expect(bridge).not.toBeNull();
    expect(bridge.roadId).toBe(337559896);
    expect(bridge.streamId).toBe(337559877);
    expect(Math.hypot(bridge.cx - 1.78, bridge.cz - 107.64)).toBeLessThan(0.3);
    expect(Math.hypot(bridge.dirX, bridge.dirZ)).toBeCloseTo(1, 6);
    // Tertiary default width 7 m plus side margin on each side.
    expect(bridge.halfWidth).toBeCloseTo(3.95, 5);
    expect(bridge.halfLen).toBeGreaterThanOrEqual(4);
  });

  it('places both parapets symmetrically along the deck edges', () => {
    const rails = bridgeRails(bridge);
    expect(rails).toHaveLength(2);
    for (const [x0, z0, x1, z1] of rails) {
      const mx = (x0 + x1) / 2;
      const mz = (z0 + z1) / 2;
      const dx = mx - bridge.cx;
      const dz = mz - bridge.cz;
      const across = Math.abs(-dx * bridge.dirZ + dz * bridge.dirX);
      const along = Math.abs(dx * bridge.dirX + dz * bridge.dirZ);
      expect(along).toBeLessThan(1e-6);
      expect(across).toBeCloseTo(bridge.halfWidth - BRIDGE_RAIL_THICKNESS / 2, 5);
      expect(Math.hypot(x1 - x0, z1 - z0)).toBeCloseTo(bridge.halfLen * 2, 5);
    }
  });

  it('dips the stream line under the deck between its side edges', () => {
    const stream = village.streams.find((s) => s.id === 337559877)!;
    const pts = submergeStreamAtBridge(projectRing(stream.line), bridge);
    const under = pts.filter((p) => p.under);
    expect(under.length).toBeGreaterThanOrEqual(2);
    for (const p of under) {
      const dx = p.x - bridge.cx;
      const dz = p.z - bridge.cz;
      expect(Math.abs(-dx * bridge.dirZ + dz * bridge.dirX)).toBeLessThan(bridge.halfWidth + 1e-6);
    }
    expect(STREAM_UNDER_BRIDGE_Y).toBeLessThan(STREAM_Y);

    // The rendered line has the dipped run and rises back outside the bridge.
    const model = buildVillage(village, terrain, undefined, { roadWidths, tracks, fences });
    const line = model.group.getObjectByName('stream:337559877') as THREE.Line;
    expect(line).toBeDefined();
    const pos = line.geometry.getAttribute('position');
    const lifts: number[] = [];
    for (let i = 0; i < pos.count; i++) {
      lifts.push(pos.getY(i) - terrain.heightAt(pos.getX(i), pos.getZ(i)));
    }
    expect(Math.min(...lifts)).toBeLessThan(0.2);
    expect(Math.max(...lifts)).toBeGreaterThan(0.4);
  });

  it('builds a bridge mesh in the village model', () => {
    const model = buildVillage(village, terrain, undefined, { roadWidths, tracks, fences });
    expect(model.bridge).not.toBeNull();
    const mesh = model.group.getObjectByName('bridge') as THREE.Mesh;
    expect(mesh).toBeDefined();
    expect(mesh.geometry.getAttribute('position').count).toBeGreaterThan(100);
    let top = -Infinity;
    const pos = mesh.geometry.getAttribute('position');
    for (let i = 1; i < pos.count * 3; i += 3) top = Math.max(top, pos.array[i] as number);
    const deck = terrain.heightAt(bridge.cx, bridge.cz) + ROAD_Y + BRIDGE_LIFT;
    expect(top).toBeGreaterThan(deck + bridge.railHeight + 0.1);
  });
});

describe('walking across the bridge', () => {
  it('raises the walking surface onto the deck and keeps the road continuous', () => {
    expect(world.bridge).not.toBeNull();
    const deckY = world.surfaceHeightAt(bridge.cx, bridge.cz);
    expect(deckY).toBeCloseTo(terrain.heightAt(bridge.cx, bridge.cz) + ROAD_Y + BRIDGE_LIFT, 5);
    // Approach roads stay at the normal road height; the deck step is tiny.
    const [ax, az] = bridgePoint(bridge, -bridge.halfLen - 6, 0);
    const [bx, bz] = bridgePoint(bridge, bridge.halfLen + 6, 0);
    expect(Math.abs(world.surfaceHeightAt(ax, az) - (terrain.heightAt(ax, az) + ROAD_Y))).toBeLessThan(0.02);
    expect(Math.abs(world.surfaceHeightAt(bx, bz) - (terrain.heightAt(bx, bz) + ROAD_Y))).toBeLessThan(0.02);
    // Deck onset is a small step, not a cliff.
    const [cx, cz] = bridgePoint(bridge, -bridge.halfLen + 0.01, 0);
    expect(Math.abs(world.surfaceHeightAt(cx, cz) - world.surfaceHeightAt(ax, az))).toBeLessThan(BRIDGE_LIFT + 0.05);
  });

  it('lets the walker cross the deck without getting stuck', () => {
    const [sx, sz] = bridgePoint(bridge, -bridge.halfLen - 3, 0);
    const player = createPlayer(sx, sz, world, 0);
    const cmd = { dirX: bridge.dirX, dirZ: bridge.dirZ, run: false, jump: false };
    const startY = player.y;
    for (let i = 0; i < 300; i++) stepPlayer(player, 1 / 60, cmd, world);
    const along = (player.x - bridge.cx) * bridge.dirX + (player.z - bridge.cz) * bridge.dirZ;
    const across = -(player.x - bridge.cx) * bridge.dirZ + (player.z - bridge.cz) * bridge.dirX;
    expect(along).toBeGreaterThan(bridge.halfLen + 1);
    expect(Math.abs(across)).toBeLessThan(0.2);
    expect(player.grounded).toBe(true);
    // The road slopes gently down across the stream: the walker follows the surface.
    expect(player.y).toBeCloseTo(world.surfaceHeightAt(player.x, player.z), 5);
    expect(Math.abs(player.y - startY)).toBeLessThan(1.2);
    expect(world.insideWater(player.x, player.z)).toBe(false);
  });

  it('blocks stepping sideways through the parapets', () => {
    for (const side of [-1, 1]) {
      // Walk from the centre towards the parapet in 0.15 m steps like the player.
      let px = bridge.cx;
      let pz = bridge.cz;
      const [ux, uz] = bridgePoint(bridge, 0, side);
      const dx = ux - bridge.cx;
      const dz = uz - bridge.cz;
      for (let i = 0; i < 60; i++) {
        const [nx, nz] = world.resolve(px, pz, px + dx * 0.15, pz + dz * 0.15, PLAYER_RADIUS);
        px = nx;
        pz = nz;
      }
      const across = -(px - bridge.cx) * bridge.dirZ + (pz - bridge.cz) * bridge.dirX;
      expect(Math.sign(across)).toBe(side);
      expect(Math.abs(across)).toBeGreaterThan(bridge.halfWidth - BRIDGE_RAIL_THICKNESS - PLAYER_RADIUS - 0.05);
      expect(Math.abs(across)).toBeLessThanOrEqual(bridge.halfWidth - BRIDGE_RAIL_THICKNESS - PLAYER_RADIUS + 0.05);
    }
  });
});
