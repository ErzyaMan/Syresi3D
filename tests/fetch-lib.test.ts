import { describe, expect, it } from 'vitest';
import {
  BBOX,
  assembleRings,
  clipLineToRect,
  clipRingToRect,
  fetchOverpass,
  toVillageData,
  type OverpassResponse,
} from '../scripts/lib.ts';
import type { LatLon } from '../src/model/types.ts';

const A: LatLon = [1, 0];
const B: LatLon = [1, 1];
const C: LatLon = [0, 1];
const D: LatLon = [0, 0];

const p = (lat: number, lon: number) => ({ lat, lon });

function ringArea(ring: LatLon[]): number {
  let s = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    s += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return Math.abs(s) / 2;
}

describe('fetchOverpass', () => {
  it('retries after 502 and succeeds', async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const fetchImpl = (async () => {
      calls++;
      if (calls === 1) return new Response('busy', { status: 502 });
      return new Response(JSON.stringify({ elements: [] }), { status: 200 });
    }) as typeof fetch;
    const res = await fetchOverpass('Q', {
      fetchImpl,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(res.elements).toEqual([]);
    expect(calls).toBe(2);
    expect(sleeps).toEqual([3000]);
  });

  it('fails after exhausting retries', async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const fetchImpl = (async () => {
      calls++;
      return new Response('bad gateway', { status: 502 });
    }) as typeof fetch;
    await expect(
      fetchOverpass('Q', {
        fetchImpl,
        retries: 2,
        baseDelayMs: 10,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      }),
    ).rejects.toThrow(/Overpass/);
    expect(calls).toBe(2);
    expect(sleeps).toEqual([10]);
  });

  it('treats a response without elements as failure', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return new Response(JSON.stringify({ remark: 'busy' }), { status: 200 });
    }) as typeof fetch;
    await expect(
      fetchOverpass('Q', { fetchImpl, retries: 1, baseDelayMs: 1, sleep: async () => {} }),
    ).rejects.toThrow(/Overpass/);
    expect(calls).toBe(1);
  });
});

describe('assembleRings', () => {
  it('keeps a closed single segment as a ring', () => {
    expect(assembleRings([[A, B, C, A]])).toEqual([[A, B, C, A]]);
  });

  it('stitches open segments (shuffled, one reversed) into one closed ring', () => {
    const rings = assembleRings([
      [B, C],
      [B, A],
      [C, D],
      [D, A],
    ]);
    expect(rings.length).toBe(1);
    const ring = rings[0];
    expect(ring.length).toBe(5);
    expect(ring[0]).toEqual(ring[ring.length - 1]);
    for (const pt of [A, B, C, D]) expect(ring).toContainEqual(pt);
  });

  it('returns two rings for two disjoint loops', () => {
    const e: LatLon = [5, 5];
    const f: LatLon = [5, 6];
    const g: LatLon = [6, 6];
    const rings = assembleRings([
      [A, B],
      [e, f],
      [C, A],
      [f, g],
      [B, C],
      [g, e],
    ]);
    expect(rings.length).toBe(2);
    for (const ring of rings) expect(ring[0]).toEqual(ring[ring.length - 1]);
  });

  it('closes an open chain by repeating the first point', () => {
    const rings = assembleRings([
      [A, B],
      [B, C],
    ]);
    expect(rings.length).toBe(1);
    expect(rings[0].length).toBe(4);
    expect(rings[0][0]).toEqual(rings[0][3]);
  });
});

describe('clipRingToRect', () => {
  it('keeps a ring inside the bbox unchanged', () => {
    const ring: LatLon[] = [
      [55.06, 46.38],
      [55.06, 46.39],
      [55.07, 46.39],
      [55.07, 46.38],
      [55.06, 46.38],
    ];
    expect(clipRingToRect(ring, BBOX)).toEqual(ring);
  });

  it('clips a ring covering the bbox down to the bbox', () => {
    const big: LatLon[] = [
      [55.0, 46.3],
      [55.0, 46.5],
      [55.1, 46.5],
      [55.1, 46.3],
      [55.0, 46.3],
    ];
    const clipped = clipRingToRect(big, BBOX);
    expect(clipped.length).toBeGreaterThanOrEqual(4);
    expect(clipped[0]).toEqual(clipped[clipped.length - 1]);
    const expected = (BBOX.north - BBOX.south) * (BBOX.east - BBOX.west);
    expect(ringArea(clipped)).toBeCloseTo(expected, 9);
  });

  it('returns an empty array for a ring fully outside', () => {
    const outside: LatLon[] = [
      [56.0, 46.3],
      [56.0, 46.5],
      [56.1, 46.5],
      [56.1, 46.3],
      [56.0, 46.3],
    ];
    expect(clipRingToRect(outside, BBOX)).toEqual([]);
  });
});

