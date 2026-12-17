import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createTerrain, type TerrainData } from '../src/geo/terrain.ts';
import { projectRing } from '../src/geo/project.ts';
import { buildVillage } from '../src/model/village.ts';
import { SKIPPED_BUILDING_IDS, isCompoundBuilding } from '../src/model/compound.ts';
import type { BuildingData, VillageData } from '../src/model/types.ts';
import village from '../src/data/village.json';
import terrainJson from '../src/data/terrain.json';

const data = village as unknown as VillageData;
const terrain = createTerrain(terrainJson as unknown as TerrainData);
const model = buildVillage(data, terrain);
const houseCount = data.buildings.filter(
  (b: BuildingData) => b.kind !== 'church' && !SKIPPED_BUILDING_IDS.has(b.id),
).length;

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
    for (let i = 0; i < model.roofRanges.length; i++) {
      const r = model.roofRanges[i];
      // Standard houses get a 6-triangle gable or hip roof; the composite
      // school is assembled from several pitched and flat roofs.
      if (isCompoundBuilding(model.buildings[i].id)) expect(r.count).toBeGreaterThan(6);
      else expect(r.count).toBe(6);
    }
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

  it('stands every building on the real terrain and puts water at its own level', () => {
    const ground = model.group.getObjectByName('ground') as THREE.Mesh;
    ground.geometry.computeBoundingBox();
    const groundBox = ground.geometry.boundingBox!;
    expect(groundBox.max.y - groundBox.min.y).toBeGreaterThan(60);

    // Merged house meshes are lifted from sea level onto the terrain.
    model.walls.geometry.computeBoundingBox();
    expect(model.walls.geometry.boundingBox!.min.y).toBeGreaterThan(70);

    // The church floor sits on the highest ground of its footprint; its plinth
    // reaches below the lowest ground (see foundation.test.ts for the checks).
    const churchData = data.buildings.find((b) => b.kind === 'church')!;
    const churchFootprint = projectRing(churchData.ring).slice(0, -1);
    expect(model.church!.position.y).toBeGreaterThan(95);
    expect(model.church!.position.y).toBeGreaterThan(70);

    // Water surfaces sit on their computed elevations, the Sura well below the village.
    expect(model.waterLevels.length).toBeGreaterThanOrEqual(15);
    for (const { area, level } of model.waterLevels) {
      const mesh = model.group.getObjectByName(`water:${area.id}`) as THREE.Mesh | undefined;
      if (!mesh) continue;
      expect(mesh.position.y).toBeCloseTo(level + 0.08, 6);
    }
    const sura = model.waterLevels.find((w) => w.area.id === 'relation/3471037')!;
    expect(sura.level).toBeLessThan(79);
    const suraMesh = model.group.getObjectByName('water:relation/3471037') as THREE.Mesh;
    expect(suraMesh.position.y).toBeLessThan(78);

    // Roads follow the terrain: their vertices are spread over the village heights, not on y=0.
    const roads = model.group.getObjectByName('roads') as THREE.Mesh;
    roads.geometry.computeBoundingBox();
    expect(roads.geometry.boundingBox!.max.y).toBeGreaterThan(90);
    expect(roads.geometry.boundingBox!.min.y).toBeGreaterThan(70);
  });

  it('has finite geometry everywhere', () => {
    const bad: string[] = [];
    model.group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const attr = mesh.geometry.getAttribute('position');
      if (!attr) {
        bad.push(`${mesh.name || mesh.uuid}: no position attribute`);
        return;
      }
      for (let i = 0; i < attr.count; i++) {
        if (
          !Number.isFinite(attr.getX(i)) ||
          !Number.isFinite(attr.getY(i)) ||
          !Number.isFinite(attr.getZ(i))
        ) {
          bad.push(`${mesh.name || mesh.uuid}: non-finite vertex ${i}`);
          break;
        }
      }
    });
    expect(bad).toEqual([]);
  }, 30000);
});
