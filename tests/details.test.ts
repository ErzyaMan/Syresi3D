import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import terrainJson from '../src/data/terrain.json';
import villageJson from '../src/data/village.json';
import roofsJson from '../src/data/roofs.json';
import roadsJson from '../src/data/roads.json';
import fencesJson from '../src/data/fences.json';
import landuseJson from '../src/data/landuse.json';
import tracksJson from '../src/data/tracks.json';
import waterJson from '../src/data/water.json';
import { createTerrain, type TerrainData } from '../src/geo/terrain.ts';
import { computeWaterLevels, withWaterCarving } from '../src/model/ground.ts';
import { mergeWaterAreas, type ExtraWaterData } from '../src/model/water.ts';
import { buildFences, type FenceData } from '../src/model/fences.ts';
import { buildLanduse, landuseColor, type LanduseData } from '../src/model/landuse.ts';
import { buildTracks, trackColor, trackWidth, type TrackData } from '../src/model/tracks.ts';
import { roadSurface, roadSurfaceColor, ROAD_SURFACE_COLORS } from '../src/model/style.ts';
import type { VillageData } from '../src/model/types.ts';
import {
  buildVillage,
  type RoadSurfaceData,
  type RoadWidthData,
  type RoofData,
} from '../src/model/village.ts';

// Same effective water the app renders: the traced river replaces the offset
// OSM polygons, so the test model must not carve the dropped OSM lake either.
const data = mergeWaterAreas(villageJson as unknown as VillageData, waterJson as unknown as ExtraWaterData);
const terrain = createTerrain(terrainJson as unknown as TerrainData);
const roofs = roofsJson as unknown as RoofData;
const roads = roadsJson as unknown as RoadWidthData & RoadSurfaceData;
const fences = fencesJson as unknown as FenceData;
const landuse = landuseJson as unknown as LanduseData;
const tracks = tracksJson as unknown as TrackData;

const HEX = /^#[0-9a-f]{6}$/i;

