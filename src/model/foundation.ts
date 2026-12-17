import type { Terrain } from '../geo/terrain.ts';
import { pointInRing } from './ground.ts';
import type { Point } from './types.ts';

export const FOUNDATION_DEPTH = 0.45; // walls continue this far below the lowest sampled ground
export const FLOOR_LIFT = 0.04; // floor sits this far above the highest sampled ground

// Lowest and highest ground under the whole footprint: boundary vertices,
// boundary points every ~2 m and an interior grid. Sampling only vertices
// lets a slope inside the outline rise above the floor and bury the walls.
export function footprintGroundRange(terrain: Terrain, footprint: Point[]): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  const visit = (x: number, z: number): void => {
    const h = terrain.heightAt(x, z);
    if (h < min) min = h;
    if (h > max) max = h;
  };
  const edgeStep = 2;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < footprint.length; i++) {
    const [x0, z0] = footprint[i];
    const [x1, z1] = footprint[(i + 1) % footprint.length];
    minX = Math.min(minX, x0);
    maxX = Math.max(maxX, x0);
    minZ = Math.min(minZ, z0);
    maxZ = Math.max(maxZ, z0);
    const len = Math.hypot(x1 - x0, z1 - z0);
    const n = Math.max(1, Math.ceil(len / edgeStep));
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      visit(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t);
    }
  }
  const gridStep = 2;
  for (let z = minZ + gridStep / 2; z < maxZ; z += gridStep) {
    for (let x = minX + gridStep / 2; x < maxX; x += gridStep) {
      if (pointInRing([x, z], footprint)) visit(x, z);
    }
  }
  if (!Number.isFinite(min)) visit(footprint[0][0], footprint[0][1]);
  return { min, max };
}
