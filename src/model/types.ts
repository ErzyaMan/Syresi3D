export type LatLon = [number, number]; // [lat, lon]
export type Point = [number, number]; // [x, z] meters: x east, z south

export interface BuildingData {
  id: number;
  kind: string;
  name?: string;
  address?: string;
  ring: LatLon[]; // closed: last point equals first
}

export interface RoadData {
  id: number;
  highway: string;
  name?: string;
  line: LatLon[];
}

export interface WaterAreaData {
  id: string;
  name?: string;
  rings: LatLon[][];
}

export interface StreamData {
  id: number;
  name?: string;
  line: LatLon[];
}

export interface VillageData {
  bbox: [number, number, number, number]; // [south, west, north, east]
  buildings: BuildingData[];
  roads: RoadData[];
  waterAreas: WaterAreaData[];
  streams: StreamData[];
}
