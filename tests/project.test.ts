import { describe, expect, it } from 'vitest';
import { CENTER, METERS_PER_DEG_LAT, METERS_PER_DEG_LON, project, projectRing } from '../src/geo/project.ts';

describe('project', () => {
  it('maps the village centre to the origin', () => {
    const [x, z] = project(CENTER.lat, CENTER.lon);
    expect(x).toBeCloseTo(0, 9);
    expect(z).toBeCloseTo(0, 9);
  });

  it('maps north to negative z (south is positive z)', () => {
    const [, z] = project(CENTER.lat + 0.001, CENTER.lon);
    expect(z).toBeCloseTo(-111.32, 2);
    expect(METERS_PER_DEG_LAT).toBe(111320);
  });

  it('maps east to positive x with cosine scaling', () => {
    const [x] = project(CENTER.lat, CENTER.lon + 0.001);
    expect(x).toBeCloseTo(111.32 * Math.cos((CENTER.lat * Math.PI) / 180), 2);
    expect(METERS_PER_DEG_LON).toBeCloseTo(111320 * Math.cos((CENTER.lat * Math.PI) / 180), 9);
  });

  it('projects rings point by point', () => {
    const ring = projectRing([
      [CENTER.lat, CENTER.lon],
      [CENTER.lat + 0.001, CENTER.lon],
    ]);
    expect(ring).toEqual([project(CENTER.lat, CENTER.lon), project(CENTER.lat + 0.001, CENTER.lon)]);
  });
});
