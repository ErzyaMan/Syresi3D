import { describe, expect, it } from 'vitest';
import { isTap } from '../src/scene/picking.ts';

const at = (x: number, y: number, time: number) => ({ x, y, time });

describe('isTap', () => {
  it('accepts a short small movement within the default radius', () => {
    expect(isTap(at(100, 100, 0), at(104, 103, 100))).toBe(true);
  });

  it('accepts exactly six pixels of movement', () => {
    expect(isTap(at(100, 100, 0), at(106, 100, 100))).toBe(true);
  });

  it('rejects seven pixels of movement', () => {
    expect(isTap(at(100, 100, 0), at(107, 100, 100))).toBe(false);
  });

  it('rejects a long press without movement', () => {
    expect(isTap(at(100, 100, 0), at(100, 100, 900))).toBe(false);
  });

  it('rejects a reversed time order', () => {
    expect(isTap(at(100, 100, 500), at(100, 100, 400))).toBe(false);
  });

  it('respects custom thresholds', () => {
    expect(isTap(at(0, 0, 0), at(10, 0, 50), 12, 100)).toBe(true);
    expect(isTap(at(0, 0, 0), at(5, 0, 150), 6, 100)).toBe(false);
  });
});
