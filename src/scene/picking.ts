import * as THREE from 'three';
import type { BuildingData } from '../model/types.ts';
import type { VillageModel } from '../model/village.ts';
import type { Viewer } from './createScene.ts';

export interface PointerSample {
  x: number;
  y: number;
  time: number;
}

export function isTap(
  down: PointerSample,
  up: PointerSample,
  maxDistancePx = 6,
  maxDurationMs = 800,
): boolean {
  const dt = up.time - down.time;
  if (dt < 0 || dt > maxDurationMs) return false;
  return Math.hypot(up.x - down.x, up.y - down.y) <= maxDistancePx;
}

// Picks a building on a short click/tap; camera drags are ignored.
export function attachPicking(
  viewer: Viewer,
  model: VillageModel,
  onPick: (b: BuildingData | null) => void,
): void {
  const el = viewer.renderer.domElement;
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let down: PointerSample | null = null;

  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) {
      down = null;
      return;
    }
    down = { x: e.clientX, y: e.clientY, time: performance.now() };
  });

  el.addEventListener('pointerup', (e) => {
    if (!down) return;
    const up: PointerSample = { x: e.clientX, y: e.clientY, time: performance.now() };
    const tap = isTap(down, up);
    down = null;
    if (!tap) return;

    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    ndc.set(
      ((up.x - rect.left) / rect.width) * 2 - 1,
      -((up.y - rect.top) / rect.height) * 2 + 1,
    );
    raycaster.setFromCamera(ndc, viewer.camera);

    const targets: THREE.Object3D[] = [model.walls, model.roofs];
    if (model.church) targets.push(model.church);
    const hits = raycaster.intersectObjects(targets, true);
    onPick(hits.length > 0 ? model.resolvePick(hits[0]) : null);
  });

  el.addEventListener('pointercancel', () => {
    down = null;
  });
}