describe('satellite-derived details', () => {
  it('gives real roof colours to most houses and keeps them valid hex values', () => {
    const houseIds = new Set(
      data.buildings.filter((b) => b.kind !== 'church').map((b) => String(b.id)),
    );
    const entries = Object.entries(roofs.colors);
    expect(entries.length).toBeGreaterThan(300);
    for (const [id, color] of entries) {
      expect(houseIds.has(id)).toBe(true);
      expect(color).toMatch(HEX);
    }
  });

  it('measures widths for most roads within the allowed range', () => {
    const ids = new Set(data.roads.map((r) => String(r.id)));
    const entries = Object.entries(roads.widths);
    expect(entries.length).toBeGreaterThanOrEqual(50);
    for (const [id, width] of entries) {
      expect(ids.has(id)).toBe(true);
      expect(width).toBeGreaterThanOrEqual(2);
      expect(width).toBeLessThanOrEqual(11);
    }
    // Variable width profile along the road (one value every 4 m).
    expect(roads.profileStep).toBe(4);
    const profiles = roads.profiles ?? {};
    expect(Object.keys(profiles).length).toBeGreaterThanOrEqual(45);
    for (const [id, profile] of Object.entries(profiles)) {
      expect(ids.has(id)).toBe(true);
      expect(profile.length).toBeGreaterThanOrEqual(2);
      for (const w of profile) {
        expect(w).toBeGreaterThanOrEqual(2);
        expect(w).toBeLessThanOrEqual(11);
      }
    }
  });

  it('distinguishes asphalt, gravel, grass and dirt roads', () => {
    const kinds = new Set(Object.values(roads.surfaces));
    expect(kinds).toEqual(new Set(['asphalt', 'gravel', 'dirt']));
    expect(roadSurface('residential', 'grass')).toBe('grass');
    expect(roads.surfaces['397063198']).toBe('asphalt'); // Октябрьская улица
    expect(roads.surfaces['163106425']).toBe('asphalt'); // southern continuation of the main road
    expect(roads.surfaces['1472946584']).toBe('asphalt');
    expect(roads.surfaces['1175000211']).toBe('asphalt'); // paved lane off Октябрьская
    expect(roads.surfaces['337559906']).toBe('asphalt'); // paved lane from Октябрьская to the church
    expect(roads.surfaces['1175000266']).toBe('dirt'); // unpaved lane past the church, brown not grass-green
    expect(roadSurface('residential')).toBe('gravel');
    expect(roadSurface('track')).toBe('dirt');
    expect(roadSurface('tertiary', 'asphalt')).toBe('asphalt');
    expect(roadSurface('residential', 'bogus')).toBe('gravel');
    expect(roadSurfaceColor('tertiary', 'asphalt')).toBe(ROAD_SURFACE_COLORS.asphalt);
  });

  it('builds land-use patches with their own colours', () => {
    expect(landuse.areas.length).toBeGreaterThanOrEqual(30);
    expect(landuse.kinds.farmland).toBeGreaterThan(0);
    expect(landuse.kinds.wetland).toBeGreaterThan(0);
    expect(landuse.kinds.wood).toBeGreaterThan(0);
    for (const area of landuse.areas) {
      expect(area.ring.length).toBeGreaterThanOrEqual(3);
      expect(landuseColor(area.kind, area.id)).toMatch(HEX);
    }
    expect(landuseColor('unknown-kind', 'x')).toBeNull();
    // Colour belongs to the kind, not to the square id: same-kind pieces on
    // neighbouring squares must not alternate shades across square seams.
    expect(landuseColor('grassland', 'g-grassland-m2000-m1100'))
      .toBe(landuseColor('grassland', 'g-grassland-m1700-m1100'));
    expect(landuseColor('wood', 'g-wood-m2000-m1100'))
      .toBe(landuseColor('wood', 'g-wood-m1700-m1100'));
    expect(landuseColor('scrub', 'g-scrub-m2000-m1100'))
      .toBe(landuseColor('scrub', 'g-scrub-m1700-m1100'));
    expect(landuseColor('farmland', 'g-farmland-m2000-m1100'))
      .toBe(landuseColor('farmland', 'g-farmland-m1700-m1100'));
    const mesh = buildLanduse(landuse, terrain);
    expect(mesh.name).toBe('landuse');
    const pos = mesh.geometry.getAttribute('position');
    const col = mesh.geometry.getAttribute('color');
    expect(pos.count).toBeGreaterThan(100);
    expect(col.count).toBe(pos.count);
  });

  it('traces extra tracks', () => {
    expect(tracks.tracks.length).toBeGreaterThanOrEqual(3);
    for (const t of tracks.tracks) {
      expect(t.line.length).toBeGreaterThanOrEqual(2);
      expect(trackColor(t.kind)).toMatch(HEX);
      expect(trackWidth(t.kind, t.width)).toBeGreaterThanOrEqual(1.2);
    }
    // Re-traced OSM roads: Octjabrskaja (397063198, its old OSM centreline cut through
    // houses between the village junction and the SE fields) and road 336091952 (its
    // OSM centreline is offset from the visible road and cuts straight across fields).
    expect(Object.keys(tracks.fixes ?? {})).toEqual(['336091952', '397063198']);
    expect(tracks.fixes!['397063198'].length).toBeGreaterThan(100);
    expect(tracks.fixes!['336091952'].length).toBeGreaterThan(100);
    expect(tracks.hidden ?? []).toEqual([]);
    expect(trackWidth('field', 99)).toBe(2.6); // implausible width falls back to default
    expect(trackWidth('field', 0.2)).toBe(2.6);
    expect(trackColor('unknown')).toBe(trackColor('dirt'));
    const group = buildTracks(tracks, terrain);
    expect(group.name).toBe('tracks');
    expect(group.children.length).toBeGreaterThanOrEqual(2);
    const mesh = group.children[0] as THREE.Mesh;
    expect(mesh.geometry.getAttribute('position').count).toBeGreaterThan(0);
  });

  it('builds reconstructed fence panels as instanced boxes', () => {
    expect(fences.segments.length).toBeGreaterThan(100);
    expect(fences.height).toBeGreaterThan(1);
    for (const [x0, z0, x1, z1] of fences.segments) {
      expect(Math.hypot(x1 - x0, z1 - z0)).toBeGreaterThan(2);
    }
    const mesh = buildFences(fences, terrain);
    expect(mesh).toBeInstanceOf(THREE.InstancedMesh);
    expect(mesh.count).toBe(fences.segments.length);
    expect(mesh.name).toBe('fences');
  });
});

