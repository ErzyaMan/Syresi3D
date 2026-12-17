import * as THREE from 'three';
import { orientedRect } from '../geo/geometry.ts';
import type { Point } from './types.ts';

// Colours follow the real St Nicholas church in Syresi: white siding, bright
// blue trim and onion domes, grey-blue metal roofs, gilded crosses.
const WALL_COLOR = '#f1f2ee';
const TRIM_COLOR = '#2f58b8';
const ROOF_COLOR = '#7b8796';
const DOME_COLOR = '#3d5f9e';
const GOLD_COLOR = '#d9b44a';
const GLASS_COLOR = '#3b4c60';
const OPENING_COLOR = '#2c3643';
const DOOR_COLOR = '#7a5a3a';
const PLINTH_COLOR = '#c9ccd2';

function material(color: string, side: THREE.Side = THREE.FrontSide): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ color, side });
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

function archShape(width: number, height: number): THREE.Shape {
  const r = width / 2;
  const shape = new THREE.Shape();
  shape.moveTo(-r, 0);
  shape.lineTo(r, 0);
  shape.lineTo(r, Math.max(height - r, 0));
  shape.absarc(0, Math.max(height - r, 0), r, 0, Math.PI, false);
  shape.lineTo(-r, 0);
  return shape;
}

// Flat arched window: blue frame, dark glass and a small sill, facing local +Z.
function archWindow(
  width: number,
  height: number,
  frameMat: THREE.Material,
  glassMat: THREE.Material,
): THREE.Group {
  const g = new THREE.Group();
  const border = 0.18;
  const frame = new THREE.Mesh(new THREE.ShapeGeometry(archShape(width + 2 * border, height + border)), frameMat);
  const glass = new THREE.Mesh(new THREE.ShapeGeometry(archShape(width, height)), glassMat);
  glass.position.z = 0.03;
  g.add(frame, glass);
  const sill = box(width + 2 * border + 0.16, 0.14, 0.16, 0, -0.2, 0.02, frameMat);
  g.add(sill);
  return g;
}

function roundWindow(radius: number, frameMat: THREE.Material, glassMat: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  const frame = new THREE.Mesh(new THREE.CircleGeometry(radius + 0.18, 24), frameMat);
  const glass = new THREE.Mesh(new THREE.CircleGeometry(radius, 24), glassMat);
  glass.position.z = 0.03;
  g.add(frame, glass);
  return g;
}

function placeOnWall(
  parent: THREE.Group,
  mesh: THREE.Object3D,
  x: number,
  y: number,
  z: number,
  rotY: number,
): void {
  mesh.position.set(x, y, z);
  mesh.rotation.y = rotY;
  parent.add(mesh);
}

function onionDome(radius: number, height: number, mat: THREE.Material): THREE.Mesh {
  const pts: THREE.Vector2[] = [];
  const steps = 14;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    // Bulbous onion profile: narrow base, widest third, pinched top.
    const bulge = Math.sin(Math.PI * Math.pow(t, 0.82));
    const r = radius * bulge * (0.62 + 0.38 * (1 - t));
    pts.push(new THREE.Vector2(Math.max(r, 0.001), height * t));
  }
  const geo = new THREE.LatheGeometry(pts, 18);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  return mesh;
}

function cross(parent: THREE.Group, x: number, baseY: number, height: number, mat: THREE.Material): void {
  const post = box(0.1, height, 0.1, x, baseY, 0, mat);
  const upper = baseY + height * 0.72;
  const bar = box(height * 0.42, 0.1, 0.1, x, upper, 0, mat);
  const small = box(0.09, height * 0.3, 0.09, x, upper + 0.09, 0, mat);
  const tilt = box(height * 0.22, 0.08, 0.08, x, upper - 0.1, 0, mat);
  tilt.rotation.z = Math.PI / 7;
  parent.add(post, bar, small, tilt);
}

