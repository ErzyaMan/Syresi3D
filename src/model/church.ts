import * as THREE from 'three';
import { orientedRect } from '../geo/geometry.ts';
import type { Point } from './types.ts';

const WALL_COLOR = '#f4f1ea';
const ROOF_COLOR = '#6f7d70';
const DOME_COLOR = '#d9b44a';
const TRIM_COLOR = '#e6e0d2';

function material(color: string): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ color });
}

function box(
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  mat: THREE.Material,
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  mesh.position.set(x, y + h / 2, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

// Prism with a gable roof running along local X.
function gableBlock(
  length: number,
  width: number,
  eaveY: number,
  ridgeRise: number,
  x: number,
  z: number,
  mat: THREE.Material,
  roofMat: THREE.Material,
): THREE.Group {
  const g = new THREE.Group();
  const shape = new THREE.Shape();
  shape.moveTo(-width / 2, 0);
  shape.lineTo(width / 2, 0);
  shape.lineTo(width / 2, eaveY);
  shape.lineTo(0, eaveY + ridgeRise);
  shape.lineTo(-width / 2, eaveY);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: length, bevelEnabled: false });
  // Extrude runs along +Z; rotate so the section lies in YZ and the length runs along X.
  geo.rotateY(Math.PI / 2);
  geo.translate(-length / 2, 0, 0);
  const body = new THREE.Mesh(geo, mat);
  body.castShadow = true;
  body.receiveShadow = true;
  g.add(body);

  // Roof slopes slightly overhang the walls.
  const over = 0.35;
  const half = width / 2 + over;
  const slopeLen = Math.hypot(half, ridgeRise);
  const slopeAngle = Math.atan2(ridgeRise, half);
  for (const side of [-1, 1]) {
    const slab = new THREE.Mesh(new THREE.BoxGeometry(length + 2 * over, 0.22, slopeLen + 0.2), roofMat);
    slab.position.set(0, eaveY + ridgeRise / 2 + 0.1, (side * half) / 2);
    slab.rotation.x = side * slopeAngle;
    slab.castShadow = true;
    slab.receiveShadow = true;
    g.add(slab);
  }
  g.position.set(x, 0, z);
  return g;
}

function onionDome(radius: number, height: number, mat: THREE.Material): THREE.Mesh {
  const pts: THREE.Vector2[] = [];
  const steps = 12;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    // Bulbous onion profile: wide low, pinched top.
    const r = radius * Math.sin(Math.PI * Math.pow(t, 0.75)) * (0.55 + 0.45 * (1 - t));
    pts.push(new THREE.Vector2(Math.max(r, 0.001), height * t));
  }
  const geo = new THREE.LatheGeometry(pts, 16);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  return mesh;
}

// Stylised church of St Nicholas: long white nave, bell tower with a tented
// roof at the west end (-X), apse at the east end (+X), golden onion domes.
export function buildChurch(footprint: Point[]): THREE.Group {
  const rect = orientedRect(footprint);
  const walls = material(WALL_COLOR);
  const roof = material(ROOF_COLOR);
  const domes = material(DOME_COLOR);
  const trim = material(TRIM_COLOR);

  const group = new THREE.Group();
  group.name = 'church';
  // Centre on the bounding rectangle, which the model is symmetric about.
  group.position.set(rect.center[0], 0, rect.center[1]);
  // Local +X must point along the long axis (cos angle, sin angle) in XZ.
  // In three.js a rotation.y of -angle maps +X to (cos angle, sin angle) in XZ.
  group.rotation.y = -rect.angle;

  const totalLength = 44;
  const naveWidth = 14.3;
  const xWest = -totalLength / 2;
  const xEast = totalLength / 2;

  // Main nave from the bell tower to the apse.
  const naveLength = 26;
  const naveCenterX = -2;
  group.add(gableBlock(naveLength, naveWidth, 9, 4.2, naveCenterX, 0, walls, roof));

  // Apse at the east end with a lower gable roof aligned along X.
  const apseLength = 7;
  const apseCenterX = naveCenterX + naveLength / 2 + apseLength / 2 - 0.2;
  group.add(gableBlock(apseLength, 9, 7, 3, apseCenterX, 0, walls, roof));

  // Bell tower at the west end: a square shaft, a belfry tier and a tented roof.
  const towerX = xWest + 3.2;
  const towerSize = 6;
  group.add(box(towerSize, 20, towerSize, towerX, 0, 0, walls));
  group.add(box(towerSize + 0.8, 0.5, towerSize + 0.8, towerX, 20, 0, trim));
  group.add(box(towerSize - 1.2, 5, towerSize - 1.2, towerX, 20.5, 0, walls));
  // Belfry openings as dark recesses on four sides.
  const dark = material('#5c625c');
  for (const [dx, dz] of [
    [0, towerSize / 2 - 0.55],
    [0, -(towerSize / 2 - 0.55)],
    [towerSize / 2 - 0.55, 0],
    [-(towerSize / 2 - 0.55), 0],
  ]) {
    const opening = box(dx === 0 ? 1.6 : 0.2, 2.6, dx === 0 ? 0.2 : 1.6, towerX + dx, 21.4, dz, dark);
    group.add(opening);
  }
  // Tented (octagonal) roof reaching the spire.
  const tent = new THREE.Mesh(new THREE.ConeGeometry(4.6, 8.5, 8), roof);
  tent.position.set(towerX, 25.5 + 4.25, 0);
  tent.rotation.y = Math.PI / 8;
  tent.castShadow = true;
  group.add(tent);
  const towerDrum = box(1.5, 1.4, 1.5, towerX, 33.6, 0, trim);
  group.add(towerDrum);
  const towerDome = onionDome(1.5, 3.2, domes);
  towerDome.position.set(towerX, 35, 0);
  group.add(towerDome);
  const crossMat = material(DOME_COLOR);
  const crossV = box(0.18, 2.0, 0.18, towerX, 38.2, 0, crossMat);
  const crossH = box(1.0, 0.18, 0.18, towerX, 39.1, 0, crossMat);
  group.add(crossV, crossH);

  // Central drum and golden onion dome above the nave.
  const domeX = naveCenterX + 1;
  const drum = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 3.6, 5.5, 16), walls);
  drum.position.set(domeX, 13.5 + 2.75, 0);
  drum.castShadow = true;
  group.add(drum);
  const drumBand = new THREE.Mesh(new THREE.CylinderGeometry(3.75, 3.75, 0.4, 16), trim);
  drumBand.position.set(domeX, 13.5 + 5.5, 0);
  group.add(drumBand);
  const mainDome = onionDome(4.1, 6.6, domes);
  mainDome.position.set(domeX, 19.0, 0);
  group.add(mainDome);
  const finial = box(0.18, 2.2, 0.18, domeX, 25.3, 0, crossMat);
  const finialH = box(1.0, 0.18, 0.18, domeX, 26.3, 0, crossMat);
  group.add(finial, finialH);

  // Small golden cupola over the apse.
  const apseDome = onionDome(1.5, 2.6, domes);
  apseDome.position.set(apseCenterX, 10.2, 0);
  group.add(apseDome);
  const apseDrum = new THREE.Mesh(new THREE.CylinderGeometry(1.4, 1.5, 1.6, 12), walls);
  apseDrum.position.set(apseCenterX, 9.4, 0);
  group.add(apseDrum);

  return group;
}