describe('buildVillage with all satellite details', () => {
  const model = buildVillage(data, terrain, undefined, {
    roofs,
    roadWidths: roads,
    roadSurfaces: roads,
    tracks,
    fences,
    landuse,
  });

  it('adds tracks, fences and land-use layers to the village group', () => {
    expect(model.group.getObjectByName('fences')).toBeInstanceOf(THREE.InstancedMesh);
    expect(model.group.getObjectByName('tracks')).toBeInstanceOf(THREE.Group);
    expect(model.group.getObjectByName('landuse')).toBeInstanceOf(THREE.Mesh);
  });

  it('colours road ribbons by surface and keeps the main road continuous', () => {
    const roadsMesh = model.group.getObjectByName('roads') as THREE.Mesh;
    const color = roadsMesh.geometry.getAttribute('color');
    expect(color).toBeDefined();
    expect(color.count).toBe(roadsMesh.geometry.getAttribute('position').count);
    // The southern continuation 163106425 starts at the village junction
    // (1025,1124) and used to be cut off 190 m short, leaving a gap.
    const pos = roadsMesh.geometry.getAttribute('position');
    for (const [x, z] of [[1025, 1124], [1036, 1187], [1017, 1253], [977, 1309]]) {
      let best = Infinity;
      for (let i = 0; i < pos.count; i++) {
        best = Math.min(best, Math.hypot(pos.getX(i) - x, pos.getZ(i) - z));
      }
      expect(best).toBeLessThan(8);
    }
    // The fix override still replaces an OSM polyline when supplied.
    const moved = buildVillage(data, terrain, undefined, {
      tracks: {
        source: '',
        tracks: [],
        fixes: { [String(data.roads[0].id)]: [[0, 0], [40, 40]] },
      },
    }).group.getObjectByName('roads') as THREE.Mesh;
    expect(moved.geometry.getAttribute('position').count).toBeGreaterThan(0);
  });

  it('drapes road and track ribbons on the rendered terrain surface', () => {
    // Ribbons are draped on the rendered ground, which carves water beds and
    // bank ramps, so clearance is measured against that same carved surface.
    const rendered = withWaterCarving(terrain, computeWaterLevels(terrain, data.waterAreas));
    const clearances = (mesh: THREE.Mesh): { min: number; buried: number; total: number } => {
      const pos = mesh.geometry.getAttribute('position');
      let min = Infinity;
      let buried = 0;
      let total = 0;
      const samples = [[1 / 3, 1 / 3], [0.5, 0.5], [0.5, 0], [0.25, 0.25], [0.25, 0.5]];
      for (let i = 0; i < pos.count; i += 3) {
        const xs = [pos.getX(i), pos.getX(i + 1), pos.getX(i + 2)];
        const ys = [pos.getY(i), pos.getY(i + 1), pos.getY(i + 2)];
        const zs = [pos.getZ(i), pos.getZ(i + 1), pos.getZ(i + 2)];
        for (const [u, v] of samples) {
          const w = 1 - u - v;
          const x = xs[0] * w + xs[1] * u + xs[2] * v;
          const y = ys[0] * w + ys[1] * u + ys[2] * v;
          const z = zs[0] * w + zs[1] * u + zs[2] * v;
          const d = y - rendered.heightAt(x, z);
          total++;
          if (d < 0) buried++;
          if (d < min) min = d;
        }
      }
      return { min, buried, total };
    };
    const roadsMesh = model.group.getObjectByName('roads') as THREE.Mesh;
    const road = clearances(roadsMesh);
    expect(road.min).toBeGreaterThan(-0.25);
    expect(road.buried / road.total).toBeLessThan(0.001);
    // Every ribbon vertex sits at its lift above the sampled terrain.
    const pos = roadsMesh.geometry.getAttribute('position');
    for (let i = 0; i < pos.count; i += 97) {
      const c = pos.getY(i) - rendered.heightAt(pos.getX(i), pos.getZ(i));
      expect(c).toBeCloseTo(0.25, 3);
    }
    const trackGroup = model.group.getObjectByName('tracks') as THREE.Group;
    for (const mesh of trackGroup.children) {
      const c = clearances(mesh as THREE.Mesh);
      expect(c.min).toBeGreaterThan(-0.05);
      expect(c.buried / c.total).toBeLessThan(0.001);
    }
  });

  it('drops hidden roads from the ribbon mesh', () => {
    const before = (model.group.getObjectByName('roads') as THREE.Mesh).geometry.getAttribute('position').count;
    const reduced = buildVillage(data, terrain, undefined, {
      tracks: { source: '', tracks: [], hidden: [String(data.roads[0].id), String(data.roads[1].id)] },
    }).group.getObjectByName('roads') as THREE.Mesh;
    expect(reduced.geometry.getAttribute('position').count).toBeLessThan(before);
  });
});
