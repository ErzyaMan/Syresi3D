import * as THREE from 'three';
import { polygonArea } from '../geo/geometry.ts';
import { project, projectRing } from '../geo/project.ts';
import type { Terrain } from '../geo/terrain.ts';
import { buildChurch } from './church.ts';
import { buildFences, type FenceData } from './fences.ts';
import { buildLanduse, type LanduseData } from './landuse.ts';
import {
  buildContours,
  buildGround,
  computeWaterLevels,
  pointInRing,
  WATER_SURFACE_OFFSET,
  type WaterLevel,
} from './ground.ts';
import { buildHouseParts } from './house.ts';
import { findBuildingIndex, mergeTriangles, type FaceRange, type TriangleSoup } from './merge.ts';
import { houseStyle, ROAD_SURFACE_COLORS, roadSurface, roadSurfaceColor, roadWidth } from './style.ts';
import { appendRibbon, buildTracks, lerpColor, type TrackData, type TrackLine } from './tracks.ts';
import { buildTrees, type TreeData } from './trees.ts';
import type { BuildingData, Point, VillageData } from './types.ts';

export const ROAD_Y = 0.25; // metres above the sampled terrain surface
export const STREAM_Y = 0.5;
export const FOUNDATION_DEPTH = 0.45; // walls continue this far below the lowest sampled ground
export const FLOOR_LIFT = 0.04; // floor sits this far above the highest sampled ground

export interface RoofData {
  source: string;
  colors: Record<string, string>; // OSM building id -> "#rrggbb" measured on satellite
}

export interface RoadWidthData {
  source: string;
  widths: Record<string, number>; // OSM road id -> width in metres measured on satellite
  profiles?: Record<string, number[]>; // OSM road id -> width every profileStep metres along the way
  profileStep?: number; // metres between profile samples (default 4)
}

export interface RoadSurfaceData {
  source: string;
  surfaces: Record<string, string>; // OSM road id -> asphalt | gravel | grass | dirt
}

// Satellite-derived details layered on top of OSM geometry.
export interface VillageDetails {
  roofs?: RoofData;
  roadWidths?: RoadWidthData;
  roadSurfaces?: RoadSurfaceData;
  tracks?: TrackData;
  fences?: FenceData;
  landuse?: LanduseData;
}

export interface VillageModel {
  group: THREE.Group;
  walls: THREE.Mesh;
  roofs: THREE.Mesh;
  church: THREE.Group | null;
  trees: THREE.Group | null;
  fences: THREE.InstancedMesh | null;
  buildings: BuildingData[]; // houses only, in merge order
  wallRanges: FaceRange[];
  roofRanges: FaceRange[];
  terrain: Terrain;
  waterLevels: WaterLevel[];
  resolvePick(hit: THREE.Intersection): BuildingData | null;
}

function buildWater(levels: WaterLevel[], terrain: Terrain, data: VillageData): THREE.Group {
  const group = new THREE.Group();
  group.name = 'water';
  const mat = new THREE.MeshLambertMaterial({ color: '#5f93bf', side: THREE.DoubleSide });
  for (const { area, level } of levels) {
    // Every ring is an outer bank; separate rings never act as holes here.
    area.rings.forEach((ring, ringIndex) => {
      const pts = projectRing(ring).slice(0, -1); // drop closing point for Shape
      if (pts.length < 3) return;
      const shape = new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, -z)));
      const geo = new THREE.ShapeGeometry(shape);
      geo.rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = ringIndex === 0 ? `water:${area.id}` : `water:${area.id}#${ringIndex}`;
      mesh.position.y = level + WATER_SURFACE_OFFSET;
      mesh.receiveShadow = true;
      group.add(mesh);
    });
  }
  const streamMat = new THREE.LineBasicMaterial({ color: '#4d86b5' });
  for (const stream of data.streams) {
    const pts = projectRing(stream.line).map(
      ([x, z]) => new THREE.Vector3(x, terrain.heightAt(x, z) + STREAM_Y, z),
    );
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), streamMat);
    line.name = `stream:${stream.id}`;
    group.add(line);
  }
  return group;
}

