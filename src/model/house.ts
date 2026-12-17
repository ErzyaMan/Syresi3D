import { orientedRect, type OrientedRect } from '../geo/geometry.ts';
import type { Point } from './types.ts';
import { hexToLinearRgb, type HouseStyle } from './style.ts';
import type { TriangleSoup } from './merge.ts';

export const OVERHANG = 0.4;

export interface HousePlan {
  rect: OrientedRect;
  eaveHeight: number;
  ridgeHeight: number;
  overhang: number;
  roofPitch: number;
}

export function planHouse(footprint: Point[], style: HouseStyle): HousePlan {
  const rect = orientedRect(footprint);
  const ridgeHeight = style.eaveHeight + (rect.width / 2 + OVERHANG) * style.roofPitch;
  return {
    rect,
    eaveHeight: style.eaveHeight,
    ridgeHeight,
    overhang: OVERHANG,
    roofPitch: style.roofPitch,
  };
}

export function pushTriangle(
  positions: number[],
  colors: number[],
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
  rgb: [number, number, number],
): void {
  positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  for (let i = 0; i < 3; i++) colors.push(rgb[0], rgb[1], rgb[2]);
}

// Vertical band of quads between two heights along a ring; open outline in
// any winding (walls are drawn double-sided together with the roofs).
export function buildWallBand(
  footprint: Point[],
  bottom: number,
  top: number,
  rgb: [number, number, number],
): TriangleSoup {
  const positions: number[] = [];
  const colors: number[] = [];
  const n = footprint.length;
  for (let i = 0; i < n; i++) {
    const [x0, z0] = footprint[i];
    const [x1, z1] = footprint[(i + 1) % n];
    if (x0 === x1 && z0 === z1) continue;
    const a: [number, number, number] = [x0, bottom, z0];
    const b: [number, number, number] = [x1, bottom, z1];
    const c: [number, number, number] = [x1, top, z1];
    const d: [number, number, number] = [x0, top, z0];
    pushTriangle(positions, colors, a, b, c, rgb);
    pushTriangle(positions, colors, a, c, d, rgb);
  }
  return { positions, colors };
}

// Walks the footprint edges and raises one vertical quad per edge, even
// for concave or L-shaped outlines. Walls start `skirt` metres below the
// floor so the house can sit on the highest ground of its footprint while
// its foundation still reaches into the slope on the downhill side.
export function buildWalls(
  footprint: Point[],
  eaveHeight: number,
  rgb: [number, number, number],
  skirt = 0,
): TriangleSoup {
  return buildWallBand(footprint, -skirt, eaveHeight, rgb);
}

export function pushQuad(
  positions: number[],
  colors: number[],
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
  d: [number, number, number],
  rgb: [number, number, number],
): void {
  pushTriangle(positions, colors, a, b, c, rgb);
  pushTriangle(positions, colors, a, c, d, rgb);
}

