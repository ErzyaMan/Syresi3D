import * as THREE from 'three';
import type { Terrain } from '../geo/terrain.ts';
import type { Viewer } from '../scene/createScene.ts';

// Work front of the Google-z19 square-by-square retrace: a flag at the start
// corner, an arrow showing the sweep direction, the current square filled and
// outlined, and already processed squares outlined in green.
export interface WorkSquare {
  xmin: number;
  xmax: number;
  zmin: number;
  zmax: number;
}

export interface WorkfrontData {
  source: string;
  extent: WorkSquare;
  step: number;
  start: { x: number; z: number };
  direction: 'east' | 'west' | 'south' | 'north';
  current: WorkSquare;
  // Top-left (NW) corners [xmin, zmin] of finished squares, in sweep order.
  processed: [number, number][];
}

// All squares of the grid in sweep order: rows north to south, each row west to east.
export function gridSquares(data: WorkfrontData): WorkSquare[] {
  const { xmin, xmax, zmin, zmax } = data.extent;
  const step = data.step;
  const squares: WorkSquare[] = [];
  if (!(step > 0)) return squares;
  for (let z = zmin; z + step <= zmax + 1e-6; z += step) {
    for (let x = xmin; x + step <= xmax + 1e-6; x += step) {
      squares.push({ xmin: x, xmax: x + step, zmin: z, zmax: z + step });
    }
  }
  return squares;
}

const ORANGE = '#ff8a00';
const YELLOW = '#ffd21a';
const GREEN = '#3ddc84';

function flatMaterial(color: string, opacity: number): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color,
    transparent: opacity < 1,
    opacity,
    side: THREE.DoubleSide,
    depthWrite: false,
    fog: false,
  });
}

// Adds a flat strip (in XZ) broken into short pieces so it follows the terrain.
function addStrip(
  positions: number[],
  terrain: Terrain,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  width: number,
  lift: number,
): void {
  const dx = x1 - x0;
  const dz = z1 - z0;
  const len = Math.hypot(dx, dz);
  if (len < 1e-6) return;
  const nx = -dz / len;
  const nz = dx / len;
  const half = width / 2;
  const steps = Math.max(1, Math.ceil(len / 6));
  const left: [number, number, number][] = [];
  const right: [number, number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const cx = x0 + dx * t;
    const cz = z0 + dz * t;
    const lx = cx + nx * half;
    const lz = cz + nz * half;
    const rx = cx - nx * half;
    const rz = cz - nz * half;
    left.push([lx, terrain.heightAt(lx, lz) + lift, lz]);
    right.push([rx, terrain.heightAt(rx, rz) + lift, rz]);
  }
  for (let i = 0; i < steps; i++) {
    const a = left[i];
    const b = right[i];
    const c = left[i + 1];
    const d = right[i + 1];
    positions.push(...a, ...b, ...c, ...b, ...d, ...c);
  }
}

// Draped grid over a square (no terrain intersections at ridge lines).
function addDrapedGrid(
  positions: number[],
  terrain: Terrain,
  sq: WorkSquare,
  cells: number,
  lift: number,
): void {
  const nx = Math.max(1, cells);
  const nz = Math.max(1, cells);
  const at = (i: number, j: number): [number, number, number] => {
    const x = sq.xmin + ((sq.xmax - sq.xmin) * i) / nx;
    const z = sq.zmin + ((sq.zmax - sq.zmin) * j) / nz;
    return [x, terrain.heightAt(x, z) + lift, z];
  };
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const a = at(i, j);
      const b = at(i + 1, j);
      const c = at(i, j + 1);
      const d = at(i + 1, j + 1);
      positions.push(...a, ...b, ...c, ...b, ...d, ...c);
    }
  }
}

function meshFromPositions(positions: number[], material: THREE.Material, order: number, name: string): THREE.Mesh {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const mesh = new THREE.Mesh(geo, material);
  mesh.name = name;
  mesh.renderOrder = order;
  mesh.frustumCulled = false;
  return mesh;
}

function squareOutline(positions: number[], terrain: Terrain, sq: WorkSquare, width: number, lift: number): void {
  addStrip(positions, terrain, sq.xmin, sq.zmin, sq.xmax, sq.zmin, width, lift);
  addStrip(positions, terrain, sq.xmax, sq.zmin, sq.xmax, sq.zmax, width, lift);
  addStrip(positions, terrain, sq.xmax, sq.zmax, sq.xmin, sq.zmax, width, lift);
  addStrip(positions, terrain, sq.xmin, sq.zmax, sq.xmin, sq.zmin, width, lift);
}

