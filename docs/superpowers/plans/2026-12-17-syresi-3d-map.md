# 3D-карта Сыреси, этап 1 — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Статический сайт с интерактивной 3D-сценой села Сыреси: все здания из OSM — объёмными домиками на реальных контурах, церковь отдельной моделью, Сура, улицы, земля; клик по дому — карточка.

**Architecture:** TypeScript + Vite + three.js. Данные OSM выгружаются скриптом один раз в `src/data/village.json` и вшиваются в бандл (никаких сетевых запросов на сайте). Геометрия домов строится процедурно из контуров и сливается в две общие меши (стены, крыши) с раскраской вершин; выбор дома — raycast по этим мешам с поиском здания по номеру треугольника.

**Tech Stack:** Node 24, TypeScript, Vite, vite-plugin-singlefile, three.js, vitest, @types/three, @types/node.

**Spec:** `docs/superpowers/specs/2026-12-17-syresi-3d-map-design.md`

## Global Constraints

- Рабочая папка — `D:\Projects\Syresi3D` (новый git-репозиторий). Команды выполняются из неё, shell — PowerShell.
- Проекция: `CENTER = { lat: 55.0730777, lon: 46.4077069 }`; `x` — восток, `z` — юг, `y` — вверх; `METERS_PER_DEG_LAT = 111320`, `METERS_PER_DEG_LON = 111320 * cos(CENTER.lat)`.
- Сайт статический, без сети: данные — статический импорт `src/data/village.json`; никаких CDN, внешних шрифтов, запросов.
- `dist/index.html` обязан открываться двойным кликом через `file://` (vite-plugin-singlefile, `base: './'`).
- В интерфейсе всегда видны заголовок «Сыреси · 3D» и подпись «© OpenStreetMap contributors» (ссылка на openstreetmap.org/copyright).
- Стиль дома детерминирован по OSM id; цвета — только из палитр `src/model/style.ts`.
- Язык интерфейса и README — русский; идентификаторы и комментарии в коде — английский.
- Node 24 (`v24.x`), npm 11. Если `git commit` жалуется на user.name/email — задать локально в репозитории (`git config user.name`, `git config user.email`).
- Скрипты `.ts` запускаются напрямую `node scripts/fetch-data.ts` (Node 24 исполняет TypeScript без сборки; импорты — с явным расширением `.ts`, только стираемый синтаксис).

## Review Focus

1. `dist/index.html`, открытый двойным кликом (`file://`): сцена рисуется, нет ссылок на `./assets/*` — проверка сборки в Task 1 и ручная проверка в Task 10.
2. Перетаскивание камеры против клика/тапа: вращение не открывает и не закрывает карточку, тап открывает, клик по пустой земле закрывает — тест `isTap` в Task 9 + ручная проверка.
3. Вогнутые, Г-образные, крошечные (< 40 м²) и многотопные контуры: геометрия конечна, крыша по описанному прямоугольнику — тест по всем реальным контурам в Task 5.
4. Overpass занят/отдаёт 502: `fetchOverpass` повторяет с паузами, по исчерпании попыток падает с внятной ошибкой; `village.json` не пишется, пока не выгружены все три ответа — тест с мок-`fetch` в Task 2.
5. Мультиполигон Суры (relation 3471037, 60 outer-сегментов): сегменты сшиваются в замкнутые кольца, река в сцене имеет площадь > 100 000 м² — тесты в Task 2 и проверка площади в Task 3.

---

### Task 1: Каркас проекта и переносимая сборка

**Files:**
- Create: `package.json`, `tsconfig.json`, `vite.config.ts`, `.gitignore`, `index.html`, `src/main.ts`, `src/style.css`

**Interfaces:**
- Produces: команды `npm run dev`, `npm run build`, `npm run typecheck`, `npm test`, `npm run fetch-data`.

- [ ] **Step 1: Инициализировать репозиторий**

```powershell
cd "D:\Projects\Syresi3D"
git init
```

Создать `.gitignore`: `node_modules/`, `dist/`.

- [ ] **Step 2: Создать `package.json`**

```json
{
  "name": "syresi-3d",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "preview": "vite preview",
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "fetch-data": "node scripts/fetch-data.ts"
  }
}
```

- [ ] **Step 3: Установить зависимости**

```powershell
npm install three
npm install -D vite typescript vitest vite-plugin-singlefile @types/three @types/node
```

- [ ] **Step 4: Создать `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "allowImportingTsExtensions": true,
    "isolatedModules": true,
    "types": ["node"]
  },
  "include": ["src", "scripts", "tests", "vite.config.ts"]
}
```

- [ ] **Step 5: Создать `vite.config.ts`**

