import * as THREE from 'three';
import { projectRing } from '../geo/project.ts';
import type { Terrain } from '../geo/terrain.ts';
import type { Point, WaterAreaData } from './types.ts';

// Water polygons are lowered into the terrain by this much so the flat water
// plane always sits above the ground inside its shoreline.
export const WATER_BED_DEPTH = 0.6;
export const WATER_SURFACE_OFFSET = 0.08;

export interface WaterLevel {
  area: WaterAreaData;
  rings: Point[][];
  holes: Point[][]; // land cutouts (islands) in local metres, open rings
  level: number; // metres above sea level
}

export function pointInRing(point: Point, ring: Point[]): boolean {
  const [px, pz] = point;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

interface RingBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

function ringBounds(ring: Point[]): RingBounds {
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

// Water surface elevation per area: the 20th percentile of terrain nodes
// inside the polygon (ignores bank pixels), with a denser fallback for small
// ponds that contain no fine grid nodes at all. Island holes are dry land and
// are excluded from the sample.
function computeLevel(terrain: Terrain, ring: Point[], holes: Point[][], bounds: RingBounds): number {
  const fine = terrain.data.fine;
  const grid = terrain.fineBounds;
  const dx = (grid.maxX - grid.minX) / (fine.cols - 1);
  const dz = (grid.maxZ - grid.minZ) / (fine.rows - 1);
  const bb = bounds;
  const values: number[] = [];
  const wet = (point: Point): boolean =>
    pointInRing(point, ring) && !holes.some((hole) => pointInRing(point, hole));

  const c0 = Math.max(0, Math.ceil((bb.minX - grid.minX) / dx));
  const c1 = Math.min(fine.cols - 1, Math.floor((bb.maxX - grid.minX) / dx));
  const r0 = Math.max(0, Math.ceil((bb.minZ - grid.minZ) / dz));
  const r1 = Math.min(fine.rows - 1, Math.floor((bb.maxZ - grid.minZ) / dz));
  for (let r = r0; r <= r1; r++) {
    const z = grid.minZ + r * dz;
    for (let c = c0; c <= c1; c++) {
      const x = grid.minX + c * dx;
      if (wet([x, z])) values.push(fine.heights[r * fine.cols + c] / 10);
    }
  }

  if (values.length === 0) {
    const step = 4;
    for (let z = bb.minZ; z <= bb.maxZ; z += step) {
      for (let x = bb.minX; x <= bb.maxX; x += step) {
        if (wet([x, z])) values.push(terrain.heightAt(x, z));
      }
    }
  }
  if (values.length === 0) {
    values.push(terrain.heightAt((bb.minX + bb.maxX) / 2, (bb.minZ + bb.maxZ) / 2));
  }

  values.sort((a, b) => a - b);
  const q = values[Math.floor((values.length - 1) * 0.2)];
  return Math.round(q * 10) / 10;
}

// Outside the shoreline the ground ramps up from just above the water plane
// to the DEM bank at this maximum rise/run slope, so the bank is never a
// near-vertical wall even where the 30 m DEM jumps straight to a high bank.
export const BANK_MAX_SLOPE = 2;
const BANK_EDGE_LIFT = 0.02;
const SHORE_CELL = 64;

interface CarverWater {
  rings: Point[][];
  bounds: RingBounds[];
  holes: Point[][];
  holeBounds: RingBounds[];
  top: number;
  surface: number;
}

interface ShoreSegment {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  surface: number;
}

export interface WaterCarver {
  /** Carved ground elevation at (x, z) from the unlowered DEM height `base`. */
  heightAt(x: number, z: number, base: number): number;
  /** Distance to the nearest shoreline in metres (Infinity when far away). */
  shoreDistance(x: number, z: number): number;
}

// Water-aware terrain model shared by the ground mesh and everything draped
// on it: water polygons are lowered into a bed, and the land around them is
// shaped into a bank ramp so the visible water reaches the traced shoreline.
export function createWaterCarver(levels: WaterLevel[]): WaterCarver {
  const waters: CarverWater[] = levels.map((w) => ({
    rings: w.rings,
    bounds: w.rings.map(ringBounds),
    holes: w.holes,
    holeBounds: w.holes.map(ringBounds),
    top: w.level - WATER_BED_DEPTH,
    surface: w.level + WATER_SURFACE_OFFSET + BANK_EDGE_LIFT,
  }));

  const segments: ShoreSegment[] = [];
  for (const w of waters) {
    for (const ring of [...w.rings, ...w.holes]) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        segments.push({ x0: a[0], z0: a[1], x1: b[0], z1: b[1], surface: w.surface });
      }
    }
  }
  const buckets = new Map<string, number[]>();
  const keyOf = (cx: number, cz: number): string => `${cx}:${cz}`;
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    const cx0 = Math.floor(Math.min(s.x0, s.x1) / SHORE_CELL);
    const cx1 = Math.floor(Math.max(s.x0, s.x1) / SHORE_CELL);
    const cz0 = Math.floor(Math.min(s.z0, s.z1) / SHORE_CELL);
    const cz1 = Math.floor(Math.max(s.z0, s.z1) / SHORE_CELL);
    for (let cz = cz0; cz <= cz1; cz++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const key = keyOf(cx, cz);
        let list = buckets.get(key);
        if (!list) {
          list = [];
          buckets.set(key, list);
        }
        list.push(i);
      }
    }
  }

  const waterTopAt = (x: number, z: number): number | null => {
    let top: number | null = null;
    for (const w of waters) {
      let inRing = false;
      for (let i = 0; i < w.rings.length; i++) {
        const bb = w.bounds[i];
        if (x < bb.minX || x > bb.maxX || z < bb.minZ || z > bb.maxZ) continue;
        if (pointInRing([x, z], w.rings[i])) {
          inRing = true;
          break;
        }
      }
      if (!inRing) continue;
      let inHole = false;
      for (let i = 0; i < w.holes.length; i++) {
        const bb = w.holeBounds[i];
        if (x < bb.minX || x > bb.maxX || z < bb.minZ || z > bb.maxZ) continue;
        if (pointInRing([x, z], w.holes[i])) {
          inHole = true;
          break;
        }
      }
      if (inHole) continue;
      top = top === null ? w.top : Math.min(top, w.top);
    }
    return top;
  };

  const nearestShore = (x: number, z: number): { dist: number; surface: number } | null => {
    const cx = Math.floor(x / SHORE_CELL);
    const cz = Math.floor(z / SHORE_CELL);
    let best = Infinity;
    let surface = 0;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const list = buckets.get(keyOf(cx + dx, cz + dz));
        if (!list) continue;
        for (const index of list) {
          const s = segments[index];
          const sx = s.x1 - s.x0;
          const sz = s.z1 - s.z0;
          const len2 = sx * sx + sz * sz;
          let t = len2 > 0 ? ((x - s.x0) * sx + (z - s.z0) * sz) / len2 : 0;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const px = s.x0 + sx * t - x;
          const pz = s.z0 + sz * t - z;
          const d2 = px * px + pz * pz;
          if (d2 < best) {
            best = d2;
            surface = s.surface;
          }
        }
      }
    }
    if (best === Infinity) return null;
    return { dist: Math.sqrt(best), surface };
  };

  return {
    heightAt(x: number, z: number, base: number): number {
      const top = waterTopAt(x, z);
      if (top !== null) return Math.min(base, top);
      const shore = nearestShore(x, z);
      if (shore === null) return base;
      const ramped = shore.surface + BANK_MAX_SLOPE * shore.dist;
      return Math.min(base, ramped);
    },
    shoreDistance(x: number, z: number): number {
      const shore = nearestShore(x, z);
      return shore === null ? Infinity : shore.dist;
    },
  };
}

