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

// Ground mesh: the fine 30 m DEM grid inside the data rectangle stitched to
// a coarse 125 m apron that reaches the horizon/fog, with water beds lowered.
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

  const water = levels.map((w) => ({
    rings: w.rings,
    bounds: w.rings.map(ringBounds),
    holes: w.holes,
    top: w.level - WATER_BED_DEPTH,
  }));

  const positions = new Float32Array(nx * nz * 3);
  const colors = new Float32Array(nx * nz * 3);
  const tmpColor = new THREE.Color();
  for (let r = 0; r < nz; r++) {
    const z = zs[r];
    for (let c = 0; c < nx; c++) {
      const x = xs[c];
      let y = terrain.heightAt(x, z);
      if (x >= b.minX - 1e-6 && x <= b.maxX + 1e-6 && z >= b.minZ - 1e-6 && z <= b.maxZ + 1e-6) {
        for (const w of water) {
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
          if (w.holes.some((hole) => pointInRing([x, z], hole))) continue;
          y = Math.min(y, w.top);
        }
      }
      const i = (r * nx + c) * 3;
      positions[i] = x;
      positions[i + 1] = y;
      positions[i + 2] = z;
      groundColor(y, tmpColor);
      colors[i] = tmpColor.r;
      colors[i + 1] = tmpColor.g;
      colors[i + 2] = tmpColor.b;
    }
  }

  const indices = new Uint32Array((nx - 1) * (nz - 1) * 6);
  let k = 0;
  for (let r = 0; r < nz - 1; r++) {
    for (let c = 0; c < nx - 1; c++) {
      const a = r * nx + c;
      const b2 = a + 1;
      const c2 = a + nx;
      const d = c2 + 1;
      indices[k++] = a;
      indices[k++] = c2;
      indices[k++] = b2;
      indices[k++] = b2;
      indices[k++] = c2;
      indices[k++] = d;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();

  const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true }));
  mesh.name = 'ground';
  mesh.receiveShadow = true;
  return mesh;
}