```ts
import { defineConfig } from 'vitest/config';
import { viteSingleFile } from 'vite-plugin-singlefile';

export default defineConfig({
  base: './',
  plugins: [viteSingleFile()],
  build: { target: 'es2020', cssCodeSplit: false, assetsInlineLimit: 100000000 },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
});
```

- [ ] **Step 6: Создать заглушки `index.html`, `src/main.ts`, `src/style.css`**

`index.html`: `<html lang="ru">`, `<meta charset="UTF-8">`, `<meta name="viewport" content="width=device-width, initial-scale=1">`, `<title>Сыреси · 3D</title>`, `<div id="app"></div>`, `<script type="module" src="/src/main.ts"></script>`.
`src/main.ts`: импорт `./style.css` и строка `document.getElementById('app')!.textContent = 'Сыреси · 3D';`.
`src/style.css`: `html, body { margin: 0; height: 100%; }`.

- [ ] **Step 7: Проверить сборку и переносимость**

```powershell
npm run typecheck
npm run build
Get-ChildItem dist | Select-Object -ExpandProperty Name
Select-String -Path dist/index.html -Pattern 'assets/'
```

Expected: typecheck без ошибок; `dist` содержит только `index.html`; `Select-String` ничего не находит (скрипт вшит в HTML).

- [ ] **Step 8: Commit**

```powershell
git add -A
git commit -m "chore: scaffold vite + three + singlefile build"
```

---

### Task 2: Данные — выгрузка из OSM, `village.json`, тесты

**Files:**
- Create: `src/model/types.ts`, `scripts/lib.ts`, `scripts/fetch-data.ts`, `data/raw/buildings.json`, `data/raw/roads.json`, `data/raw/water.json`, `src/data/village.json`, `tests/fetch-lib.test.ts`, `tests/village-data.test.ts`

**Interfaces:**
- Produces (из `src/model/types.ts`):
  ```ts
  export type LatLon = [number, number]; // [lat, lon]
  export type Point = [number, number];  // [x, z], метры: x — восток, z — юг
  export interface BuildingData { id: number; kind: string; name?: string; address?: string; ring: LatLon[] } // ring замкнут: последний = первому
  export interface RoadData { id: number; highway: string; name?: string; line: LatLon[] }
  export interface WaterAreaData { id: string; name?: string; rings: LatLon[][] }
  export interface StreamData { id: number; name?: string; line: LatLon[] }
  export interface VillageData { bbox: [number, number, number, number]; buildings: BuildingData[]; roads: RoadData[]; waterAreas: WaterAreaData[]; streams: StreamData[] }
  ```
  `bbox` = `[south, west, north, east]`.
- Produces (из `scripts/lib.ts`):
  ```ts
  export const BBOX = { south: 55.052, west: 46.378, north: 55.090, east: 46.440 };
  export const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
  export const QUERIES: { buildings: string; roads: string; water: string };
  export interface OverpassElement { type: string; id: number; tags?: Record<string, string>; geometry?: { lat: number; lon: number }[]; members?: { type: string; role: string; geometry?: { lat: number; lon: number }[] }[] }
  export interface OverpassResponse { elements: OverpassElement[] }
  export async function fetchOverpass(query: string, opts?: { fetchImpl?: typeof fetch; retries?: number; baseDelayMs?: number; sleep?: (ms: number) => Promise<void> }): Promise<OverpassResponse>;
  export function assembleRings(segments: LatLon[][]): LatLon[][];
  export function clipRingToRect(ring: LatLon[], bbox: { south: number; west: number; north: number; east: number }): LatLon[];
  export function toVillageData(raw: { buildings: OverpassResponse; roads: OverpassResponse; water: OverpassResponse }): VillageData;
  ```

- [ ] **Step 1: Написать падающие тесты `tests/fetch-lib.test.ts`**

Проверяют:
- `fetchOverpass`: мок `fetchImpl` отвечает `502`, затем `{ elements: [] }` → промис резолвится, вызовов 2, `sleep` вызван с `[3000]`; при всегда `502` и `retries: 2, baseDelayMs: 10` — reject с сообщением `/Overpass/`, вызовов 2, `sleep` с `[10]`; успешный ответ без `elements` (например `{ remark: 'busy' }`) считается неудачей.
- `assembleRings`: один замкнутый сегмент → одно кольцо; три открытых сегмента, перемешанные и один развёрнутый, → одно кольцо со всеми точками; две разрозненные петли → два кольца; незамкнутая цепочка → кольцо замыкается добавлением первой точки в конец.
- `clipRingToRect`: кольцо, целиком накрывающее `BBOX`, обрезается до прямоугольника (площадь по формуле шнуровки = площади bbox); кольцо внутри bbox не меняется; полностью снаружи → пустой массив.
- `toVillageData` на синтетическом `raw`: дом с `addr:street="Октябрьская улица"`, `addr:housenumber="183"` → `address === 'Октябрьская улица, 183'`, кольцо замкнуто; relation с двумя outer-сегментами собирается в замкнутое кольцо и обрезается по `BBOX`; `waterway=stream` попадает в `streams`; `highway=residential` — в `roads`; `bbox === [BBOX.south, BBOX.west, BBOX.north, BBOX.east]`.