export function withWaterCarving(terrain: Terrain, levels: WaterLevel[]): Terrain {
  const carver = createWaterCarver(levels);
  return {
    data: terrain.data,
    fineBounds: terrain.fineBounds,
    heightAt: (x, z) => carver.heightAt(x, z, terrain.heightAt(x, z)),
  };
}

export function computeWaterLevels(terrain: Terrain, waterAreas: WaterAreaData[]): WaterLevel[] {
  return waterAreas
    .filter((area) => area.rings.length > 0)
    .map((area) => {
      const rings = area.rings
        .map((ring) => projectRing(ring).slice(0, -1))
        .filter((ring) => ring.length >= 3);
      const holes = (area.holes ?? [])
        .map((ring) => projectRing(ring).slice(0, -1))
        .filter((ring) => ring.length >= 3);
      // Use the largest ring to estimate the surface level.
      let largest = rings[0];
      let largestSpan = 0;
      let largestBounds = ringBounds(rings[0]);
      for (const ring of rings) {
        const b = ringBounds(ring);
        const span = (b.maxX - b.minX) * (b.maxZ - b.minZ);
        if (span > largestSpan) {
          largestSpan = span;
          largest = ring;
          largestBounds = b;
        }
      }
      return { area, rings, holes, level: computeLevel(terrain, largest, holes, largestBounds) };
    })
    .filter((w) => w.rings.length > 0);
}

