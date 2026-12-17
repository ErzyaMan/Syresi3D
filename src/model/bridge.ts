import * as THREE from 'three';
import type { Terrain } from '../geo/terrain.ts';
import { projectRing } from '../geo/project.ts';
import { roadWidth } from './style.ts';
import type { Point, VillageData } from './types.ts';

// Small road bridge over the Kalya stream (road 337559896, stream 337559877).
// Local metres: x east, z south. The deck is walkable (raised slightly above
// the road ribbon) and the parapets on both sides are solid obstacles.
export const KALYA_ROAD_ID = 337559896;
export const KALYA_STREAM_ID = 337559877;
export const BRIDGE_HALF_LEN = 5.0; // deck half length along the road
export const BRIDGE_SIDE_MARGIN = 0.45; // deck edge beyond the road edge
export const BRIDGE_DECK_THICKNESS = 0.45;
export const BRIDGE_RAIL_HEIGHT = 0.9;
export const BRIDGE_RAIL_THICKNESS = 0.2;
export const BRIDGE_LIFT = 0.03; // deck top above the road ribbon (terrain + ROAD_Y)
export const STREAM_UNDER_BRIDGE_Y = 0.05; // stream line lift while passing under the deck

export interface BridgeDef {
  id: string;
  name: string;
  roadId: number;
  streamId: number;
  cx: number; // crossing centre of the road and stream centrelines
  cz: number;
  dirX: number; // unit vector along the road
  dirZ: number;
  halfLen: number;
  halfWidth: number; // to the outside of the parapets
  railHeight: number;
  railThickness: number;
  lift: number;
}

function segmentIntersection(a: Point, b: Point, c: Point, d: Point): { t: number; u: number } | null {
  const den = (b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0]);
  if (Math.abs(den) < 1e-9) return null;
  const t = ((c[0] - a[0]) * (d[1] - c[1]) - (c[1] - a[1]) * (d[0] - c[0])) / den;
  const u = ((c[0] - a[0]) * (b[1] - a[1]) - (c[1] - a[1]) * (b[0] - a[0])) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { t, u };
}

// Finds where the bridge road crosses the stream and derives its frame.
export function kalyaBridge(village: VillageData, widths?: Record<string, number>): BridgeDef | null {
  const road = village.roads.find((r) => r.id === KALYA_ROAD_ID);
  const stream = village.streams.find((s) => s.id === KALYA_STREAM_ID);
  if (!road || !stream) return null;
  const roadPts = projectRing(road.line);
  const streamPts = projectRing(stream.line);
  for (let i = 0; i < roadPts.length - 1; i++) {
    const a = roadPts[i];
    const b = roadPts[i + 1];
    for (let j = 0; j < streamPts.length - 1; j++) {
      const hit = segmentIntersection(a, b, streamPts[j], streamPts[j + 1]);
      if (!hit) continue;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-6) continue;
      return {
        id: 'kalya-bridge',
        name: 'Мост через Калю',
        roadId: road.id,
        streamId: stream.id,
        cx: a[0] + (b[0] - a[0]) * hit.t,
        cz: a[1] + (b[1] - a[1]) * hit.t,
        dirX: (b[0] - a[0]) / len,
        dirZ: (b[1] - a[1]) / len,
        halfLen: BRIDGE_HALF_LEN,
        halfWidth: roadWidth(road.highway, widths?.[String(road.id)]) / 2 + BRIDGE_SIDE_MARGIN,
        railHeight: BRIDGE_RAIL_HEIGHT,
        railThickness: BRIDGE_RAIL_THICKNESS,
        lift: BRIDGE_LIFT,
      };
    }
  }
  return null;
}

// Local bridge coordinates (s along the road, t to the right of the road) to world x/z.
export function bridgePoint(b: BridgeDef, s: number, t: number): Point {
  return [b.cx + b.dirX * s - b.dirZ * t, b.cz + b.dirZ * s + b.dirX * t];
}

// Solid parapets on both sides of the deck as thick segments (x0, z0, x1, z1).
export function bridgeRails(b: BridgeDef): [number, number, number, number][] {
  const rails: [number, number, number, number][] = [];
  for (const side of [-1, 1]) {
    const t = side * (b.halfWidth - b.railThickness / 2);
    const [ax, az] = bridgePoint(b, -b.halfLen, t);
    const [bx, bz] = bridgePoint(b, b.halfLen, t);
    rails.push([ax, az, bx, bz]);
  }
  return rails;
}

export function bridgeTopY(b: BridgeDef, terrain: Terrain): number {
  return terrain.heightAt(b.cx, b.cz) + ROAD_Y_BASE + b.lift;
}

// Matches ROAD_Y in village.ts without importing it (avoids a cycle).
const ROAD_Y_BASE = 0.25;

interface StreamPoint {
  x: number;
  z: number;
  under: boolean;
}

// Clips a stream segment against the bridge deck rectangle in (s, t) space.
function clipToDeck(b: BridgeDef, a: Point, c: Point): { u0: number; u1: number } | null {
  const local = (p: Point): Point => {
    const dx = p[0] - b.cx;
    const dz = p[1] - b.cz;
    return [dx * b.dirX + dz * b.dirZ, -dx * b.dirZ + dz * b.dirX];
  };
  const [s0, t0] = local(a);
  const [s1, t1] = local(c);
  const ds = s1 - s0;
  const dt = t1 - t0;
  let u0 = 0;
  let u1 = 1;
  const clip = (p: number, q: number): boolean => {
    // p * u + q >= 0 must hold inside the rectangle
    if (Math.abs(p) < 1e-12) return q >= 0;
    const r = -q / p;
    if (p < 0) {
      if (r < u0) return false;
      if (r < u1) u1 = r;
    } else {
      if (r > u1) return false;
      if (r > u0) u0 = r;
    }
    return true;
  };
  if (
    clip(ds, s0 + b.halfLen) &&
    clip(-ds, b.halfLen - s0) &&
    clip(dt, t0 + b.halfWidth) &&
    clip(-dt, b.halfWidth - t0) &&
    u0 <= u1
  ) {
    return { u0, u1 };
  }
  return null;
}

