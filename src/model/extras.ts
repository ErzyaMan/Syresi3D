import * as THREE from 'three';
import type { Terrain } from '../geo/terrain.ts';
import { FLOOR_LIFT, FOUNDATION_DEPTH, footprintGroundRange } from './foundation.ts';
import { buildHouseParts } from './house.ts';
import { mergeTriangles, type TriangleSoup } from './merge.ts';
import { isHexColor, type HouseStyle } from './style.ts';
import type { Point } from './types.ts';

// Outbuildings and greenhouses traced from satellite imagery where OSM has no
// footprint. Rings use local metres (x east, z south) and omit the closing point.
export interface ExtraBuilding {
  id: string;
  kind: string; // barn | shed | garage | house
  roofColor: string; // "#rrggbb" measured on satellite
  wallColor?: string;
  eaveHeight?: number;
  roofPitch?: number;
  ring: Point[];
}

export interface SquareBox {
  xmin: number;
  xmax: number;
  zmin: number;
  zmax: number;
}

export interface ExtraBuildingData {
  source: string;
  square?: SquareBox; // pilot square (kept for compatibility)
  squares?: SquareBox[]; // all 300 m squares traced so far
  count?: number;
  buildings: ExtraBuilding[];
}

export interface Greenhouse {
  id: string;
  kind: string; // film | polycarbonate | glass
  roofColor: string;
  wallColor?: string;
  height?: number; // eave height in metres
  note?: string;
  ring: Point[];
}

export interface GreenhouseData {
  source: string;
  square?: SquareBox;
  squares?: SquareBox[];
  count?: number;
  greenhouses: Greenhouse[];
}

export interface ExtrasModel {
  group: THREE.Group | null;
  meshes: THREE.Mesh[];
  buildingCount: number;
  greenhouseCount: number;
}

const DEFAULT_WALL = '#988f80';
const DEFAULT_ROOF = '#7b7d80';
const GREENHOUSE_ROOF = '#e3edf0';
const GREENHOUSE_WALL = '#cfd8d8';
const GREENHOUSE_PITCH = 0.28;
const DEFAULT_BUILDING_PITCH = 0.34;

function positive(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

function hexOr(value: string | undefined, fallback: string): string {
  return isHexColor(value) ? value : fallback;
}

function raise(soup: TriangleSoup, dy: number): void {
  for (let i = 1; i < soup.positions.length; i += 3) soup.positions[i] += dy;
}

function mergedMesh(name: string, parts: TriangleSoup[]): THREE.Mesh | null {
  if (parts.length === 0) return null;
  const merged = mergeTriangles(parts);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(merged.positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(merged.colors, 3));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }),
  );
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

// Builds roofs and walls for the extra buildings and greenhouses, using the
// same gable geometry and foundation rules as the OSM houses: the floor sits
// on the highest sampled ground and the walls reach below the lowest ground.
export function buildExtras(
  extra: ExtraBuildingData | undefined,
  greenhouses: GreenhouseData | undefined,
  terrain: Terrain,
): ExtrasModel {
  const group = new THREE.Group();
  group.name = 'extras';
  const buildingWalls: TriangleSoup[] = [];
  const buildingRoofs: TriangleSoup[] = [];
  const greenhouseWalls: TriangleSoup[] = [];
  const greenhouseRoofs: TriangleSoup[] = [];

  const addStructure = (
    ring: Point[],
    style: HouseStyle,
    wallParts: TriangleSoup[],
    roofParts: TriangleSoup[],
  ): boolean => {
    if (ring.length < 3) return false;
    const ground = footprintGroundRange(terrain, ring);
    if (!Number.isFinite(ground.min) || !Number.isFinite(ground.max)) return false;
    const floorY = ground.max + FLOOR_LIFT;
    const skirt = floorY - ground.min + FOUNDATION_DEPTH;
    const parts = buildHouseParts(ring, style, skirt);
    raise(parts.walls, floorY);
    raise(parts.roof, floorY);
    wallParts.push(parts.walls);
    roofParts.push(parts.roof);
    return true;
  };

  let buildingCount = 0;
  for (const b of extra?.buildings ?? []) {
    const style: HouseStyle = {
      wallColor: hexOr(b.wallColor, DEFAULT_WALL),
      roofColor: hexOr(b.roofColor, DEFAULT_ROOF),
      eaveHeight: positive(b.eaveHeight, b.kind === 'house' ? 2.6 : 2.5),
      roofPitch: positive(b.roofPitch, DEFAULT_BUILDING_PITCH),
    };
    if (addStructure(b.ring, style, buildingWalls, buildingRoofs)) buildingCount++;
  }

  let greenhouseCount = 0;
  for (const g of greenhouses?.greenhouses ?? []) {
    const style: HouseStyle = {
      wallColor: hexOr(g.wallColor, GREENHOUSE_WALL),
      roofColor: hexOr(g.roofColor, GREENHOUSE_ROOF),
      eaveHeight: positive(g.height, 2.2),
      roofPitch: GREENHOUSE_PITCH,
    };
    if (addStructure(g.ring, style, greenhouseWalls, greenhouseRoofs)) greenhouseCount++;
  }

  const meshes: THREE.Mesh[] = [];
  for (const mesh of [
    mergedMesh('extra-walls', buildingWalls),
    mergedMesh('extra-roofs', buildingRoofs),
    mergedMesh('greenhouse-walls', greenhouseWalls),
    mergedMesh('greenhouse-roofs', greenhouseRoofs),
  ]) {
    if (!mesh) continue;
    group.add(mesh);
    meshes.push(mesh);
  }

  return {
    group: meshes.length > 0 ? group : null,
    meshes,
    buildingCount,
    greenhouseCount,
  };
}
