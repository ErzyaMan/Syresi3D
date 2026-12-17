import * as THREE from 'three';
import type { Terrain } from '../geo/terrain.ts';
import type { Point } from './types.ts';

// Local metric coordinates: x east, z south, metres from the village centre.
export type TrackLine = [number, number][];

export type TrackKind = 'asphalt' | 'gravel' | 'dirt' | 'field' | 'forest' | 'passage';

export interface TrackFeature {
  id: string;
  kind: TrackKind;
  width?: number; // metres; defaults per kind
  line: TrackLine;
}

export interface TrackData {
  source: string;
  tracks: TrackFeature[];
  // OSM road id -> corrected centreline traced on the satellite image.
  fixes?: Record<string, TrackLine>;
  // OSM road ids that are not visible on the satellite image and should be dropped.
  hidden?: string[];
}

export const TRACK_COLORS: Record<TrackKind, string> = {
  asphalt: '#5a5c5f',
  gravel: '#c2beb3',
  dirt: '#b39a72',
  field: '#c2a878',
  forest: '#a8946c',
  passage: '#b7a583',
};

export const TRACK_WIDTHS: Record<TrackKind, number> = {
  asphalt: 5.0,
  gravel: 4.0,
  dirt: 2.6,
  field: 2.6,
  forest: 2.4,
  passage: 2.8,
};

export const MIN_TRACK_WIDTH = 1.2;
export const MAX_TRACK_WIDTH = 6;

// Terrain is a piecewise-linear mesh with 30 m cells; draping a ribbon as one
// straight chord between distant nodes lets the ground bulge up through it.
// Ribbons are resampled to ~4 m steps and refined adaptively where the ground
// rises above a chord, so the drawn surface follows the visible terrain.
export const RIBBON_STEP = 4;
export const RIBBON_TOLERANCE = 0.07;
const MAX_REFINE_DEPTH = 6;
const MIN_STATION_SPACING = 0.8;

export function trackColor(kind: string): string {
  return TRACK_COLORS[kind as TrackKind] ?? TRACK_COLORS.dirt;
}

export function trackWidth(kind: string, width?: number): number {
  if (typeof width === 'number' && Number.isFinite(width) && width >= MIN_TRACK_WIDTH && width <= MAX_TRACK_WIDTH) {
    return width;
  }
  return TRACK_WIDTHS[kind as TrackKind] ?? TRACK_WIDTHS.dirt;
}

export function resampleLine(pts: Point[], step = RIBBON_STEP): Point[] {
  if (pts.length < 2) return pts;
  const out: Point[] = [pts[0]];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, z0] = pts[i];
    const [x1, z1] = pts[i + 1];
    const len = Math.hypot(x1 - x0, z1 - z0);
    const n = Math.max(1, Math.ceil(len / step));
    for (let k = 1; k <= n; k++) out.push([x0 + (x1 - x0) * (k / n), z0 + (z1 - z0) * (k / n)]);
  }
  return out;
}

export type RibbonColor = [number, number, number];

export function lineLength(pts: Point[]): number {
  let total = 0;
  for (let i = 0; i < pts.length - 1; i++) total += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
  return total;
}

// Half-width offset along the averaged normal of adjacent segments.
function computeOffsets(pts: Point[], halfs: number[]): Point[] {
  const normals: Point[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const dx = pts[i + 1][0] - pts[i][0];
    const dz = pts[i + 1][1] - pts[i][1];
    const len = Math.hypot(dx, dz) || 1;
    normals.push([-dz / len, dx / len]);
  }
  const offsets: Point[] = [];
  for (let i = 0; i < pts.length; i++) {
    const n0 = normals[Math.max(i - 1, 0)];
    const n1 = normals[Math.min(i, normals.length - 1)];
    let nx = n0[0] + n1[0];
    let nz = n0[1] + n1[1];
    const len = Math.hypot(nx, nz);
    if (len < 1e-6) {
      nx = n1[0];
      nz = n1[1];
    } else {
      nx /= len;
      nz /= len;
    }
    const scale = halfs[i] / Math.max(nx * n1[0] + nz * n1[1], 0.5);
    offsets.push([nx * scale, nz * scale]);
  }
  return offsets;
}

interface Station {
  x: number;
  z: number;
  ox: number;
  oz: number;
  s: number; // distance from the polyline start
}

// Ground heights of the lateral columns of a station, from the left edge to
// the right edge. More than three columns keep wide roads draped on the
// triangulated terrain instead of cutting across lateral crests.
function stationHeights(s: Station, terrain: Terrain, columns: number): number[] {
  const hs: number[] = [];
  for (let k = 0; k < columns; k++) {
    const u = 1 - (2 * k) / (columns - 1); // +1 left edge, 0 centre, -1 right edge
    hs.push(terrain.heightAt(s.x + s.ox * u, s.z + s.oz * u));
  }
  return hs;
}

function stationAt(a: Station, b: Station, t: number): Station {
  return {
    x: a.x + (b.x - a.x) * t,
    z: a.z + (b.z - a.z) * t,
    ox: a.ox + (b.ox - a.ox) * t,
    oz: a.oz + (b.oz - a.oz) * t,
    s: a.s + (b.s - a.s) * t,
  };
}

// Largest amount by which the terrain rises above the straight chord across a
// station interval, checked at quarter points and every lateral column so a
// narrow crest between samples cannot poke through the ribbon. Terrain below
// the chord is harmless (the ribbon only floats slightly higher).
function intervalBulge(terrain: Terrain, a: Station, b: Station, ha: number[], hb: number[], columns: number): number {
  let max = 0;
  for (const t of [0.25, 0.5, 0.75]) {
    const h = stationHeights(stationAt(a, b, t), terrain, columns);
    for (let i = 0; i < columns; i++) max = Math.max(max, h[i] - (ha[i] + (hb[i] - ha[i]) * t));
  }
  return max;
}

