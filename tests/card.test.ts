import { describe, expect, it } from 'vitest';
import { buildingCardContent } from '../src/ui/card.ts';
import type { BuildingData } from '../src/model/types.ts';

const ring: [number, number][] = [
  [55.07, 46.4],
  [55.07, 46.401],
  [55.071, 46.401],
  [55.071, 46.4],
  [55.07, 46.4],
];
const base = { id: 123, kind: 'yes', ring };

describe('buildingCardContent', () => {
  it('shows name, address and OSM id for the church', () => {
    const church: BuildingData = {
      ...base,
      id: 987654,
      kind: 'church',
      name: 'Церковь Николая Чудотворца',
      address: 'Октябрьская улица, 183',
    };
    expect(buildingCardContent(church)).toEqual({
      title: 'Церковь Николая Чудотворца',
      lines: ['Октябрьская улица, 183', 'OSM #987654'],
    });
  });

  it('uses the address as title for an addressed house', () => {
    const house: BuildingData = { ...base, id: 42, address: 'Октябрьская улица, 12' };
    expect(buildingCardContent(house)).toEqual({
      title: 'Октябрьская улица, 12',
      lines: ['OSM #42'],
    });
  });

  it('falls back to a generic title for a house without address', () => {
    const house: BuildingData = { ...base, id: 77 };
    expect(buildingCardContent(house)).toEqual({ title: 'Дом', lines: ['OSM #77'] });
  });

  it('keeps a named house title without address', () => {
    const house: BuildingData = { ...base, id: 5, name: 'Сельсовет' };
    expect(buildingCardContent(house)).toEqual({ title: 'Сельсовет', lines: ['OSM #5'] });
  });
});
