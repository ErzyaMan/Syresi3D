import * as THREE from 'three';
import type { Terrain } from '../geo/terrain.ts';

// Draped ground patches traced from satellite imagery: gardens, yards and sand.
// Rings use local metres (x east, z south) and omit the closing point.
export type PatchRing = [number, number][];

export interface PatchArea {
  id: string;
  kind: string;
  ring: PatchRing;
}

export interface PatchData {
  source: string;
  square?: { xmin: number; xmax: number; zmin: number; zmax: number };
  squares?: { xmin: number; xmax: number; zmin: number; zmax: number }[];
  count?: number;
  kinds?: Record<string, number>;
  areas: PatchArea[];
}

export type PatchLayer = 'gardens' | 'yards' | 'sand';

export const PATCH_PALETTES: Record<PatchLayer, Record<string, readonly string[]>> = {
  gardens: {
    allotment: ['#5f8a58', '#67925e', '#598455', '#6a9460'],
    tilled: ['#6e5a44', '#77624a', '#665440', '#725d47'],
    rough: ['#8a8163', '#80795d', '#91886a'],
  },
  yards: {
    earth: ['#a89474', '#9f8c6d', '#b09b7c'],
    concrete: ['#b9b6ab', '#aeaba0'],
    lawn: ['#7c9f69', '#749862'],
  },
  sand: {
    beach: ['#dcc786', '#d5be79', '#e2ce92'],
    spit: ['#d8c07c', '#cfb571'],
    bank: ['#cdb373', '#c4aa6a'],
  },
};

export function patchColor(layer: PatchLayer, kind: string, id: string): string | null {
  const palette = PATCH_PALETTES[layer][kind];
  if (!palette) return null;
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619) >>> 0;
  return palette[h % palette.length];
}

function pointInRing(x: number, z: number, ring: PatchRing): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

export const PATCH_CELL = 2.5; // metres: small enough for vegetable beds and greenhouses
export const PATCH_LIFT: Record<PatchLayer, number> = {
  gardens: 0.09, // above landuse (0.07) so plots stay visible over broad land-use fills
  yards: 0.085,
  sand: 0.095,
};

/**
 * Rasterises traced polygons into 2.5 m cells draped on the triangulated
 * terrain, so beds, yards and sand follow the relief instead of cutting
 * through it. Kind selects the colour palette; the area id picks a variant.
 */
export function buildPatches(layer: PatchLayer, data: PatchData, terrain: Terrain): THREE.Mesh | null {
  if (data.areas.length === 0) return null;
  const positions: number[] = [];
  const colors: number[] = [];
  const cell = PATCH_CELL;
  const lift = PATCH_LIFT[layer];
  const tmp = new THREE.Color();

  for (const area of data.areas) {
    const hex = patchColor(layer, area.kind, area.id);
    if (!hex || area.ring.length < 3) continue;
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
      positions.push(x, terrain.heightAt(x, z) + lift, z);
      colors.push(r, g, b);
    };
    for (let iz = r0; iz < r1; iz++) {
      const za = iz * cell;
      const zb = za + cell;
      for (let ix = c0; ix < c1; ix++) {
        const xa = ix * cell;
        const xb = xa + cell;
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
  if (positions.length === 0) return null;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshLambertMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    }),
  );
  mesh.name = layer;
  mesh.receiveShadow = true;
  return mesh;
}
