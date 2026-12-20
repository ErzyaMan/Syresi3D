import * as THREE from 'three';
import type { Terrain } from '../geo/terrain.ts';
import { pointInRing as pointInWaterRing, WATER_BED_DEPTH, type WaterLevel } from './ground.ts';

// [x, z] local metres (x east, z south), ring is open (closing point omitted).
export type LanduseRing = [number, number][];

export interface LanduseArea {
  id: string;
  kind: string;
  name?: string;
  ring: LanduseRing;
}

export interface LanduseData {
  source: string;
  count: number;
  kinds: Record<string, number>;
  areas: LanduseArea[];
}

// Each land-use category gets its own colour so fields (farmland) read as
// yellow-tan parcels distinct from the green terrain and forest.
const KIND_COLORS: Record<string, readonly string[]> = {
  farmland: ['#d2bc72', '#c7ae62', '#dcc784', '#bfa55c', '#cfb66a'],
  residential: ['#a9aa8f', '#b0b096'],
  farmyard: ['#b7a888', '#ab9c80'],
  cemetery: ['#86a273', '#7c9a6d'],
  wood: ['#4f7d48', '#56854d', '#497443'],
  wetland: ['#7ea58c', '#739c85'],
  scrub: ['#94a565', '#8b9d60'],
  grassland: ['#a9b472', '#9fae6b'],
};

export function landuseColor(kind: string, id: string): string | null {
  const palette = KIND_COLORS[kind];
  if (!palette) return null;
  let h = id.length;
  for (let i = 0; i < id.length; i++) h = (Math.imul(h, 31) + id.charCodeAt(i)) >>> 0;
  return palette[h % palette.length];
}

function pointInRing(x: number, z: number, ring: LanduseRing): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

// 10 m cells keep field edges reasonably crisp while the mesh stays light.
export const LANDUSE_CELL = 10;
const LANDUSE_LIFT = 0.07;

/**
 * Land-use patches draped on the terrain. Each polygon is rasterised into a
 * 10 m grid of small quads whose corners sit on the real elevation, so fields
 * follow slopes instead of cutting through them. Inside water bodies the fill
 * drops to the lowered bed, otherwise a wetland or wood fill would bury a pond.
 */
export function buildLanduse(data: LanduseData, terrain: Terrain, waterLevels: WaterLevel[] = []): THREE.Mesh {
  const positions: number[] = [];
  const colors: number[] = [];
  const cell = LANDUSE_CELL;
  const tmp = new THREE.Color();

  for (const area of data.areas) {
    const hex = landuseColor(area.kind, area.id);
    if (!hex) continue;
    // The residential polygon is huge and mostly covered by yards/trees;
    // render it softer so fields and woods stay the visual accents.
    tmp.set(hex);
    const r = tmp.r;
    const g = tmp.g;
    const b = tmp.b;
    const ring = area.ring;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const [x, z] of ring) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const c0 = Math.floor(minX / cell);
    const c1 = Math.ceil(maxX / cell);
    const r0 = Math.floor(minZ / cell);
    const r1 = Math.ceil(maxZ / cell);
    const vertex = (x: number, z: number): void => {
      let y = terrain.heightAt(x, z);
      for (const w of waterLevels) {
        let inWater = false;
        for (const ring of w.rings) {
          if (pointInWaterRing([x, z], ring)) {
            inWater = true;
            break;
          }
        }
        if (!inWater) continue;
        if (w.holes.some((hole) => pointInWaterRing([x, z], hole))) continue;
        y = Math.min(y, w.level - WATER_BED_DEPTH);
      }
      positions.push(x, y + LANDUSE_LIFT, z);
      colors.push(r, g, b);
    };
    for (let iz = r0; iz < r1; iz++) {
      const za = iz * cell;
      const zb = za + cell;
      for (let ix = c0; ix < c1; ix++) {
        const xa = ix * cell;
        const xb = xa + cell;
        // A cell belongs to the area when its centre is inside the polygon.
        if (!pointInRing((xa + xb) / 2, (za + zb) / 2, ring)) continue;
        vertex(xa, za);
        vertex(xa, zb);
        vertex(xb, za);
        vertex(xb, za);
        vertex(xa, zb);
        vertex(xb, zb);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  const mat = new THREE.MeshLambertMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'landuse';
  mesh.receiveShadow = true;
  return mesh;
}
