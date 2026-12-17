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

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export function isHexColor(value: string | undefined): value is string {
  return typeof value === 'string' && HEX_COLOR.test(value);
}

// Optional roofColor comes from the satellite-measured map; invalid values
// fall back to the deterministic palette colour.
export function houseStyle(id: number, footprintAreaM2: number, roofColor?: string): HouseStyle {
  const h = hashId(id);
  return {
    wallColor: WALL_COLORS[h % WALL_COLORS.length],
    roofColor: isHexColor(roofColor) ? roofColor : ROOF_COLORS[(h >>> 8) % ROOF_COLORS.length],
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

export const MIN_ROAD_WIDTH = 2;
export const MAX_ROAD_WIDTH = 11;

// Measured widths come from satellite cross-sections; implausible values are ignored.
export function roadWidth(highway: string, measured?: number): number {
  if (typeof measured === 'number' && Number.isFinite(measured) && measured >= MIN_ROAD_WIDTH && measured <= MAX_ROAD_WIDTH) {
    return measured;
  }
  return ROAD_WIDTHS[highway] ?? 4;
}

export function hexToLinearRgb(hex: string): [number, number, number] {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
}

export type RoadSurface = 'asphalt' | 'gravel' | 'grass' | 'dirt';

// Paved dark-grey asphalt, light-grey crushed-stone gravel, grass-grown lane, tan dirt.
export const ROAD_SURFACE_COLORS: Record<RoadSurface, string> = {
  asphalt: '#5a5c5f',
  gravel: '#c2beb3',
  grass: '#8e9a6b',
  dirt: '#b39a72',
};

export function roadSurface(highway: string, measured?: string): RoadSurface {
  if (measured === 'asphalt' || measured === 'gravel' || measured === 'grass' || measured === 'dirt') {
    return measured;
  }
  if (highway === 'track' || highway === 'service') return 'dirt';
  return 'gravel';
}

export function roadSurfaceColor(highway: string, measured?: string): string {
  return ROAD_SURFACE_COLORS[roadSurface(highway, measured)];
}
