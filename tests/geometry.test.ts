import { describe, expect, it } from 'vitest';
import { orientedRect, polygonArea, polygonCentroid } from '../src/geo/geometry.ts';
import type { Point } from '../src/model/types.ts';

const rect: Point[] = [
  [0, 0],
  [10, 0],
  [10, 6],
  [0, 6],
];

function rotate(points: Point[], rad: number): Point[] {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return points.map(([x, z]) => [x * c - z * s, x * s + z * c]);
}

describe('polygonArea', () => {
  it('computes the area of an open 10x6 ring', () => {
    expect(polygonArea(rect)).toBeCloseTo(60, 9);
  });

  it('computes the area of a closed ring the same way', () => {
    expect(polygonArea([...rect, rect[0]])).toBeCloseTo(60, 9);
  });
});

describe('polygonCentroid', () => {
  it('returns the centre of a rectangle', () => {
    const [cx, cz] = polygonCentroid(rect);
    expect(cx).toBeCloseTo(5, 9);
    expect(cz).toBeCloseTo(3, 9);
  });
});

describe('orientedRect', () => {
  it('fits an axis-aligned 10x6 rectangle', () => {
    const r = orientedRect(rect);
    expect(r.length).toBeCloseTo(10, 6);
    expect(r.width).toBeCloseTo(6, 6);
    expect(r.angle).toBeCloseTo(0, 6);
    expect(r.center[0]).toBeCloseTo(5, 6);
    expect(r.center[1]).toBeCloseTo(3, 6);
  });

  it('fits a rectangle rotated by 30 degrees', () => {
    const r = orientedRect(rotate(rect, Math.PI / 6));
    expect(r.length).toBeCloseTo(10, 5);
    expect(r.width).toBeCloseTo(6, 5);
    expect(r.angle).toBeCloseTo(Math.PI / 6, 5);
  });

  it('fits an L-shaped footprint with the minimal rectangle', () => {
    const l: Point[] = [
      [0, 0],
      [8, 0],
      [8, 3],
      [4, 3],
      [4, 6],
      [0, 6],
    ];
    const r = orientedRect(l);
    expect(r.length).toBeCloseTo(8, 5);
    expect(r.width).toBeCloseTo(6, 5);
    expect(r.length * r.width).toBeCloseTo(48, 5);
  });

  it('handles collinear points without NaN', () => {
    const r = orientedRect([
      [0, 0],
      [5, 0],
      [10, 0],
    ]);
    expect(Number.isFinite(r.length)).toBe(true);
    expect(Number.isFinite(r.width)).toBe(true);
    expect(Number.isFinite(r.angle)).toBe(true);
    expect(Number.isFinite(r.center[0])).toBe(true);
    expect(Number.isFinite(r.center[1])).toBe(true);
    expect(r.length).toBeCloseTo(10, 5);
    expect(r.width).toBeGreaterThanOrEqual(0);
  });
});
