import type {
  BuildingData,
  LatLon,
  RoadData,
  StreamData,
  VillageData,
  WaterAreaData,
} from '../src/model/types.ts';

// East edge is pushed out to 46.50 so that the Sura river (nearest bank ~46.45)
// is inside the data rectangle; the village itself spans 46.3896..46.4264.
export const BBOX = { south: 55.052, west: 46.378, north: 55.09, east: 46.5 } as const;
export const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
export const SURA_RELATION_ID = 3471037;

const bboxLiteral = `${BBOX.south},${BBOX.west},${BBOX.north},${BBOX.east}`;

export const QUERIES: { buildings: string; roads: string; water: string } = {
  buildings: `[out:json][timeout:60];way["building"](${bboxLiteral});out geom;`,
  roads: `[out:json][timeout:60];way["highway"](${bboxLiteral});out geom;`,
  water:
    `[out:json][timeout:60];(` +
    `way["natural"="water"](${bboxLiteral});` +
    `relation["natural"="water"](${bboxLiteral});` +
    `relation(${SURA_RELATION_ID});` +
    `way["waterway"="stream"](${bboxLiteral});` +
    `);out geom;`,
};

export interface OverpassGeometryPoint {
  lat: number;
  lon: number;
}

export interface OverpassMember {
  type: string;
  role: string;
  geometry?: (OverpassGeometryPoint | null)[];
}

export interface OverpassElement {
  type: string;
  id: number;
  tags?: Record<string, string>;
  geometry?: (OverpassGeometryPoint | null)[];
  members?: OverpassMember[];
}

export interface OverpassResponse {
  elements: OverpassElement[];
}

export interface FetchOptions {
  fetchImpl?: typeof fetch;
  retries?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  url?: string;
}

export const OVERPASS_ENDPOINTS: readonly string[] = [
  OVERPASS_URL,
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

export async function fetchOverpass(query: string, opts: FetchOptions = {}): Promise<OverpassResponse> {
  const {
    fetchImpl = fetch,
    retries = 6,
    baseDelayMs = 3000,
    sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    url = OVERPASS_URL,
  } = opts;

  let lastError = '';
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(query),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error(`invalid JSON: ${text.slice(0, 80)}`);
      }
      if (!json || typeof json !== 'object' || !Array.isArray((json as OverpassResponse).elements)) {
        throw new Error('response has no elements array');
      }
      return json as OverpassResponse;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      if (attempt < retries - 1) await sleep(baseDelayMs * 2 ** attempt);
    }
  }
  throw new Error(`Overpass request failed after ${retries} attempts: ${lastError}`);
}

const same = (a: LatLon, b: LatLon): boolean => a[0] === b[0] && a[1] === b[1];

export function assembleRings(segments: LatLon[][]): LatLon[][] {
  const unused = segments
    .filter((s) => s.length >= 2)
    .map((s) => s.map((p) => [p[0], p[1]] as LatLon));
  const rings: LatLon[][] = [];

  while (unused.length > 0) {
    const chain = unused.shift()!;
    let grew = true;
    while (grew && !same(chain[0], chain[chain.length - 1])) {
      grew = false;
      for (let i = 0; i < unused.length; i++) {
        const seg = unused[i];
        const s0 = seg[0];
        const s1 = seg[seg.length - 1];
        const head = chain[0];
        const tail = chain[chain.length - 1];
        if (same(tail, s0)) {
          chain.push(...seg.slice(1));
        } else if (same(tail, s1)) {
          chain.push(...seg.slice(0, -1).reverse());
        } else if (same(head, s1)) {
          chain.unshift(...seg.slice(0, -1));
        } else if (same(head, s0)) {
          chain.unshift(...seg.slice(1).reverse());
        } else {
          continue;
        }
        unused.splice(i, 1);
        grew = true;
        break;
      }
    }
    if (!same(chain[0], chain[chain.length - 1])) {
      chain.push([chain[0][0], chain[0][1]]);
    }
    rings.push(chain);
  }
  return rings;
}

interface Rect {
  south: number;
  west: number;
  north: number;
  east: number;
}

export function clipRingToRect(ring: LatLon[], bbox: Rect): LatLon[] {
  let pts = ring.slice();
  if (pts.length > 1 && same(pts[0], pts[pts.length - 1])) pts = pts.slice(0, -1);
  if (pts.length < 3) return [];

  const lerp = (a: LatLon, b: LatLon, t: number): LatLon => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
  ];
  const lonAt = (a: LatLon, b: LatLon, lon: number): LatLon => lerp(a, b, (lon - a[1]) / (b[1] - a[1]));
  const latAt = (a: LatLon, b: LatLon, lat: number): LatLon => lerp(a, b, (lat - a[0]) / (b[0] - a[0]));

  const clipEdge = (
    points: LatLon[],
    inside: (p: LatLon) => boolean,
    intersect: (a: LatLon, b: LatLon) => LatLon,
  ): LatLon[] => {
    const out: LatLon[] = [];
    for (let i = 0; i < points.length; i++) {
      const cur = points[i];
      const prev = points[(i - 1 + points.length) % points.length];
      const curIn = inside(cur);
      const prevIn = inside(prev);
      if (curIn) {
        if (!prevIn) out.push(intersect(prev, cur));
        out.push(cur);
      } else if (prevIn) {
        out.push(intersect(prev, cur));
      }
    }
    return out;
  };

  pts = clipEdge(pts, (p) => p[1] >= bbox.west, (a, b) => lonAt(a, b, bbox.west));
  if (pts.length < 3) return [];
  pts = clipEdge(pts, (p) => p[1] <= bbox.east, (a, b) => lonAt(a, b, bbox.east));
  if (pts.length < 3) return [];
  pts = clipEdge(pts, (p) => p[0] >= bbox.south, (a, b) => latAt(a, b, bbox.south));
  if (pts.length < 3) return [];
  pts = clipEdge(pts, (p) => p[0] <= bbox.north, (a, b) => latAt(a, b, bbox.north));
  if (pts.length < 3) return [];
  pts.push([pts[0][0], pts[0][1]]);
  return pts;
}

