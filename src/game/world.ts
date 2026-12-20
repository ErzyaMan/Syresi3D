import type { Terrain } from '../geo/terrain.ts';
import { projectRing } from '../geo/project.ts';
import { pointInRing } from '../model/ground.ts';
import type { TreeTuple } from '../model/trees.ts';
import type { TrackData } from '../model/tracks.ts';
import { trackWidth } from '../model/tracks.ts';
import type { BuildingData, Point, VillageData } from '../model/types.ts';
import { ROAD_Y, type RoadWidthData } from '../model/village.ts';
import { roadWidth } from '../model/style.ts';
import type { FenceData } from '../model/fences.ts';
import type { ExtraBuildingData, GreenhouseData } from '../model/extras.ts';
import { bridgePoint, bridgeRails, kalyaBridge, type BridgeDef } from '../model/bridge.ts';

export { ROAD_Y };
export const TRACK_Y = 0.22; // matches buildTracks lift in src/model/village.ts
export const FENCE_HALF_THICKNESS = 0.1;
export const TREE_TRUNK_RADIUS = 0.3;

export interface WalkWorldInput {
  terrain: Terrain;
  village: VillageData;
  roadWidths?: RoadWidthData;
  tracks?: TrackData;
  fences?: FenceData;
  trees?: TreeTuple[];
  extraBuildings?: ExtraBuildingData;
  greenhouses?: GreenhouseData;
}

export interface WalkWorld {
  /** Height of the visible walking surface (terrain, road or track) at x/z. */
  surfaceHeightAt(x: number, z: number): number;
  /** True inside a pond/lake/oxbow polygon (the character may not enter water). */
  insideWater(x: number, z: number): boolean;
  /** True inside a building footprint, or within margin metres of its walls. */
  isInsideBuilding(x: number, z: number, margin?: number): boolean;
  /** The Kalya road bridge (walkable deck, solid parapets), if the data has it. */
  bridge?: BridgeDef | null;
  /**
   * Moves a circle of radius r from (x, z) towards (nx, nz), sliding along
   * building walls, fences and tree trunks and refusing to enter water.
   */
  resolve(x: number, z: number, nx: number, nz: number, radius: number): Point;
}

interface Grid {
  cell: number;
  cells: Map<number, number[]>;
}

function gridKey(cx: number, cz: number): number {
  return (cx + 8192) * 16384 + (cz + 8192);
}

function createGrid(cell: number): Grid {
  return { cell, cells: new Map() };
}

function insertGrid(grid: Grid, index: number, minX: number, maxX: number, minZ: number, maxZ: number): void {
  const c = grid.cell;
  const cx0 = Math.floor(minX / c);
  const cx1 = Math.floor(maxX / c);
  const cz0 = Math.floor(minZ / c);
  const cz1 = Math.floor(maxZ / c);
  for (let cx = cx0; cx <= cx1; cx++) {
    for (let cz = cz0; cz <= cz1; cz++) {
      const k = gridKey(cx, cz);
      let list = grid.cells.get(k);
      if (!list) {
        list = [];
        grid.cells.set(k, list);
      }
      list.push(index);
    }
  }
}

function queryGrid(grid: Grid, minX: number, maxX: number, minZ: number, maxZ: number, out: number[]): number[] {
  const c = grid.cell;
  const cx0 = Math.floor(minX / c);
  const cx1 = Math.floor(maxX / c);
  const cz0 = Math.floor(minZ / c);
  const cz1 = Math.floor(maxZ / c);
  for (let cx = cx0; cx <= cx1; cx++) {
    for (let cz = cz0; cz <= cz1; cz++) {
      const list = grid.cells.get(gridKey(cx, cz));
      if (list) for (const id of list) out.push(id);
    }
  }
  return out;
}

interface Poly {
  ring: Point[];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  centroid: Point;
}

function polyBounds(ring: Point[]): { minX: number; maxX: number; minZ: number; maxZ: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of ring) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minZ, maxZ };
}

function makePoly(ring: Point[], centroid?: Point): Poly {
  const b = polyBounds(ring);
  let cx = 0;
  let cz = 0;
  if (!centroid) {
    for (const [x, z] of ring) {
      cx += x;
      cz += z;
    }
    cx /= ring.length;
    cz /= ring.length;
  } else {
    [cx, cz] = centroid;
  }
  return { ring, ...b, centroid: [cx, cz] };
}

