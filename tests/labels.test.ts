import { describe, expect, it } from 'vitest';
import labelsJson from '../src/data/labels.json';
import villageJson from '../src/data/village.json';
import type { LabelDef } from '../src/scene/labels.ts';
import { projectRing } from '../src/geo/project.ts';
import { pointInRing } from '../src/model/ground.ts';
import type { VillageData } from '../src/model/types.ts';

const labels = (labelsJson as unknown as { labels: LabelDef[] }).labels;
const village = villageJson as unknown as VillageData;

function buildingRing(id: number): [number, number][] {
  const b = village.buildings.find((x) => x.id === id);
  if (!b) throw new Error(`missing building ${id}`);
  return projectRing(b.ring);
}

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

  it('labels the school, the Kalya bridge and unnamed ponds', () => {
    const school = labels.find((l) => l.id === 'poi-school');
    expect(school?.text).toBe('Школа');
    // Inside the re-traced L-shaped school building (OSM 397063196).
    expect(pointInRing([school!.x, school!.z], buildingRing(397063196))).toBe(true);
    // The school building itself is the one named "Школа" and is two storeys.
    const building = village.buildings.find((b) => b.id === 397063196)!;
    expect(building.name).toBe('Школа');

    // POIs are ordered church -> school -> bridge -> village landmarks by priority.
    const pois = labels.filter((l) => l.kind === 'poi').sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
    expect(pois.map((l) => l.text)).toEqual([
      'Церковь Николая Чудотворца',
      'Школа',
      'Мост через Калю',
      'Старый клуб',
      'Администрация',
      'Магазин',
      'Медпункт',
      'Сельский клуб',
      'Пожарная часть',
      'Детский сад',
      'Магазин',
      'Памятник ВОВ',
      'Остановка',
      'Детская площадка',
    ]);

    // Local landmarks reported by residents sit in/next to their buildings.
    const byId = new Map(labels.map((l) => [l.id, l]));
    const inBuilding = (pid: string, bid: number) => {
      const l = byId.get(pid)!;
      expect(pointInRing([l.x, l.z], buildingRing(bid))).toBe(true);
    };
    inBuilding('poi-old-club', 1175000212);
    inBuilding('poi-kindergarten', 1175000199);
    inBuilding('poi-administration', 1175000205);
    inBuilding('poi-medpunkt', 1175000205);
    inBuilding('poi-fire-station', 397063197);
    inBuilding('poi-village-club', 397063197);
    inBuilding('poi-shop-east', 397063197);
    inBuilding('poi-shop', 1175000234);
    expect(byId.get('poi-bus-stop')!.x).toBeCloseTo(490.6, 1);
    expect(byId.get('poi-bus-stop')!.z).toBeCloseTo(384.2, 1);
    expect(byId.get('poi-playground')!.x).toBeCloseTo(496.4, 1);
    expect(byId.get('poi-playground')!.z).toBeCloseTo(372.4, 1);
    expect(byId.get('poi-wwii-monument')!.x).toBeCloseTo(477.0, 1);
    expect(byId.get('poi-wwii-monument')!.z).toBeCloseTo(420.8, 1);

    const bridgeLabel = labels.find((l) => l.id === 'poi-bridge-kalya')!;
    expect(Math.hypot(bridgeLabel.x - 1.78, bridgeLabel.z - 107.64)).toBeLessThan(0.3);

    const generic = labels.filter((l) => l.id.includes('unnamed'));
    expect(generic.length).toBeGreaterThanOrEqual(3);
    expect(generic.every((l) => l.text === 'Пруд' || l.text === 'Старица')).toBe(true);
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
