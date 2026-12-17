import * as THREE from 'three';

export interface HouseStyle {
  wallColor: string;
  roofColor: string;
  eaveHeight: number;
  roofPitch: number;
}

export const WALL_COLORS: readonly string[] = [
  '#c9b28a',
  '#b89b72',
  '#a8845c',
  '#d7cbb8',
  '#c2a27c',
  '#9c8a74',
  '#bfa98e',
  '#d8d2c8',
];

export const ROOF_COLORS: readonly string[] = [
  '#7c7f83',
  '#8a4b3c',
  '#6b4f3a',
  '#4f6b52',
  '#3f5d78',
  '#5a4636',
  '#9a5b45',
  '#6e7a7f',
];

export function hashId(id: number): number {
  let x = (id >>> 0) || 1;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}

export function houseStyle(id: number, footprintAreaM2: number): HouseStyle {
  const h = hashId(id);
  return {
    wallColor: WALL_COLORS[h % WALL_COLORS.length],
    roofColor: ROOF_COLORS[(h >>> 8) % ROOF_COLORS.length],
    roofPitch: 0.5 + ((h >>> 16) % 4) * 0.08,
    eaveHeight: footprintAreaM2 < 40 ? 2.2 : footprintAreaM2 > 180 ? 5.8 : 3.0,
  };
}

const ROAD_WIDTHS: Record<string, number> = {
  tertiary: 7,
  unclassified: 5.5,
  residential: 5,
  service: 3.5,
  track: 2.5,
};

export function roadWidth(highway: string): number {
  return ROAD_WIDTHS[highway] ?? 4;
}

export function hexToLinearRgb(hex: string): [number, number, number] {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
}
