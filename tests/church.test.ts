import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildChurch } from '../src/model/church.ts';
import { orientedRect, polygonCentroid } from '../src/geo/geometry.ts';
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
    expect(height).toBeGreaterThanOrEqual(32);
    expect(height).toBeLessThanOrEqual(42);
    expect(Math.hypot(spanX, spanZ)).toBeGreaterThanOrEqual(40);
  });

  it('is placed at the footprint centroid and aligned with its long axis', () => {
    const centroid = polygonCentroid(footprint);
    const rect = orientedRect(footprint);
    expect(group.position.x).toBeCloseTo(centroid[0], 5);
    expect(group.position.z).toBeCloseTo(centroid[1], 5);
    expect(Math.abs(Math.sin(-group.rotation.y - rect.angle))).toBeLessThan(1e-6);
  });

  it('uses gold domes and light walls', () => {
    const colors = new Set<string>();
    group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mat = mesh.material as THREE.MeshLambertMaterial;
      colors.add('#' + mat.color.getHexString());
    });
    expect(colors.has('#d9b44a')).toBe(true);
    expect(colors.has('#f4f1ea')).toBe(true);
  });
});
