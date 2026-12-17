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
export const RIBBON_TOLERANCE = 0.05;
const MAX_REFINE_DEPTH = 8;
const MIN_STATION_SPACING = 0.4;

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

// Half-width offset along the averaged normal of adjacent segments.
function computeOffsets(pts: Point[], half: number): Point[] {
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
    const scale = half / Math.max(nx * n1[0] + nz * n1[1], 0.5);
    offsets.push([nx * scale, nz * scale]);
  }
  return offsets;
}

interface Station {
  x: number;
  z: number;
  ox: number;
  oz: number;
}

// Ground heights at the left edge, centreline and right edge of a station.
function stationHeights(s: Station, terrain: Terrain): [number, number, number] {
  return [
    terrain.heightAt(s.x + s.ox, s.z + s.oz),
    terrain.heightAt(s.x, s.z),
    terrain.heightAt(s.x - s.ox, s.z - s.oz),
  ];
}

function stationAt(a: Station, b: Station, t: number): Station {
  return {
    x: a.x + (b.x - a.x) * t,
    z: a.z + (b.z - a.z) * t,
    ox: a.ox + (b.ox - a.ox) * t,
    oz: a.oz + (b.oz - a.oz) * t,
  };
}

// Largest vertical gap between the terrain and the straight chord across a
// station interval, checked at quarter points so a narrow crest between
// samples is not missed.
function intervalBulge(terrain: Terrain, a: Station, b: Station, ha: number[], hb: number[]): number {
  let max = 0;
  for (const t of [0.25, 0.5, 0.75]) {
    const h = stationHeights(stationAt(a, b, t), terrain);
    for (let i = 0; i < 3; i++) max = Math.max(max, Math.abs(h[i] - (ha[i] + (hb[i] - ha[i]) * t)));
  }
  return max;
}

// Splits the interval until the terrain under both edges and the centre stays
// within tolerance of the straight chord (2D deviation measured vertically).
function refine(
  kept: Station[],
  terrain: Terrain,
  a: Station,
  b: Station,
  ha: number[],
  hb: number[],
  depth: number,
): void {
  const len = Math.hypot(b.x - a.x, b.z - a.z);
  if (depth < MAX_REFINE_DEPTH && len > MIN_STATION_SPACING) {
    if (intervalBulge(terrain, a, b, ha, hb) > RIBBON_TOLERANCE) {
      const m = stationAt(a, b, 0.5);
      const hm = stationHeights(m, terrain);
      refine(kept, terrain, a, m, ha, hm, depth + 1);
      refine(kept, terrain, m, b, hm, hb, depth + 1);
      return;
    }
  }
  kept.push(b);
}

/**
 * Appends a terrain-draped ribbon (three columns: left edge, centre, right edge)
 * for a polyline. Vertex colours and positions are appended to the arrays.
 */
export function appendRibbon(
  positions: number[],
  colors: number[],
  rawPts: Point[],
  half: number,
  terrain: Terrain,
  lift: number,
  color: readonly [number, number, number],
): void {
  if (rawPts.length < 2) return;
  const base = resampleLine(rawPts);
  const offsets = computeOffsets(base, half);
  const stations: Station[] = [];
  let prev: Station = { x: base[0][0], z: base[0][1], ox: offsets[0][0], oz: offsets[0][1] };
  let prevH = stationHeights(prev, terrain);
  const kept: Station[] = [prev];
  for (let i = 1; i < base.length; i++) {
    const cur: Station = { x: base[i][0], z: base[i][1], ox: offsets[i][0], oz: offsets[i][1] };
    const curH = stationHeights(cur, terrain);
    refine(kept, terrain, prev, cur, prevH, curH, 0);
    prev = cur;
    prevH = curH;
  }

  // [left, centre, right] vertices of each station at final height.
  const columns: [number, number, number][][] = kept.map((s) => {
    const [hl, hc, hr] = stationHeights(s, terrain);
    return [
      [s.x + s.ox, hl + lift, s.z + s.oz],
      [s.x, hc + lift, s.z],
      [s.x - s.ox, hr + lift, s.z - s.oz],
    ];
  });

  for (let i = 0; i < columns.length - 1; i++) {
    const cur = columns[i];
    const next = columns[i + 1];
    for (let col = 0; col < 2; col++) {
      const a = cur[col];
      const b = cur[col + 1];
      const c = next[col];
      const d = next[col + 1];
      positions.push(...a, ...b, ...c, ...b, ...d, ...c);
      for (let k = 0; k < 6; k++) colors.push(color[0], color[1], color[2]);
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