// Closest point on a polygon boundary to (px, pz).
function closestOnPoly(px: number, pz: number, ring: Point[]): { qx: number; qz: number; dist: number } {
  let best = Infinity;
  let qx = px;
  let qz = pz;
  for (let i = 0; i < ring.length; i++) {
    const [ax, az] = ring[i];
    const [bx, bz] = ring[(i + 1) % ring.length];
    const dx = bx - ax;
    const dz = bz - az;
    const len2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / len2));
    const cx = ax + dx * t;
    const cz = az + dz * t;
    const d = Math.hypot(px - cx, pz - cz);
    if (d < best) {
      best = d;
      qx = cx;
      qz = cz;
    }
  }
  return { qx, qz, dist: best };
}

// Pushes a circle at (px, pz) out of a polygon; returns null when clear.
function pushOutPoly(px: number, pz: number, radius: number, poly: Poly): Point | null {
  if (px < poly.minX - radius || px > poly.maxX + radius || pz < poly.minZ - radius || pz > poly.maxZ + radius) {
    return null;
  }
  const inside = pointInRing([px, pz], poly.ring);
  const near = closestOnPoly(px, pz, poly.ring);
  if (!inside && near.dist >= radius) return null;
  if (near.dist < 1e-6) {
    // Centre sits on the boundary: push away from the polygon centroid.
    let ux = px - poly.centroid[0];
    let uz = pz - poly.centroid[1];
    const ul = Math.hypot(ux, uz) || 1;
    ux /= ul;
    uz /= ul;
    return [near.qx + ux * radius, near.qz + uz * radius];
  }
  if (inside) {
    // Move from the circle centre straight through the nearest wall point by
    // the distance to that wall plus the radius, so the circle ends up outside.
    // (near.q - centre) points outward.
    const ux = (near.qx - px) / near.dist;
    const uz = (near.qz - pz) / near.dist;
    const dist = near.dist + radius;
    return [px + ux * dist, pz + uz * dist];
  }
  const ux = (px - near.qx) / near.dist;
  const uz = (pz - near.qz) / near.dist;
  const d = radius - near.dist;
  return [px + ux * d, pz + uz * d];
}

interface FenceSeg {
  ax: number;
  az: number;
  bx: number;
  bz: number;
}

interface TreePoint {
  x: number;
  z: number;
  radius: number;
}

interface SurfaceSeg {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  half: number;
  lift: number;
}

function pointSegmentDistance(px: number, pz: number, s: { ax: number; az: number; bx: number; bz: number }): { dist: number; qx: number; qz: number } {
  const dx = s.bx - s.ax;
  const dz = s.bz - s.az;
  const len2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((px - s.ax) * dx + (pz - s.az) * dz) / len2));
  const qx = s.ax + dx * t;
  const qz = s.az + dz * t;
  return { dist: Math.hypot(px - qx, pz - qz), qx, qz };
}