// St Nicholas church: long white refectory, west bell tower with an onion
// dome, tall domed temple with a south pediment, lower apse at the east end.
export function buildChurch(footprint: Point[], plinthDepth = 1.2): THREE.Group {
  const rect = orientedRect(footprint);
  const walls = material(WALL_COLOR);
  const roof = material(ROOF_COLOR);
  const domes = material(DOME_COLOR);
  const trim = material(TRIM_COLOR, THREE.DoubleSide);
  const gold = material(GOLD_COLOR);
  const glass = material(GLASS_COLOR, THREE.DoubleSide);
  const opening = material(OPENING_COLOR, THREE.DoubleSide);
  const door = material(DOOR_COLOR, THREE.DoubleSide);

  const group = new THREE.Group();
  group.name = 'church';
  group.position.set(rect.center[0], 0, rect.center[1]);
  group.rotation.y = -rect.angle;

  // Stone plinth reaches below the local floor so the church can stand on the
  // highest ground of its footprint without a gap on the downhill side.
  const plinth = box(rect.length + 0.3, plinthDepth, rect.width + 0.3, 0, -plinthDepth, 0, material(PLINTH_COLOR));
  plinth.name = 'church-plinth';
  group.add(plinth);

  // Main volumes along local +X (east). The footprint is about 37 m x 14 m.
  const towerX = -15.4;
  const nave = { x0: -12.5, x1: 5.0, width: 11.0, eave: 6.4, rise: 2.8 };
  const temple = { x0: 5.0, x1: 14.0, width: 14.0, eave: 9.0, rise: 3.0 };
  const apse = { x0: 14.0, x1: 18.2, width: 9.0, eave: 6.0, rise: 2.2 };
  const naveX = (nave.x0 + nave.x1) / 2;
  const templeX = (temple.x0 + temple.x1) / 2;
  const apseX = (apse.x0 + apse.x1) / 2;

  group.add(gableBlock(nave.x1 - nave.x0, nave.width, nave.eave, nave.rise, naveX, 0, walls, roof));
  group.add(gableBlock(temple.x1 - temple.x0, temple.width, temple.eave, temple.rise, templeX, 0, walls, roof));
  group.add(gableBlock(apse.x1 - apse.x0, apse.width, apse.eave, apse.rise, apseX, 0, walls, roof));

  // Blue plinths and eave friezes make the white walls read as white-and-blue.
  for (const block of [nave, temple, apse]) {
    const len = block.x1 - block.x0;
    const half = block.width / 2;
    for (const side of [-1, 1]) {
      group.add(box(len + 0.08, 0.5, 0.12, (block.x0 + block.x1) / 2, 0.12, side * (half + 0.04), trim));
      group.add(box(len + 0.08, 0.24, 0.12, (block.x0 + block.x1) / 2, block.eave - 0.3, side * (half + 0.04), trim));
      for (const ex of [block.x0 + 0.18, block.x1 - 0.18]) {
        group.add(box(0.32, block.eave - 0.4, 0.16, ex, 0.5, side * (half + 0.04), trim));
      }
    }
  }

  // Refectory windows: six tall arched windows per side.
  const naveHalf = nave.width / 2;
  for (const wx of [-10.6, -7.8, -5.0, -2.2, 0.6, 3.4]) {
    placeOnWall(group, archWindow(1.15, 2.7, trim, glass), wx, 2.4, naveHalf + 0.06, 0);
    placeOnWall(group, archWindow(1.15, 2.7, trim, glass), wx, 2.4, -(naveHalf + 0.06), Math.PI);
  }

  // Temple: south entrance with a pediment, flanking windows and oculi.
  const templeHalf = temple.width / 2;
  placeOnWall(group, archWindow(1.8, 3.9, trim, door), templeX, 0.45, templeHalf + 0.06, 0);
  for (const wx of [6.35, 12.65]) {
    placeOnWall(group, archWindow(1.25, 3.0, trim, glass), wx, 2.9, templeHalf + 0.06, 0);
    placeOnWall(group, roundWindow(0.62, trim, glass), wx, 7.25, templeHalf + 0.06, 0);
  }
  for (const wx of [6.6, 9.5, 12.4]) {
    placeOnWall(group, archWindow(1.25, 3.0, trim, glass), wx, 2.9, -(templeHalf + 0.06), Math.PI);
  }

  // South pediment (gablet) with blue edging and a round gable window.
  const pediment = new THREE.Shape();
  const pedHalf = (temple.x1 - temple.x0) / 2;
  pediment.moveTo(-pedHalf, 0);
  pediment.lineTo(pedHalf, 0);
  pediment.lineTo(0, 3.3);
  pediment.closePath();
  const pedMesh = new THREE.Mesh(new THREE.ShapeGeometry(pediment), material(WALL_COLOR, THREE.DoubleSide));
  pedMesh.position.set(templeX, temple.eave, templeHalf + 0.08);
  group.add(pedMesh);
  const pedEdge = 0.24;
  for (const side of [-1, 1]) {
    const slope = Math.hypot(pedHalf, 3.3);
    const angle = Math.atan2(3.3, pedHalf);
    const edge = box(slope, pedEdge, 0.16, 0, 0, 0, trim);
    edge.position.set(templeX + (side * pedHalf) / 2, temple.eave + 1.65 + 0.08, templeHalf + 0.12);
    edge.rotation.z = -side * angle;
    group.add(edge);
  }
  group.add(box(2 * pedHalf, pedEdge, 0.16, templeX, temple.eave - 0.12, templeHalf + 0.12, trim));
  placeOnWall(group, roundWindow(0.42, trim, glass), templeX, temple.eave + 1.25, templeHalf + 0.14, 0);

  // Apse windows.
  const apseHalf = apse.width / 2;
  for (const wx of [15.3, 17.0]) {
    placeOnWall(group, archWindow(1.05, 2.5, trim, glass), wx, 2.6, apseHalf + 0.06, 0);
    placeOnWall(group, archWindow(1.05, 2.5, trim, glass), wx, 2.6, -(apseHalf + 0.06), Math.PI);
  }

  // Bell tower: three white tiers with blue corner strips and arched openings.
  const s1 = 5.8;
  const h1 = 7.4;
  group.add(box(s1, h1, s1, towerX, 0, 0, walls));
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      group.add(box(0.4, h1, 0.4, towerX + sx * (s1 / 2 - 0.2), 0, sz * (s1 / 2 - 0.2), trim));
    }
  }
  group.add(box(s1 + 0.5, 0.34, s1 + 0.5, towerX, h1 - 0.17, 0, trim));
  const h1Off = s1 / 2 + 0.04;
  placeOnWall(group, archWindow(1.7, 3.3, trim, door), towerX, 0.45, h1Off, 0);
  for (const [dx, dz, rot] of [
    [0, -h1Off, Math.PI],
    [h1Off, 0, Math.PI / 2],
    [-h1Off, 0, -Math.PI / 2],
  ] as const) {
    placeOnWall(group, archWindow(1.1, 2.7, trim, glass), towerX + dx, 2.3, dz, rot);
  }
  placeOnWall(group, archWindow(1.1, 2.7, trim, glass), towerX, 4.2, h1Off, 0);

  const s2 = 5.0;
  const y2 = 7.55;
  const h2 = 7.3;
  group.add(box(s2, h2, s2, towerX, y2, 0, walls));
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      group.add(box(0.34, h2, 0.34, towerX + sx * (s2 / 2 - 0.17), y2, sz * (s2 / 2 - 0.17), trim));
    }
  }
  group.add(box(s2 + 0.5, 0.32, s2 + 0.5, towerX, y2 + h2 - 0.16, 0, trim));
  const belfryOff = s2 / 2 + 0.05;
  for (const [dx, dz, rot] of [
    [0, belfryOff, 0],
    [0, -belfryOff, Math.PI],
    [belfryOff, 0, Math.PI / 2],
    [-belfryOff, 0, -Math.PI / 2],
  ] as const) {
    placeOnWall(group, archWindow(1.9, 3.7, trim, opening), towerX + dx, y2 + 1.7, dz, rot);
  }

  const s3 = 4.0;
  const y3 = y2 + h2 + 0.15;
  const h3 = 4.3;
  group.add(box(s3, h3, s3, towerX, y3, 0, walls));
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      group.add(box(0.28, h3, 0.28, towerX + sx * (s3 / 2 - 0.14), y3, sz * (s3 / 2 - 0.14), trim));
    }
  }
  group.add(box(s3 + 0.45, 0.3, s3 + 0.45, towerX, y3 + h3 - 0.15, 0, trim));
  const topOff = s3 / 2 + 0.05;
  for (const [dx, dz, rot] of [
    [0, topOff, 0],
    [0, -topOff, Math.PI],
    [topOff, 0, Math.PI / 2],
    [-topOff, 0, -Math.PI / 2],
  ] as const) {
    placeOnWall(group, archWindow(1.2, 2.5, trim, opening), towerX + dx, y3 + 1.0, dz, rot);
  }

  // Tower octagonal drum, blue onion dome, golden spire and cross.
  const towerDrumY = y3 + h3 + 0.1;
  const towerDrum = new THREE.Mesh(new THREE.CylinderGeometry(1.75, 1.85, 1.15, 8), walls);
  towerDrum.rotation.y = Math.PI / 8;
  towerDrum.position.set(towerX, towerDrumY + 0.575, 0);
  towerDrum.castShadow = true;
  group.add(towerDrum);
  const towerDrumBand = new THREE.Mesh(new THREE.CylinderGeometry(1.95, 1.95, 0.22, 8), trim);
  towerDrumBand.rotation.y = Math.PI / 8;
  towerDrumBand.position.set(towerX, towerDrumY + 1.15, 0);
  group.add(towerDrumBand);
  const towerDome = onionDome(2.35, 3.9, domes);
  towerDome.position.set(towerX, towerDrumY + 1.2, 0);
  group.add(towerDome);
  const towerTop = towerDrumY + 1.2 + 3.9;
  const towerSpire = new THREE.Mesh(new THREE.ConeGeometry(0.13, 1.8, 8), gold);
  towerSpire.position.set(towerX, towerTop + 0.9, 0);
  towerSpire.castShadow = true;
  group.add(towerSpire);
  cross(group, towerX, towerTop + 1.7, 1.4, gold);

  // Main octagonal drum with tall arched windows, blue onion dome and cross.
  const domeX = templeX;
  const drumR = 3.35;
  const drumH = 5.4;
  const drumBase = temple.eave + temple.rise - 0.3;
  const drum = new THREE.Mesh(new THREE.CylinderGeometry(drumR, drumR + 0.15, drumH, 8), walls);
  drum.rotation.y = Math.PI / 8;
  drum.position.set(domeX, drumBase + drumH / 2, 0);
  drum.castShadow = true;
  group.add(drum);
  const drumBaseBand = new THREE.Mesh(new THREE.CylinderGeometry(drumR + 0.2, drumR + 0.2, 0.34, 8), trim);
  drumBaseBand.rotation.y = Math.PI / 8;
  drumBaseBand.position.set(domeX, drumBase + 0.17, 0);
  group.add(drumBaseBand);
  const drumTopBand = new THREE.Mesh(new THREE.CylinderGeometry(drumR + 0.32, drumR + 0.32, 0.32, 8), trim);
  drumTopBand.rotation.y = Math.PI / 8;
  drumTopBand.position.set(domeX, drumBase + drumH - 0.05, 0);
  group.add(drumTopBand);
  const face = (drumR + 0.15) * Math.cos(Math.PI / 8);
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4;
    const win = archWindow(0.82, 2.6, trim, glass);
    win.position.set(domeX + Math.sin(a) * (face + 0.06), drumBase + 1.25, Math.cos(a) * (face + 0.06));
    win.rotation.y = a;
    group.add(win);
  }
  const mainDome = onionDome(3.85, 5.8, domes);
  mainDome.position.set(domeX, drumBase + drumH + 0.1, 0);
  group.add(mainDome);
  const mainTop = drumBase + drumH + 0.1 + 5.8;
  const mainSpire = new THREE.Mesh(new THREE.ConeGeometry(0.15, 2.2, 8), gold);
  mainSpire.position.set(domeX, mainTop + 1.1, 0);
  mainSpire.castShadow = true;
  group.add(mainSpire);
  cross(group, domeX, mainTop + 2.1, 1.5, gold);

  return group;
}
