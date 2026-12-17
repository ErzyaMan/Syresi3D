import { describe, expect, it } from 'vitest';
import {
  ROOF_COLORS,
  WALL_COLORS,
  hashId,
  hexToLinearRgb,
  houseStyle,
  roadWidth,
} from '../src/model/style.ts';

describe('hashId', () => {
  it('returns uint32 values that differ for consecutive ids', () => {
    for (const id of [1, 2, 3, 42, 123456]) {
      const h = hashId(id);
      expect(Number.isInteger(h)).toBe(true);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThanOrEqual(0xffffffff);
    }
    expect(hashId(1)).not.toBe(hashId(2));
    expect(hashId(42)).toBe(hashId(42));
  });
});

describe('houseStyle', () => {
  it('is deterministic for the same id', () => {
    expect(houseStyle(123456, 60)).toEqual(houseStyle(123456, 60));
  });

  it('produces palette colours and a sane pitch for ids 1..1000', () => {
    for (let id = 1; id <= 1000; id++) {
      const s = houseStyle(id, 80);
      expect(WALL_COLORS).toContain(s.wallColor);
      expect(ROOF_COLORS).toContain(s.roofColor);
      expect(s.roofPitch).toBeGreaterThanOrEqual(0.5);
      expect(s.roofPitch).toBeLessThanOrEqual(0.74);
    }
  });

  it('varies roof colours across ids', () => {
    const roofs = new Set(Array.from({ length: 100 }, (_, i) => houseStyle(i + 1, 80).roofColor));
    expect(roofs.size).toBeGreaterThan(1);
  });

  it('picks eave height by footprint area', () => {
    expect(houseStyle(1, 39).eaveHeight).toBe(2.2);
    expect(houseStyle(1, 40).eaveHeight).toBe(3.0);
    expect(houseStyle(1, 180).eaveHeight).toBe(3.0);
    expect(houseStyle(1, 181).eaveHeight).toBe(5.8);
  });
});

describe('roadWidth', () => {
  it('maps highway classes to widths', () => {
    expect(roadWidth('tertiary')).toBe(7);
    expect(roadWidth('unclassified')).toBe(5.5);
    expect(roadWidth('residential')).toBe(5);
    expect(roadWidth('service')).toBe(3.5);
    expect(roadWidth('track')).toBe(2.5);
    expect(roadWidth('something-else')).toBe(4);
  });
});

describe('hexToLinearRgb', () => {
  it('maps white and black', () => {
    expect(hexToLinearRgb('#ffffff')).toEqual([1, 1, 1]);
    expect(hexToLinearRgb('#000000')).toEqual([0, 0, 0]);
  });

  it('returns finite channels within 0..1', () => {
    for (const hex of [...WALL_COLORS, ...ROOF_COLORS]) {
      for (const c of hexToLinearRgb(hex)) {
        expect(Number.isFinite(c)).toBe(true);
        expect(c).toBeGreaterThanOrEqual(0);
        expect(c).toBeLessThanOrEqual(1);
      }
    }
  });
});
