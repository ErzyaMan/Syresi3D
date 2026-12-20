import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import terrainJson from '../src/data/terrain.json';
import villageJson from '../src/data/village.json';
import { createTerrain, type TerrainData } from '../src/geo/terrain';
import { projectRing } from '../src/geo/project';
import { buildContours, buildGround, computeWaterLevels, pointInRing } from '../src/model/ground';
import type { VillageData } from '../src/model/types';

const terrain = createTerrain(terrainJson as unknown as TerrainData);
const village = villageJson as unknown as VillageData;

describe('terrain data', () => {
  it('stores a complete fine DEM grid over the data rectangle and a coarse apron', () => {
    const { fine, coarse } = terrain.data;
    expect(fine.heights.length).toBe(fine.cols * fine.rows);
    expect(fine.cols).toBeGreaterThanOrEqual(250);
    expect(fine.rows).toBeGreaterThanOrEqual(120);
    expect(coarse.heights.length).toBe(coarse.cols * coarse.rows);
    // The fine grid must cover the whole data rectangle so no town edge falls into the coarse apron.
    const b = terrain.fineBounds;
    expect(b.minX).toBeLessThan(-1800);
    expect(b.maxX).toBeGreaterThan(5800);
    expect(b.minZ).toBeLessThan(-1800);
    expect(b.maxZ).toBeGreaterThan(2350);
  });

  it('interpolates real elevations: high western slope, low Sura floodplain', () => {
    const centre = terrain.heightAt(0, 0);
    expect(centre).toBeGreaterThan(80);
    expect(centre).toBeLessThan(95);
    // The village slopes down from the western upland to the Sura valley.
    expect(terrain.heightAt(-1200, 0)).toBeGreaterThan(centre + 15);
    expect(terrain.heightAt(1500, 0)).toBeLessThan(centre - 3);
    // Values outside the data are clamped to the coarse apron and stay finite.
    expect(Number.isFinite(terrain.heightAt(-20000, 0))).toBe(true);
    expect(Number.isFinite(terrain.heightAt(20000, 20000))).toBe(true);
  });

  it('returns exact fine-grid heights at grid nodes and blends linearly between them', () => {
    const { fine } = terrain.data;
    const b = terrain.fineBounds;
    const dx = (b.maxX - b.minX) / (fine.cols - 1);
    const dz = (b.maxZ - b.minZ) / (fine.rows - 1);
    const c = 60;
    const r = 60;
    const x = b.minX + c * dx;
    const z = b.minZ + r * dz;
    expect(terrain.heightAt(x, z)).toBeCloseTo(fine.heights[r * fine.cols + c] / 10, 6);
    const mid = terrain.heightAt(x + dx / 2, z);
    const expected = (fine.heights[r * fine.cols + c] + fine.heights[r * fine.cols + c + 1]) / 20;
    expect(mid).toBeCloseTo(expected, 6);
    // Off-diagonal points must match the triangles the ground mesh renders
    // (diagonal from bottom-left to top-right), not a bilinear patch.
    const tc = 0.7;
    const tr = 0.1;
    const inside = terrain.heightAt(x + dx * tc, z + dz * tr);
    const ha = fine.heights[r * fine.cols + c] / 10;
    const hb = fine.heights[r * fine.cols + c + 1] / 10;
    const hc = fine.heights[(r + 1) * fine.cols + c] / 10;
    const tri = ha + (hb - ha) * tc + (hc - ha) * tr;
    expect(inside).toBeCloseTo(tri, 6);
  });
});

describe('relief model', () => {
  const levels = computeWaterLevels(terrain, village.waterAreas);

  it('computes a distinct, realistic water surface for every water area', () => {
    expect(levels.length).toBe(village.waterAreas.filter((w) => w.rings.length > 0).length);
    for (const w of levels) {
      expect(Number.isFinite(w.level)).toBe(true);
      expect(w.level).toBeGreaterThan(70);
      expect(w.level).toBeLessThan(120);
    }
    const sura = levels.find((w) => w.area.id === 'relation/3471037')!;
    expect(sura.level).toBeGreaterThan(74);
    expect(sura.level).toBeLessThan(79);
    // The outlying pond in the south-west sits on high ground, floodplain oxbows near the river.
    const pond = levels.find((w) => w.area.id === 'way/163106426')!;
    expect(pond.level).toBeGreaterThan(100);
    const oxbow = levels.find((w) => w.area.name === 'Култома')!;
    expect(oxbow.level).toBeLessThan(83);
  });

  it('builds an upward-facing terrain mesh matching the DEM and carves water beds', () => {
    const ground = buildGround(terrain, levels);
    const pos = ground.geometry.getAttribute('position');
    const normal = ground.geometry.getAttribute('normal');
    const box = ground.geometry.boundingBox!;
    expect(box.max.y - box.min.y).toBeGreaterThan(60);
    expect(box.min.x).toBeLessThan(-9000);
    expect(box.max.x).toBeGreaterThan(9000);
    for (let i = 0; i < normal.count; i++) expect(normal.getY(i)).toBeGreaterThan(0.3);

    const sura = levels.find((w) => w.area.id === 'relation/3471037')!;
    const ring = projectRing(sura.area.rings[0]).slice(0, -1);
    const { fine } = terrain.data;
    const b = terrain.fineBounds;
    const dx = (b.maxX - b.minX) / (fine.cols - 1);
    const dz = (b.maxZ - b.minZ) / (fine.rows - 1);
    // Find a fine grid node inside the Sura polygon and check the mesh lowers it below the water plane.
    let probe: [number, number] | null = null;
    for (let r = 0; r < fine.rows && !probe; r++) {
      for (let c = 0; c < fine.cols; c++) {
        const x = b.minX + c * dx;
        const z = b.minZ + r * dz;
        if (x > 2900 && x < 4900 && z > -1900 && z < 2000 && pointInRing([x, z], ring) && terrain.heightAt(x, z) < 78) {
          probe = [x, z];
          break;
        }
      }
    }
    expect(probe).not.toBeNull();
    let nearest = -1;
    let best = Infinity;
    for (let i = 0; i < pos.count; i++) {
      const d = (pos.getX(i) - probe![0]) ** 2 + (pos.getZ(i) - probe![1]) ** 2;
      if (d < best) {
        best = d;
        nearest = i;
      }
    }
    expect(best).toBeLessThan(1e-6);
    expect(pos.getY(nearest)).toBeLessThanOrEqual(sura.level - 0.59);
    expect(new THREE.Box3().setFromObject(ground).max.y).toBeGreaterThan(140);
  }, 30_000);

  it('draws finite 10 m contour lines above the fine terrain, never over water beds', () => {
    const contours = buildContours(terrain, levels);
    const pos = contours.geometry.getAttribute('position');
    expect(pos.count).toBeGreaterThan(2000);
    expect(pos.count % 2).toBe(0);
    const sura = levels.find((w) => w.area.id === 'relation/3471037')!;
    const ring = projectRing(sura.area.rings[0]).slice(0, -1);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      expect(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)).toBe(true);
      // Line height is its level + 0.15, so (y - 0.15) is a multiple of 10 m.
      const k = (y - 0.15) / 10;
      expect(Math.abs(k - Math.round(k))).toBeLessThan(1e-4);
      // No contour vertices inside the Sura water polygon.
      if (x > 2900 && x < 4900 && z > -1900 && z < 2000) {
        expect(pointInRing([x, z], ring)).toBe(false);
      }
    }
  });
});