function insideDeck(b: BridgeDef, p: Point): boolean {
  const dx = p[0] - b.cx;
  const dz = p[1] - b.cz;
  const s = dx * b.dirX + dz * b.dirZ;
  const t = -dx * b.dirZ + dz * b.dirX;
  return Math.abs(s) <= b.halfLen && Math.abs(t) <= b.halfWidth;
}

// Replaces the stretch of the stream polyline that runs under the bridge with
// endpoints on the deck edges flagged `under`, so the rendered stream dips
// beneath the deck slab instead of crossing over its top.
export function submergeStreamAtBridge(pts: Point[], b: BridgeDef): StreamPoint[] {
  const out: StreamPoint[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (!insideDeck(b, p)) out.push({ x: p[0], z: p[1], under: false });
    if (i === pts.length - 1) break;
    const c = pts[i + 1];
    const hit = clipToDeck(b, p, c);
    if (!hit) continue;
    const ex = p[0] + (c[0] - p[0]) * hit.u0;
    const ez = p[1] + (c[1] - p[1]) * hit.u0;
    const fx = p[0] + (c[0] - p[0]) * hit.u1;
    const fz = p[1] + (c[1] - p[1]) * hit.u1;
    out.push({ x: ex, z: ez, under: true });
    if (hit.u1 - hit.u0 > 1e-6) out.push({ x: fx, z: fz, under: true });
  }
  return out;
}

interface Soup {
  positions: number[];
  colors: number[];
}

const tmp = new THREE.Color();

// Axis-aligned box in bridge-local coordinates (s, t, y) with flat-coloured faces.
function pushBox(
  soup: Soup,
  b: BridgeDef,
  s0: number,
  s1: number,
  t0: number,
  t1: number,
  y0: number,
  y1: number,
  topHex: string,
  sideHex: string,
): void {
  const at = (s: number, t: number, y: number): [number, number, number] => {
    const [x, z] = bridgePoint(b, s, t);
    return [x, y, z];
  };
  const quad = (a: number[], c: number[], d: number[], e: number[], hex: string): void => {
    tmp.set(hex);
    for (const tri of [
      [a, c, d],
      [a, d, e],
    ]) {
      for (const v of tri) {
        soup.positions.push(v[0], v[1], v[2]);
        soup.colors.push(tmp.r, tmp.g, tmp.b);
      }
    }
  };
  const A = at(s0, t0, y1);
  const B = at(s1, t0, y1);
  const C = at(s1, t1, y1);
  const D = at(s0, t1, y1);
  const a = at(s0, t0, y0);
  const c = at(s1, t0, y0);
  const d = at(s1, t1, y0);
  const e = at(s0, t1, y0);
  quad(A, B, C, D, topHex); // top
  quad(a, c, d, e, sideHex); // bottom (flat underside over the stream)
  quad(a, c, B, A, sideHex); // t0 side
  quad(D, C, d, e, sideHex); // t1 side
  quad(a, e, D, A, sideHex); // s0 end
  quad(c, B, C, d, sideHex); // s1 end
}

// Bridge mesh: concrete slab on the road axis, parapets along both edges and
// short pillars at the four corners.
export function buildBridge(b: BridgeDef, terrain: Terrain): THREE.Mesh {
  const soup: Soup = { positions: [], colors: [] };
  const top = bridgeTopY(b, terrain);
  const deckBottom = top - BRIDGE_DECK_THICKNESS;
  const half = b.halfLen;
  const halfW = b.halfWidth;
  const thick = b.railThickness;
  const railTop = top + b.railHeight;

  // Deck slab with concrete shoulders.
  pushBox(soup, b, -half, half, -halfW, halfW, deckBottom, top, '#b5b3a7', '#84827a');
  // Carriageway across the deck matches the asphalt road ribbon.
  const asphaltHalf = halfW - BRIDGE_SIDE_MARGIN;
  pushBox(soup, b, -half + 0.02, half - 0.02, -asphaltHalf, asphaltHalf, top - 0.01, top + 0.018, '#5c5e62', '#56585c');
  // Parapets.
  for (const side of [-1, 1]) {
    const t0 = side < 0 ? -halfW : halfW - thick;
    const t1 = side < 0 ? -halfW + thick : halfW;
    pushBox(soup, b, -half, half, t0, t1, top, railTop, '#e0ddd0', '#c2bfb2');
  }
  // Corner and midpoint pillars, slightly taller than the parapet.
  const pillar = 0.32;
  for (const s of [-half + pillar / 2, 0, half - pillar / 2]) {
    for (const side of [-1, 1]) {
      const tc = side * (halfW - thick / 2);
      const lift = s === 0 ? 0.14 : 0.26;
      pushBox(
        soup,
        b,
        s - pillar / 2,
        s + pillar / 2,
        tc - thick / 2 - 0.05,
        tc + thick / 2 + 0.05,
        top,
        railTop + lift,
        '#9c998e',
        '#8a877d',
      );
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(soup.positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(soup.colors, 3));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
  mesh.name = 'bridge';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

// Exported for tests of the pure (Three-free) helpers.
export type { StreamPoint };
