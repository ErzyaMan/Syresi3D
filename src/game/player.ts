import type { Point } from '../model/types.ts';
import type { WalkWorld } from './world.ts';

export const PLAYER_RADIUS = 0.34; // metres
export const PLAYER_HEIGHT = 1.7; // metres, top of the head
export const PLAYER_EYE = 1.55; // metres, camera look-at height on the body
export const WALK_SPEED = 3.4; // m/s
export const RUN_SPEED = 6.2; // m/s
export const JUMP_SPEED = 7.0; // m/s (about 1.1 m high jump)
export const GRAVITY = 22; // m/s^2
export const STEP_UP = 0.5; // max ledge height stepped onto without jumping
export const SNAP_DOWN = 0.6; // max drop that keeps the player grounded

const GROUND_ACCEL = 30;
const AIR_ACCEL = 9;
const MAX_SUBSTEP = 0.1; // metres moved per collision substep

export interface PlayerState {
  x: number;
  y: number; // feet height
  z: number;
  vx: number;
  vy: number;
  vz: number;
  grounded: boolean;
  facing: number; // radians, direction the character faces: atan2(vx, vz)
  phase: number; // walk cycle phase in radians
  speed: number; // horizontal speed m/s
  jumpHeld: boolean;
}

export interface PlayerCommand {
  dirX: number; // world-space wish direction x (need not be normalised)
  dirZ: number; // world-space wish direction z
  run: boolean;
  jump: boolean;
}

export function createPlayer(x: number, z: number, world: WalkWorld, facing = 0): PlayerState {
  return {
    x,
    z,
    y: world.surfaceHeightAt(x, z),
    vx: 0,
    vy: 0,
    vz: 0,
    grounded: true,
    facing,
    phase: 0,
    speed: 0,
    jumpHeld: false,
  };
}

function approach(value: number, target: number, maxDelta: number): number {
  if (value < target) return Math.min(target, value + maxDelta);
  if (value > target) return Math.max(target, value - maxDelta);
  return target;
}

function lerpAngle(a: number, b: number, t: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

/**
 * Advances the walker by dt seconds: acceleration towards the wish direction,
 * gravity, jump edges, small step-ups onto roads and kerbs, sliding collision
 * through the walk world. Deterministic and independent of Three.js.
 */
export function stepPlayer(state: PlayerState, dt: number, cmd: PlayerCommand, world: WalkWorld): void {
  const step = Math.max(0, Math.min(dt, 0.1));
  if (step === 0) return;

  let dx = cmd.dirX;
  let dz = cmd.dirZ;
  const dl = Math.hypot(dx, dz);
  if (dl > 1) {
    dx /= dl;
    dz /= dl;
  }
  const maxSpeed = cmd.run ? RUN_SPEED : WALK_SPEED;
  const accel = (state.grounded ? GROUND_ACCEL : AIR_ACCEL) * step;
  state.vx = approach(state.vx, dx * maxSpeed, accel);
  state.vz = approach(state.vz, dz * maxSpeed, accel);

  const hSpeed = Math.hypot(state.vx, state.vz);
  const substeps = Math.max(1, Math.min(6, Math.ceil((hSpeed * step) / MAX_SUBSTEP)));
  const h = step / substeps;

  for (let i = 0; i < substeps; i++) {
    // --- Horizontal movement with collision and step-up limit ---------------
    const ox = state.x;
    const oz = state.z;
    const nx = ox + state.vx * h;
    const nz = oz + state.vz * h;

    let target: Point = world.resolve(ox, oz, nx, nz, PLAYER_RADIUS);
    if (state.grounded && world.surfaceHeightAt(target[0], target[1]) - state.y > STEP_UP) {
      // Too high to step onto: try sliding along one axis at a time.
      const tx = world.resolve(ox, oz, nx, oz, PLAYER_RADIUS);
      const tz = world.resolve(ox, oz, ox, nz, PLAYER_RADIUS);
      const okX = world.surfaceHeightAt(tx[0], tx[1]) - state.y <= STEP_UP;
      const okZ = world.surfaceHeightAt(tz[0], tz[1]) - state.y <= STEP_UP;
      if (okX && okZ) {
        target = Math.hypot(tx[0] - ox, tx[1] - oz) >= Math.hypot(tz[0] - ox, tz[1] - oz) ? tx : tz;
      } else if (okX) {
        target = tx;
      } else if (okZ) {
        target = tz;
      } else {
        target = [ox, oz];
      }
    }
    state.x = target[0];
    state.z = target[1];
    // Keep tangential velocity when sliding along walls, drop it when stopped.
    state.vx = (state.x - ox) / h;
    state.vz = (state.z - oz) / h;

    // --- Vertical movement ---------------------------------------------------
    if (state.grounded) {
      const g = world.surfaceHeightAt(state.x, state.z);
      if (cmd.jump && !state.jumpHeld) {
        state.vy = JUMP_SPEED;
        state.grounded = false;
        state.jumpHeld = true;
        state.y += state.vy * h;
      } else if (state.y - g > SNAP_DOWN) {
        // Walked off a ledge: start falling.
        state.grounded = false;
        state.vy = 0;
        state.y += state.vy * h;
      } else {
        state.y = g;
        state.vy = 0;
      }
    }
    if (!state.grounded) {
      state.vy -= GRAVITY * h;
      state.y += state.vy * h;
      const g = world.surfaceHeightAt(state.x, state.z);
      if (state.y <= g && state.vy <= 0) {
        state.y = g;
        state.vy = 0;
        state.grounded = true;
      }
    }
  }

  state.jumpHeld = cmd.jump;
  state.speed = Math.hypot(state.vx, state.vz);
  if (state.speed > 0.25) {
    const targetFacing = Math.atan2(state.vx, state.vz);
    state.facing = lerpAngle(state.facing, targetFacing, 1 - Math.exp(-14 * step));
    state.phase += state.speed * step * (cmd.run ? 2.7 : 3.4);
  } else {
    state.phase *= Math.exp(-10 * step);
  }
}
