import * as THREE from 'three';
import type { Viewer } from './createScene.ts';

export type LabelKind = 'place' | 'street' | 'river' | 'stream' | 'lake' | 'poi';

export interface LabelDef {
  id: string;
  kind: LabelKind;
  text: string;
  x: number;
  z: number;
  line?: [number, number][];
  frac?: number;
  minDist?: number;
  maxDist?: number;
  priority?: number;
  size?: 'small' | 'normal' | 'large';
}

export interface LabelData {
  source: string;
  labels: LabelDef[];
}

export interface LabelLayer {
  element: HTMLElement;
  visible: boolean;
  setVisible(visible: boolean): void;
  update(viewer: Viewer): void;
  dispose(): void;
}

interface Entry {
  def: LabelDef;
  el: HTMLDivElement;
  anchor: [number, number];
  lineAngle: number | null; // world XZ tangent angle for street labels
  yOffset: number;
  width: number;
  height: number;
  priority: number;
  occluded: boolean;
}

const Y_OFFSET: Record<LabelKind, number> = {
  place: 42,
  poi: 34,
  street: 3,
  river: 2,
  lake: 2,
  stream: 1.5,
};

export const MIN_LABEL_ZOOM = 1900; // streets only make sense once closer than this

function anchorOn(def: LabelDef): { x: number; z: number; angle: number | null } {
  if (def.line && def.line.length >= 2) {
    const frac = def.frac ?? 0.5;
    let total = 0;
    const segLens: number[] = [];
    for (let i = 0; i < def.line.length - 1; i++) {
      const len = Math.hypot(def.line[i + 1][0] - def.line[i][0], def.line[i + 1][1] - def.line[i][1]);
      segLens.push(len);
      total += len;
    }
    let target = Math.max(0, Math.min(1, frac)) * total;
    let acc = 0;
    for (let i = 0; i < segLens.length; i++) {
      const len = segLens[i];
      if (len > 1e-6 && acc + len >= target) {
        const t = (target - acc) / len;
        const dx = def.line[i + 1][0] - def.line[i][0];
        const dz = def.line[i + 1][1] - def.line[i][1];
        return {
          x: def.line[i][0] + dx * t,
          z: def.line[i][1] + dz * t,
          angle: Math.atan2(dz, dx),
        };
      }
      acc += len;
    }
  }
  return { x: def.x, z: def.z, angle: null };
}

/**
 * HTML overlay with names of rivers, lakes, streets and landmarks. Labels are
 * projected from world coordinates every frame, fade out with distance, rotate
 * along streets and are decluttered by priority so they never pile up.
 */