function makeLabel(text: string, sub: string): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 160;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 76px system-ui, Arial, sans-serif';
    ctx.lineWidth = 14;
    ctx.strokeStyle = 'rgba(15, 25, 35, 0.95)';
    ctx.strokeText(text, 10, 56);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, 10, 56);
    ctx.font = '600 30px system-ui, Arial, sans-serif';
    ctx.lineWidth = 8;
    ctx.strokeStyle = 'rgba(15, 25, 35, 0.95)';
    ctx.strokeText(sub, 12, 120);
    ctx.fillStyle = '#ffe07a';
    ctx.fillText(sub, 12, 120);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    fog: false,
  });
  const sprite = new THREE.Sprite(material);
  sprite.center.set(0, 0.5);
  sprite.scale.set(165, 51.6, 1);
  sprite.renderOrder = 20;
  return sprite;
}

export function buildWorkfrontMarker(data: WorkfrontData, terrain: Terrain): THREE.Group {
  const group = new THREE.Group();
  group.name = 'workfront';

  // Already processed squares: green outline and a faint fill.
  if (data.processed.length > 0) {
    const outline: number[] = [];
    const fill: number[] = [];
    for (const [x, z] of data.processed) {
      const sq = { xmin: x, xmax: x + data.step, zmin: z, zmax: z + data.step };
      squareOutline(outline, terrain, sq, 2.0, 1.4);
      addDrapedGrid(fill, terrain, sq, 8, 1.0);
    }
    group.add(meshFromPositions(outline, flatMaterial(GREEN, 0.85), 4, 'workfront:processed-outline'));
    group.add(meshFromPositions(fill, flatMaterial(GREEN, 0.1), 2, 'workfront:processed-fill'));
  }

  // Current square: orange translucent fill and a thick outline.
  const curFill: number[] = [];
  addDrapedGrid(curFill, terrain, data.current, 10, 1.2);
  group.add(meshFromPositions(curFill, flatMaterial(ORANGE, 0.2), 3, 'workfront:current-fill'));
  const curOutline: number[] = [];
  squareOutline(curOutline, terrain, data.current, 5.0, 1.8);
  group.add(meshFromPositions(curOutline, flatMaterial(ORANGE, 0.95), 5, 'workfront:current-outline'));

  // Arrow pointing east inside the top of the current square.
  const arrow: number[] = [];
  const az = data.current.zmin + 38;
  const ax0 = data.current.xmin + 28;
  const ax1 = data.current.xmax - 58;
  addStrip(arrow, terrain, ax0, az, ax1, az, 9, 1.9);
  const headX = ax1;
  const tipX = ax1 + 30;
  const half = 17;
  const p = (x: number, z: number): [number, number, number] => [x, terrain.heightAt(x, z) + 1.9, z];
  arrow.push(...p(headX, az - half), ...p(headX, az + half), ...p(tipX, az));
  group.add(meshFromPositions(arrow, flatMaterial(YELLOW, 1), 6, 'workfront:arrow'));

  // Flag at the start corner.
  const sx = data.start.x;
  const sz = data.start.z;
  const baseY = terrain.heightAt(sx, sz);
  const poleHeight = 36;
  const pole = new THREE.Mesh(
    new THREE.CylinderGeometry(0.45, 0.6, poleHeight, 8),
    new THREE.MeshBasicMaterial({ color: '#f4f4f4', fog: false }),
  );
  pole.position.set(sx, baseY + poleHeight / 2, sz);
  pole.renderOrder = 10;
  group.add(pole);

  const flagShape = new THREE.Shape();
  flagShape.moveTo(0, 0);
  flagShape.lineTo(19, -6.5);
  flagShape.lineTo(0, -13);
  flagShape.closePath();
  const flag = new THREE.Mesh(
    new THREE.ShapeGeometry(flagShape),
    new THREE.MeshBasicMaterial({ color: '#e63a1f', side: THREE.DoubleSide, fog: false }),
  );
  flag.position.set(sx, baseY + poleHeight, sz + 0.8);
  flag.renderOrder = 11;
  group.add(flag);

  const label = makeLabel('СТАРТ', `x ${sx} · z ${sz}`);
  label.position.set(sx + 8, baseY + poleHeight + 16, sz);
  group.add(label);

  return group;
}

// Moves the camera to the current work square with the flag in view.
export function focusWorkfront(viewer: Viewer, terrain: Terrain, data: WorkfrontData): void {
  const sq = data.current;
  const cx = (sq.xmin + sq.xmax) / 2;
  const cz = (sq.zmin + sq.zmax) / 2;
  const cy = terrain.heightAt(cx, cz);
  const dir = new THREE.Vector3(-0.55, 0.47, 0.68).normalize();
  const dist = 660;
  viewer.camera.position.set(cx + dir.x * dist, cy + dir.y * dist, cz + dir.z * dist);
  viewer.controls.target.set(cx, cy, cz);
  viewer.userMoved = true;
  viewer.controls.update();
}
