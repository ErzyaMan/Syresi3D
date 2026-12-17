import './style.css';
import * as THREE from 'three';
import villageJson from './data/village.json';
import { projectRing } from './geo/project';
import type { VillageData } from './model/types';
import { buildVillage } from './model/village';
import { createViewer, frameVillage, setView, type ViewName } from './scene/createScene';
import { attachPicking } from './scene/picking';
import { createCard } from './ui/card';

const data = villageJson as unknown as VillageData;
const viewer = createViewer(document.getElementById('app')!);
const model = buildVillage(data);
viewer.scene.add(model.group);

// The start view frames the village itself (inside the official boundary box);
// the few outlying clusters in the data rectangle stay outside the first frame.
const framePoints = data.buildings
  .filter((b) => b.ring.every(([lat, lon]) => lat >= 55.06 && lat <= 55.0825 && lon >= 46.389 && lon <= 46.427))
  .flatMap((b) => projectRing(b.ring).map(([x, z]) => new THREE.Vector3(x, 0, z)));
frameVillage(viewer, framePoints);

const card = createCard(document.getElementById('card')!);
attachPicking(viewer, model, (b) => (b ? card.show(b) : card.hide()));

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-view]')) {
  button.addEventListener('click', () => {
    card.hide();
    setView(viewer, button.dataset.view as ViewName);
  });
}
