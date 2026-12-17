import './style.css';
import villageJson from './data/village.json';
import type { VillageData } from './model/types';
import { buildVillage } from './model/village';
import { createViewer, setView, type ViewName } from './scene/createScene';
import { attachPicking } from './scene/picking';
import { createCard } from './ui/card';

const viewer = createViewer(document.getElementById('app')!);
const model = buildVillage(villageJson as unknown as VillageData);
viewer.scene.add(model.group);

const card = createCard(document.getElementById('card')!);
attachPicking(viewer, model, (b) => (b ? card.show(b) : card.hide()));

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-view]')) {
  button.addEventListener('click', () => {
    card.hide();
    setView(viewer, button.dataset.view as ViewName);
  });
}