- [ ] **Step 2: Запустить тесты — убедиться, что падают**

Run: `npx vitest run tests/fetch-lib.test.ts` → FAIL (модуль `scripts/lib.ts` не найден).

- [ ] **Step 3: Реализовать `src/model/types.ts` и `scripts/lib.ts`**

Точные запросы `QUERIES` (bbox — литералом `55.052,46.378,55.090,46.440`):
```
buildings: [out:json][timeout:60];way["building"](55.052,46.378,55.090,46.440);out geom;
roads:     [out:json][timeout:60];way["highway"](55.052,46.378,55.090,46.440);out geom;
water:     [out:json][timeout:60];(way["natural"="water"](55.052,46.378,55.090,46.440);relation["natural"="water"](55.052,46.378,55.090,46.440);relation(3471037);way["waterway"="stream"](55.052,46.378,55.090,46.440););out geom;
```

Правила:
- `fetchOverpass`: POST на `OVERPASS_URL`, тело `'data=' + encodeURIComponent(query)`, заголовок `Content-Type: application/x-www-form-urlencoded`. По умолчанию `retries = 6`, `baseDelayMs = 3000`, `sleep = (ms) => new Promise(r => setTimeout(r, ms))`. Неудача попытки — исключение fetch, `!res.ok`, невалидный JSON или отсутствие массива `elements`. Перед попыткой `i` (с 0) после неудачи — `sleep(baseDelayMs * 2 ** i)`; после последней — `throw new Error('Overpass request failed after N attempts: ...')`.
- `assembleRings`: сегменты — массивы `[lat, lon]`; конец одного совпадает с началом/концом другого при точном равенстве координат; цепочка наращивается с обоих концов; незамкнутая цепочка замыкается копией первой точки.
- `clipRingToRect`: алгоритм Сазерленда—Ходжмана по четырём границам `lat/lon`; на выходе кольцо замкнуто (последняя точка = первой) либо `[]`.
- `toVillageData`: `buildings` — ways с `tags.building`, `geometry` → `[lat, lon]`, кольцо замыкается, берутся только контуры с ≥ 4 точками после замыкания; `kind = tags.building`, `name`, `address = [addr:street, addr:housenumber].filter(Boolean).join(', ') || undefined`. `roads` — ways с `highway`, `line` ≥ 2 точек. `waterAreas`: ways с `natural=water` → `{ id: 'way/<id>', rings: [ring] }`; relations с `natural=water` → outer-сегменты через `assembleRings`, каждое кольцо через `clipRingToRect`, id `'relation/<id>'`, inner игнорируются. `streams` — ways с `waterway=stream`.

- [ ] **Step 4: Запустить тесты — зелёные**

Run: `npx vitest run tests/fetch-lib.test.ts` → PASS.

- [ ] **Step 5: Написать `scripts/fetch-data.ts`**

Поведение: флаг `--from-raw` — читать `data/raw/{buildings,roads,water}.json` и только пересобрать `src/data/village.json`. Без флага — три запроса `fetchOverpass(QUERIES.*)` последовательно с паузой 2 с, записать ответы в `data/raw/*.json`, и только после успеха всех трёх — `toVillageData(...)` и запись `src/data/village.json`. В конце — сводка счётчиков. Пути — от `new URL('..', import.meta.url)`.

- [ ] **Step 6: Выполнить выгрузку**

Run: `node scripts/fetch-data.ts` (Overpass бывает занят — повторить запуск позже при ошибке).
Expected: созданы `data/raw/*.json` и `src/data/village.json`; в сводке buildings ≥ 290, roads ≥ 30, waterAreas ≥ 5, streams ≥ 1.
При необходимости проверить `node scripts/fetch-data.ts --from-raw` — `village.json` не меняется.

- [ ] **Step 7: Написать `tests/village-data.test.ts` и прогнать**

Проверки на `src/data/village.json` (каст к `VillageData`):
- `buildings.length >= 290`;
- ровно одна церковь: `kind === 'church'`, `name` содержит `'Николая'`, `address === 'Октябрьская улица, 183'`;
- у всех домов кольцо замкнуто, ≥ 4 точек, все координаты конечные числа;
- `roads.length >= 30`, `streams.length >= 1`, `waterAreas.length >= 5`;
- детерминизм: `toVillageData({ buildings: rawBuildings, roads: rawRoads, water: rawWater })` (из `data/raw/*.json`) equals `village`.

