import { orientedRect } from '../geo/geometry.ts';
import {
  OVERHANG,
  buildHipRoofOnRect,
  buildWallBand,
  pushQuad,
  pushTriangle,
} from './house.ts';
import type { TriangleSoup } from './merge.ts';
import { hexToLinearRgb, type HouseStyle } from './style.ts';
import type { Point } from './types.ts';

// Composite buildings whose footprint and roofs were traced from Google
// satellite imagery in local metres (x east, z south). They are built from
// separate functional parts instead of one bounding rectangle.

// School 397063196: F-shaped two-storey complex. The main teaching block
// carries the only pitched roof; the long wing (gym), the entrance square,
// the low connecting gallery and the roof monitor over the wing are flat.
export const COMPOUND_BUILDING_IDS: ReadonlySet<number> = new Set([397063196]);

// OSM maps the church bell tower as a separate round building inside the
// church footprint (way 397064232). The church model already includes its
// bell tower, so this way must not be rendered as a house on top of it.
export const SKIPPED_BUILDING_IDS: ReadonlySet<number> = new Set([397064232]);

const SCHOOL_ANCHOR: Point = [470.4, 561.7];
const SCHOOL_U: Point = [0.7826, 0.6225]; // along the main block to the south-east
const SCHOOL_V: Point = [-0.6225, 0.7826]; // along the long wing to the south-west

export function schoolPoint(p: number, q: number): Point {
  return [
    SCHOOL_ANCHOR[0] + SCHOOL_U[0] * p + SCHOOL_V[0] * q,
    SCHOOL_ANCHOR[1] + SCHOOL_U[1] * p + SCHOOL_V[1] * q,
  ];
}

function schoolRect(p0: number, p1: number, q0: number, q1: number): Point[] {
  return [schoolPoint(p0, q0), schoolPoint(p1, q0), schoolPoint(p1, q1), schoolPoint(p0, q1)];
}

export const SCHOOL_PARTS = {
  block: { p0: -1.0, p1: 24.4, q0: -13.4, q1: -0.8, wall: 6.4, pitch: 0.42, ridgeInset: 4.4, roofColor: '#99a19e' },
  wing: { p0: 5.6, p1: 16.0, q0: -0.8, q1: 45.5, wall: 5.5, deckColor: '#5f6e7c', trimColor: '#dfe4e6', parapet: 0.32, rim: 0.3 },
  connector: { p0: 1.5, p1: 5.6, q0: 15.3, q1: 23.6, wall: 3.2, deckColor: '#8f9794', trimColor: '#cfd4d1', parapet: 0.25, rim: 0.25 },
  entrance: { p0: -6.0, p1: 1.5, q0: 15.3, q1: 23.6, wall: 5.9, deckColor: '#b3b8b2', trimColor: '#e3e5df', parapet: 0.3, rim: 0.3 },
  monitor: { p0: 6.0, p1: 13.0, q0: 33.5, q1: 37.2, base: 5.5, top: 6.35, wallColor: '#d9ddd8', topColor: '#3b4146' },
} as const;

// Dark roof windows on the north-east slope of the school block (p offsets
// from the block centre, every ~2.5 m as seen on the satellite image).
export const SCHOOL_ROOF_WINDOWS: readonly number[] = [-6.7, -4.1, -1.3, 1.55, 4.9, 8.3];

interface FlatRoofSpec {
  deckColor: string;
  trimColor: string;
  parapet: number;
  rim: number;
}

// Flat roof with a raised parapet rim and a slightly recessed roof deck.
function buildFlatRoof(ring: Point[], topY: number, spec: FlatRoofSpec): TriangleSoup {
  const positions: number[] = [];
  const colors: number[] = [];
  const deckRgb = hexToLinearRgb(spec.deckColor);
  const trimRgb = hexToLinearRgb(spec.trimColor);
  const { center, length, width, angle } = orientedRect(ring);
  const ux = Math.cos(angle);
  const uz = Math.sin(angle);
  const vx = -uz;
  const vz = ux;
  const halfL = length / 2;
  const halfW = width / 2;
  const rim = Math.min(spec.rim, halfL / 2, halfW / 2);
  const parapet = Math.max(0.05, spec.parapet);
  const rimTop = topY + parapet;
  const deckY = topY + Math.min(0.08, parapet * 0.5);
  const at = (a: number, b: number, y: number): [number, number, number] => [
    center[0] + ux * a + vx * b,
    y,
    center[1] + uz * a + vz * b,
  ];
  const outer = [
    [-halfL, -halfW],
    [halfL, -halfW],
    [halfL, halfW],
    [-halfL, halfW],
  ] as const;
  const inner = [
    [-halfL + rim, -halfW + rim],
    [halfL - rim, -halfW + rim],
    [halfL - rim, halfW - rim],
    [-halfL + rim, halfW - rim],
  ] as const;
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    const o0 = outer[i];
    const o1 = outer[j];
    const n0 = inner[i];
    const n1 = inner[j];
    // Outer parapet face over the wall.
    pushQuad(
      positions, colors,
      at(o0[0], o0[1], topY), at(o1[0], o1[1], topY),
      at(o1[0], o1[1], rimTop), at(o0[0], o0[1], rimTop),
      trimRgb,
    );
    // Top of the parapet rim.
    pushQuad(
      positions, colors,
      at(o0[0], o0[1], rimTop), at(o1[0], o1[1], rimTop),
      at(n1[0], n1[1], rimTop), at(n0[0], n0[1], rimTop),
      trimRgb,
    );
    // Inner face of the parapet down to the deck.
    pushQuad(
      positions, colors,
      at(n0[0], n0[1], rimTop), at(n1[0], n1[1], rimTop),
      at(n1[0], n1[1], deckY), at(n0[0], n0[1], deckY),
      trimRgb,
    );
  }
  // Roof deck.
  pushQuad(
    positions, colors,
    at(inner[0][0], inner[0][1], deckY),
    at(inner[1][0], inner[1][1], deckY),
    at(inner[2][0], inner[2][1], deckY),
    at(inner[3][0], inner[3][1], deckY),
    deckRgb,
  );
  return { positions, colors };
}