const LOW_COLOR = new THREE.Color('#73a262'); // floodplain meadows
const MID_COLOR = new THREE.Color('#8ea56d'); // village terrace
const HIGH_COLOR = new THREE.Color('#a3a876'); // uplands

function groundColor(height: number, out: THREE.Color): THREE.Color {
  if (height <= 84) return out.copy(LOW_COLOR).lerp(MID_COLOR, Math.max(0, (height - 76) / 8));
  if (height <= 108) return out.copy(MID_COLOR);
  return out.copy(MID_COLOR).lerp(HIGH_COLOR, Math.min(1, (height - 108) / 32));
}

export const CONTOUR_INTERVAL = 10; // metres

// Isolines every 5 m drawn on the fine DEM triangles: they turn the real
// height field into something readable from a distance without distorting it.
export function buildContours(terrain: Terrain, levels: WaterLevel[] = []): THREE.LineSegments {
  const fine = terrain.data.fine;
  const b = terrain.fineBounds;
  const dx = (b.maxX - b.minX) / (fine.cols - 1);
  const dz = (b.maxZ - b.minZ) / (fine.rows - 1);
  const height = (r: number, c: number): number => fine.heights[r * fine.cols + c] / 10;
  const xOf = (c: number): number => b.minX + c * dx;
  const zOf = (r: number): number => b.minZ + r * dz;

  // Nodes lowered into water beds must not produce floating isolines.
  const washed = new Uint8Array(fine.cols * fine.rows);
  const water = levels.map((w) => ({
    rings: w.rings,
    bounds: w.rings.map(ringBounds),
    holes: w.holes,
    holeBounds: w.holes.map(ringBounds),
  }));
  const inWater = (point: Point, w: (typeof water)[number]): boolean => {
    if (!w.rings.some((ring) => pointInRing(point, ring))) return false;
    return !w.holes.some((hole) => pointInRing(point, hole));
  };
  for (const w of water) {
    // Island holes are only cut out of the outer ring they sit in; scanning the
    // outer bounding box and rejecting hole points covers that without clipping.
    for (let i = 0; i < w.rings.length; i++) {
      const bb = w.bounds[i];
      const c0 = Math.max(0, Math.ceil((bb.minX - b.minX) / dx));
      const c1 = Math.min(fine.cols - 1, Math.floor((bb.maxX - b.minX) / dx));
      const r0 = Math.max(0, Math.ceil((bb.minZ - b.minZ) / dz));
      const r1 = Math.min(fine.rows - 1, Math.floor((bb.maxZ - b.minZ) / dz));
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const point: Point = [xOf(c), zOf(r)];
          if (inWater(point, w)) washed[r * fine.cols + c] = 1;
        }
      }
    }
  }
  // Isolines follow the raw DEM, so cells where the bank ramp lowers the
  // ground would leave contours floating above the carved bank: skip them too.
  const carver = createWaterCarver(levels);
  for (let r = 0; r < fine.rows; r++) {
    for (let c = 0; c < fine.cols; c++) {
      const i = r * fine.cols + c;
      if (washed[i]) continue;
      const h = height(r, c);
      if (carver.heightAt(xOf(c), zOf(r), h) < h - 1e-6) washed[i] = 2;
    }
  }

  let min = Infinity;
  let max = -Infinity;
  for (const h of fine.heights) {
    if (h / 10 < min) min = h / 10;
    if (h / 10 > max) max = h / 10;
  }

  const positions: number[] = [];
  const addTriangle = (
    x1: number, z1: number, h1: number,
    x2: number, z2: number, h2: number,
    x3: number, z3: number, h3: number,
    level: number,
  ): void => {
    const pts: [number, number][] = [];
    const edge = (xa: number, za: number, ha: number, xb: number, zb: number, hb: number): void => {
      if (ha < level === hb < level) return;
      const t = (level - ha) / (hb - ha);
      pts.push([xa + (xb - xa) * t, za + (zb - za) * t]);
    };
    edge(x1, z1, h1, x2, z2, h2);
    edge(x2, z2, h2, x3, z3, h3);
    edge(x3, z3, h3, x1, z1, h1);
    if (pts.length !== 2) return;
    const y = level + 0.15;
    positions.push(pts[0][0], y, pts[0][1], pts[1][0], y, pts[1][1]);
  };

  const firstLevel = Math.ceil((min + 0.01) / CONTOUR_INTERVAL) * CONTOUR_INTERVAL;
  for (let level = firstLevel; level < max; level += CONTOUR_INTERVAL) {
    for (let r = 0; r < fine.rows - 1; r++) {
      for (let c = 0; c < fine.cols - 1; c++) {
        if (washed[r * fine.cols + c] || washed[r * fine.cols + c + 1] || washed[(r + 1) * fine.cols + c] || washed[(r + 1) * fine.cols + c + 1]) {
          continue;
        }
        const ha = height(r, c);
        const hb = height(r, c + 1);
        const hc = height(r + 1, c);
        const hd = height(r + 1, c + 1);
        if (level < Math.min(ha, hb, hc, hd) || level > Math.max(ha, hb, hc, hd)) continue;
        const xa = xOf(c);
        const xb = xOf(c + 1);
        const za = zOf(r);
        const zc = zOf(r + 1);
        // Same diagonal as the ground mesh: (a, c, b) and (b, c, d).
        addTriangle(xa, za, ha, xa, zc, hc, xb, za, hb, level);
        addTriangle(xb, za, hb, xa, zc, hc, xb, zc, hd, level);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const mat = new THREE.LineBasicMaterial({
    color: '#4f6e47',
    transparent: true,
    opacity: 0.3,
    depthWrite: false,
  });
  const lines = new THREE.LineSegments(geo, mat);
  lines.name = 'contours';
  return lines;
}

function uniqueAxis(coarseStart: number, coarseStep: number, coarseCount: number, fineMin: number, fineMax: number, fineNodes: number, fineStep: number): number[] {
  const axis: number[] = [];
  // Drop coarse nodes that land almost on top of the fine boundary: the thin
  // sliver between them would turn a normal DEM height difference into a wall.
  for (let i = 0; i < coarseCount; i++) {
    const v = coarseStart + i * coarseStep;
    if (v < fineMin - coarseStep * 0.5) axis.push(v);
  }
  for (let i = 0; i < fineNodes; i++) axis.push(fineMin + i * fineStep);
  for (let i = 0; i < coarseCount; i++) {
    const v = coarseStart + i * coarseStep;
    if (v > fineMax + coarseStep * 0.5) axis.push(v);
  }
  return axis;
}

// Boundary cells crossed by a water shoreline are subdivided this many times
// per axis so the carved river bed meets the traced bank instead of letting the
// 30 m DEM triangles bridge over the water edge.
const WATER_BANK_SUBDIV = 10;

function lowerBound(axis: number[], v: number): number {
  let lo = 0;
  let hi = axis.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (axis[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function upperBound(axis: number[], v: number): number {
  let lo = 0;
  let hi = axis.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (axis[mid] <= v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function segmentIntersectsRect(
  x0: number, z0: number, x1: number, z1: number,
  minX: number, maxX: number, minZ: number, maxZ: number,
): boolean {
  const dx = x1 - x0;
  const dz = z1 - z0;
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  return clip(-dx, x0 - minX) && clip(dx, maxX - x0) && clip(-dz, z0 - minZ) && clip(dz, maxZ - z0);
}

// Ground mesh: the fine 30 m DEM grid inside the data rectangle stitched to
// a coarse 125 m apron that reaches the horizon/fog, with water beds lowered
// and bank ramps carved. Cells touched by a shoreline are locally subdivided
// and their inside-water vertices are dropped into the bed, so the visible
// water reaches the traced bank regardless of where the 30 m DEM nodes fall.
export function buildGround(terrain: Terrain, levels: WaterLevel[]): THREE.Mesh {
  const fine = terrain.data.fine;
  const coarse = terrain.data.coarse;
  const b = terrain.fineBounds;
  const fineDx = (b.maxX - b.minX) / (fine.cols - 1);
  const fineDz = (b.maxZ - b.minZ) / (fine.rows - 1);
  const xs = uniqueAxis(coarse.x0, coarse.step, coarse.cols, b.minX, b.maxX, fine.cols, fineDx);
  const zs = uniqueAxis(coarse.z0, coarse.step, coarse.rows, b.minZ, b.maxZ, fine.rows, fineDz);
  const nx = xs.length;
  const nz = zs.length;
  const carver = createWaterCarver(levels);

  // Raw DEM on the base grid: the mesh keeps every grid node (and test probes
  // rely on it), while refined sub-vertices interpolate between these raw
  // values first and only then get water carving applied.
  const baseRaw = new Float64Array(nx * nz);
  for (let r = 0; r < nz; r++) {
    for (let c = 0; c < nx; c++) baseRaw[r * nx + c] = terrain.heightAt(xs[c], zs[r]);
  }

  const cellCols = nx - 1;
  // Mark every base cell whose area is crossed by a shoreline (outer ring or
  // island hole).
  const refine = new Uint8Array(cellCols * (nz - 1));
  const markSegment = (x0: number, z0: number, x1: number, z1: number): void => {
    const minX = Math.min(x0, x1);
    const maxX = Math.max(x0, x1);
    const minZ = Math.min(z0, z1);
    const maxZ = Math.max(z0, z1);
    const c0 = Math.max(0, lowerBound(xs, minX) - 1);
    const c1 = Math.min(nx - 2, upperBound(xs, maxX) - 1);
    const r0 = Math.max(0, lowerBound(zs, minZ) - 1);
    const r1 = Math.min(nz - 2, upperBound(zs, maxZ) - 1);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        if (refine[r * cellCols + c]) continue;
        if (segmentIntersectsRect(x0, z0, x1, z1, xs[c], xs[c + 1], zs[r], zs[r + 1])) {
          refine[r * cellCols + c] = 1;
        }
      }
    }
  };
  for (const w of levels) {
    for (const ring of [...w.rings, ...w.holes]) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b2 = ring[(i + 1) % ring.length];
        markSegment(a[0], a[1], b2[0], b2[1]);
      }
    }
  }

  // Grow the refined strip over every neighbouring cell where the bank ramp
  // could lower the surface. Unrefined cells keep the plain DEM triangles
  // between base nodes, and the ramp is guaranteed not to touch them, so
  // refined sub-vertices along a shared edge stay collinear with the plain
  // neighbour triangle edges (no T-junction cracks).
  let minSurface = Infinity;
  for (const w of levels) minSurface = Math.min(minSurface, w.level + WATER_SURFACE_OFFSET + BANK_EDGE_LIFT);
  const cellRawMax = (r: number, c: number): number => {
    const a = r * nx + c;
    return Math.max(baseRaw[a], baseRaw[a + 1], baseRaw[a + nx], baseRaw[a + nx + 1]);
  };
  const queue: number[] = [];
  for (let i = 0; i < refine.length; i++) if (refine[i]) queue.push(i);
  const tryGrow = (r: number, c: number): void => {
    if (r < 0 || r >= nz - 1 || c < 0 || c >= cellCols) return;
    const idx = r * cellCols + c;
    if (refine[idx]) return;
    const cx = (xs[c] + xs[c + 1]) / 2;
    const cz = (zs[r] + zs[r + 1]) / 2;
    // A cell whose corners are carved unevenly (partly lowered into a water
    // bed, partly dry) would interpolate its carved corners differently from
    // the refined sub-vertices along the shared edge, so refine it as well.
    const a = r * nx + c;
    const r0 = baseRaw[a];
    const r1 = baseRaw[a + 1];
    const r2 = baseRaw[a + nx];
    const r3 = baseRaw[a + nx + 1];
    const h0 = carver.heightAt(xs[c], zs[r], r0);
    const h1 = carver.heightAt(xs[c + 1], zs[r], r1);
    const h2 = carver.heightAt(xs[c], zs[r + 1], r2);
    const h3 = carver.heightAt(xs[c + 1], zs[r + 1], r3);
    if (h0 < r0 - 1e-9 || h1 < r1 - 1e-9 || h2 < r2 - 1e-9 || h3 < r3 - 1e-9) {
      const allSame = Math.abs(h0 - h1) < 1e-9 && Math.abs(h0 - h2) < 1e-9 && Math.abs(h0 - h3) < 1e-9;
      if (!allSame) {
        refine[idx] = 1;
        queue.push(idx);
        return;
      }
    }
    const dist = carver.shoreDistance(cx, cz);
    // shoreDistance is exact within the 64 m bucket radius; the ramp cannot
    // reach beyond (highest DEM - lowest water edge) / BANK_MAX_SLOPE < 64 m.
    if (!(dist <= 64)) return;
    const halfDiag = Math.hypot(xs[c + 1] - xs[c], zs[r + 1] - zs[r]) / 2;
    const lower = Math.max(0, dist - halfDiag);
    if (cellRawMax(r, c) > minSurface + BANK_MAX_SLOPE * lower + 1e-6) {
      refine[idx] = 1;
      queue.push(idx);
    }
  };
  for (let q = 0; q < queue.length; q++) {
    const idx = queue[q];
    const r = Math.floor(idx / cellCols);
    const c = idx - r * cellCols;
    tryGrow(r - 1, c);
    tryGrow(r + 1, c);
    tryGrow(r, c - 1);
    tryGrow(r, c + 1);
  }

  const positions: number[] = [];
  const colors: number[] = [];
  const tmpColor = new THREE.Color();

  for (let r = 0; r < nz; r++) {
    const z = zs[r];
    for (let c = 0; c < nx; c++) {
      const x = xs[c];
      const raw = baseRaw[r * nx + c];
      const y = carver.heightAt(x, z, raw);
      positions.push(x, y, z);
      groundColor(y, tmpColor);
      colors.push(tmpColor.r, tmpColor.g, tmpColor.b);
    }
  }

  const addVertex = (x: number, y: number, z: number): number => {
    const index = positions.length / 3;
    positions.push(x, y, z);
    groundColor(y, tmpColor);
    colors.push(tmpColor.r, tmpColor.g, tmpColor.b);
    return index;
  };

  const indices: number[] = [];
  const K = WATER_BANK_SUBDIV;
  for (let r = 0; r < nz - 1; r++) {
    const z0 = zs[r];
    const z1 = zs[r + 1];
    for (let c = 0; c < nx - 1; c++) {
      const a = r * nx + c;
      const b2 = a + 1;
      const c2 = a + nx;
      const d = c2 + 1;
      if (!refine[r * cellCols + c]) {
        indices.push(a, c2, b2, b2, c2, d);
        continue;
      }
      const x0 = xs[c];
      const x1 = xs[c + 1];
      const ya = baseRaw[a];
      const yb = baseRaw[b2];
      const yc = baseRaw[c2];
      const yd = baseRaw[d];
      const local: number[] = new Array((K + 1) * (K + 1));
      for (let j = 0; j <= K; j++) {
        const v = j / K;
        const z = z0 + (z1 - z0) * v;
        for (let i = 0; i <= K; i++) {
          let index: number;
          if (j === 0 && i === 0) index = a;
          else if (j === 0 && i === K) index = b2;
          else if (j === K && i === 0) index = c2;
          else if (j === K && i === K) index = d;
          else {
            const u = i / K;
            const x = x0 + (x1 - x0) * u;
            // Same triangle split as heightAt (a-c-b, b-c-d), then the
            // water carver lowers the bed / shapes the bank.
            const base =
              u + v <= 1
                ? ya + (yb - ya) * u + (yc - ya) * v
                : yd + (yc - yd) * (1 - u) + (yb - yd) * (1 - v);
            const y = carver.heightAt(x, z, base);
            index = addVertex(x, y, z);
          }
          local[j * (K + 1) + i] = index;
        }
      }
      for (let j = 0; j < K; j++) {
        for (let i = 0; i < K; i++) {
          const va = local[j * (K + 1) + i];
          const vb = local[j * (K + 1) + i + 1];
          const vc = local[(j + 1) * (K + 1) + i];
          const vd = local[(j + 1) * (K + 1) + i + 1];
          indices.push(va, vc, vb, vb, vc, vd);
        }
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();

  const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true }));
  mesh.name = 'ground';
  mesh.receiveShadow = true;
  return mesh;
}
