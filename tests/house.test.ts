import { describe, expect, it } from 'vitest';
import { OVERHANG, buildHouseParts, planHouse } from '../src/model/house.ts';
import { SCHOOL_PARTS, SKIPPED_BUILDING_IDS, buildSchoolParts } from '../src/model/compound.ts';
import { houseStyle } from '../src/model/style.ts';
import { polygonArea } from '../src/geo/geometry.ts';
import { projectRing } from '../src/geo/project.ts';
import type { Point, VillageData } from '../src/model/types.ts';
import village from '../src/data/village.json';

const rect: Point[] = [
  [0, 0],
  [10, 0],
  [10, 6],
  [0, 6],
];
const style = houseStyle(1, 60);

function rotate(points: Point[], rad: number): Point[] {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return points.map(([x, z]) => [x * c - z * s, x * s + z * c]);
}

function bounds(soups: { positions: number[] }[]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const soup of soups) {
    for (let i = 0; i < soup.positions.length; i += 3) {
      const x = soup.positions[i];
      const y = soup.positions[i + 1];
      const z = soup.positions[i + 2];
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
  }
  return { minX, maxX, minY, maxY, minZ, maxZ };
}

describe('planHouse', () => {
  it('fits a rectangle and computes the ridge height', () => {
    const plan = planHouse(rect, style);
    expect(plan.rect.length).toBeCloseTo(10, 5);
    expect(plan.rect.width).toBeCloseTo(6, 5);
    expect(Math.abs(plan.rect.angle)).toBeCloseTo(0, 5);
    expect(plan.eaveHeight).toBe(style.eaveHeight);
    expect(plan.roofPitch).toBe(style.roofPitch);
    expect(plan.overhang).toBe(OVERHANG);
    expect(plan.overhang).toBe(0.4);
    expect(plan.ridgeHeight).toBeCloseTo(style.eaveHeight + (3 + OVERHANG) * style.roofPitch, 6);
  });

  it('fits a rectangle rotated by 30 degrees', () => {
    const plan = planHouse(rotate(rect, Math.PI / 6), style);
    expect(plan.rect.length).toBeCloseTo(10, 5);
    expect(plan.rect.width).toBeCloseTo(6, 5);
    expect(plan.rect.angle).toBeCloseTo(Math.PI / 6, 5);
  });
});

describe('buildHouseParts', () => {
  it('builds 8 wall triangles and 6 roof triangles for a rectangle', () => {
    const { walls, roof } = buildHouseParts(rect, style);
    expect(walls.positions.length / 9).toBe(8);
    expect(walls.colors.length).toBe(walls.positions.length);
    expect(roof.positions.length / 9).toBe(6);
    expect(roof.colors.length).toBe(roof.positions.length);
  });

  it('spans from the ground to the ridge and overhangs horizontally', () => {
    const { plan, walls, roof } = buildHouseParts(rect, style);
    const b = bounds([walls, roof]);
    expect(b.minY).toBeCloseTo(0, 6);
    expect(b.maxY).toBeCloseTo(plan.ridgeHeight, 6);
    expect(b.minX).toBeCloseTo(-OVERHANG, 6);
    expect(b.maxX).toBeCloseTo(10 + OVERHANG, 6);
    expect(b.minZ).toBeCloseTo(-OVERHANG, 6);
    expect(b.maxZ).toBeCloseTo(6 + OVERHANG, 6);
  });

  it('keeps the ridge height for a rotated rectangle', () => {
    const rotated = rotate(rect, Math.PI / 6);
    const { plan, walls, roof } = buildHouseParts(rotated, style);
    const b = bounds([walls, roof]);
    expect(b.maxY).toBeCloseTo(plan.ridgeHeight, 6);
    expect(b.minY).toBeCloseTo(0, 6);
  });

  it('handles an L-shaped footprint with a finite 6-triangle roof', () => {
    const l: Point[] = [
      [0, 0],
      [8, 0],
      [8, 3],
      [4, 3],
      [4, 6],
      [0, 6],
    ];
    const { walls, roof } = buildHouseParts(l, style);
    expect(roof.positions.length).toBe(54);
    expect(walls.positions.length / 9).toBe(12);
    for (const v of [...walls.positions, ...roof.positions, ...walls.colors, ...roof.colors]) {
      expect(Number.isFinite(v)).toBe(true);
    }
  });

  it('produces finite geometry for every real house footprint', () => {
    const houses = (village as unknown as VillageData).buildings.filter(
      (b) => b.kind !== 'church' && !SKIPPED_BUILDING_IDS.has(b.id) && b.id !== 397063196,
    );
    expect(houses.length).toBeGreaterThan(250);
    for (const h of houses) {
      const open = projectRing(h.ring).slice(0, -1);
      const st = houseStyle(h.id, polygonArea(open));
      const { plan, walls, roof } = buildHouseParts(open, st);
      expect(plan.ridgeHeight).toBeGreaterThan(plan.eaveHeight);
      expect(roof.positions.length).toBe(54);
      expect(walls.positions.length).toBe(2 * open.length * 9);
      expect(walls.colors.length).toBe(walls.positions.length);
      expect(roof.colors.length).toBe(roof.positions.length);
      for (const v of [...walls.positions, ...roof.positions, ...walls.colors, ...roof.colors]) {
        expect(Number.isFinite(v)).toBe(true);
      }
    }
  });
});

describe('buildSchoolParts', () => {
  it('builds the F-shaped school: one pitched block, flat wing, entrance, gallery and monitor', () => {
    const st = houseStyle(397063196, 900);
    const { walls, roof } = buildSchoolParts(st, 4);
    expect(walls.colors.length).toBe(walls.positions.length);
    expect(roof.colors.length).toBe(roof.positions.length);
    // 5 wall prisms (4 edges each) = 40 triangles; hip block 6, 6 roof
    // windows x2, 3 flat roofs x26 and the monitor top x2 = 98 triangles.
    expect(walls.positions.length / 9).toBe(40);
    expect(roof.positions.length / 9).toBe(98);
    const b = bounds([walls, roof]);
    const halfW = (SCHOOL_PARTS.block.q1 - SCHOOL_PARTS.block.q0) / 2 + OVERHANG;
    const ridge = SCHOOL_PARTS.block.wall + halfW * SCHOOL_PARTS.block.pitch;
    expect(b.minY).toBeCloseTo(-4, 6);
    expect(b.maxY).toBeCloseTo(ridge, 3);
    for (const v of [...walls.positions, ...roof.positions, ...walls.colors, ...roof.colors]) {
      expect(Number.isFinite(v)).toBe(true);
    }
  });
});