// Splits the interval until the terrain under every lateral column stays
// within tolerance of the straight chord (vertical deviation in metres).
function refine(
  kept: Station[],
  terrain: Terrain,
  a: Station,
  b: Station,
  ha: number[],
  hb: number[],
  depth: number,
  columns: number,
): void {
  const len = Math.hypot(b.x - a.x, b.z - a.z);
  if (depth < MAX_REFINE_DEPTH && len > MIN_STATION_SPACING) {
    if (intervalBulge(terrain, a, b, ha, hb, columns) > RIBBON_TOLERANCE) {
      const m = stationAt(a, b, 0.5);
      const hm = stationHeights(m, terrain, columns);
      refine(kept, terrain, a, m, ha, hm, depth + 1, columns);
      refine(kept, terrain, m, b, hm, hb, depth + 1, columns);
      return;
    }
  }
  kept.push(b);
}

export type HalfWidth = number | ((s: number, total: number) => number);
export type RibbonPaint = RibbonColor | ((s: number, total: number) => RibbonColor);

function lerpColor(a: RibbonColor, b: RibbonColor, t: number): RibbonColor {
  const k = Math.max(0, Math.min(1, t));
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

export { lerpColor };

/**
 * Appends a terrain-draped ribbon (three columns: left edge, centre, right edge)
 * for a polyline. Half-width and vertex colour may vary along the line, which
 * lets roads follow the satellite-measured width profile and fade between
 * surface types at their ends.
 */
export function appendRibbon(
  positions: number[],
  colors: number[],
  rawPts: Point[],
  half: HalfWidth,
  terrain: Terrain,
  lift: number,
  color: RibbonPaint,
): void {
  if (rawPts.length < 2) return;
  const base = resampleLine(rawPts);
  // Cumulative distance for every resampled point.
  const dist: number[] = [0];
  for (let i = 1; i < base.length; i++) {
    dist.push(dist[i - 1] + Math.hypot(base[i][0] - base[i - 1][0], base[i][1] - base[i - 1][1]));
  }
  const total = dist[dist.length - 1];
  const halfs = base.map((p, i) => (typeof half === 'function' ? half(dist[i], total) : half));
  const maxHalf = Math.max(...halfs, 0.5);
  // Lateral columns every ~3 m at most (always an odd count with a centre column).
  const columns = Math.max(3, 2 * Math.ceil(maxHalf / 3) + 1);
  const offsets = computeOffsets(base, halfs);
  const stations: Station[] = [];
  let prev: Station = { x: base[0][0], z: base[0][1], ox: offsets[0][0], oz: offsets[0][1], s: 0 };
  let prevH = stationHeights(prev, terrain, columns);
  const kept: Station[] = [prev];
  for (let i = 1; i < base.length; i++) {
    const cur: Station = {
      x: base[i][0],
      z: base[i][1],
      ox: offsets[i][0],
      oz: offsets[i][1],
      s: dist[i],
    };
    const curH = stationHeights(cur, terrain, columns);
    refine(kept, terrain, prev, cur, prevH, curH, 0, columns);
    prev = cur;
    prevH = curH;
  }

  const colorAt = (s: number): RibbonColor =>
    typeof color === 'function' ? color(s, total) : color;
  // Lateral vertices of each station at final height, with colour.
  const rows: { p: [number, number, number]; c: RibbonColor }[][] = kept.map((s) => {
    const hs = stationHeights(s, terrain, columns);
    const c = colorAt(s.s);
    const row: { p: [number, number, number]; c: RibbonColor }[] = [];
    for (let k = 0; k < columns; k++) {
      const u = 1 - (2 * k) / (columns - 1);
      row.push({ p: [s.x + s.ox * u, hs[k] + lift, s.z + s.oz * u], c });
    }
    return row;
  });

  for (let i = 0; i < rows.length - 1; i++) {
    const cur = rows[i];
    const next = rows[i + 1];
    for (let col = 0; col < columns - 1; col++) {
      const a = cur[col];
      const b = cur[col + 1];
      const c = next[col];
      const d = next[col + 1];
      positions.push(...a.p, ...b.p, ...c.p, ...b.p, ...d.p, ...c.p);
      colors.push(...a.c, ...b.c, ...c.c, ...b.c, ...d.c, ...c.c);
    }
  }
}

function hexRgb(hex: string): [number, number, number] {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
}

/** Draped dirt/field/forest tracks traced on the satellite image, one mesh per kind colour. */
export function buildTracks(data: TrackData, terrain: Terrain, lift = 0.22): THREE.Group {
  const group = new THREE.Group();
  group.name = 'tracks';
  const byColor = new Map<string, { positions: number[]; colors: number[] }>();
  for (const t of data.tracks) {
    if (!Array.isArray(t.line) || t.line.length < 2) continue;
    const pts: Point[] = t.line.map(([x, z]) => [x, z]);
    const colorHex = trackColor(t.kind);
    const rgb = hexRgb(colorHex);
    let bucket = byColor.get(colorHex);
    if (!bucket) {
      bucket = { positions: [], colors: [] };
      byColor.set(colorHex, bucket);
    }
    appendRibbon(bucket.positions, bucket.colors, pts, trackWidth(t.kind, t.width) / 2, terrain, lift, rgb);
  }
  for (const [colorHex, bucket] of byColor) {
    if (bucket.positions.length === 0) continue;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(bucket.positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(bucket.colors, 3));
    const mesh = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({ color: colorHex, side: THREE.DoubleSide }),
    );
    mesh.name = `tracks:${colorHex}`;
    group.add(mesh);
  }
  return group;
}