Run: `npx vitest run tests/village-data.test.ts` → PASS (при падении — чинить `toVillageData`/выгрузку, не тест).

- [ ] **Step 8: Commit**

```powershell
git add -A
git commit -m "feat: fetch OSM data and build village.json"
```

---

### Task 3: Проекция и геометрия контуров

**Files:**
- Create: `src/geo/project.ts`, `src/geo/geometry.ts`, `tests/project.test.ts`, `tests/geometry.test.ts`

**Interfaces:**
- Consumes: `LatLon`, `Point` из `src/model/types.ts`.
- Produces:
  ```ts
  // src/geo/project.ts
  export const CENTER: { readonly lat: 55.0730777; readonly lon: 46.4077069 };
  export function project(lat: number, lon: number): Point; // [x, z]
  export function projectRing(ring: LatLon[]): Point[];
  // src/geo/geometry.ts
  export interface OrientedRect { center: Point; length: number; width: number; angle: number } // angle ∈ (-π/2, π/2], направление длинной оси (cos angle, sin angle) в XZ
  export function polygonArea(points: Point[]): number; // модуль, м²
  export function polygonCentroid(points: Point[]): Point;
  export function orientedRect(points: Point[]): OrientedRect; // length >= width
  ```

- [ ] **Step 1: Написать падающие тесты `tests/project.test.ts` и `tests/geometry.test.ts`**

`project.test.ts`: центр → `[0, 0]`; `project(CENTER.lat + 0.001, CENTER.lon)` → `z ≈ -111.32`; `project(CENTER.lat, CENTER.lon + 0.001)` → `x ≈ 63.74`; по реальным данным: максимальная площадь среди колец `village.waterAreas` (через `projectRing` + `polygonArea`) > 100 000 м² (это Сура).

`geometry.test.ts`: площадь прямоугольника 10×6 = 60 (и для замкнутого, и для открытого кольца); центроид прямоугольника `(0,0)-(10,6)` = `(5,3)`; `orientedRect` прямоугольника 10×6: `length≈10, width≈6, angle≈0`, `center≈(5,3)`; повёрнутого на 30°: `angle≈π/6`; Г-образный контур `[(0,0),(8,0),(8,3),(4,3),(4,6),(0,6)]`: `length≈8, width≈6`, площадь прямоугольника ≈ 48; коллинеарные точки — результат конечный, без NaN.

- [ ] **Step 2: Убедиться, что тесты падают** — `npx vitest run tests/project.test.ts tests/geometry.test.ts` → FAIL.

- [ ] **Step 3: Реализовать `project.ts` и `geometry.ts`**

`project`: `x = (lon - CENTER.lon) * METERS_PER_DEG_LON`, `z = (CENTER.lat - lat) * METERS_PER_DEG_LAT`. `orientedRect`: перебор направлений рёбер (нулевые рёбра пропускаются), проекция точек на `u = (cosθ, sinθ)` и `v = (-sinθ, cosθ)`, выбор минимальной площади; длинная сторона — `angle`, нормализация в `(-π/2, π/2]`; центр — середина описанного прямоугольника.

- [ ] **Step 4: Тесты зелёные** — `npx vitest run tests/project.test.ts tests/geometry.test.ts` → PASS.

- [ ] **Step 5: Commit**

```powershell
git add -A
git commit -m "feat: local projection and footprint geometry helpers"
```

---

### Task 4: Стиль домов и ширина дорог

**Files:**
- Create: `src/model/style.ts`, `tests/style.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface HouseStyle { wallColor: string; roofColor: string; eaveHeight: number; roofPitch: number }
  export const WALL_COLORS: readonly string[]; // 8 цветов, например ['#c9b28a','#b89b72','#a8845c','#d7cbb8','#c2a27c','#9c8a74','#bfa98e','#d8d2c8']
  export const ROOF_COLORS: readonly string[]; // 8 цветов, например ['#7c7f83','#8a4b3c','#6b4f3a','#4f6b52','#3f5d78','#5a4636','#9a5b45','#6e7a7f']
  export function hashId(id: number): number; // uint32
  export function houseStyle(id: number, footprintAreaM2: number): HouseStyle;
  export function roadWidth(highway: string): number;
  export function hexToLinearRgb(hex: string): [number, number, number]; // через THREE.Color
  ```

- [ ] **Step 1: Написать падающий `tests/style.test.ts`**

