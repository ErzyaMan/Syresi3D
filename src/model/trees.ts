import * as THREE from 'three';
import type { Terrain } from '../geo/terrain.ts';

// [x, z, crown radius, height, variant] in metres from the village centre; variant 0 deciduous, 1 conifer.
export type TreeTuple = [number, number, number, number, number];

export interface TreeData {
  source: string;
  units: string;
  format: string;
  count: number;
  trees: TreeTuple[];
}

const DECIDUOUS_COLORS = ['#4f7a3a', '#5b8a43', '#456f37', '#668f47', '#527a3c', '#5f8440'];
const CONIFER_COLORS = ['#2f5733', '#35603a', '#2a4d2f'];
const TRUNK_COLOR = '#6b5643';

function colorAt(palette: readonly string[], index: number): THREE.Color {
  return new THREE.Color(palette[index % palette.length]);
}

/**
 * Point trees as instanced geometry: one trunk + one crown per detected tree,
 * planted on the real terrain height. Deciduous trees use a low-poly ball,
 * conifers a cone; sizes and colours vary deterministically per point.
 */
export function buildTrees(data: TreeData, terrain: Terrain): THREE.Group {
  const group = new THREE.Group();
  group.name = 'trees';

  const all = data.trees;
  const deciduous = all.filter((t) => t[4] === 0);
  const conifers = all.filter((t) => t[4] !== 0);

  // Trunks: unit cylinder from y=0 to y=1, scaled per tree.
  const trunkGeo = new THREE.CylinderGeometry(0.16, 0.26, 1, 5);
  trunkGeo.translate(0, 0.5, 0);
  const trunks = new THREE.InstancedMesh(
    trunkGeo,
    new THREE.MeshLambertMaterial({ color: TRUNK_COLOR }),
    all.length,
  );
  trunks.name = 'tree-trunks';

  const crownMat = new THREE.MeshLambertMaterial({ color: '#ffffff', flatShading: true });
  const deciduousGeo = new THREE.IcosahedronGeometry(1, 0);
  const deciduousMesh = new THREE.InstancedMesh(deciduousGeo, crownMat, deciduous.length);
  deciduousMesh.name = 'tree-crowns-deciduous';

  // Unit cone with its base at y=0 and tip at y=1.
  const coniferGeo = new THREE.ConeGeometry(1, 1, 7);
  coniferGeo.translate(0, 0.5, 0);
  const coniferMesh = new THREE.InstancedMesh(coniferGeo, crownMat.clone(), conifers.length);
  coniferMesh.name = 'tree-crowns-conifer';

  const dummy = new THREE.Object3D();
  let ti = 0;
  const writeCrown = (
    mesh: THREE.InstancedMesh,
    index: number,
    x: number,
    z: number,
    y: number,
    sx: number,
    sy: number,
    sz: number,
    angle: number,
    color: THREE.Color,
  ): void => {
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, angle, 0);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    mesh.setMatrixAt(index, dummy.matrix);
    mesh.setColorAt(index, color);
  };

  let di = 0;
  let ci = 0;
  for (const [x, z, radius, height, variant] of all) {
    const ground = terrain.heightAt(x, z) - 0.15;
    const jitter = (((ti * 2654435761) >>> 0) % 1000) / 1000;
    const trunkHeight = Math.max(1.2, height - radius * 1.25);

    dummy.position.set(x, ground, z);
    dummy.rotation.set(0, jitter * Math.PI * 2, 0);
    dummy.scale.set(0.8 + radius * 0.12, trunkHeight, 0.8 + radius * 0.12);
    dummy.updateMatrix();
    trunks.setMatrixAt(ti, dummy.matrix);

    if (variant === 1) {
      // Conifer: crown starts low on the trunk and reaches the full tree height.
      const base = ground + trunkHeight * 0.45;
      const crownHeight = Math.max(radius * 1.6, height - trunkHeight * 0.45);
      writeCrown(
        coniferMesh,
        ci,
        x,
        z,
        base,
        radius * 0.85,
        crownHeight,
        radius * 0.85,
        jitter * Math.PI * 2,
        colorAt(CONIFER_COLORS, ti),
      );
      ci++;
    } else {
      // Deciduous: ball sits on top of the trunk, slightly taller than wide.
      const crownY = ground + trunkHeight + radius * 0.72;
      writeCrown(
        deciduousMesh,
        di,
        x,
        z,
        crownY,
        radius,
        radius * 1.12,
        radius * (0.92 + 0.16 * ((ti * 7) % 3) / 2),
        jitter * Math.PI * 2,
        colorAt(DECIDUOUS_COLORS, ti + Math.floor(radius)),
      );
      di++;
    }
    ti++;
  }

  for (const mesh of [trunks, deciduousMesh, coniferMesh]) {
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = mesh !== trunks;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
  }

  return group;
}
