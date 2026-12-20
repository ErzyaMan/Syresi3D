import { mkdir, writeFile, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fromFile } from 'geotiff';
import { CENTER, METERS_PER_DEG_LAT, METERS_PER_DEG_LON } from '../src/geo/project.ts';

// Fine DEM extent in local metres: covers the whole workfront (x -2000..5500,
// z -2000..2800) plus a margin so row-1 squares and the south Sura reach are
// not left on the 125 m coarse apron. The data rectangle (BBOX) only covers
// the village and used to stop ~100 m short of the row-1 north edge.
export const TERRAIN_EXTENT = { minX: -2100, maxX: 6000, minZ: -2150, maxZ: 3000 } as const;

// Copernicus DEM GLO-30 tile N55 E046 (1 arcsec in latitude, 1.5 arcsec in longitude).
export const DEM_URL =
  'https://copernicus-dem-30m.s3.amazonaws.com/Copernicus_DSM_COG_10_N55_00_E046_00_DEM/Copernicus_DSM_COG_10_N55_00_E046_00_DEM.tif';
const DEFAULT_DEM = 'C:/Users/Nikolay/AppData/Local/Temp/opencode/Copernicus_DSM_COG_10_N55_00_E046_00_DEM.tif';

// Coarse apron around the fine grid, in local metres: covers the whole ground plane.
const COARSE_HALF = 10000;
const COARSE_STEP = 125;

interface FineGrid {
  lon0: number; // centre of the north-west cell
  lat0: number;
  resLon: number; // degrees per cell, positive east
  resLat: number; // degrees per cell, positive south
  cols: number;
  rows: number;
  heights: number[]; // decimetres, row-major from north to south
}

interface CoarseGrid {
  x0: number;
  z0: number;
  step: number;
  cols: number;
  rows: number;
  heights: number[]; // decimetres, row-major from north to south
}

export interface TerrainJson {
  source: string;
  units: 'dm';
  fine: FineGrid;
  coarse: CoarseGrid;
}

function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const demPath = argValue('--dem') ?? DEFAULT_DEM;
  const outFile = argValue('--out') ?? path.join(root, 'src', 'data', 'terrain.json');

  try {
    await access(demPath);
  } catch {
    throw new Error(`DEM tile not found at ${demPath}. Download it first:\n  curl -L -o "${demPath}" ${DEM_URL}`);
  }

  const tif = await fromFile(demPath);
  const img = await tif.getImage();
  const [originLon, originLat] = img.getOrigin();
  const [resX, resY] = img.getResolution(); // resY is negative
  const resLon = Math.abs(resX);
  const resLat = Math.abs(resY);
  const [raster] = await img.readRasters({ samples: [0] });
  const width = img.getWidth();
  const height = img.getHeight();
  const values = raster as Float32Array;

  // Bilinear sample at an arbitrary point from the DEM cell-centre grid.
  const sampleDem = (lat: number, lon: number): number => {
    const fx = Math.min(Math.max((lon - originLon) / resLon - 0.5, 0), width - 1);
    const fy = Math.min(Math.max((originLat - lat) / resLat - 0.5, 0), height - 1);
    const c0 = Math.floor(fx);
    const r0 = Math.floor(fy);
    const c1 = Math.min(c0 + 1, width - 1);
    const r1 = Math.min(r0 + 1, height - 1);
    const tc = fx - c0;
    const tr = fy - r0;
    const top = values[r0 * width + c0] * (1 - tc) + values[r0 * width + c1] * tc;
    const bottom = values[r1 * width + c0] * (1 - tc) + values[r1 * width + c1] * tc;
    return top * (1 - tr) + bottom * tr;
  };

  // Fine grid: native DEM cell centres covering the terrain extent.
  const terrainNorth = CENTER.lat - TERRAIN_EXTENT.minZ / METERS_PER_DEG_LAT;
  const terrainSouth = CENTER.lat - TERRAIN_EXTENT.maxZ / METERS_PER_DEG_LAT;
  const terrainWest = CENTER.lon + TERRAIN_EXTENT.minX / METERS_PER_DEG_LON;
  const terrainEast = CENTER.lon + TERRAIN_EXTENT.maxX / METERS_PER_DEG_LON;
  const col0 = Math.floor((terrainWest - originLon) / resLon - 0.5);
  const col1 = Math.ceil((terrainEast - originLon) / resLon - 0.5);
  const row0 = Math.floor((originLat - terrainNorth) / resLat - 0.5);
  const row1 = Math.ceil((originLat - terrainSouth) / resLat - 0.5);
  const fineCols = col1 - col0 + 1;
  const fineRows = row1 - row0 + 1;
  const fineLon0 = originLon + (col0 + 0.5) * resLon;
  const fineLat0 = originLat - (row0 + 0.5) * resLat;
  const fineHeights: number[] = [];
  for (let r = 0; r < fineRows; r++) {
    for (let c = 0; c < fineCols; c++) {
      const srcRow = row0 + r;
      const srcCol = col0 + c;
      const v = values[srcRow * width + srcCol];
      fineHeights.push(Math.round(v * 10));
    }
  }

  // Coarse apron sampled in local metres and stored in the same lat/lon-free x/z frame.
  const coarseCols = (COARSE_HALF * 2) / COARSE_STEP + 1;
  const coarseRows = coarseCols;
  const coarseHeights: number[] = [];
  for (let r = 0; r < coarseRows; r++) {
    const z = -COARSE_HALF + r * COARSE_STEP;
    const lat = CENTER.lat - z / METERS_PER_DEG_LAT;
    for (let c = 0; c < coarseCols; c++) {
      const x = -COARSE_HALF + c * COARSE_STEP;
      const lon = CENTER.lon + x / METERS_PER_DEG_LON;
      coarseHeights.push(Math.round(sampleDem(lat, lon) * 10));
    }
  }

  const terrain: TerrainJson = {
    source: 'Copernicus DEM GLO-30, tile N55 E046 (ESA / Airbus), 30 m grid',
    units: 'dm',
    fine: {
      lon0: fineLon0,
      lat0: fineLat0,
      resLon,
      resLat,
      cols: fineCols,
      rows: fineRows,
      heights: fineHeights,
    },
    coarse: {
      x0: -COARSE_HALF,
      z0: -COARSE_HALF,
      step: COARSE_STEP,
      cols: coarseCols,
      rows: coarseRows,
      heights: coarseHeights,
    },
  };

  await mkdir(path.dirname(outFile), { recursive: true });
  await writeFile(outFile, JSON.stringify(terrain));
  const min = Math.min(...fineHeights) / 10;
  const max = Math.max(...fineHeights) / 10;
  console.log(
    `terrain: fine ${fineCols}x${fineRows} (${min}..${max} m), coarse ${coarseCols}x${coarseRows} -> ${outFile}`,
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