Проверки: `houseStyle` детерминирован (два вызова равны, id 1..1000 → цвета из палитр, `roofPitch` в `[0.5, 0.74]`, hex-строки); пороги высоты: `39 → 2.2`, `40 → 3.0`, `180 → 3.0`, `181 → 5.8`; `roadWidth`: `tertiary 7`, `unclassified 5.5`, `residential 5`, `service 3.5`, `track 2.5`, неизвестное → `4`; `hexToLinearRgb('#ffffff') → [1,1,1]`, `'#000000' → [0,0,0]`.

- [ ] **Step 2: Убедиться, что падает** — `npx vitest run tests/style.test.ts` → FAIL.

- [ ] **Step 3: Реализовать `style.ts`**

`hashId`: `x = (id >>> 0) || 1; x ^= x >>> 16; x = Math.imul(x, 0x7feb352d); x ^= x >>> 15; x = Math.imul(x, 0x846ca68b); x ^= x >>> 16; return x >>> 0;`.
`houseStyle`: `wallColor = WALL_COLORS[h % 8]`, `roofColor = ROOF_COLORS[(h >>> 8) % 8]`, `roofPitch = 0.5 + ((h >>> 16) % 4) * 0.08`, `eaveHeight = area < 40 ? 2.2 : area > 180 ? 5.8 : 3.0`.

- [ ] **Step 4: Тесты зелёные** — `npx vitest run tests/style.test.ts` → PASS.

- [ ] **Step 5: Commit**

```powershell
git add -A
git commit -m "feat: deterministic house styles and road widths"
```

---

### Task 5: Геометрия дома и слияние мешей

**Files:**
- Create: `src/model/merge.ts`, `src/model/house.ts`, `tests/merge.test.ts`, `tests/house.test.ts`

**Interfaces:**
- Consumes: `Point`, `OrientedRect`, `orientedRect`, `HouseStyle`, `hexToLinearRgb`.
- Produces:
  ```ts
  // src/model/merge.ts
  export interface TriangleSoup { positions: number[]; colors: number[] } // positions xyz; colors rgb, длины равны
  export interface FaceRange { start: number; count: number } // в треугольниках
  export interface MergedGeometry { positions: Float32Array; colors: Float32Array; ranges: FaceRange[] }
  export function mergeTriangles(parts: TriangleSoup[]): MergedGeometry;
  export function findBuildingIndex(ranges: FaceRange[], faceIndex: number): number; // -1, если не найдено
  // src/model/house.ts
  export const OVERHANG = 0.4;
  export interface HousePlan { rect: OrientedRect; eaveHeight: number; ridgeHeight: number; overhang: number; roofPitch: number }
  export function planHouse(footprint: Point[], style: HouseStyle): HousePlan; // footprint — открытое кольцо без повтора последней точки
  export function buildHouseParts(footprint: Point[], style: HouseStyle): { plan: HousePlan; walls: TriangleSoup; roof: TriangleSoup };
  ```

- [ ] **Step 1: Написать падающие тесты**

`tests/merge.test.ts`: слияние частей из 2 и 1 треугольника → `ranges = [{start:0,count:2},{start:2,count:1}]`, массивы конкатенированы; `findBuildingIndex`: faceIndex 0→0, 1→0, 2→1, 3→-1, -1→-1, пустой список → -1.
`tests/house.test.ts`:
- прямоугольник 10×6 `[(0,0),(10,0),(10,6),(0,6)]`: `plan.rect.length≈10, width≈6, |angle|≈0`; `ridgeHeight === eaveHeight + (3 + 0.4) * roofPitch`; стен 8 треугольников (`2 * 4`), крыши 6; границы геометрии: `y ∈ [0, ridgeHeight]` (точно), `x ∈ [-0.4, 10.4]`, `z ∈ [-0.4, 6.4]`;
- повёрнутый на 30° прямоугольник: `yMax ≈ ridgeHeight`;
- Г-образный контур: результат конечный, крыша — 6 треугольников;
- все реальные дома из `village.json` (кроме церкви): `projectRing` без замыкающей точки, `houseStyle(id, polygonArea)`, `buildHouseParts` → все числа конечные, треугольников > 0.

- [ ] **Step 2: Убедиться, что тесты падают** — `npx vitest run tests/merge.test.ts tests/house.test.ts` → FAIL.

- [ ] **Step 3: Реализовать `merge.ts` и `house.ts`**

- `mergeTriangles`: конкатенация без индексов; `count = positions.length / 9` на часть.
- Стены: `2 треугольника на ребро контура` (квадрат от земли `y=0` до `y=eaveHeight`), цвет `wallColor` на все вершины.
- Крыша (6 треугольников, цвет `roofColor`): локальный базис `u = (cos a, sin a)`, `v = (-sin a, cos a)`, `halfL = length/2 + OVERHANG`, `halfW = width/2 + OVERHANG`; конёк `R± = center ± u*halfL` на `y = ridgeHeight`; карнизы в `center ± u*halfL ± v*halfW` на `y = eaveHeight`; два ската (по 2 треугольника) и два треугольных фронтона.
- `planHouse`: `ridgeHeight = style.eaveHeight + (rect.width / 2 + OVERHANG) * style.roofPitch`.

