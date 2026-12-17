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

export function trackColor(kind: string): string {
  return TRACK_COLORS[kind as TrackKind] ?? TRACK_COLORS.dirt;
}

export function trackWidth(kind: string, width?: number): number {
  if (typeof width === 'number' && Number.isFinite(width) && width >= MIN_TRACK_WIDTH && width <= MAX_TRACK_WIDTH) {
    return width;
  }
  return TRACK_WIDTHS[kind as TrackKind] ?? TRACK_WIDTHS.dirt;
}

// Ribbon between two points with a fixed width; used per polyline segment.
function pushQuad(
  positions: number[],
  terrain: Terrain,
  pts: Point[],
  half: number,
  lift: number,
  color: [number, number, number],
  colors: number[],
): void {
  if (pts.length < 2) return;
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
    const scale = half / Math.max(nx * n1[0] + nz * n1[1], 0.35);
    offsets.push([nx * scale, nz * scale]);
  }
  const at = (x: number, z: number): [number, number, number] => [
    x,
    terrain.heightAt(x, z) + lift,
    z,
  ];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, z0] = pts[i];
    const [x1, z1] = pts[i + 1];
    const [ox0, oz0] = offsets[i];
    const [ox1, oz1] = offsets[i + 1];
    const a = at(x0 + ox0, z0 + oz0);
    const b = at(x0 - ox0, z0 - oz0);
    const c = at(x1 + ox1, z1 + oz1);
    const d = at(x1 - ox1, z1 - oz1);
    positions.push(...a, ...b, ...c, ...b, ...d, ...c);
    for (let k = 0; k < 6; k++) colors.push(...color);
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
    pushQuad(bucket.positions, terrain, pts, trackWidth(t.kind, t.width) / 2, lift, rgb, bucket.colors);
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
