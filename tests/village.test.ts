import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildVillage } from '../src/model/village.ts';
import type { BuildingData, VillageData } from '../src/model/types.ts';
import village from '../src/data/village.json';

const data = village as unknown as VillageData;
const model = buildVillage(data);
const houseCount = data.buildings.filter((b: BuildingData) => b.kind !== 'church').length;

function findByPrefix(root: THREE.Object3D, prefix: string): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  root.traverse((o) => {
    if (o.name.startsWith(prefix)) out.push(o);
  });
  return out;
}

describe('buildVillage', () => {
  it('merges all houses without the church and keeps matching face ranges', () => {
    expect(model.buildings.length).toBe(houseCount);
    expect(model.wallRanges.length).toBe(houseCount);
    expect(model.roofRanges.length).toBe(houseCount);
    for (const r of model.roofRanges) expect(r.count).toBe(6);
    const totalRoofTris = model.roofRanges.reduce((acc, r) => acc + r.count, 0);
    const roofPos = model.roofs.geometry.getAttribute('position');
    expect(totalRoofTris).toBe(roofPos.count / 3);
    expect(findByPrefix(model.group, 'church').length).toBeGreaterThan(0);
  });

  it('resolves houses, the church and foreign objects from raycast hits', () => {
    const hitWall = { object: model.walls, faceIndex: model.wallRanges[3].start } as unknown as THREE.Intersection;
    expect(model.resolvePick(hitWall)).toBe(model.buildings[3]);
    const hitRoof = { object: model.roofs, faceIndex: model.roofRanges[7].start + 1 } as unknown as THREE.Intersection;
    expect(model.resolvePick(hitRoof)).toBe(model.buildings[7]);

    const churchGroup = model.group.getObjectByName('church');
    expect(churchGroup).toBeInstanceOf(THREE.Group);
    let churchMesh: THREE.Mesh | null = null;
    churchGroup!.traverse((o) => {
      if (!churchMesh && (o as THREE.Mesh).isMesh) churchMesh = o as THREE.Mesh;
    });
    expect(churchMesh).not.toBeNull();
    const church = model.resolvePick({ object: churchMesh! } as unknown as THREE.Intersection);
    expect(church?.kind).toBe('church');
    expect(church?.name).toContain('Николая');

    expect(model.resolvePick({ object: new THREE.Mesh() } as unknown as THREE.Intersection)).toBeNull();
  });

  it('contains ground, roads, streams and water including the wide Sura', () => {
    const ground = model.group.getObjectByName('ground');
    expect(ground).toBeInstanceOf(THREE.Mesh);
    expect(model.group.getObjectByName('roads')).toBeInstanceOf(THREE.Mesh);
    expect(findByPrefix(model.group, 'stream:').length).toBeGreaterThanOrEqual(1);
    const waters = findByPrefix(model.group, 'water:') as THREE.Mesh[];
    expect(waters.length).toBeGreaterThanOrEqual(5);
    let maxSpan = 0;
    for (const w of waters) {
      w.geometry.computeBoundingBox();
      const box = w.geometry.boundingBox!;
      maxSpan = Math.max(maxSpan, box.max.x - box.min.x, box.max.z - box.min.z);
    }
    expect(maxSpan).toBeGreaterThan(500);
  });

  it('has finite geometry everywhere', () => {
    model.group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const attr = mesh.geometry.getAttribute('position');
      expect(attr).toBeDefined();
      for (let i = 0; i < attr.count; i++) {
        expect(Number.isFinite(attr.getX(i))).toBe(true);
        expect(Number.isFinite(attr.getY(i))).toBe(true);
        expect(Number.isFinite(attr.getZ(i))).toBe(true);
      }
    });
  });
});
