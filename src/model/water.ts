import { CENTER, METERS_PER_DEG_LAT, METERS_PER_DEG_LON } from '../geo/project.ts';
import type { LatLon, Point, VillageData, WaterAreaData } from './types.ts';

// Extra water bodies traced from the satellite (oxbows, old riverbed lakes and
// small ponds missing from OSM). Rings are in local metres (x east, z south).
export interface ExtraWaterArea {
  id: string;
  kind?: string;
  name?: string;
  note?: string;
  ring: Point[];
}

// Land cut out of an existing water area (for example a sandy island inside the
// traced Sura river). Rings are local metres, open, and must sit inside the
// targeted water area's outer ring.
export interface ExtraWaterIsland {
  id: string;
  area: string; // id of the water area (OSM or traced) the island is cut out of
  name?: string;
  note?: string;
  ring: Point[];
}

export interface ExtraWaterData {
  source: string;
  square?: { xmin: number; xmax: number; zmin: number; zmax: number };
  squares?: { xmin: number; xmax: number; zmin: number; zmax: number }[];
  count?: number;
  kinds?: Record<string, number>;
  // OSM water area ids replaced by traced areas: the OSM polygons are dropped
  // from the merged village data so only the truthful traced banks remain.
  replaces?: string[];
  areas: ExtraWaterArea[];
  islands?: ExtraWaterIsland[];
}

export function localToLatLon([x, z]: Point): LatLon {
  return [CENTER.lat - z / METERS_PER_DEG_LAT, CENTER.lon + x / METERS_PER_DEG_LON];
}

function closeRing(ring: Point[]): LatLon[] {
  const closed = ring.map(localToLatLon);
  closed.push(closed[0]);
  return closed;
}

// Replaces the listed OSM water areas with the traced water bodies, appends
// the traced water bodies as closed lat/lon rings and cuts traced islands out
// of their parent water areas as closed hole rings, so terrain lowering, water
// meshes and walk collisions all see them.
export function mergeWaterAreas(data: VillageData, extra: ExtraWaterData | null | undefined): VillageData {
  if (!extra) return data;
  const replaced = new Set(extra.replaces ?? []);
  const holesByArea = new Map<string, LatLon[][]>();
  for (const island of extra.islands ?? []) {
    if (island.ring.length < 3) continue;
    const list = holesByArea.get(island.area) ?? [];
    list.push(closeRing(island.ring));
    holesByArea.set(island.area, list);
  }
  const added: WaterAreaData[] = extra.areas
    .filter((area) => area.ring.length >= 3)
    .map((area) => {
      const holes = holesByArea.get(area.id);
      holesByArea.delete(area.id);
      return {
        id: area.id,
        ...(area.name ? { name: area.name } : {}),
        rings: [closeRing(area.ring)],
        ...(holes ? { holes } : {}),
      };
    });
  const kept = data.waterAreas.filter((area) => !replaced.has(area.id));
  if (added.length === 0 && holesByArea.size === 0 && kept.length === data.waterAreas.length) return data;
  const existing = kept.map((area) => {
    const holes = holesByArea.get(area.id);
    holesByArea.delete(area.id);
    return holes ? { ...area, holes: [...(area.holes ?? []), ...holes] } : area;
  });
  return { ...data, waterAreas: [...existing, ...added] };
}