export function createLabels(
  container: HTMLElement,
  data: LabelData,
  terrain: { heightAt(x: number, z: number): number },
  occluders: THREE.Object3D[] = [],
): LabelLayer {
  const root = document.createElement('div');
  root.className = 'labels';
  root.setAttribute('aria-hidden', 'true');
  container.appendChild(root);

  const entries: Entry[] = data.labels.map((def) => {
    const el = document.createElement('div');
    el.className = `label label-${def.kind}${def.size === 'large' ? ' label-large' : def.size === 'small' ? ' label-small' : ''}`;
    el.textContent = def.text;
    root.appendChild(el);
    const anchor = anchorOn(def);
    return {
      def,
      el,
      anchor: [anchor.x, anchor.z],
      lineAngle: anchor.angle,
      yOffset: Y_OFFSET[def.kind] ?? 2,
      width: 0,
      height: 0,
      priority: def.priority ?? 10,
      occluded: false,
    };
  });

  // Measure label sizes once (font sizes are fixed by CSS).
  for (const e of entries) {
    e.width = e.el.offsetWidth || e.def.text.length * 8;
    e.height = e.el.offsetHeight || 16;
  }

  const v = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const anchorWorld = new THREE.Vector3();
  const rayDir = new THREE.Vector3();
  const raycaster = new THREE.Raycaster();
  let frame = 0;
  const layer: LabelLayer = {
    element: root,
    visible: true,
    setVisible(visible: boolean) {
      layer.visible = visible;
      root.style.display = visible ? '' : 'none';
    },
    update(viewer: Viewer) {
      if (!layer.visible) return;
      const { camera } = viewer;
      camera.updateMatrixWorld();
      const w = root.clientWidth || window.innerWidth;
      const h = root.clientHeight || window.innerHeight;
      frame++;
      const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];
      const order = [...entries].sort((a, b) => b.priority - a.priority);
      for (const e of order) {
        const { def } = e;
        const worldY = terrain.heightAt(e.anchor[0], e.anchor[1]) + e.yOffset;
        v.set(e.anchor[0], worldY, e.anchor[1]);
        const dist = camera.position.distanceTo(v);
        const maxDist = def.maxDist ?? 4000;
        const minDist = def.minDist ?? 0;
        // Occlusion by buildings is refreshed at a low rate (one label batch
        // per frame) so distant clutter behind houses disappears cheaply.
        if (occluders.length > 0 && dist <= maxDist && dist >= minDist && frame % 10 === e.priority % 10) {
          anchorWorld.copy(v);
          rayDir.copy(v).sub(camera.position);
          const len = rayDir.length();
          rayDir.divideScalar(len || 1);
          raycaster.set(camera.position, rayDir);
          raycaster.near = 0.5;
          raycaster.far = Math.max(0.6, len - 2.5);
          e.occluded = raycaster.intersectObjects(occluders, true).length > 0;
        }
        v.project(camera);
        let show =
          v.z < 1 &&
          dist >= minDist &&
          dist <= maxDist &&
          !e.occluded &&
          Math.abs(v.x) < 1.08 &&
          Math.abs(v.y) < 1.08;
        const sx = (v.x * 0.5 + 0.5) * w;
        const sy = (-v.y * 0.5 + 0.5) * h;
        let angle = 0;
        if (show && e.lineAngle !== null) {
          // Screen-space direction of the street tangent.
          const dx = Math.cos(e.lineAngle) * 10;
          const dz = Math.sin(e.lineAngle) * 10;
          v2.set(e.anchor[0] + dx, worldY, e.anchor[1] + dz).project(camera);
          const ax = (v2.x * 0.5 + 0.5) * w;
          const ay = (-v2.y * 0.5 + 0.5) * h;
          angle = Math.atan2(ay - sy, ax - sx);
          if (angle > Math.PI / 2) angle -= Math.PI;
          if (angle <= -Math.PI / 2) angle += Math.PI;
        }
        // Clip against already placed labels (higher priority wins).
        if (show) {
          const cos = Math.abs(Math.cos(angle));
          const sin = Math.abs(Math.sin(angle));
          const bw = e.width * cos + e.height * sin;
          const bh = e.width * sin + e.height * cos;
          const box = { x0: sx - bw / 2 - 4, y0: sy - bh / 2 - 2, x1: sx + bw / 2 + 4, y1: sy + bh / 2 + 2 };
          if (placed.some((p) => box.x0 < p.x1 && box.x1 > p.x0 && box.y0 < p.y1 && box.y1 > p.y0)) {
            show = false;
          } else {
            placed.push(box);
          }
        }
        if (!show) {
          if (e.el.style.display !== 'none') e.el.style.display = 'none';
          continue;
        }
        const fadeStart = maxDist * 0.72;
        const opacity = dist <= fadeStart ? 1 : Math.max(0.25, 1 - (dist - fadeStart) / (maxDist - fadeStart));
        e.el.style.display = '';
        e.el.style.left = `${sx.toFixed(1)}px`;
        e.el.style.top = `${sy.toFixed(1)}px`;
        e.el.style.opacity = opacity.toFixed(2);
        e.el.style.transform =
          e.lineAngle !== null
            ? `translate(-50%, -50%) rotate(${angle.toFixed(3)}rad)`
            : 'translate(-50%, -50%)';
      }
    },
    dispose() {
      root.remove();
    },
  };
  return layer;
}