// Hipped roof over an oriented rectangle: two long slopes plus two triangular
// hip ends, with the ridge shortened by `ridgeInset` on each side.
export function buildHipRoofOnRect(
  rect: OrientedRect,
  eaveHeight: number,
  ridgeHeight: number,
  overhang: number,
  ridgeInset: number,
  rgb: [number, number, number],
): TriangleSoup {
  const positions: number[] = [];
  const colors: number[] = [];
  const { center, length, width, angle } = rect;
  const [cx, cz] = center;
  const ux = Math.cos(angle);
  const uz = Math.sin(angle);
  const vx = -uz;
  const vz = ux;
  const halfL = length / 2 + overhang;
  const halfW = width / 2 + overhang;
  const inset = Math.min(Math.max(0, ridgeInset), halfL);
  const ridgeHalf = Math.max(0, halfL - inset);
  const at = (su: number, sv: number, y: number): [number, number, number] => [
    cx + ux * su + vx * sv,
    y,
    cz + uz * su + vz * sv,
  ];

  const ridgeA = at(-ridgeHalf, 0, ridgeHeight);
  const ridgeB = at(ridgeHalf, 0, ridgeHeight);
  const eaveA0 = at(-halfL, -halfW, eaveHeight);
  const eaveA1 = at(-halfL, halfW, eaveHeight);
  const eaveB0 = at(halfL, -halfW, eaveHeight);
  const eaveB1 = at(halfL, halfW, eaveHeight);

  // Long slope facing -v.
  pushTriangle(positions, colors, eaveA0, eaveB0, ridgeB, rgb);
  pushTriangle(positions, colors, eaveA0, ridgeB, ridgeA, rgb);
  // Long slope facing +v.
  pushTriangle(positions, colors, eaveA1, ridgeA, ridgeB, rgb);
  pushTriangle(positions, colors, eaveA1, ridgeB, eaveB1, rgb);
  // Triangular hip ends.
  pushTriangle(positions, colors, eaveA0, ridgeA, eaveA1, rgb);
  pushTriangle(positions, colors, eaveB0, eaveB1, ridgeB, rgb);

  return { positions, colors };
}

// Gable roof over the house's oriented bounding rectangle: two rectangular
// slopes plus two triangular gable ends, all overhanging the walls.
function buildRoof(plan: HousePlan, rgb: [number, number, number]): TriangleSoup {
  const positions: number[] = [];
  const colors: number[] = [];
  const { center, length, width, angle } = plan.rect;
  const [cx, cz] = center;
  const ux = Math.cos(angle);
  const uz = Math.sin(angle);
  const vx = -uz;
  const vz = ux;
  const halfL = length / 2 + plan.overhang;
  const halfW = width / 2 + plan.overhang;
  const eaveY = plan.eaveHeight;
  const ridgeY = plan.ridgeHeight;

  const at = (su: number, sv: number, y: number): [number, number, number] => [
    cx + ux * halfL * su + vx * halfW * sv,
    y,
    cz + uz * halfL * su + vz * halfW * sv,
  ];

  const ridgeA = at(-1, 0, ridgeY);
  const ridgeB = at(1, 0, ridgeY);
  const eaveA0 = at(-1, -1, eaveY);
  const eaveA1 = at(-1, 1, eaveY);
  const eaveB0 = at(1, -1, eaveY);
  const eaveB1 = at(1, 1, eaveY);

  // Slope facing -v.
  pushTriangle(positions, colors, eaveA0, eaveB0, ridgeB, rgb);
  pushTriangle(positions, colors, eaveA0, ridgeB, ridgeA, rgb);
  // Slope facing +v.
  pushTriangle(positions, colors, eaveA1, ridgeB, eaveB1, rgb);
  pushTriangle(positions, colors, eaveA1, ridgeA, ridgeB, rgb);
  // Gable ends.
  pushTriangle(positions, colors, eaveA0, ridgeA, eaveA1, rgb);
  pushTriangle(positions, colors, eaveB0, eaveB1, ridgeB, rgb);

  return { positions, colors };
}

export function buildHouseParts(
  footprint: Point[],
  style: HouseStyle,
  skirt = 0,
): { plan: HousePlan; walls: TriangleSoup; roof: TriangleSoup } {
  const plan = planHouse(footprint, style);
  const wallRgb = hexToLinearRgb(style.wallColor);
  const roofRgb = hexToLinearRgb(style.roofColor);
  const halfW = plan.rect.width / 2 + plan.overhang;
  const roof =
    style.roofShape === 'hip'
      ? buildHipRoofOnRect(plan.rect, plan.eaveHeight, plan.ridgeHeight, plan.overhang, halfW, roofRgb)
      : buildRoof(plan, roofRgb);
  return {
    plan,
    walls: buildWalls(footprint, plan.eaveHeight, wallRgb, Math.max(0, skirt)),
    roof,
  };
}
