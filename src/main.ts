import './style.css';
import * as THREE from 'three';
import villageJson from './data/village.json';
import terrainJson from './data/terrain.json';
import treesJson from './data/trees.json';
import roofsJson from './data/roofs.json';
import roadsJson from './data/roads.json';
import fencesJson from './data/fences.json';
import landuseJson from './data/landuse.json';
import tracksJson from './data/tracks.json';
import labelsJson from './data/labels.json';
import extraBuildingsJson from './data/extra-buildings.json';
import greenhousesJson from './data/greenhouses.json';
import gardensJson from './data/gardens.json';
import yardsJson from './data/yards.json';
import sandJson from './data/sand.json';
import waterJson from './data/water.json';
import workfrontJson from './data/workfront.json';
import { projectRing } from './geo/project';
import { createTerrain, type TerrainData } from './geo/terrain';
import type { FenceData } from './model/fences';
import type { ExtraBuildingData, GreenhouseData } from './model/extras';
import type { LanduseData } from './model/landuse';
import type { PatchData } from './model/patches';
import { mergeWaterAreas, type ExtraWaterData } from './model/water';
import type { TrackData } from './model/tracks';
import type { TreeData } from './model/trees';
import type { VillageData } from './model/types';
import { buildWorkfrontMarker, focusWorkfront, type WorkfrontData } from './model/workfront';
import {
  buildVillage,
  type RoadSurfaceData,
  type RoadWidthData,
  type RoofData,
} from './model/village';
import { createViewer, frameVillage, setView, type ViewName } from './scene/createScene';
import { attachPicking } from './scene/picking';
import { createCard } from './ui/card';
import { createNotes } from './ui/notes';
import { createLabels, type LabelData } from './scene/labels';
import { createWalkWorld } from './game/world';
import { createWalkMode } from './game/walk';

const data = mergeWaterAreas(villageJson as unknown as VillageData, waterJson as unknown as ExtraWaterData);
const terrain = createTerrain(terrainJson as unknown as TerrainData);
const viewer = createViewer(document.getElementById('app')!);
const trees = treesJson as unknown as TreeData;
const details = {
  roofs: roofsJson as unknown as RoofData,
  roadWidths: roadsJson as unknown as RoadWidthData,
  roadSurfaces: roadsJson as unknown as RoadSurfaceData,
  tracks: tracksJson as unknown as TrackData,
  fences: fencesJson as unknown as FenceData,
  landuse: landuseJson as unknown as LanduseData,
  extraBuildings: extraBuildingsJson as unknown as ExtraBuildingData,
  greenhouses: greenhousesJson as unknown as GreenhouseData,
  gardens: gardensJson as unknown as PatchData,
  yards: yardsJson as unknown as PatchData,
  sand: sandJson as unknown as PatchData,
};
const model = buildVillage(data, terrain, trees, details);
viewer.scene.add(model.group);

// Start flag, sweep arrow and current square of the Google-z19 retrace.
const workfront = workfrontJson as unknown as WorkfrontData;
viewer.scene.add(buildWorkfrontMarker(workfront, terrain));

const walkWorld = createWalkWorld({
  terrain,
  village: data,
  roadWidths: details.roadWidths,
  tracks: details.tracks,
  fences: details.fences,
  trees: trees.trees,
  extraBuildings: details.extraBuildings,
  greenhouses: details.greenhouses,
});

// The start view frames the village itself (inside the official boundary box);
// the few outlying clusters in the data rectangle stay outside the first frame.
const framePoints = data.buildings
  .filter((b) => b.ring.every(([lat, lon]) => lat >= 55.06 && lat <= 55.0825 && lon >= 46.389 && lon <= 46.427))
  .flatMap((b) =>
    projectRing(b.ring).map(([x, z]) => new THREE.Vector3(x, terrain.heightAt(x, z), z)),
  );
frameVillage(viewer, framePoints);

const card = createCard(document.getElementById('card')!);
const notes = createNotes(viewer, model);
attachPicking(viewer, model, (b) => (b ? card.show(b) : card.hide()), () => !notes.active);
const noteButton = document.querySelector<HTMLButtonElement>('[data-mode="note"]');
const syncNoteButton = (): void => {
  noteButton?.classList.toggle('active', notes.active);
  noteButton?.setAttribute('aria-pressed', String(notes.active));
};

const labels = createLabels(document.body, labelsJson as unknown as LabelData, terrain, [
  model.walls,
  model.roofs,
  ...(model.church ? [model.church] : []),
  ...(model.extras ? [model.extras] : []),
]);
viewer.onFrame.push((v) => labels.update(v));
const labelsButton = document.querySelector<HTMLButtonElement>('[data-layer="labels"]');
if (labelsButton) {
  labelsButton.addEventListener('click', () => {
    labels.setVisible(!labels.visible);
    labelsButton.setAttribute('aria-pressed', String(labels.visible));
    labelsButton.classList.toggle('active', labels.visible);
  });
  labelsButton.setAttribute('aria-pressed', 'true');
  labelsButton.classList.add('active');
}
window.addEventListener('keydown', (e) => {
  if (e.key === 'l' || e.key === 'L' || e.key === 'д' || e.key === 'Д') {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    labelsButton?.click();
  }
});

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-view]')) {
  button.addEventListener('click', () => {
    if (walk.active) {
      walk.setActive(false);
      syncWalkButton();
    }
    card.hide();
    if (button.dataset.view === 'workfront') {
      focusWorkfront(viewer, terrain, workfront);
      return;
    }
    setView(viewer, button.dataset.view as ViewName);
  });
}

// --- Walking mode ----------------------------------------------------------
const walk = createWalkMode({
  viewer,
  world: walkWorld,
  pois: (labelsJson as unknown as LabelData).labels
    .filter((l) => l.kind === 'poi')
    .map((l) => ({ id: l.id, text: l.text, x: l.x, z: l.z })),
  onEnter: () => card.hide(),
});
viewer.onFrame.push(() => walk.update());

const walkButton = document.querySelector<HTMLButtonElement>('[data-mode="walk"]');
const syncWalkButton = (): void => {
  walkButton?.classList.toggle('active', walk.active);
  walkButton?.setAttribute('aria-pressed', String(walk.active));
  if (walkButton) walkButton.title = walk.active ? 'Вернуться к карте (клавиша G)' : 'Пойти по селу пешком (клавиша G)';
};
walkButton?.addEventListener('click', () => {
  walk.toggle();
  syncWalkButton();
  walkButton.blur();
});
const toggleWalk = (): void => {
  walk.toggle();
  syncWalkButton();
};

// Debug/inspection hook: lets tooling and the browser console read or move the
// camera and inspect the built model without touching the UI.
(window as unknown as { __syresi?: unknown }).__syresi = { viewer, model, terrain, data, walk, walkWorld, workfront };

window.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
  const key = e.key.toLowerCase();
  if (key === 'g' || key === 'п') toggleWalk();
});

const toggleNotes = (): void => {
  if (!notes.active && walk.active) {
    walk.setActive(false);
    syncWalkButton();
  }
  notes.toggle();
  syncNoteButton();
  if (notes.active) card.hide();
};
if (noteButton) {
  noteButton.addEventListener('click', () => {
    toggleNotes();
    noteButton.blur();
  });
  syncNoteButton();
}
window.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
  const key = e.key.toLowerCase();
  if (key === 'n' || key === 'т') toggleNotes();
});