// `out geom(bbox)` marks points outside the bbox as null; drop those.
// Liang-Barsky clipping of a polyline to the data rectangle; a line that
// leaves and re-enters the rectangle is split into separate parts.
export function clipLineToRect(line: LatLon[], bbox: Rect): LatLon[][] {
  const parts: LatLon[][] = [];
  let current: LatLon[] = [];

  const clipSegment = (a: LatLon, b: LatLon): [LatLon, LatLon] | null => {
    const dx = b[1] - a[1]; // lon
    const dy = b[0] - a[0]; // lat
    let t0 = 0;
    let t1 = 1;
    const edges: [number, number][] = [
      [-dx, a[1] - bbox.west],
      [dx, bbox.east - a[1]],
      [-dy, a[0] - bbox.south],
      [dy, bbox.north - a[0]],
    ];
    for (const [p, q] of edges) {
      if (p === 0) {
        if (q < 0) return null;
        continue;
      }
      const r = q / p;
      if (p < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
    const at = (t: number): LatLon => [a[0] + dy * t, a[1] + dx * t];
    return [at(t0), at(t1)];
  };

  for (let i = 0; i < line.length - 1; i++) {
    const seg = clipSegment(line[i], line[i + 1]);
    if (!seg) {
      if (current.length >= 2) parts.push(current);
      current = [];
      continue;
    }
    const [p0, p1] = seg;
    if (current.length === 0) {
      current.push(p0, p1);
    } else if (same(current[current.length - 1], p0)) {
      current.push(p1);
    } else {
      if (current.length >= 2) parts.push(current);
      current = [p0, p1];
    }
  }
  if (current.length >= 2) parts.push(current);
  return parts;
}

const toLatLon = (geometry: (OverpassGeometryPoint | null)[]): LatLon[] =>
  geometry.filter((p): p is OverpassGeometryPoint => p != null && Number.isFinite(p.lat) && Number.isFinite(p.lon)).map(
    (p) => [p.lat, p.lon] as LatLon,
  );

const closeRing = (ring: LatLon[]): LatLon[] => {
  if (ring.length > 0 && !same(ring[0], ring[ring.length - 1])) {
    return [...ring, [ring[0][0], ring[0][1]]];
  }
  return ring;
};

export function toVillageData(raw: {
  buildings: OverpassResponse;
  roads: OverpassResponse;
  water: OverpassResponse;
}): VillageData {
  const buildings: BuildingData[] = [];
  for (const el of raw.buildings.elements) {
    if (el.type !== 'way' || !el.tags?.building || !el.geometry) continue;
    const ring = closeRing(toLatLon(el.geometry));
    if (ring.length < 4) continue;
    const address =
      [el.tags['addr:street'], el.tags['addr:housenumber']].filter(Boolean).join(', ') || undefined;
    const b: BuildingData = { id: el.id, kind: el.tags.building, ring };
    if (el.tags.name) b.name = el.tags.name;
    if (address) b.address = address;
    buildings.push(b);
  }

  const roads: RoadData[] = [];
  for (const el of raw.roads.elements) {
    if (el.type !== 'way' || !el.tags?.highway || !el.geometry || el.geometry.length < 2) continue;
    for (const line of clipLineToRect(toLatLon(el.geometry), BBOX)) {
      const r: RoadData = { id: el.id, highway: el.tags.highway, line };
      if (el.tags.name) r.name = el.tags.name;
      roads.push(r);
    }
  }

  const waterAreas: WaterAreaData[] = [];
  const streams: StreamData[] = [];
  for (const el of raw.water.elements) {
    if (el.type === 'way' && el.tags?.natural === 'water' && el.geometry) {
      const ring = clipRingToRect(closeRing(toLatLon(el.geometry)), BBOX);
      if (ring.length < 4) continue;
      const w: WaterAreaData = { id: `way/${el.id}`, rings: [ring] };
      if (el.tags.name) w.name = el.tags.name;
      waterAreas.push(w);
    } else if (el.type === 'relation' && el.tags?.natural === 'water' && el.members) {
      const segments = el.members
        .filter((m) => m.role === 'outer' && m.geometry && m.geometry.length >= 2)
        .map((m) => toLatLon(m.geometry!));
      const rings = assembleRings(segments)
        .map((r) => clipRingToRect(r, BBOX))
        .filter((r) => r.length >= 4);
      rings.forEach((ring, i) => {
        const w: WaterAreaData = {
          id: i === 0 ? `relation/${el.id}` : `relation/${el.id}#${i}`,
          rings: [ring],
        };
        if (el.tags!.name) w.name = el.tags!.name;
        waterAreas.push(w);
      });
    } else if (el.type === 'way' && el.tags?.waterway === 'stream' && el.geometry && el.geometry.length >= 2) {
      for (const line of clipLineToRect(toLatLon(el.geometry), BBOX)) {
        const s: StreamData = { id: el.id, line };
        if (el.tags.name) s.name = el.tags.name;
        streams.push(s);
      }
    }
  }

  return {
    bbox: [BBOX.south, BBOX.west, BBOX.north, BBOX.east],
    buildings,
    roads,
    waterAreas,
    streams,
  };
}
