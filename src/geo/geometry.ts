import type { Point } from '../model/types.ts';

export interface OrientedRect {
  center: Point;
  length: number;
  width: number;
  angle: number; // radians in (-pi/2, pi/2], direction of the long axis in XZ
}

function signedArea(points: Point[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const [x0, z0] = points[i];
    const [x1, z1] = points[(i + 1) % points.length];
    sum += x0 * z1 - x1 * z0;
  }
  return sum / 2;
}

export function polygonArea(points: Point[]): number {
  return Math.abs(signedArea(points));
}

export function polygonCentroid(points: Point[]): Point {
  let crossSum = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < points.length; i++) {
    const [x0, z0] = points[i];
    const [x1, z1] = points[(i + 1) % points.length];
    const cross = x0 * z1 - x1 * z0;
    crossSum += cross;
    cx += (x0 + x1) * cross;
    cz += (z0 + z1) * cross;
  }
  if (Math.abs(crossSum) < 1e-12) {
    const n = Math.max(points.length, 1);
    const sx = points.reduce((acc, p) => acc + p[0], 0);
    const sz = points.reduce((acc, p) => acc + p[1], 0);
    return [sx / n, sz / n];
  }
  return [cx / (3 * crossSum), cz / (3 * crossSum)];
}

function normalizeAngle(angle: number): number {
  let r = angle % Math.PI;
  if (r <= -Math.PI / 2) r += Math.PI;
  else if (r > Math.PI / 2) r -= Math.PI;
  return r;
}

// Minimum-area oriented bounding rectangle via rotating calipers over edge directions.
export function orientedRect(points: Point[]): OrientedRect {
  let best: { area: number; rect: OrientedRect } | null = null;
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const [x0, z0] = points[i];
    const [x1, z1] = points[(i + 1) % n];
    const dx = x1 - x0;
    const dz = z1 - z0;
    const edgeLen = Math.hypot(dx, dz);
    if (edgeLen < 1e-9) continue;
    const ux = dx / edgeLen;
    const uz = dz / edgeLen;
    const vx = -uz;
    const vz = ux;
    let uMin = Infinity;
    let uMax = -Infinity;
    let vMin = Infinity;
    let vMax = -Infinity;
    for (const [px, pz] of points) {
      const pu = px * ux + pz * uz;
      const pv = px * vx + pz * vz;
      if (pu < uMin) uMin = pu;
      if (pu > uMax) uMax = pu;
      if (pv < vMin) vMin = pv;
      if (pv > vMax) vMax = pv;
    }
    const du = uMax - uMin;
    const dv = vMax - vMin;
    const area = du * dv;
    if (!best || area < best.area - 1e-9) {
      const uc = (uMin + uMax) / 2;
      const vc = (vMin + vMax) / 2;
      const center: Point = [uc * ux + vc * vx, uc * uz + vc * vz];
      let length: number;
      let width: number;
      let angle: number;
      if (du >= dv) {
        length = du;
        width = dv;
        angle = normalizeAngle(Math.atan2(uz, ux));
      } else {
        length = dv;
        width = du;
        angle = normalizeAngle(Math.atan2(vz, vx));
      }
      best = { area, rect: { center, length, width, angle } };
    }
  }
  if (!best) {
    return { center: points[0] ? [points[0][0], points[0][1]] : [0, 0], length: 0, width: 0, angle: 0 };
  }
  return best.rect;
}