- [ ] **Step 4: Тесты зелёные** — `npx vitest run tests/merge.test.ts tests/house.test.ts` → PASS.

- [ ] **Step 5: Commit**

```powershell
git add -A
git commit -m "feat: procedural house geometry on real footprints"
```

---

### Task 6: Церковь

**Files:**
- Create: `src/model/church.ts`, `tests/church.test.ts`

**Interfaces:**
- Consumes: `Point`, `projectRing`, `orientedRect`, `polygonCentroid`.
- Produces: `export function buildChurch(footprint: Point[]): THREE.Group` — группа уже стоит в центре контура и повёрнута длинной осью по локальной `+X`; материалы `MeshLambertMaterial`; меши с `castShadow = true`.

- [ ] **Step 1: Написать падающий `tests/church.test.ts`**

По реальному контуру церкви из `village.json`: результат — `THREE.Group`; детей-мешей ≥ 4; все координаты геометрий конечные; высота `Box3` (`max.y - min.y`) в `[32, 42]`; горизонтальная диагональ ≥ 40 м; `group.position.x/z ≈ polygonCentroid(footprint)`; `Math.abs(Math.sin(-group.rotation.y - orientedRect(footprint).angle)) < 1e-6`; есть материалы цветов `#d9b44a` (купола) и светлых стен.

- [ ] **Step 2: Убедиться, что падает** — `npx vitest run tests/church.test.ts` → FAIL.

- [ ] **Step 3: Реализовать `buildChurch`**

Локальный масштаб по данным из spec: общая длина ~44 м (от `x=-22` до `x=+22`), ширина 14.3 м, колокольня 6×6 м у западного конца (−X) с шатром и главкой до `y ≈ 32–36`, основной объём с двускатной крышей, апсида у восточного конца (+X), барабан с золотым куполом над нефом. Цвета: стены `#f4f1ea`, кровля `#6f7d70`, купола `#d9b44a`. Композицию в этих габаритах строитель волен уточнять.

- [ ] **Step 4: Тесты зелёные** — `npx vitest run tests/church.test.ts` → PASS.

- [ ] **Step 5: Commit**

```powershell
git add -A
git commit -m "feat: stylised church model"
```

---

### Task 7: Сборка села

**Files:**
- Create: `src/model/village.ts`, `tests/village.test.ts`

**Interfaces:**
- Consumes: всё из `types.ts`, `projectRing`, `polygonArea`, `houseStyle`, `roadWidth`, `buildHouseParts`, `mergeTriangles`, `findBuildingIndex`, `buildChurch`.
- Produces:
  ```ts
  export const GROUND_SIZE = 3200;
  export const WATER_Y = 0.05;
  export const ROAD_Y = 0.03;
  export interface VillageModel {
    group: THREE.Group;
    walls: THREE.Mesh;            // name = 'walls', vertexColors, DoubleSide
    roofs: THREE.Mesh;            // name = 'roofs', vertexColors, DoubleSide
    church: THREE.Group | null;
    buildings: BuildingData[];    // дома без церкви, в порядке слияния
    wallRanges: FaceRange[];
    roofRanges: FaceRange[];
    resolvePick(hit: THREE.Intersection): BuildingData | null;
  }
  export function buildVillage(data: VillageData): VillageModel;
  ```

- [ ] **Step 1: Написать падающий `tests/village.test.ts`**

По реальному `village.json`: `buildings.length === число домов без церкви`; `wallRanges.length === roofRanges.length === buildings.length`; у крыш каждый диапазон — 6 треугольников, сумма `count` = `roofs.geometry.attributes.position.count / 3`; `resolvePick` с фиктивным пересечением `{ object: walls, faceIndex: wallRanges[3].start }` → `buildings[3]`, `{ object: roofs, faceIndex: roofRanges[7].start + 1 }` → `buildings[7]`, меш церкви → здание с `kind === 'church'`, посторонний объект → `null`; в группе есть земля (`name === 'ground'`), дороги (`'roads'`), вода (`'water:*'`); есть водный меш с размахом bounding box > 500 м (Сура); все геометрии конечные.

- [ ] **Step 2: Убедиться, что падает** — `npx vitest run tests/village.test.ts` → FAIL.

- [ ] **Step 3: Реализовать `buildVillage`**

