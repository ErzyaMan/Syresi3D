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
  enabled?: () => boolean,
): void {
  const el = viewer.renderer.domElement;
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  // Track every active pointer so that a two-finger pinch never counts as a tap.
  const active = new Map<number, PointerSample>();
  let down: (PointerSample & { id: number }) | null = null;
  let multiTouch = false;

  el.addEventListener('pointerdown', (e) => {
    if (viewer.walking || (enabled && !enabled())) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const sample: PointerSample = { x: e.clientX, y: e.clientY, time: performance.now() };
    active.set(e.pointerId, sample);
    if (active.size === 1) {
      down = { ...sample, id: e.pointerId };
      multiTouch = false;
    } else {
      multiTouch = true;
      down = null;
    }
  });

  el.addEventListener('pointerup', (e) => {
    active.delete(e.pointerId);
    if (viewer.walking || (enabled && !enabled())) {
      down = null;
      if (active.size === 0) multiTouch = false;
      return;
    }
    const candidate = down;
    if (multiTouch || !candidate || candidate.id !== e.pointerId) {
      if (active.size === 0) {
        multiTouch = false;
        down = null;
      }
      return;
    }
    const up: PointerSample = { x: e.clientX, y: e.clientY, time: performance.now() };
    const tap = isTap(candidate, up);
    down = null;
    if (active.size === 0) multiTouch = false;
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

  el.addEventListener('pointercancel', (e) => {
    active.delete(e.pointerId);
    down = null;
    if (active.size === 0) multiTouch = false;
  });
}
