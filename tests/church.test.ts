import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildChurch } from '../src/model/church.ts';
import { orientedRect } from '../src/geo/geometry.ts';
import { projectRing } from '../src/geo/project.ts';
import type { BuildingData, VillageData } from '../src/model/types.ts';
import village from '../src/data/village.json';

function churchFootprint(): [number, number][] {
  const church = (village as unknown as VillageData).buildings.find((b: BuildingData) => b.kind === 'church');
  expect(church).toBeDefined();
  return projectRing(church!.ring).slice(0, -1);
}

describe('buildChurch', () => {
  const footprint = churchFootprint();
  const group = buildChurch(footprint);

  it('returns a group with at least four meshes', () => {
    expect(group).toBeInstanceOf(THREE.Group);
    const meshes: THREE.Mesh[] = [];
    group.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
    });
    expect(meshes.length).toBeGreaterThanOrEqual(4);
  });

  it('has finite geometry, a tall bell tower and a long horizontal footprint', () => {
    group.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(group);
    for (const axis of ['x', 'y', 'z'] as const) {
      expect(Number.isFinite(box.min[axis])).toBe(true);
      expect(Number.isFinite(box.max[axis])).toBe(true);
    }
    const height = box.max.y - box.min.y;
    const spanX = box.max.x - box.min.x;
    const spanZ = box.max.z - box.min.z;
    expect(height).toBeGreaterThanOrEqual(27);
    expect(height).toBeLessThanOrEqual(36);
    expect(Math.hypot(spanX, spanZ)).toBeGreaterThanOrEqual(36);
  });

  it('is placed at the footprint rectangle centre and aligned with its long axis', () => {
    const rect = orientedRect(footprint);
    expect(group.position.x).toBeCloseTo(rect.center[0], 5);
    expect(group.position.z).toBeCloseTo(rect.center[1], 5);
    expect(Math.abs(Math.sin(-group.rotation.y - rect.angle))).toBeLessThan(1e-6);
  });

  it('uses blue onion domes and trim, white walls and gold crosses', () => {
    const colors = new Set<string>();
    group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mat = mesh.material as THREE.MeshLambertMaterial;
      colors.add('#' + mat.color.getHexString());
    });
    expect(colors.has('#3d5f9e')).toBe(true); // blue onion domes
    expect(colors.has('#2f58b8')).toBe(true); // blue trim and window frames
    expect(colors.has('#f1f2ee')).toBe(true); // white walls
    expect(colors.has('#d9b44a')).toBe(true); // gilded crosses
  });
});