export function createWalkWorld(input: WalkWorldInput): WalkWorld {
  const { terrain, village } = input;

  // --- Buildings (houses, church and other OSM footprints) -----------------
  const polys: Poly[] = [];
  const buildingGrid = createGrid(24);
  for (const b of village.buildings as BuildingData[]) {
    const projected = projectRing(b.ring);
    const ring = projected.slice(0, -1);
    if (ring.length < 3) continue;
    const poly = makePoly(ring);
    const index = polys.length;
    polys.push(poly);
    insertGrid(buildingGrid, index, poly.minX, poly.maxX, poly.minZ, poly.maxZ);
  }
  // Satellite-traced outbuildings and greenhouses also block the walker.
  for (const ring of [
    ...(input.extraBuildings?.buildings ?? []).map((b) => b.ring),
    ...(input.greenhouses?.greenhouses ?? []).map((g) => g.ring),
  ]) {
    if (ring.length < 3) continue;
    const poly = makePoly(ring);
    const index = polys.length;
    polys.push(poly);
    insertGrid(buildingGrid, index, poly.minX, poly.maxX, poly.minZ, poly.maxZ);
  }
  // --- Water polygons ------------------------------------------------------
  // One entry per outer water ring; island holes are subtracted from the outer
  // ring that contains them.
  const waterPolys: { poly: Poly; holes: Poly[] }[] = [];
  const waterGrid = createGrid(64);
  for (const area of village.waterAreas) {
    const areaHoles: Poly[] = [];
    for (const hole of area.holes ?? []) {
      const pts = projectRing(hole).slice(0, -1);
      if (pts.length >= 3) areaHoles.push(makePoly(pts));
    }
    for (const ring of area.rings) {
      const pts = projectRing(ring).slice(0, -1);
      if (pts.length < 3) continue;
      const poly = makePoly(pts);
      const holes = areaHoles.filter((hole) => pointInRing(hole.ring[0], poly.ring));
      const index = waterPolys.length;
      waterPolys.push({ poly, holes });
      insertGrid(waterGrid, index, poly.minX, poly.maxX, poly.minZ, poly.maxZ);
    }
  }

  const bridge = kalyaBridge(village, input.roadWidths?.widths);

  // --- Fences --------------------------------------------------------------
  const fenceSegs: FenceSeg[] = [];
  const fenceGrid = createGrid(16);
  const addFence = (x0: number, z0: number, x1: number, z1: number): void => {
    const index = fenceSegs.length;
    fenceSegs.push({ ax: x0, az: z0, bx: x1, bz: z1 });
    insertGrid(fenceGrid, index, Math.min(x0, x1) - 0.5, Math.max(x0, x1) + 0.5, Math.min(z0, z1) - 0.5, Math.max(z0, z1) + 0.5);
  };
  for (const [x0, z0, x1, z1] of input.fences?.segments ?? []) addFence(x0, z0, x1, z1);
  // Bridge parapets block the walker like fences, leaving the roadway open.
  if (bridge) for (const [x0, z0, x1, z1] of bridgeRails(bridge)) addFence(x0, z0, x1, z1);

  // --- Tree trunks ---------------------------------------------------------
  const treePoints: TreePoint[] = [];
  const treeGrid = createGrid(8);
  for (const [x, z, , , variant] of input.trees ?? []) {
    const index = treePoints.length;
    // Conifers have thicker trunks than deciduous trees.
    const radius = TREE_TRUNK_RADIUS * (variant === 1 ? 1.15 : 1);
    treePoints.push({ x, z, radius });
    insertGrid(treeGrid, index, x - radius, x + radius, z - radius, z + radius);
  }

  // --- Roads and tracks (walkable lifted ribbons) --------------------------
  const surfaces: SurfaceSeg[] = [];
  const surfaceGrid = createGrid(16);
  const pushLine = (pts: Point[], half: number, lift: number): void => {
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, az] = pts[i];
      const [bx, bz] = pts[i + 1];
      if (Math.hypot(bx - ax, bz - az) < 1e-4) continue;
      const index = surfaces.length;
      surfaces.push({ ax, az, bx, bz, half, lift });
      insertGrid(surfaceGrid, index, Math.min(ax, bx) - half, Math.max(ax, bx) + half, Math.min(az, bz) - half, Math.max(az, bz) + half);
    }
  };
  const hiddenRoads = new Set(input.tracks?.hidden ?? []);
  const fixes = input.tracks?.fixes ?? {};
  const roadWidths = input.roadWidths?.widths;
  for (const road of village.roads) {
    const key = String(road.id);
    if (hiddenRoads.has(key)) continue;
    const fixed = fixes[key];
    const pts: Point[] = fixed ? fixed.map(([x, z]) => [x, z] as Point) : projectRing(road.line);
    if (pts.length < 2) continue;
    pushLine(pts, roadWidth(road.highway, roadWidths?.[key]) / 2, ROAD_Y);
  }
  for (const track of input.tracks?.tracks ?? []) {
    if (!Array.isArray(track.line) || track.line.length < 2) continue;
    const pts: Point[] = track.line.map(([x, z]) => [x, z]);
    pushLine(pts, trackWidth(track.kind, track.width) / 2, TRACK_Y);
  }
  // The bridge deck is the highest walking surface across the stream.
  if (bridge) {
    pushLine(
      [bridgePoint(bridge, -bridge.halfLen, 0), bridgePoint(bridge, bridge.halfLen, 0)],
      bridge.halfWidth - bridge.railThickness,
      ROAD_Y + bridge.lift,
    );
  }

  // Reusable dedupe stamp for grid queries.
  const stamp = new Int32Array(Math.max(polys.length, waterPolys.length, fenceSegs.length, treePoints.length, surfaces.length, 1));
  let queryId = 0;
  const stampFor = (length: number): Int32Array => (stamp.length >= length ? stamp : new Int32Array(length));

  function queryUnique(grid: Grid, minX: number, maxX: number, minZ: number, maxZ: number, size: number, out: number[]): number[] {
    out.length = 0;
    const raw: number[] = [];
    queryGrid(grid, minX, maxX, minZ, maxZ, raw);
    queryId++;
    const marks = stampFor(size);
    for (const id of raw) {
      if (marks[id] === queryId) continue;
      marks[id] = queryId;
      out.push(id);
    }
    return out;
  }

  const tmpPolys: number[] = [];
  const tmpWater: number[] = [];
  const tmpFences: number[] = [];
  const tmpTrees: number[] = [];
  const tmpSurfaces: number[] = [];

  const insideWater = (x: number, z: number): boolean => {
    queryUnique(waterGrid, x, x, z, z, waterPolys.length, tmpWater);
    for (const id of tmpWater) {
      const { poly, holes } = waterPolys[id];
      if (x < poly.minX || x > poly.maxX || z < poly.minZ || z > poly.maxZ) continue;
      if (!pointInRing([x, z], poly.ring)) continue;
      let inHole = false;
      for (const hole of holes) {
        if (x < hole.minX || x > hole.maxX || z < hole.minZ || z > hole.maxZ) continue;
        if (pointInRing([x, z], hole.ring)) {
          inHole = true;
          break;
        }
      }
      if (!inHole) return true;
    }
    return false;
  };

  const surfaceHeightAt = (x: number, z: number): number => {
    const base = terrain.heightAt(x, z);
    queryUnique(surfaceGrid, x, x, z, z, surfaces.length, tmpSurfaces);
    let lift = 0;
    for (const id of tmpSurfaces) {
      const s = surfaces[id];
      if (s.lift <= lift) continue;
      if (x < Math.min(s.ax, s.bx) - s.half || x > Math.max(s.ax, s.bx) + s.half) continue;
      if (z < Math.min(s.az, s.bz) - s.half || z > Math.max(s.az, s.bz) + s.half) continue;
      if (pointSegmentDistance(x, z, s).dist <= s.half) lift = s.lift;
    }
    return base + lift;
  };

  const isInsideBuilding = (x: number, z: number, margin = 0): boolean => {
    queryUnique(buildingGrid, x - margin, x + margin, z - margin, z + margin, polys.length, tmpPolys);
    for (const id of tmpPolys) {
      const p = polys[id];
      if (x < p.minX - margin || x > p.maxX + margin || z < p.minZ - margin || z > p.maxZ + margin) continue;
      if (pointInRing([x, z], p.ring)) return true;
      if (margin > 0 && closestOnPoly(x, z, p.ring).dist < margin) return true;
    }
    return false;
  };

  const pushOut = (px: number, pz: number, radius: number): Point => {
    for (let iter = 0; iter < 4; iter++) {
      let moved = false;

      queryUnique(buildingGrid, px - radius, px + radius, pz - radius, pz + radius, polys.length, tmpPolys);
      for (const id of tmpPolys) {
        const res = pushOutPoly(px, pz, radius, polys[id]);
        if (res) {
          px = res[0];
          pz = res[1];
          moved = true;
        }
      }

      queryUnique(fenceGrid, px - radius, px + radius, pz - radius, pz + radius, fenceSegs.length, tmpFences);
      for (const id of tmpFences) {
        const seg = fenceSegs[id];
        const near = pointSegmentDistance(px, pz, seg);
        const limit = radius + FENCE_HALF_THICKNESS;
        if (near.dist >= limit) continue;
        let ux: number;
        let uz: number;
        if (near.dist < 1e-6) {
          // Centre sits on the fence: push along its normal.
          const dx = seg.bx - seg.ax;
          const dz = seg.bz - seg.az;
          const len = Math.hypot(dx, dz) || 1;
          ux = -dz / len;
          uz = dx / len;
        } else {
          ux = (px - near.qx) / near.dist;
          uz = (pz - near.qz) / near.dist;
        }
        const push = limit - near.dist + 0.002;
        px += ux * push;
        pz += uz * push;
        moved = true;
      }

      queryUnique(treeGrid, px - radius, px + radius, pz - radius, pz + radius, treePoints.length, tmpTrees);
      for (const id of tmpTrees) {
        const t = treePoints[id];
        const dx = px - t.x;
        const dz = pz - t.z;
        const d = Math.hypot(dx, dz);
        const limit = radius + t.radius;
        if (d >= limit) continue;
        const ux = d < 1e-6 ? 1 : dx / d;
        const uz = d < 1e-6 ? 0 : dz / d;
        const push = limit - d + 0.002;
        px += ux * push;
        pz += uz * push;
        moved = true;
      }

      if (!moved) break;
    }
    return [px, pz];
  };

  const resolve = (x: number, z: number, nx: number, nz: number, radius: number): Point => {
    const [px, pz] = pushOut(nx, nz, radius);
    if (!insideWater(px, pz)) return [px, pz];
    // Refuse the water: try sliding along each axis separately.
    const [ax, az] = pushOut(nx, z, radius);
    if (!insideWater(ax, az)) return [ax, az];
    const [bx, bz] = pushOut(x, nz, radius);
    if (!insideWater(bx, bz)) return [bx, bz];
    return [x, z];
  };

  return { surfaceHeightAt, insideWater, isInsideBuilding, bridge, resolve };
}