- Земля: `PlaneGeometry(GROUND_SIZE, GROUND_SIZE)` с `rotateX(-π/2)`, цвет `#8ea56d`, `receiveShadow`, `name = 'ground'`.
- Вода: кольца каждой `waterArea` → `THREE.Shape` в координатах `(x, -z)` → `ShapeGeometry` → `rotateX(-π/2)` → `y = WATER_Y`, цвет `#5f93bf`, имя `'water:<id>'`.
- Ручьи: `THREE.Line` по точкам `(x, 0.06, z)`, цвет `#4d86b5`.
- Дороги: ленты шириной `roadWidth(highway)`, смещение вершин по усреднённой нормали, `y = ROAD_Y`, один меш `MeshBasicMaterial({ color: '#b6b0a4', side: THREE.DoubleSide })`, `name = 'roads'`.
- Дома: контур → `projectRing` без замыкающей точки → стиль → `buildHouseParts`; отдельные слияния стен и крыш через `mergeTriangles`; `BufferGeometry` + `Float32BufferAttribute` + `computeVertexNormals()`; `MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide })`; `castShadow = receiveShadow = true`.
- Церковь: `buildChurch`, `userData.building = churchData` на группе и всех дочерних мешах.
- `resolvePick`: по `hit.object === walls/roofs` — `findBuildingIndex` по соответствующему массиву; иначе подъём по `parent` до объекта с `userData.building`; иначе `null`.

- [ ] **Step 4: Тесты зелёные** — `npx vitest run tests/village.test.ts` → PASS.

- [ ] **Step 5: Commit**

```powershell
git add -A
git commit -m "feat: assemble village scene (ground, water, roads, houses, church)"
```

---

### Task 8: Сцена, HUD и первый показ

**Files:**
- Create: `src/scene/createScene.ts`
- Modify: `index.html`, `src/style.css`, `src/main.ts`

**Interfaces:**
- Produces: `export interface Viewer { scene: THREE.Scene; camera: THREE.PerspectiveCamera; renderer: THREE.WebGLRenderer; controls: OrbitControls }` и `export function createViewer(container: HTMLElement): Viewer`.

- [ ] **Step 1: Реализовать `createScene.ts`**

- `isMobile = matchMedia('(pointer: coarse)').matches`; `WebGLRenderer({ antialias: !isMobile })`; `setPixelRatio(min(devicePixelRatio, isMobile ? 1.5 : 2))`; `shadowMap.enabled = !isMobile`, тип `PCFSoftShadowMap`.
- Фон `#cfe0ee`, туман `Fog('#cfe0ee', 2200, 5200)`; `HemisphereLight('#ffffff', '#77835f', 1.1)`; `DirectionalLight('#fff2dc', 2.4)` в `(500, 800, 300)`, тени 2048, ортокамера ±900, near 1, far 3000.
- Камера `PerspectiveCamera(45, aspect, 1, 8000)` в `(-520, 560, 760)`; `OrbitControls`: target `(0, 0, 0)`, `enableDamping`, `dampingFactor 0.08`, `maxPolarAngle Math.PI * 0.48`, `minDistance 25`, `maxDistance 2800`.
- `renderer.setAnimationLoop`: `controls.update(); renderer.render(scene, camera)`. Ресайз по `window resize` + `ResizeObserver` на контейнере.

- [ ] **Step 2: Обновить `index.html` и `src/style.css`**

Разметка: `#app` (контейнер canvas), `<header class="hud">` с `<h1>Сыреси · 3D</h1>`, строками «Порецкий район Чувашии · левый берег Суры» и подсказкой «Вращайте мышью · колесо — масштаб · клик по дому — подробнее», `<aside id="card" hidden></aside>`, `<footer class="attribution">© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a></footer>`.
CSS: `#app` на весь экран (`position: fixed; inset: 0`), canvas блочный, HUD и подпись поверх (`pointer-events: none`), карточка `position: absolute` справа сверху, на ширине ≤ 600px — снизу во всю ширину; системный шрифт.

- [ ] **Step 3: Обновить `src/main.ts`**

```ts
import './style.css';
import villageJson from './data/village.json';
import type { VillageData } from './model/types';
import { createViewer } from './scene/createScene';
import { buildVillage } from './model/village';

const viewer = createViewer(document.getElementById('app')!);
const model = buildVillage(villageJson as unknown as VillageData);
viewer.scene.add(model.group);
```

- [ ] **Step 4: Проверка**

```powershell
npm run typecheck
npm test
npm run build
```
Expected: всё зелёное. Затем `npm run dev` и открыть `http://localhost:5173` в браузере: видна 3D-деревня (домики, церковь, Сура, дороги), HUD и подпись OSM, в консоли нет ошибок; камера вращается и приближается. После остановить dev-сервер.

- [ ] **Step 5: Commit**

