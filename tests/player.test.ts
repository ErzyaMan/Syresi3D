import { describe, expect, it } from 'vitest';
import {
  createPlayer,
  GRAVITY,
  JUMP_SPEED,
  PLAYER_RADIUS,
  RUN_SPEED,
  STEP_UP,
  stepPlayer,
  WALK_SPEED,
  type PlayerCommand,
} from '../src/game/player.ts';
import type { Point } from '../src/model/types.ts';
import type { WalkWorld } from '../src/game/world.ts';

const ground = (): PlayerCommand => ({ dirX: 0, dirZ: 0, run: false, jump: false });

function makeWorld(opts: { stepAt?: [number, number]; wallX?: number } = {}): WalkWorld {
  return {
    surfaceHeightAt: (x, z) => {
      let h = 10;
      if (opts.stepAt && x >= opts.stepAt[0]) h += opts.stepAt[1];
      return h;
    },
    insideWater: () => false,
    isInsideBuilding: () => false,
    resolve: (x, z, nx, nz): Point => {
      let px = nx;
      const pz = nz;
      if (opts.wallX !== undefined && px > opts.wallX) px = opts.wallX;
      if (!Number.isFinite(px)) px = x;
      return [px, pz];
    },
  };
}

function simulate(player: ReturnType<typeof createPlayer>, cmd: PlayerCommand, world: WalkWorld, seconds: number, dt = 1 / 60): void {
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) stepPlayer(player, dt, cmd, world);
}

describe('player physics', () => {
  it('stands on the surface and does not sink', () => {
    const world = makeWorld();
    const p = createPlayer(0, 0, world);
    expect(p.y).toBe(10);
    simulate(p, ground(), world, 1);
    expect(p.y).toBeCloseTo(10, 6);
    expect(p.grounded).toBe(true);
    expect(p.speed).toBe(0);
  });

  it('walks at about walking speed and runs faster with Shift', () => {
    const world = makeWorld();
    const walker = createPlayer(0, 0, world);
    simulate(walker, { ...ground(), dirX: 1 }, world, 2);
    expect(walker.speed).toBeGreaterThan(WALK_SPEED * 0.95);
    expect(walker.speed).toBeLessThanOrEqual(WALK_SPEED + 0.01);
    expect(walker.x).toBeGreaterThan(WALK_SPEED * 1.6);
    expect(walker.facing).toBeCloseTo(Math.PI / 2, 2);

    const runner = createPlayer(0, 0, world);
    simulate(runner, { ...ground(), dirX: 1, run: true }, world, 2);
    expect(runner.speed).toBeGreaterThan(WALK_SPEED * 1.4);
    expect(runner.speed).toBeLessThanOrEqual(RUN_SPEED + 0.01);
    expect(runner.x).toBeGreaterThan(walker.x * 1.4);
  });

  it('jumps on an edge and lands back on the ground', () => {
    const world = makeWorld();
    const p = createPlayer(0, 0, world);
    stepPlayer(p, 1 / 60, { ...ground(), jump: true }, world);
    expect(p.grounded).toBe(false);
    expect(p.vy).toBeGreaterThan(0);
    let peak = p.y;
    for (let i = 0; i < 60; i++) {
      stepPlayer(p, 1 / 60, { ...ground(), jump: true }, world);
      peak = Math.max(peak, p.y);
    }
    // Holding Space must not trigger a second jump in the air.
    expect(peak).toBeGreaterThan(10.8);
    expect(peak).toBeLessThan(10 + (JUMP_SPEED * JUMP_SPEED) / (2 * GRAVITY) + 0.1);
    simulate(p, { ...ground(), jump: true }, world, 1);
    expect(p.grounded).toBe(true);
    expect(p.y).toBeCloseTo(10, 5);
  });

  it('steps up small kerbs (roads) but is stopped by a tall ledge', () => {
    const low = makeWorld({ stepAt: [2, STEP_UP - 0.2] });
    const p = createPlayer(0, 0, low);
    simulate(p, { ...ground(), dirX: 1, run: true }, low, 1.2);
    expect(p.x).toBeGreaterThan(3.5);
    expect(p.y).toBeCloseTo(10 + STEP_UP - 0.2, 5);

    const high = makeWorld({ stepAt: [2, STEP_UP + 0.4] });
    const q = createPlayer(0, 0, high);
    simulate(q, { ...ground(), dirX: 1, run: true }, high, 1.5);
    expect(q.x).toBeLessThan(2.2);
    expect(q.y).toBeCloseTo(10, 5);
  });

  it('slides along and stops at walls', () => {
    const world = makeWorld({ wallX: 3 });
    const p = createPlayer(0, 0, world);
    simulate(p, { ...ground(), dirX: 1 }, world, 2);
    expect(p.x).toBeCloseTo(3, 5);
    // Diagonal movement along the wall keeps moving in z.
    const q = createPlayer(0, 0, world);
    simulate(q, { ...ground(), dirX: 1, dirZ: 1 }, world, 2);
    expect(q.x).toBeLessThanOrEqual(3 + 1e-6);
    expect(q.z).toBeGreaterThan(2.5);
    expect(PLAYER_RADIUS).toBeGreaterThan(0);
  });

  it('falls when walking off a ledge and lands below', () => {
    const world: WalkWorld = {
      surfaceHeightAt: (x) => (x > 1 ? 7 : 10),
      insideWater: () => false,
      isInsideBuilding: () => false,
      resolve: (_x, _z, nx, nz) => [nx, nz],
    };
    const p = createPlayer(0, 0, world);
    simulate(p, { ...ground(), dirX: 1, run: true }, world, 0.6);
    expect(p.x).toBeGreaterThan(1.5);
    // Mid-fall or already landed below the plateau.
    expect(p.y).toBeLessThanOrEqual(10);
    simulate(p, ground(), world, 1.2);
    expect(p.grounded).toBe(true);
    expect(p.y).toBeCloseTo(7, 5);
  });
});