// Width along the road from the satellite profile (every profileStep metres),
// linearly interpolated; falls back to the per-road median width.
function profileWidthAt(profile: number[] | undefined, step: number, median: number) {
  if (!profile || profile.length < 2 || !(step > 0)) return () => median;
  return (s: number): number => {
    const f = s / step;
    const i = Math.max(0, Math.min(profile.length - 1, Math.floor(f)));
    const j = Math.min(profile.length - 1, i + 1);
    const t = Math.max(0, Math.min(1, f - i));
    return profile[i] + (profile[j] - profile[i]) * t;
  };
}

function distanceToLine(x: number, z: number, pts: Point[]): number {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, z0] = pts[i];
    const [x1, z1] = pts[i + 1];
    const dx = x1 - x0;
    const dz = z1 - z0;
    const len2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - x0) * dx + (z - z0) * dz) / len2));
    best = Math.min(best, Math.hypot(x - (x0 + dx * t), z - (z0 + dz * t)));
  }
  return best;
}

const TRANSITION_LENGTH = 10; // metres over which a road end fades to the adjoining surface
const DEAD_END_TAPER = 6; // metres over which a free road end narrows

// One ribbon per road, draped on the triangulated terrain surface.
// Vertex colours carry the road surface (asphalt / gravel / grass / dirt).
// Width follows the satellite-measured profile along the way; road ends fade
// to the adjoining surface colour and free dead ends narrow slightly, so an
// asphalt road does not stop with a hard colour edge.
function buildRoads(
  data: VillageData,
  terrain: Terrain,
  roadWidths?: RoadWidthData,
  surfaces?: Record<string, string>,
  tracks?: TrackData,
): THREE.Mesh {
  const positions: number[] = [];
  const colors: number[] = [];
  const hidden = new Set(tracks?.hidden ?? []);
  const fixes = tracks?.fixes ?? {};
  const widths = roadWidths?.widths;
  const profiles = roadWidths?.profiles;
  const step = roadWidths?.profileStep ?? 4;
  type Entry = { key: string; pts: Point[]; surface: string; rgb: [number, number, number]; medianHalf: number };
  const entries: Entry[] = [];
  const rgb = new THREE.Color();
  for (const road of data.roads) {
    const key = String(road.id);
    if (hidden.has(key)) continue;
    const fixed: TrackLine | undefined = fixes[key];
    const pts: Point[] = fixed ? fixed.map(([x, z]) => [x, z] as Point) : projectRing(road.line);
    if (pts.length < 2) continue;
    const surface = roadSurface(road.highway, surfaces?.[key]);
    rgb.set(roadSurfaceColor(road.highway, surfaces?.[key]));
    entries.push({
      key,
      pts,
      surface,
      rgb: [rgb.r, rgb.g, rgb.b],
      medianHalf: roadWidth(road.highway, widths?.[key]) / 2,
    });
  }

  const surfaceRgb = (surface: string): [number, number, number] => {
    rgb.set(ROAD_SURFACE_COLORS[surface as keyof typeof ROAD_SURFACE_COLORS] ?? ROAD_SURFACE_COLORS.dirt);
    return [rgb.r, rgb.g, rgb.b];
  };

  for (const e of entries) {
    const start = e.pts[0];
    const end = e.pts[e.pts.length - 1];
    // Nearest other road at each end: its colour is the fade target and its
    // presence means the end joins a junction instead of stopping in the grass.
    let startNeighbour: { rgb: [number, number, number]; dist: number } | null = null;
    let endNeighbour: { rgb: [number, number, number]; dist: number } | null = null;
    for (const other of entries) {
      if (other === e) continue;
      const ds = distanceToLine(start[0], start[1], other.pts);
      if (ds < 14 && (!startNeighbour || ds < startNeighbour.dist)) startNeighbour = { rgb: other.rgb, dist: ds };
      const de = distanceToLine(end[0], end[1], other.pts);
      if (de < 14 && (!endNeighbour || de < endNeighbour.dist)) endNeighbour = { rgb: other.rgb, dist: de };
    }
    const baseHalf = profileWidthAt(profiles?.[e.key], step, e.medianHalf);
    const fadeTarget: [number, number, number] =
      e.surface === 'asphalt' ? surfaceRgb('gravel') : surfaceRgb('dirt');
    const startTarget = startNeighbour ? startNeighbour.rgb : fadeTarget;
    const endTarget = endNeighbour ? endNeighbour.rgb : fadeTarget;
    const halfAt = (s: number, total: number): number => {
      let half = baseHalf(s);
      if (!startNeighbour && s < DEAD_END_TAPER) half *= 0.55 + 0.45 * (s / DEAD_END_TAPER);
      if (!endNeighbour && total - s < DEAD_END_TAPER) half *= 0.55 + 0.45 * ((total - s) / DEAD_END_TAPER);
      return half;
    };
    const colorAt = (s: number, total: number): [number, number, number] => {
      let c: [number, number, number] = e.rgb;
      if (s < TRANSITION_LENGTH) {
        c = lerpColor(startTarget, c, s / TRANSITION_LENGTH);
      } else if (total - s < TRANSITION_LENGTH) {
        c = lerpColor(endTarget, c, (total - s) / TRANSITION_LENGTH);
      }
      return c;
    };
    appendRibbon(positions, colors, e.pts, halfAt, terrain, ROAD_Y, colorAt);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }),
  );
  mesh.name = 'roads';
  return mesh;
}