describe('clipLineToRect', () => {
  it('clips a line crossing the bbox to its inside part', () => {
    const parts = clipLineToRect(
      [
        [55.0, 46.3],
        [55.2, 46.6],
      ],
      BBOX,
    );
    expect(parts.length).toBe(1);
    for (const [lat, lon] of parts[0]) {
      expect(lat).toBeGreaterThanOrEqual(BBOX.south - 1e-9);
      expect(lat).toBeLessThanOrEqual(BBOX.north + 1e-9);
      expect(lon).toBeGreaterThanOrEqual(BBOX.west - 1e-9);
      expect(lon).toBeLessThanOrEqual(BBOX.east + 1e-9);
    }
  });

  it('drops a line fully outside and splits a re-entering line', () => {
    expect(
      clipLineToRect(
        [
          [56.0, 46.3],
          [56.1, 46.4],
        ],
        BBOX,
      ),
    ).toEqual([]);
    const split = clipLineToRect(
      [
        [55.06, 46.4],
        [55.06, 46.6],
        [55.08, 46.6],
        [55.08, 46.4],
      ],
      BBOX,
    );
    expect(split.length).toBe(2);
    for (const part of split) expect(part.length).toBe(2);
  });
});

describe('toVillageData', () => {
  const houseRing = [p(55.06, 46.38), p(55.06, 46.39), p(55.07, 46.39), p(55.07, 46.38)];
  const pondRing = [p(55.06, 46.39), p(55.06, 46.40), p(55.065, 46.40), p(55.065, 46.39), p(55.06, 46.39)];

  const raw = {
    buildings: {
      elements: [
        {
          type: 'way',
          id: 42,
          tags: { building: 'house', 'addr:street': 'Октябрьская улица', 'addr:housenumber': '183' },
          geometry: houseRing,
        },
        { type: 'way', id: 43, tags: { building: 'yes' }, geometry: houseRing },
      ],
    },
    roads: {
      elements: [
        {
          type: 'way',
          id: 7,
          tags: { highway: 'residential', name: 'Октябрьская улица' },
          geometry: [p(55.06, 46.38), p(55.07, 46.39)],
        },
      ],
    },
    water: {
      elements: [
        { type: 'way', id: 5, tags: { natural: 'water' }, geometry: pondRing },
        {
          type: 'relation',
          id: 99,
          tags: { natural: 'water', type: 'multipolygon', name: 'Сура' },
          members: [
            { type: 'way', role: 'outer', geometry: [p(55.0, 46.3), p(55.0, 46.5)] },
            { type: 'way', role: 'outer', geometry: [p(55.0, 46.5), p(55.1, 46.5)] },
            { type: 'way', role: 'outer', geometry: [p(55.1, 46.5), p(55.1, 46.3)] },
            { type: 'way', role: 'outer', geometry: [p(55.1, 46.3), p(55.0, 46.3)] },
          ],
        },
        {
          type: 'way',
          id: 8,
          tags: { waterway: 'stream', name: 'Каля' },
          geometry: [p(55.06, 46.39), p(55.065, 46.395)],
        },
      ],
    },
  } as { buildings: OverpassResponse; roads: OverpassResponse; water: OverpassResponse };

  const data = toVillageData(raw);

  it('builds buildings with closed rings and composed addresses', () => {
    expect(data.buildings.length).toBe(2);
    const first = data.buildings[0];
    expect(first.id).toBe(42);
    expect(first.kind).toBe('house');
    expect(first.address).toBe('Октябрьская улица, 183');
    expect(first.ring.length).toBe(5);
    expect(first.ring[0]).toEqual(first.ring[4]);
    expect(data.buildings[1].address).toBeUndefined();
  });

  it('builds roads, streams and water areas', () => {
    expect(data.roads).toEqual([
      { id: 7, highway: 'residential', name: 'Октябрьская улица', line: [[55.06, 46.38], [55.07, 46.39]] },
    ]);
    expect(data.streams.length).toBe(1);
    expect(data.streams[0].name).toBe('Каля');
    expect(data.waterAreas.map((w) => w.id)).toEqual(['way/5', 'relation/99']);
    const sura = data.waterAreas.find((w) => w.id === 'relation/99')!;
    expect(sura.name).toBe('Сура');
    expect(sura.rings.length).toBe(1);
    expect(sura.rings[0][0]).toEqual(sura.rings[0][sura.rings[0].length - 1]);
    const expected = (BBOX.north - BBOX.south) * (BBOX.east - BBOX.west);
    expect(ringArea(sura.rings[0])).toBeCloseTo(expected, 9);
  });

  it('records the bbox', () => {
    expect(data.bbox).toEqual([BBOX.south, BBOX.west, BBOX.north, BBOX.east]);
  });
});
