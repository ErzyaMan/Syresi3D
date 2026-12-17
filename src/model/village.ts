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
  WATER_SURFACE_OFFSET,
  type WaterLevel,
} from './ground.ts';
import { buildHouseParts } from './house.ts';
import { findBuildingIndex, mergeTriangles, type FaceRange, type TriangleSoup } from './merge.ts';
import { houseStyle, roadSurfaceColor, roadWidth } from './style.ts';
import { buildTracks, type TrackData, type TrackLine } from './tracks.ts';
import { buildTrees, type TreeData } from './trees.ts';
import type { BuildingData, Point, VillageData } from './types.ts';

export const ROAD_Y = 0.25; // metres above the sampled terrain surface
export const STREAM_Y = 0.5;
export const FOUNDATION_DEPTH = 0.35; // houses are embedded this deep into the slope

export interface RoofData {
  source: string;
  colors: Record<string, string>; // OSM building id -> "#rrggbb" measured on satellite
}

export interface RoadWidthData {
  source: string;
  widths: Record<string, number>; // OSM road id -> width in metres measured on satellite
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

// One ribbon per road: vertices are offset from the centreline by half the
// road width along the averaged normal of adjacent segments and draped on the terrain.
// Vertex colours carry the road surface (asphalt / gravel / grass / dirt).
function buildRoads(
  data: VillageData,
  terrain: Terrain,
  widths?: Record<string, number>,
  surfaces?: Record<string, string>,
  tracks?: TrackData,
): THREE.Mesh {
  const positions: number[] = [];
  const colors: number[] = [];
  const hidden = new Set(tracks?.hidden ?? []);
  const fixes = tracks?.fixes ?? {};
  const rgb = new THREE.Color();
  for (const road of data.roads) {
    const key = String(road.id);
    if (hidden.has(key)) continue;
    const fixed: TrackLine | undefined = fixes[key];
    const pts: Point[] = fixed ? fixed.map(([x, z]) => [x, z] as Point) : projectRing(road.line);
    if (pts.length < 2) continue;
    const half = roadWidth(road.highway, widths?.[key]) / 2;
    rgb.set(roadSurfaceColor(road.highway, surfaces?.[key]));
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
      terrain.heightAt(x, z) + ROAD_Y,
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
      for (let k = 0; k < 6; k++) colors.push(rgb.r, rgb.g, rgb.b);
    }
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

function lowestGround(terrain: Terrain, points: Point[]): number {
  let min = Infinity;
  for (const [x, z] of points) min = Math.min(min, terrain.heightAt(x, z));
  return min;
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
    buildRoads(
      data,
      terrain,
      details?.roadWidths?.widths,
      details?.roadSurfaces?.surfaces,
      details?.tracks,
    ),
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
      const church = buildChurch(footprint);
      // Sit the whole church on the lowest footprint corner so the slope
      // never leaves a gap under the tower or the nave.
      church.position.y = lowestGround(terrain, footprint) - 0.5;
      church.userData.building = b;
      church.traverse((o) => {
        o.userData.building = b;
      });
      group.add(church);
      continue;
    }
    if (footprint.length < 3) continue;
    const style = houseStyle(b.id, polygonArea(footprint), details?.roofs?.colors?.[String(b.id)]);
    const parts = buildHouseParts(footprint, style);
    const baseY = lowestGround(terrain, footprint) - FOUNDATION_DEPTH;
    raise(parts.walls, baseY);
    raise(parts.roof, baseY);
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
