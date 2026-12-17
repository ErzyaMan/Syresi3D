import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import terrainJson from '../src/data/terrain.json';
import villageJson from '../src/data/village.json';
import { polygonArea } from '../src/geo/geometry.ts';
import { projectRing } from '../src/geo/project.ts';
import { createTerrain, type TerrainData } from '../src/geo/terrain.ts';
import { pointInRing } from '../src/model/ground.ts';
import { planHouse } from '../src/model/house.ts';
import { houseStyle } from '../src/model/style.ts';
import type { BuildingData, Point, VillageData } from '../src/model/types.ts';
import {
  buildVillage,
  FLOOR_LIFT,
  FOUNDATION_DEPTH,
  footprintGroundRange,
} from '../src/model/village.ts';

const data = villageJson as unknown as VillageData;
const terrain = createTerrain(terrainJson as unknown as TerrainData);
const model = buildVillage(data, terrain);

function interiorSamples(footprint: Point[], step = 2): Point[] {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of footprint) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  const pts: Point[] = [];
  for (let z = minZ; z <= maxZ; z += step) {
    for (let x = minX; x <= maxX; x += step) {
      if (pointInRing([x, z], footprint)) pts.push([x, z]);
    }
  }
  return pts;
}

describe('house and church foundations', () => {
  it('keeps every house floor above the highest ground under its footprint', () => {
    const walls = model.walls.geometry.getAttribute('position');
    let checked = 0;
    for (let i = 0; i < model.buildings.length; i++) {
      const b = model.buildings[i];
      const footprint = projectRing(b.ring).slice(0, -1);
      const range = footprintGroundRange(terrain, footprint);
      const style = houseStyle(b.id, Math.abs(polygonArea(footprint)));
      const plan = planHouse(footprint, style);
      const rangeFaces = model.wallRanges[i];
      // Face ranges count triangles; the attribute is indexed by vertices.
      const start = rangeFaces.start * 3;
      const end = (rangeFaces.start + rangeFaces.count) * 3;
      let minY = Infinity;
      let maxY = -Infinity;
      for (let k = start; k < end; k++) {
        const y = walls.getY(k);
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      const floorY = maxY - plan.eaveHeight;
      // Floor is at the highest sampled ground (plus a small lift).
      expect(floorY).toBeGreaterThanOrEqual(range.max + FLOOR_LIFT - 0.01);
      // Every interior point lies at or below the floor: no wall is buried.
      for (const [x, z] of interiorSamples(footprint, 3)) {
        expect(terrain.heightAt(x, z)).toBeLessThanOrEqual(floorY + 1e-6);
      }
      // Walls continue below the lowest ground: no gap on the downhill side.
      expect(minY).toBeLessThanOrEqual(range.min - FOUNDATION_DEPTH + 0.01);
      checked++;
    }
    expect(checked).toBe(model.buildings.length);
    expect(checked).toBeGreaterThan(300);
  });

  it('places the church floor on top of its footprint and extends the plinth into the slope', () => {
    const churchBuilding = data.buildings.find((b) => b.kind === 'church');
    expect(churchBuilding).toBeDefined();
    const footprint = projectRing(churchBuilding!.ring).slice(0, -1);
    const range = footprintGroundRange(terrain, footprint);
    expect(model.church).not.toBeNull();
    const church = model.church!;
    expect(church.position.y).toBeGreaterThanOrEqual(range.max + FLOOR_LIFT - 0.01);
    model.group.updateMatrixWorld(true);
    const plinth = church.getObjectByName('church-plinth') as THREE.Mesh | undefined;
    expect(plinth).toBeDefined();
    const box = new THREE.Box3().setFromObject(plinth!);
    expect(box.min.y).toBeLessThanOrEqual(range.min - 0.4);
    expect(box.max.y).toBeGreaterThanOrEqual(church.position.y - 0.05);
    for (const [x, z] of interiorSamples(footprint, 3)) {
      expect(terrain.heightAt(x, z)).toBeLessThanOrEqual(church.position.y + 1e-6);
    }
  });
});