function mergedMesh(name: string, positions: Float32Array, colors: Float32Array): THREE.Mesh {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshLambertMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
    }),
  );
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function raise(soup: TriangleSoup, dy: number): void {
  for (let i = 1; i < soup.positions.length; i += 3) soup.positions[i] += dy;
}

// Lowest and highest ground under the whole footprint: boundary vertices,
// boundary points every ~2 m and an interior grid. Sampling only vertices
// lets a slope inside the outline rise above the floor and bury the walls.
export function footprintGroundRange(terrain: Terrain, footprint: Point[]): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  const visit = (x: number, z: number): void => {
    const h = terrain.heightAt(x, z);
    if (h < min) min = h;
    if (h > max) max = h;
  };
  const edgeStep = 2;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < footprint.length; i++) {
    const [x0, z0] = footprint[i];
    const [x1, z1] = footprint[(i + 1) % footprint.length];
    minX = Math.min(minX, x0);
    maxX = Math.max(maxX, x0);
    minZ = Math.min(minZ, z0);
    maxZ = Math.max(maxZ, z0);
    const len = Math.hypot(x1 - x0, z1 - z0);
    const n = Math.max(1, Math.ceil(len / edgeStep));
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      visit(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t);
    }
  }
  const gridStep = 2;
  for (let z = minZ + gridStep / 2; z < maxZ; z += gridStep) {
    for (let x = minX + gridStep / 2; x < maxX; x += gridStep) {
      if (pointInRing([x, z], footprint)) visit(x, z);
    }
  }
  if (!Number.isFinite(min)) visit(footprint[0][0], footprint[0][1]);
  return { min, max };
}

