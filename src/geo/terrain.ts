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

function bilinear(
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
  const h00 = heights[r0 * cols + c0];
  const h01 = heights[r0 * cols + c0 + 1];
  const h10 = heights[(r0 + 1) * cols + c0];
  const h11 = heights[(r0 + 1) * cols + c0 + 1];
  const top = h00 * (1 - tc) + h01 * tc;
  const bottom = h10 * (1 - tc) + h11 * tc;
  return (top * (1 - tr) + bottom * tr) / 10;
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

  const heightAt = (x: number, z: number): number => {
    const fc = (x - fineX0) / fineDx;
    const fr = (z - fineZ0) / fineDz;
    if (fc >= 0 && fc <= fine.cols - 1 && fr >= 0 && fr <= fine.rows - 1) {
      return bilinear(fine.heights, fine.cols, fine.rows, fc, fr);
    }
    let cc = (x - coarse.x0) / coarse.step;
    let cr = (z - coarse.z0) / coarse.step;
    // Outside the coarse apron keep the edge elevation (the plane is fogged out there).
    cc = Math.min(Math.max(cc, 0), coarse.cols - 1);
    cr = Math.min(Math.max(cr, 0), coarse.rows - 1);
    return bilinear(coarse.heights, coarse.cols, coarse.rows, cc, cr);
  };

  return { data, fineBounds, heightAt };
}