function addSchoolRoofWindows(roof: TriangleSoup, block: { wall: number; pitch: number; ridgeInset: number }): void {
  const ring = schoolRect(SCHOOL_PARTS.block.p0, SCHOOL_PARTS.block.p1, SCHOOL_PARTS.block.q0, SCHOOL_PARTS.block.q1);
  const rect = orientedRect(ring);
  const ux = Math.cos(rect.angle);
  const uz = Math.sin(rect.angle);
  const vx = -uz;
  const vz = ux;
  const halfW = rect.width / 2 + OVERHANG;
  const ridgeY = block.wall + halfW * block.pitch;
  const dark = hexToLinearRgb('#2b3134');
  // The north-east slope is the -v side of the block.
  const dv0 = -halfW + 1.25;
  const dv1 = -halfW + 2.55;
  const y0 = block.wall + ((ridgeY - block.wall) * (dv0 + halfW)) / halfW + 0.07;
  const y1 = block.wall + ((ridgeY - block.wall) * (dv1 + halfW)) / halfW + 0.07;
  const pt = (uOff: number, vOff: number, y: number): [number, number, number] => [
    rect.center[0] + ux * uOff + vx * vOff,
    y,
    rect.center[1] + uz * uOff + vz * vOff,
  ];
  for (const uOff of SCHOOL_ROOF_WINDOWS) {
    pushQuad(
      roof.positions, roof.colors,
      pt(uOff - 0.55, dv0, y0), pt(uOff + 0.55, dv0, y0),
      pt(uOff + 0.55, dv1, y1), pt(uOff - 0.55, dv1, y1),
      dark,
    );
  }
}

export function isCompoundBuilding(id: number): boolean {
  return COMPOUND_BUILDING_IDS.has(id);
}

// Builds the F-shaped school 397063196 around the terrain-independent floor
// height (y = 0), extending the walls `skirt` metres below the floor.
export function buildSchoolParts(
  style: HouseStyle,
  skirt: number,
): { walls: TriangleSoup; roof: TriangleSoup } {
  const wallRgb = hexToLinearRgb(style.wallColor);
  const walls: TriangleSoup = { positions: [], colors: [] };
  const roof: TriangleSoup = { positions: [], colors: [] };
  const addWalls = (band: TriangleSoup): void => {
    walls.positions.push(...band.positions);
    walls.colors.push(...band.colors);
  };
  const addRoof = (part: TriangleSoup): void => {
    roof.positions.push(...part.positions);
    roof.colors.push(...part.colors);
  };

  const block = SCHOOL_PARTS.block;
  const blockRing = schoolRect(block.p0, block.p1, block.q0, block.q1);
  addWalls(buildWallBand(blockRing, -skirt, block.wall, wallRgb));
  const blockRect = orientedRect(blockRing);
  const blockHalfW = blockRect.width / 2 + OVERHANG;
  const blockRidge = block.wall + blockHalfW * block.pitch;
  const blockRoof = buildHipRoofOnRect(
    blockRect,
    block.wall,
    blockRidge,
    OVERHANG,
    block.ridgeInset,
    hexToLinearRgb(block.roofColor),
  );
  addSchoolRoofWindows(blockRoof, block);
  addRoof(blockRoof);

  for (const part of [SCHOOL_PARTS.wing, SCHOOL_PARTS.connector, SCHOOL_PARTS.entrance]) {
    const ring = schoolRect(part.p0, part.p1, part.q0, part.q1);
    addWalls(buildWallBand(ring, -skirt, part.wall, wallRgb));
    addRoof(buildFlatRoof(ring, part.wall, part));
  }

  // Roof monitor over the gym wing: light frame with a dark flat glazing top.
  const monitor = SCHOOL_PARTS.monitor;
  const monitorRing = schoolRect(monitor.p0, monitor.p1, monitor.q0, monitor.q1);
  addWalls(buildWallBand(monitorRing, monitor.base, monitor.top, hexToLinearRgb(monitor.wallColor)));
  const monitorTop = monitor.top + 0.02;
  const darkTop = hexToLinearRgb(monitor.topColor);
  const top = monitorRing.map(([x, z]) => [x, monitorTop, z] as [number, number, number]);
  pushQuad(roof.positions, roof.colors, top[0], top[1], top[2], top[3], darkTop);

  return { walls, roof };
}
