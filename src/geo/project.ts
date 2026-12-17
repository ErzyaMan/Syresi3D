import type { LatLon, Point } from '../model/types.ts';

export const CENTER = { lat: 55.0730777, lon: 46.4077069 } as const;
export const METERS_PER_DEG_LAT = 111320;
export const METERS_PER_DEG_LON = 111320 * Math.cos((CENTER.lat * Math.PI) / 180);

// Local equirectangular projection around the village centre:
// x is east, z is south (north is negative z), units are meters.
export function project(lat: number, lon: number): Point {
  return [(lon - CENTER.lon) * METERS_PER_DEG_LON, (CENTER.lat - lat) * METERS_PER_DEG_LAT];
}

export function projectRing(ring: LatLon[]): Point[] {
  return ring.map(([lat, lon]) => project(lat, lon));
}