export function buildVillage(
  data: VillageData,
  terrain: Terrain,
  trees?: TreeData,
  details?: VillageDetails,
): VillageModel {
  const group = new THREE.Group();
  group.name = 'village';

  const waterLevels = computeWaterLevels(terrain, data.waterAreas);
  group.add(buildGround(terrain, waterLevels));
  if (details?.landuse && details.landuse.areas.length > 0) {
    group.add(buildLanduse(details.landuse, terrain));
  }
  group.add(buildContours(terrain, waterLevels));

  const water = buildWater(waterLevels, terrain, data);
  group.add(water);
  group.add(
    buildRoads(data, terrain, details?.roadWidths, details?.roadSurfaces?.surfaces, details?.tracks),
  );
  if (details?.tracks && details.tracks.tracks.length > 0) {
    group.add(buildTracks(details.tracks, terrain));
  }

  const buildings: BuildingData[] = [];
  const wallParts: { positions: number[]; colors: number[] }[] = [];
  const roofParts: { positions: number[]; colors: number[] }[] = [];
  let churchData: BuildingData | null = null;

  for (const b of data.buildings) {
    const footprint = projectRing(b.ring).slice(0, -1);
    if (b.kind === 'church') {
      if (churchData) continue;
      churchData = b;
      const ground = footprintGroundRange(terrain, footprint);
      const floorY = ground.max + FLOOR_LIFT;
      const plinthDepth = floorY - ground.min + 0.5;
      const church = buildChurch(footprint, plinthDepth);
      // Sit the whole church at its highest ground so no wall is buried; the
      // plinth extends below the lowest ground around the footprint.
      church.position.y = floorY;
      church.userData.building = b;
      church.traverse((o) => {
        o.userData.building = b;
      });
      group.add(church);
      continue;
    }
    if (footprint.length < 3) continue;
    const style = houseStyle(b.id, polygonArea(footprint), details?.roofs?.colors?.[String(b.id)]);
    const ground = footprintGroundRange(terrain, footprint);
    const floorY = ground.max + FLOOR_LIFT;
    const skirt = floorY - ground.min + FOUNDATION_DEPTH;
    const parts = buildHouseParts(footprint, style, skirt);
    raise(parts.walls, floorY);
    raise(parts.roof, floorY);
    buildings.push(b);
    wallParts.push(parts.walls);
    roofParts.push(parts.roof);
  }

  const mergedWalls = mergeTriangles(wallParts);
  const mergedRoofs = mergeTriangles(roofParts);
  const walls = mergedMesh('walls', mergedWalls.positions, mergedWalls.colors);
  const roofs = mergedMesh('roofs', mergedRoofs.positions, mergedRoofs.colors);
  group.add(walls, roofs);

  let fenceMesh: THREE.InstancedMesh | null = null;
  if (details?.fences && details.fences.segments.length > 0) {
    fenceMesh = buildFences(details.fences, terrain);
    group.add(fenceMesh);
  }

  let treeGroup: THREE.Group | null = null;
  if (trees && trees.trees.length > 0) {
    treeGroup = buildTrees(trees, terrain);
    group.add(treeGroup);
  }

  const church = (group.getObjectByName('church') as THREE.Group | undefined) ?? null;

  const resolvePick = (hit: THREE.Intersection): BuildingData | null => {
    if (hit.object === walls) {
      const idx = findBuildingIndex(mergedWalls.ranges, hit.faceIndex ?? -1);
      return idx >= 0 ? buildings[idx] : null;
    }
    if (hit.object === roofs) {
      const idx = findBuildingIndex(mergedRoofs.ranges, hit.faceIndex ?? -1);
      return idx >= 0 ? buildings[idx] : null;
    }
    let obj: THREE.Object3D | null = hit.object;
    while (obj) {
      const b = obj.userData?.building as BuildingData | undefined;
      if (b) return b;
      obj = obj.parent;
    }
    return null;
  };

  return {
    group,
    walls,
    roofs,
    church,
    trees: treeGroup,
    fences: fenceMesh,
    buildings,
    wallRanges: mergedWalls.ranges,
    roofRanges: mergedRoofs.ranges,
    terrain,
    waterLevels,
    resolvePick,
  };
}

// Re-export project for callers that only need the projection helper.
export { project };
