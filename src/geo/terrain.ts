import { CENTER, METERS_PER_DEG_LAT, METERS_PER_DEG_LON } from './project.ts';

export interface FineTerrainGrid {
  lon0: number; // centre of the north-west cell
  lat0: number;
  resLon: number; // degrees per cell, positive east
  resLat: number; // degrees per cell, positive south
  cols: number;
  rows: number;
  heights: number[]; // decimetres, row-major north to south
}

export interface CoarseTerrainGrid {
  x0: number;
  z0: number;
  step: number;
  cols: number;
  rows: number;
  heights: number[]; // decimetres, row-major north to south
}

export interface TerrainData {
  source: string;
  units: 'dm';
  fine: FineTerrainGrid;
  coarse: CoarseTerrainGrid;
}

export interface Terrain {
  data: TerrainData;
  /** World-space extent of the fine (native 30 m) grid. */
  fineBounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  /** Elevation in metres at local world x (east) and z (south). */
  heightAt(x: number, z: number): number;
}

// Interpolates on the same triangulated surface the ground mesh renders
// (diagonal from bottom-left to top-right of each cell), so anything draped
// with heightAt() sits on the visible terrain rather than cutting through it.
function surfaceHeight(
  heights: number[],
  cols: number,
  rows: number,
  gc: number,
  gr: number,
): number {
  const c = Math.min(Math.max(gc, 0), cols - 1);
  const r = Math.min(Math.max(gr, 0), rows - 1);
  const c0 = Math.min(Math.floor(c), cols - 2);
  const r0 = Math.min(Math.floor(r), rows - 2);
  const tc = c - c0;
  const tr = r - r0;
  const ha = heights[r0 * cols + c0];
  const hb = heights[r0 * cols + c0 + 1];
  const hc = heights[(r0 + 1) * cols + c0];
  const hd = heights[(r0 + 1) * cols + c0 + 1];
  if (tc + tr <= 1) return (ha + (hb - ha) * tc + (hc - ha) * tr) / 10;
  return (hd + (hc - hd) * (1 - tc) + (hb - hd) * (1 - tr)) / 10;
}

// Axis nodes of the visible ground mesh: coarse DEM nodes outside the fine
// rectangle, fine nodes inside, coarse nodes again beyond it.
export function axisNodes(
  coarseStart: number,
  coarseStep: number,
  coarseCount: number,
  fineMin: number,
  fineMax: number,
  fineNodes: number,
  fineStep: number,
): number[] {
  const axis: number[] = [];
  for (let i = 0; i < coarseCount; i++) {
    const v = coarseStart + i * coarseStep;
    if (v < fineMin - 1e-6) axis.push(v);
  }
  for (let i = 0; i < fineNodes; i++) axis.push(fineMin + i * fineStep);
  for (let i = 0; i < coarseCount; i++) {
    const v = coarseStart + i * coarseStep;
    if (v > fineMax + 1e-6) axis.push(v);
  }
  return axis;
}

// Fractional node position on a sorted axis (clamped at both ends).
function axisPosition(axis: number[], v: number): number {
  const n = axis.length;
  if (v <= axis[0]) return 0;
  if (v >= axis[n - 1]) return n - 1;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (axis[mid] <= v) lo = mid;
    else hi = mid;
  }
  return lo + (v - axis[lo]) / (axis[hi] - axis[lo]);
}

// Interpolates on the same non-uniform triangulated grid the ground mesh
// renders (diagonal from south-west to north-east of each cell), so anything
// draped with heightAt() sits on the visible terrain in both the fine DEM
// rectangle and the coarse apron, including the stitch strip between them.
function gridHeight(heights: Float64Array, nx: number, nz: number, fc: number, fr: number): number {
  const c = Math.min(Math.max(fc, 0), nx - 1);
  const r = Math.min(Math.max(fr, 0), nz - 1);
  const c0 = Math.min(Math.floor(c), nx - 2);
  const r0 = Math.min(Math.floor(r), nz - 2);
  const tc = c - c0;
  const tr = r - r0;
  const ha = heights[r0 * nx + c0];
  const hb = heights[r0 * nx + c0 + 1];
  const hc = heights[(r0 + 1) * nx + c0];
  const hd = heights[(r0 + 1) * nx + c0 + 1];
  if (tc + tr <= 1) return ha + (hb - ha) * tc + (hc - ha) * tr;
  return hd + (hc - hd) * (1 - tc) + (hb - hd) * (1 - tr);
}

export function createTerrain(data: TerrainData): Terrain {
  const { fine, coarse } = data;
  const fineDx = fine.resLon * METERS_PER_DEG_LON;
  const fineDz = fine.resLat * METERS_PER_DEG_LAT;
  const fineX0 = (fine.lon0 - CENTER.lon) * METERS_PER_DEG_LON;
  const fineZ0 = (CENTER.lat - fine.lat0) * METERS_PER_DEG_LAT;
  const fineBounds = {
    minX: fineX0,
    maxX: fineX0 + (fine.cols - 1) * fineDx,
    minZ: fineZ0,
    maxZ: fineZ0 + (fine.rows - 1) * fineDz,
  };

  // Height at any node before stitching: native fine grid inside its bounds,
  // coarse DEM outside.
  const baseHeightAt = (x: number, z: number): number => {
    const fc = (x - fineX0) / fineDx;
    const fr = (z - fineZ0) / fineDz;
    if (fc >= 0 && fc <= fine.cols - 1 && fr >= 0 && fr <= fine.rows - 1) {
      return surfaceHeight(fine.heights, fine.cols, fine.rows, fc, fr);
    }
    let cc = (x - coarse.x0) / coarse.step;
    let cr = (z - coarse.z0) / coarse.step;
    // Outside the coarse apron keep the edge elevation (the plane is fogged out there).
    cc = Math.min(Math.max(cc, 0), coarse.cols - 1);
    cr = Math.min(Math.max(cr, 0), coarse.rows - 1);
    return surfaceHeight(coarse.heights, coarse.cols, coarse.rows, cc, cr);
  };

  // Build the exact stitched surface the ground mesh renders (same axes), so
  // heightAt() and the visible ground never disagree at the fine/coarse seam.
  const xs = axisNodes(coarse.x0, coarse.step, coarse.cols, fineBounds.minX, fineBounds.maxX, fine.cols, fineDx);
  const zs = axisNodes(coarse.z0, coarse.step, coarse.rows, fineBounds.minZ, fineBounds.maxZ, fine.rows, fineDz);
  const nx = xs.length;
  const nz = zs.length;
  const merged = new Float64Array(nx * nz);
  for (let r = 0; r < nz; r++) {
    for (let c = 0; c < nx; c++) merged[r * nx + c] = baseHeightAt(xs[c], zs[r]);
  }

  const heightAt = (x: number, z: number): number =>
    gridHeight(merged, nx, nz, axisPosition(xs, x), axisPosition(zs, z));

  return { data, fineBounds, heightAt };
}
