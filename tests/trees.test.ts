import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import terrainJson from '../src/data/terrain.json';
import treesJson from '../src/data/trees.json';
import villageJson from '../src/data/village.json';
import { projectRing } from '../src/geo/project.ts';
import { createTerrain, type TerrainData } from '../src/geo/terrain.ts';
import { pointInRing } from '../src/model/ground.ts';
import { buildTrees, type TreeData } from '../src/model/trees.ts';
import type { VillageData } from '../src/model/types.ts';
import { buildVillage } from '../src/model/village.ts';

const terrain = createTerrain(terrainJson as unknown as TerrainData);
const treeData = treesJson as unknown as TreeData;
const village = villageJson as unknown as VillageData;

describe('tree points from satellite', () => {
  it('contains thousands of real point trees with plausible sizes inside the satellite region', () => {
    expect(treeData.trees.length).toBe(treeData.count);
    expect(treeData.trees.length).toBeGreaterThan(8000);
    // Sanity ceiling; the layer grows square by square (100 of 400 squares retraced so far).
    expect(treeData.trees.length).toBeLessThan(180000);
    let deciduous = 0;
    let conifer = 0;
    for (const [x, z, r, h, variant] of treeData.trees) {
      expect(Number.isFinite(x) && Number.isFinite(z)).toBe(true);
      // Satellite region covers the village and the floodplain around it.
      expect(x).toBeGreaterThan(-2500);
      expect(x).toBeLessThan(6500);
      expect(z).toBeGreaterThan(-2200);
      expect(z).toBeLessThan(2700);
      expect(r).toBeGreaterThanOrEqual(1.1);
      expect(r).toBeLessThanOrEqual(7);
      expect(h).toBeGreaterThanOrEqual(5);
      expect(h).toBeLessThanOrEqual(22);
      expect(variant === 0 || variant === 1).toBe(true);
      if (variant === 0) deciduous++;
      else conifer++;
    }
    // Both kinds are present: mostly deciduous with a conifer minority.
    expect(deciduous).toBeGreaterThan(conifer);
    expect(conifer).toBeGreaterThan(500);
  }, 20000);

  it('never places a tree inside a mapped water area', () => {
    const pond = village.waterAreas.find((w) => w.id === 'way/1472946307')!;
    const ring = projectRing(pond.rings[0]).slice(0, -1);
    for (const [x, z] of treeData.trees) {
      if (x > -300 && x < 300 && z > 0 && z < 500) {
        expect(pointInRing([x, z], ring)).toBe(false);
      }
    }
  });

  it('instantiates trunk, deciduous and conifer meshes planted on the terrain', () => {
    const group = buildTrees(treeData, terrain);
    expect(group.name).toBe('trees');
    const trunks = group.getObjectByName('tree-trunks') as THREE.InstancedMesh;
    const deciduous = group.getObjectByName('tree-crowns-deciduous') as THREE.InstancedMesh;
    const conifers = group.getObjectByName('tree-crowns-conifer') as THREE.InstancedMesh;
    expect(trunks).toBeInstanceOf(THREE.InstancedMesh);
    expect(deciduous).toBeInstanceOf(THREE.InstancedMesh);
    expect(conifers).toBeInstanceOf(THREE.InstancedMesh);
    expect(trunks.count).toBe(treeData.trees.length);
    expect(deciduous.count + conifers.count).toBe(treeData.trees.length);
    expect(deciduous.instanceColor).not.toBeNull();
    expect(conifers.instanceColor).not.toBeNull();
    expect(deciduous.castShadow).toBe(true);
    expect(deciduous.geometry.boundingSphere).not.toBeNull();

    const matrix = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    for (let i = 0; i < treeData.trees.length; i += 137) {
      const [x, z, , h] = treeData.trees[i];
      trunks.getMatrixAt(i, matrix);
      matrix.decompose(pos, quat, scale);
      expect(pos.x).toBeCloseTo(x, 2);
      expect(pos.z).toBeCloseTo(z, 2);
      // Trunk base is embedded slightly into the real terrain.
      expect(pos.y).toBeCloseTo(terrain.heightAt(x, z) - 0.15, 3);
      expect(scale.y).toBeLessThan(h);
      expect(Number.isFinite(scale.y)).toBe(true);
    }
  });

  it('is added to the village model when tree data is passed', () => {
    const model = buildVillage(village, terrain, treeData);
    expect(model.trees).not.toBeNull();
    expect(model.group.getObjectByName('tree-trunks')).toBeDefined();
    expect(model.trees!.children.length).toBe(3);
  });
});
