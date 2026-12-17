import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { toVillageData, type OverpassResponse } from '../scripts/lib.ts';
import { polygonArea } from '../src/geo/geometry.ts';
import { projectRing } from '../src/geo/project.ts';
import type { VillageData } from '../src/model/types.ts';
import village from '../src/data/village.json';

const data = village as unknown as VillageData;
const raw = (name: string): OverpassResponse =>
  JSON.parse(readFileSync(new URL(`../data/raw/${name}.json`, import.meta.url), 'utf8')) as OverpassResponse;

describe('village.json', () => {
  it('contains all buildings from the bbox', () => {
    expect(data.buildings.length).toBeGreaterThanOrEqual(290);
  });

  it('has exactly one church named after St Nicholas', () => {
    const churches = data.buildings.filter((b) => b.kind === 'church');
    expect(churches.length).toBe(1);
    expect(churches[0].name).toContain('Николая');
    expect(churches[0].address).toBe('Октябрьская улица, 183');
  });

  it('has closed, finite rings with at least four points', () => {
    for (const b of data.buildings) {
      expect(b.ring.length).toBeGreaterThanOrEqual(4);
      expect(b.ring[0]).toEqual(b.ring[b.ring.length - 1]);
      for (const [lat, lon] of b.ring) {
        expect(Number.isFinite(lat)).toBe(true);
        expect(Number.isFinite(lon)).toBe(true);
      }
    }
  });

  it('has roads, streams and water areas', () => {
    expect(data.roads.length).toBeGreaterThanOrEqual(30);
    expect(data.streams.length).toBeGreaterThanOrEqual(1);
    expect(data.waterAreas.length).toBeGreaterThanOrEqual(5);
  });

  it('contains the Sura as a large clipped water area', () => {
    let maxArea = 0;
    for (const w of data.waterAreas) {
      for (const ring of w.rings) {
        maxArea = Math.max(maxArea, polygonArea(projectRing(ring)));
      }
    }
    expect(maxArea).toBeGreaterThan(100_000);
  });

  it('is reproducible from the raw Overpass responses', () => {
    const rebuilt = toVillageData({
      buildings: raw('buildings'),
      roads: raw('roads'),
      water: raw('water'),
    });
    expect(rebuilt).toEqual(data);
  });
});
