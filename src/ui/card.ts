import type { BuildingData } from '../model/types.ts';

export interface CardContent {
  title: string;
  lines: string[];
}

export function buildingCardContent(b: BuildingData): CardContent {
  const lines: string[] = [];
  let title: string;
  if (b.name) {
    title = b.name;
    if (b.address) lines.push(b.address);
  } else if (b.address) {
    title = b.address;
  } else {
    title = 'Дом';
  }
  lines.push(`OSM #${b.id}`);
  return { title, lines };
}

export interface Card {
  show(b: BuildingData): void;
  hide(): void;
}

export function createCard(root: HTMLElement): Card {
  root.innerHTML = '';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'close';
  close.setAttribute('aria-label', 'Закрыть');
  close.textContent = '×';

  const title = document.createElement('h2');
  const meta = document.createElement('p');
  meta.className = 'meta';

  root.append(close, title, meta);

  const hide = () => {
    root.hidden = true;
  };
  close.addEventListener('click', hide);

  return {
    show(b: BuildingData) {
      const content = buildingCardContent(b);
      title.textContent = content.title;
      meta.textContent = '';
      content.lines.forEach((line, i) => {
        if (i > 0) meta.appendChild(document.createElement('br'));
        meta.appendChild(document.createTextNode(line));
      });
      root.hidden = false;
    },
    hide,
  };
}
