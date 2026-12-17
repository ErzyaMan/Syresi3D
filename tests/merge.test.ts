import { describe, expect, it } from 'vitest';
import { findBuildingIndex, mergeTriangles } from '../src/model/merge.ts';

const tri = (x = 0): number[] => [x, 0, 0, x + 1, 0, 0, x, 1, 0];
const col = (): number[] => [1, 1, 1, 1, 1, 1, 1, 1, 1];

describe('mergeTriangles', () => {
  it('concatenates soups and records triangle ranges', () => {
    const merged = mergeTriangles([
      { positions: [...tri(0), ...tri(10)], colors: [...col(), ...col()] },
      { positions: tri(20), colors: col() },
    ]);
    expect(merged.ranges).toEqual([
      { start: 0, count: 2 },
      { start: 2, count: 1 },
    ]);
    expect(Array.from(merged.positions)).toEqual([...tri(0), ...tri(10), ...tri(20)]);
    expect(Array.from(merged.colors)).toEqual([...col(), ...col(), ...col()]);
    expect(merged.positions).toBeInstanceOf(Float32Array);
    expect(merged.colors).toBeInstanceOf(Float32Array);
  });
});

describe('findBuildingIndex', () => {
  const ranges = [
    { start: 0, count: 2 },
    { start: 2, count: 1 },
    { start: 3, count: 4 },
  ];

  it('finds the owning range for a face index', () => {
    expect(findBuildingIndex(ranges, 0)).toBe(0);
    expect(findBuildingIndex(ranges, 1)).toBe(0);
    expect(findBuildingIndex(ranges, 2)).toBe(1);
    expect(findBuildingIndex(ranges, 3)).toBe(2);
    expect(findBuildingIndex(ranges, 6)).toBe(2);
  });

  it('returns -1 for out-of-range or negative indices', () => {
    expect(findBuildingIndex(ranges, 7)).toBe(-1);
    expect(findBuildingIndex(ranges, -1)).toBe(-1);
    expect(findBuildingIndex([], 0)).toBe(-1);
  });
});