```powershell
git add -A
git commit -m "feat: 3D viewer, lighting, HUD and first render of Syresi"
```

---

### Task 9: Карточка дома и выбор кликом

**Files:**
- Create: `src/ui/card.ts`, `src/scene/picking.ts`, `tests/card.test.ts`, `tests/picking.test.ts`
- Modify: `src/main.ts`, `src/style.css`

**Interfaces:**
- Consumes: `Viewer`, `VillageModel`, `BuildingData`.
- Produces:
  ```ts
  export interface CardContent { title: string; lines: string[] }
  export function buildingCardContent(b: BuildingData): CardContent;
  export function createCard(root: HTMLElement): { show(b: BuildingData): void; hide(): void };
  export interface PointerSample { x: number; y: number; time: number }
  export function isTap(down: PointerSample, up: PointerSample, maxDistancePx?: number, maxDurationMs?: number): boolean; // defaults 6, 800
  export function attachPicking(viewer: Viewer, model: VillageModel, onPick: (b: BuildingData | null) => void): void;
  ```

- [ ] **Step 1: Написать падающие тесты**

`tests/card.test.ts`: церковь (name + address) → `title === 'Церковь Николая Чудотворца'`, `lines === ['Октябрьская улица, 183', 'OSM #<id>']`; дом с адресом → `title === адрес`, `lines === ['OSM #<id>']`; дом без адреса → `title === 'Дом'`, `lines === ['OSM #<id>']`.
`tests/picking.test.ts`: `isTap` → сдвиг `(4,3)` за 100 мс = `true`; `(6,0)` за 100 мс = `true`; `(7,0)` = `false`; без сдвига за 900 мс = `false`; `up.time < down.time` → `false`.

- [ ] **Step 2: Убедиться, что тесты падают** — `npx vitest run tests/card.test.ts tests/picking.test.ts` → FAIL.

- [ ] **Step 3: Реализовать `card.ts` и `picking.ts`**

`card.ts`: `buildingCardContent` по правилам из тестов; `createCard` наполняет `root` кнопкой закрытия (`aria-label="Закрыть"`), `<h2>` и `<p class="meta">`, `show`/`hide` переключают `root.hidden`; крестик вызывает `hide()`.
`picking.ts`: `attachPicking` слушает `pointerdown`/`pointerup` на `viewer.renderer.domElement`; если `!isTap` — выход; иначе NDC из координат и `getBoundingClientRect()`, `raycaster.setFromCamera`, `intersectObjects([model.walls, model.roofs, ...(model.church ? [model.church] : [])], true)`; результат — `model.resolvePick(intersects[0])` или `null` при промахе.

- [ ] **Step 4: Подключить в `src/main.ts`**

```ts
const card = createCard(document.getElementById('card')!);
attachPicking(viewer, model, (b) => (b ? card.show(b) : card.hide()));
```

- [ ] **Step 5: Проверка**

`npm run typecheck`, `npm test` — зелёные. В браузере (`npm run dev`): клик по дому открывает карточку с адресом/названием; клик по пустой земле закрывает; вращение камеры мышью карточку не трогает; в эмуляции телефона (390×844) тап открывает карточку, она помещается внизу экрана.

- [ ] **Step 6: Commit**

```powershell
git add -A
git commit -m "feat: building info card and click/tap picking"
```

---

### Task 10: README и финальная проверка

**Files:**
- Create: `README.md`

- [ ] **Step 1: Написать `README.md` (по-русски)**

Разделы: что это (3D-сцена Сыресей, этап 1); команды (`npm install`, `npm run dev`, `npm run build`, `npm test`, `npm run typecheck`, `node scripts/fetch-data.ts`, `node scripts/fetch-data.ts --from-raw`); как открыть собранное (`dist/index.html` двойным кликом); данные © OpenStreetMap contributors (ODbL); краткая структура папок; что дальше (этап 2 — детализация по спутнику и исторические слои); публикация — содержимое `dist/` на любой статический хостинг.

- [ ] **Step 2: Финальная проверка**

```powershell
npm run typecheck
npm test
npm run build
Get-ChildItem dist | Select-Object -ExpandProperty Name
Select-String -Path dist/index.html -Pattern 'assets/'
```
Expected: typecheck чистый; тесты зелёные; в `dist` только `index.html`; ссылок на `assets/` нет.

- [ ] **Step 3: Ручная проверка `file://` и телефона**

Открыть `dist/index.html` двойным кликом (Chrome/Edge): сцена рисуется, ошибок в консоли нет, клик по дому работает. Проверить ширину 390×844 (эмуляция устройства): карточка читаема, тап работает.

- [ ] **Step 4: Commit**

```powershell
git add -A
git commit -m "docs: README and final verification"
```
