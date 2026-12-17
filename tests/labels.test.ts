import { describe, expect, it } from 'vitest';
import labelsJson from '../src/data/labels.json';
import type { LabelDef } from '../src/scene/labels.ts';

const labels = (labelsJson as unknown as { labels: LabelDef[] }).labels;

describe('map labels data', () => {
  it('contains place, streets, rivers, lakes and the church', () => {
    const kinds = new Set(labels.map((l) => l.kind));
    expect(kinds.has('place')).toBe(true);
    expect(kinds.has('street')).toBe(true);
    expect(kinds.has('river')).toBe(true);
    expect(kinds.has('lake')).toBe(true);
    expect(kinds.has('poi')).toBe(true);
    expect(labels.some((l) => l.kind === 'place' && l.text === 'Сыреси')).toBe(true);
    expect(labels.some((l) => l.kind === 'poi' && l.text.includes('Николая'))).toBe(true);
    expect(labels.filter((l) => l.kind === 'river' && l.text === 'Сура').length).toBeGreaterThanOrEqual(3);
    expect(labels.some((l) => l.text === 'Каля')).toBe(true);
    expect(labels.some((l) => l.text === 'Октябрьская улица')).toBe(true);
  });

  it('has finite coordinates, non-empty text and unique ids', () => {
    const ids = new Set<string>();
    for (const l of labels) {
      expect(l.text.trim().length).toBeGreaterThan(0);
      expect(ids.has(l.id)).toBe(false);
      ids.add(l.id);
      if (l.line) {
        expect(l.line.length).toBeGreaterThanOrEqual(2);
        for (const [x, z] of l.line) {
          expect(Number.isFinite(x)).toBe(true);
          expect(Number.isFinite(z)).toBe(true);
        }
      } else {
        expect(Number.isFinite(l.x)).toBe(true);
        expect(Number.isFinite(l.z)).toBe(true);
      }
      if (l.maxDist !== undefined) expect(l.maxDist).toBeGreaterThan(0);
    }
  });
});
