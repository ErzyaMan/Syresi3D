import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  OVERPASS_ENDPOINTS,
  QUERIES,
  fetchOverpass,
  toVillageData,
  type OverpassResponse,
} from './lib.ts';

// Node's fetch gives up on connect after 10 s; overpass-api.de can be slow, curl copes better.
function curlFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const body = typeof init?.body === 'string' ? init.body : '';
  const args = [
    '-s',
    '--max-time',
    '600',
    '-A',
    'syresi-3d/1.0',
    '-H',
    'Content-Type: application/x-www-form-urlencoded',
    '--data-raw',
    body,
    '-w',
    '\n%{http_code}',
    url,
  ];
  const res = spawnSync('curl.exe', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (res.error) return Promise.reject(res.error);
  const out = res.stdout ?? '';
  const idx = out.lastIndexOf('\n');
  const status = Number(out.slice(idx + 1).trim()) || 0;
  const text = idx >= 0 ? out.slice(0, idx) : '';
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
  } as Response);
}

const root = fileURLToPath(new URL('..', import.meta.url));
const rawDir = path.join(root, 'data', 'raw');
const outFile = path.join(root, 'src', 'data', 'village.json');
const names = ['buildings', 'roads', 'water'] as const;

type RawSet = Record<(typeof names)[number], OverpassResponse>;

async function readRaw(): Promise<RawSet> {
  const out = {} as RawSet;
  for (const n of names) {
    out[n] = JSON.parse(await readFile(path.join(rawDir, `${n}.json`), 'utf8')) as OverpassResponse;
  }
  return out;
}

async function main(): Promise<void> {
  const fromRaw = process.argv.includes('--from-raw');
  await mkdir(rawDir, { recursive: true });

  let raw: RawSet;
  if (fromRaw) {
    raw = await readRaw();
  } else {
    const fetched = {} as RawSet;
    for (const n of names) {
      let response: OverpassResponse | null = null;
      let lastError: unknown = null;
      for (const endpoint of OVERPASS_ENDPOINTS) {
        console.log(`fetching ${n} from ${endpoint}...`);
        try {
          response = await fetchOverpass(QUERIES[n], {
            url: endpoint,
            retries: 2,
            baseDelayMs: 2000,
            fetchImpl: curlFetch,
          });
          break;
        } catch (err) {
          lastError = err;
          console.warn(`  failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (!response) throw lastError instanceof Error ? lastError : new Error(String(lastError));
      fetched[n] = response;
      await writeFile(path.join(rawDir, `${n}.json`), JSON.stringify(fetched[n]));
      if (n !== 'water') await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    raw = fetched;
  }

  const village = toVillageData(raw);
  await mkdir(path.dirname(outFile), { recursive: true });
  await writeFile(outFile, JSON.stringify(village));
  console.log(
    `buildings: ${village.buildings.length}, roads: ${village.roads.length}, ` +
      `waterAreas: ${village.waterAreas.length}, streams: ${village.streams.length}`,
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
