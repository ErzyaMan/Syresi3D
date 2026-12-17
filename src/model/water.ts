import { CENTER, METERS_PER_DEG_LAT, METERS_PER_DEG_LON } from '../geo/project.ts';
import type { LatLon, Point, VillageData, WaterAreaData } from './types.ts';

// Extra water bodies traced from the satellite (oxbows, old riverbed lakes and
// small ponds missing from OSM). Rings are in local metres (x east, z south).
export interface ExtraWaterArea {
  id: string;
  kind?: string;
  name?: string;
  ring: Point[];
}

export interface ExtraWaterData {
  source: string;
  square?: { xmin: number; xmax: number; zmin: number; zmax: number };
  squares?: { xmin: number; xmax: number; zmin: number; zmax: number }[];
  count?: number;
  areas: ExtraWaterArea[];
}

export function localToLatLon([x, z]: Point): LatLon {
  return [CENTER.lat - z / METERS_PER_DEG_LAT, CENTER.lon + x / METERS_PER_DEG_LON];
}

// Appends the traced water bodies to the OSM water areas as closed lat/lon
// rings, so terrain lowering, water meshes and walk collisions all see them.
export function mergeWaterAreas(data: VillageData, extra: ExtraWaterData | null | undefined): VillageData {
  if (!extra || extra.areas.length === 0) return data;
  const added: WaterAreaData[] = extra.areas
    .filter((area) => area.ring.length >= 3)
    .map((area) => {
      const ring = area.ring.map(localToLatLon);
      ring.push(ring[0]);
      return { id: area.id, ...(area.name ? { name: area.name } : {}), rings: [ring] };
    });
  return { ...data, waterAreas: [...data.waterAreas, ...added] };
}
