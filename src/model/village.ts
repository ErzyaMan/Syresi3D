import * as THREE from 'three';
import { polygonArea } from '../geo/geometry.ts';
import { project, projectRing } from '../geo/project.ts';
import { buildChurch } from './church.ts';
import { buildHouseParts } from './house.ts';
import { findBuildingIndex, mergeTriangles, type FaceRange } from './merge.ts';
import { houseStyle, roadWidth } from './style.ts';
import type { BuildingData, Point, VillageData } from './types.ts';

// The data rectangle reaches the Sura (about 5.9 km east of the centre),
// so the ground plane is wide enough to cover it in every direction.
export const GROUND_SIZE = 16000;
export const WATER_Y = 0.2;
export const ROAD_Y = 0.1;

export interface VillageModel {
  group: THREE.Group;
  walls: THREE.Mesh;
  roofs: THREE.Mesh;
  church: THREE.Group | null;
  buildings: BuildingData[]; // houses only, in merge order
  wallRanges: FaceRange[];
  roofRanges: FaceRange[];
  resolvePick(hit: THREE.Intersection): BuildingData | null;
}

function buildGround(): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(GROUND_SIZE, GROUND_SIZE);
  geo.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshLambertMaterial({
      color: '#8ea56d',
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 2,
    }),
  );
  mesh.name = 'ground';
  mesh.receiveShadow = true;
  return mesh;
}

function buildWater(data: VillageData): THREE.Group {
  const group = new THREE.Group();
  group.name = 'water';
  const mat = new THREE.MeshLambertMaterial({ color: '#5f93bf', side: THREE.DoubleSide });
  for (const area of data.waterAreas) {
    // Every ring is an outer bank; separate rings never act as holes here.
    area.rings.forEach((ring, ringIndex) => {
      const pts = projectRing(ring).slice(0, -1); // drop closing point for Shape
      const shape = new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, -z)));
      const geo = new THREE.ShapeGeometry(shape);
      geo.rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = ringIndex === 0 ? `water:${area.id}` : `water:${area.id}#${ringIndex}`;
      mesh.position.y = WATER_Y;
      mesh.receiveShadow = true;
      group.add(mesh);
    });
  }
  const streamMat = new THREE.LineBasicMaterial({ color: '#4d86b5' });
  for (const stream of data.streams) {
    const pts = projectRing(stream.line).map(([x, z]) => new THREE.Vector3(x, 0.25, z));
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), streamMat);
    line.name = `stream:${stream.id}`;
    group.add(line);
  }
  return group;
}

// One ribbon per road: vertices are offset from the centreline by half the
// road width along the averaged normal of adjacent segments.
function buildRoads(data: VillageData): THREE.Mesh {
  const positions: number[] = [];
  for (const road of data.roads) {
    const pts: Point[] = projectRing(road.line);
    if (pts.length < 2) continue;
    const half = roadWidth(road.highway) / 2;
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
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, z0] = pts[i];
      const [x1, z1] = pts[i + 1];
      const [ox0, oz0] = offsets[i];
      const [ox1, oz1] = offsets[i + 1];
      const a = [x0 + ox0, ROAD_Y, z0 + oz0];
      const b = [x0 - ox0, ROAD_Y, z0 - oz0];
      const c = [x1 + ox1, ROAD_Y, z1 + oz1];
      const d = [x1 - ox1, ROAD_Y, z1 - oz1];
      positions.push(...a, ...b, ...c, ...b, ...d, ...c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshBasicMaterial({ color: '#b6b0a4', side: THREE.DoubleSide }),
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

export function buildVillage(data: VillageData): VillageModel {
  const group = new THREE.Group();
  group.name = 'village';
  group.add(buildGround());

  const water = buildWater(data);
  group.add(water);
  group.add(buildRoads(data));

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
      church.userData.building = b;
      church.traverse((o) => {
        o.userData.building = b;
      });
      group.add(church);
      continue;
    }
    if (footprint.length < 3) continue;
    const style = houseStyle(b.id, polygonArea(footprint));
    const parts = buildHouseParts(footprint, style);
    buildings.push(b);
    wallParts.push(parts.walls);
    roofParts.push(parts.roof);
  }

  const mergedWalls = mergeTriangles(wallParts);
  const mergedRoofs = mergeTriangles(roofParts);
  const walls = mergedMesh('walls', mergedWalls.positions, mergedWalls.colors);
  const roofs = mergedMesh('roofs', mergedRoofs.positions, mergedRoofs.colors);
  group.add(walls, roofs);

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
    buildings,
    wallRanges: mergedWalls.ranges,
    roofRanges: mergedRoofs.ranges,
    resolvePick,
  };
}

// Re-export project for callers that only need the projection helper.
export { project };
