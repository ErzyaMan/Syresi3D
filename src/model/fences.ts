import * as THREE from 'three';
import type { Terrain } from '../geo/terrain.ts';

// [x0, z0, x1, z1] in metres from the village centre; x east, z south.
export type FenceSegment = [number, number, number, number];

export interface FenceData {
  source: string;
  height?: number;
  segments: FenceSegment[];
}

const FENCE_COLORS = ['#8d8a80', '#7c7568', '#9a9588', '#6f6a5f', '#a39d8f', '#86735f'];
const FENCE_THICKNESS = 0.16;

/** Instanced fence panels traced from satellite line features, planted on the terrain. */
export function buildFences(data: FenceData, terrain: Terrain): THREE.InstancedMesh {
  const segments = data.segments;
  const height = data.height && data.height > 0 ? data.height : 1.7;
  // Unit box: x along the fence, y up from 0, z across the thickness.
  const geo = new THREE.BoxGeometry(1, 1, 1);
  geo.translate(0, 0.5, 0);
  const mesh = new THREE.InstancedMesh(
    geo,
    new THREE.MeshLambertMaterial({ color: '#ffffff' }),
    segments.length,
  );
  mesh.name = 'fences';

  const dummy = new THREE.Object3D();
  segments.forEach(([x0, z0, x1, z1], i) => {
    const dx = x1 - x0;
    const dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    if (len < 1e-3) return;
    const mx = (x0 + x1) / 2;
    const mz = (z0 + z1) / 2;
    // Sit on the lowest end so a fence never floats above the slope.
    const ground = Math.min(terrain.heightAt(x0, z0), terrain.heightAt(x1, z1)) - 0.12;
    dummy.position.set(mx, ground, mz);
    dummy.rotation.set(0, -Math.atan2(dz, dx), 0);
    dummy.scale.set(len, height, FENCE_THICKNESS);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    mesh.setColorAt(i, new THREE.Color(FENCE_COLORS[i % FENCE_COLORS.length]));
  });
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return mesh;
}
