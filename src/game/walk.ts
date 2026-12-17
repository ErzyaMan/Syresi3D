import * as THREE from 'three';
import type { Viewer } from '../scene/createScene.ts';
import { createCharacter, type Character } from './character.ts';
import {
  createPlayer,
  PLAYER_EYE,
  stepPlayer,
  type PlayerCommand,
  type PlayerState,
} from './player.ts';
import type { WalkWorld } from './world.ts';

export interface WalkPoi {
  id: string;
  text: string;
  x: number;
  z: number;
}

export interface WalkModeOptions {
  viewer: Viewer;
  world: WalkWorld;
  spawn?: { x: number; z: number; facing?: number };
  pois?: WalkPoi[]; // landmarks shown as a compass strip of nearest hints
  onEnter?: () => void;
  onExit?: () => void;
}

export interface WalkMode {
  readonly active: boolean;
  readonly player: PlayerState;
  readonly world: WalkWorld;
  setActive(active: boolean): void;
  toggle(): void;
  teleport(x: number, z: number, facing?: number): void;
  update(): void;
  dispose(): void;
}

const SPAWN = { x: 496, z: 287, facing: Math.atan2(506 - 496, 320 - 287) };
const CAM_MIN = 2.0;
const CAM_MAX = 14;
const CAM_DEFAULT = 5.5;
const PITCH_MIN = -0.35;
const PITCH_MAX = 1.2;
const LOOK_SENS = 0.0024;
const JOY_RADIUS = 44;

/**
 * Third-person walking mode: WASD/arrows + mouse look (pointer lock), Shift to
 * run, Space to jump, wheel to zoom; on touch a left joystick, right-side swipe
 * and a jump button. The camera follows the character and pulls in when a
 * building or the terrain would block the view.
 */
export function createWalkMode(options: WalkModeOptions): WalkMode {
  const { viewer, world } = options;
  const canvas = viewer.renderer.domElement;
  const camera = viewer.camera;
  const scene = viewer.scene;
  const spawn = options.spawn ?? SPAWN;

  const character: Character = createCharacter();
  character.group.visible = false;
  scene.add(character.group);

  const player = createPlayer(spawn.x, spawn.z, world, spawn.facing ?? 0);
  const isTouch = window.matchMedia('(pointer: coarse)').matches;
  document.body.classList.toggle('touch', isTouch);

  let active = false;
  let yaw = (spawn.facing ?? 0) + Math.PI;
  let pitch = 0.3;
  let camDist = CAM_DEFAULT;
  let effDist = CAM_DEFAULT;
  let lastTime = 0;
  let saved: { pos: THREE.Vector3; target: THREE.Vector3; near: number; fov: number } | null = null;

  // --- Input state ---------------------------------------------------------
  const keys = new Set<string>();
  const joy = { x: 0, y: 0, pointerId: -1 }; // y positive = forward
  const look = { pointerId: -1, x: 0, y: 0 };
  let touchJump = false;

  const hints = document.getElementById('walk-hints');
  const poiBar = document.getElementById('walk-poi');
  const touchControls = document.getElementById('touch-controls');
  const joystick = document.getElementById('joystick');
  const knob = document.getElementById('joystick-knob');
  const jumpBtn = document.getElementById('jump-btn');

  const blockSpace = (e: KeyboardEvent): boolean => {
    if (!active) return false;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return false;
    return (
      e.code === 'KeyW' || e.code === 'KeyA' || e.code === 'KeyS' || e.code === 'KeyD' ||
      e.code === 'ArrowUp' || e.code === 'ArrowDown' || e.code === 'ArrowLeft' || e.code === 'ArrowRight' ||
      e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'Space'
    );
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (!blockSpace(e)) return;
    if (e.code === 'Space') e.preventDefault();
    keys.add(e.code);
  };
  const onKeyUp = (e: KeyboardEvent): void => {
    keys.delete(e.code);
  };
  const clearInputs = (): void => {
    keys.clear();
    joy.x = 0;
    joy.y = 0;
    joy.pointerId = -1;
    look.pointerId = -1;
    touchJump = false;
    if (knob) knob.style.transform = 'translate(-50%, -50%)';
  };
  const onBlur = (): void => clearInputs();

  const requestLock = (): void => {
    if (isTouch || document.pointerLockElement === canvas) return;
    try {
      const result = canvas.requestPointerLock() as unknown;
      if (result && typeof (result as Promise<void>).catch === 'function') {
        (result as Promise<void>).catch(() => {});
      }
    } catch {
      // Pointer lock may be unavailable (automation, iframes); keys still work.
    }
  };

  const onCanvasPointerDown = (e: PointerEvent): void => {
    if (!active) return;
    if (isTouch) {
      if (e.pointerType === 'mouse') return;
      if (look.pointerId === -1 && e.clientX > window.innerWidth * 0.3) {
        look.pointerId = e.pointerId;
        look.x = e.clientX;
        look.y = e.clientY;
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      }
      return;
    }
    if (e.pointerType === 'mouse' && e.button === 0) requestLock();
  };
  const onCanvasPointerMove = (e: PointerEvent): void => {
    if (!active || !isTouch || e.pointerId !== look.pointerId) return;
    const dx = e.clientX - look.x;
    const dy = e.clientY - look.y;
    look.x = e.clientX;
    look.y = e.clientY;
    yaw -= dx * 0.005;
    pitch = THREE.MathUtils.clamp(pitch + dy * 0.004, PITCH_MIN, PITCH_MAX);
  };
  const onCanvasPointerUp = (e: PointerEvent): void => {
    if (e.pointerId === look.pointerId) look.pointerId = -1;
  };

  const onMouseMove = (e: MouseEvent): void => {
    if (!active || document.pointerLockElement !== canvas) return;
    yaw -= e.movementX * LOOK_SENS;
    pitch = THREE.MathUtils.clamp(pitch + e.movementY * LOOK_SENS * 0.9, PITCH_MIN, PITCH_MAX);
  };

  const onWheel = (e: WheelEvent): void => {
    if (!active) return;
    e.preventDefault();
    camDist = THREE.MathUtils.clamp(camDist * Math.exp(e.deltaY * 0.0012), CAM_MIN, CAM_MAX);
  };

  // --- Touch joystick ------------------------------------------------------
  const setKnob = (dx: number, dy: number): void => {
    if (knob) knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
  };
  const onJoyDown = (e: PointerEvent): void => {
    if (!active || !joystick) return;
    e.preventDefault();
    e.stopPropagation();
    joy.pointerId = e.pointerId;
    try {
      joystick.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    onJoyMove(e);
  };
  const onJoyMove = (e: PointerEvent): void => {
    if (!active || e.pointerId !== joy.pointerId || !joystick) return;
    e.preventDefault();
    const rect = joystick.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    let dx = e.clientX - cx;
    let dy = e.clientY - cy;
    const len = Math.hypot(dx, dy);
    if (len > JOY_RADIUS) {
      dx = (dx / len) * JOY_RADIUS;
      dy = (dy / len) * JOY_RADIUS;
    }
    setKnob(dx, dy);
    joy.x = dx / JOY_RADIUS;
    joy.y = -dy / JOY_RADIUS;
  };
  const onJoyUp = (e: PointerEvent): void => {
    if (e.pointerId !== joy.pointerId) return;
    joy.pointerId = -1;
    joy.x = 0;
    joy.y = 0;
    setKnob(0, 0);
  };
  const onJumpDown = (e: PointerEvent): void => {
    if (!active) return;
    e.preventDefault();
    e.stopPropagation();
    touchJump = true;
  };
  const onJumpUp = (): void => {
    touchJump = false;
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  window.addEventListener('mousemove', onMouseMove);
  canvas.addEventListener('pointerdown', onCanvasPointerDown);
  canvas.addEventListener('pointermove', onCanvasPointerMove);
  canvas.addEventListener('pointerup', onCanvasPointerUp);
  canvas.addEventListener('pointercancel', onCanvasPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  joystick?.addEventListener('pointerdown', onJoyDown);
  joystick?.addEventListener('pointermove', onJoyMove);
  joystick?.addEventListener('pointerup', onJoyUp);
  joystick?.addEventListener('pointercancel', onJoyUp);
  jumpBtn?.addEventListener('pointerdown', onJumpDown);
  jumpBtn?.addEventListener('pointerup', onJumpUp);
  jumpBtn?.addEventListener('pointercancel', onJumpUp);
  jumpBtn?.addEventListener('pointerleave', onJumpUp);

  // --- Camera placement ----------------------------------------------------
  const target = new THREE.Vector3();
  const probe = new THREE.Vector3();
  const offsetDir = new THREE.Vector3();

  const cameraBlocked = (x: number, y: number, z: number): boolean => {
    if (world.isInsideBuilding(x, z, 0.35)) return true;
    return y < world.surfaceHeightAt(x, z) + 0.3;
  };

  const placeCamera = (dt: number, instant = false): void => {
    target.set(player.x, player.y + PLAYER_EYE - 0.1, player.z);
    const cp = Math.cos(pitch);
    offsetDir.set(Math.sin(yaw) * cp, Math.sin(pitch), Math.cos(yaw) * cp);
    // Pull the camera in front of any wall or hillside between it and the player.
    let allowed = camDist;
    const steps = 24;
    for (let i = 1; i <= steps; i++) {
      const t = (i / steps) * camDist;
      probe.copy(target).addScaledVector(offsetDir, t);
      if (cameraBlocked(probe.x, probe.y, probe.z)) {
        allowed = Math.max(0.8, ((i - 1) / steps) * camDist);
        break;
      }
    }
    if (instant || allowed < effDist) effDist = allowed;
    else effDist = THREE.MathUtils.lerp(effDist, allowed, 1 - Math.exp(-8 * dt));
    camera.position.copy(target).addScaledVector(offsetDir, effDist);
    camera.lookAt(target);
    camera.updateMatrixWorld();
  };

  const setActive = (next: boolean): void => {
    if (next === active) return;
    active = next;
    clearInputs();
    document.body.classList.toggle('walking', active);
    if (hints) hints.hidden = !active;
    if (poiBar) poiBar.hidden = !active;
    if (touchControls) touchControls.hidden = !active;
    character.group.visible = active;
    if (active) {
      saved = {
        pos: camera.position.clone(),
        target: viewer.controls.target.clone(),
        near: camera.near,
        fov: camera.fov,
      };
      viewer.controls.enabled = false;
      viewer.walking = true;
      camera.near = 0.12;
      camera.fov = 55;
      camera.updateProjectionMatrix();
      // Spawn on the current surface if this is the first activation.
      if (!Number.isFinite(player.y) || player.y === 0) {
        player.y = world.surfaceHeightAt(player.x, player.z);
      }
      lastTime = performance.now();
      placeCamera(0, true);
      character.update(player);
      updatePoi();
      options.onEnter?.();
      requestLock();
    } else {
      viewer.controls.enabled = true;
      viewer.walking = false;
      if (document.pointerLockElement === canvas) document.exitPointerLock();
      if (saved) {
        camera.position.copy(saved.pos);
        viewer.controls.target.copy(saved.target);
        camera.near = saved.near;
        camera.fov = saved.fov;
        camera.updateProjectionMatrix();
        viewer.controls.update();
      }
      options.onExit?.();
    }
  };

  const toggle = (): void => setActive(!active);

  // --- POI hints ------------------------------------------------------------
  // The nearest landmarks appear as chips with an arrow pointing towards them
  // relative to the camera yaw and the distance in metres.
  const POI_LIMIT = 3;
  const pois = options.pois ?? [];
  const poiChips: { root: HTMLSpanElement; arrow: HTMLSpanElement; name: HTMLSpanElement; dist: HTMLSpanElement }[] = [];
  if (poiBar) {
    for (let i = 0; i < POI_LIMIT; i++) {
      const root = document.createElement('span');
      root.className = 'poi-chip';
      const arrow = document.createElement('span');
      arrow.className = 'poi-arrow';
      arrow.textContent = '↑';
      const name = document.createElement('span');
      name.className = 'poi-name';
      const dist = document.createElement('span');
      dist.className = 'poi-dist';
      root.append(arrow, name, dist);
      root.hidden = true;
      poiBar.appendChild(root);
      poiChips.push({ root, arrow, name, dist });
    }
  }

  const formatDistance = (d: number): string => {
    if (d < 1000) return `${Math.max(1, Math.round(d))} м`;
    return `${(d / 1000).toFixed(1).replace('.', ',')} км`;
  };

  const updatePoi = (): void => {
    if (!active || poiChips.length === 0) return;
    const nearest = pois
      .map((p) => ({ p, d: Math.hypot(p.x - player.x, p.z - player.z) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, POI_LIMIT);
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    for (let i = 0; i < poiChips.length; i++) {
      const chip = poiChips[i];
      const item = nearest[i];
      if (!item) {
        if (!chip.root.hidden) chip.root.hidden = true;
        continue;
      }
      const dx = item.p.x - player.x;
      const dz = item.p.z - player.z;
      const angle = Math.atan2(dx * rx + dz * rz, dx * fx + dz * fz);
      if (chip.root.hidden) chip.root.hidden = false;
      chip.arrow.style.transform = `rotate(${angle.toFixed(3)}rad)`;
      if (chip.name.textContent !== item.p.text) chip.name.textContent = item.p.text;
      chip.dist.textContent = formatDistance(item.d);
    }
  };

  const teleport = (x: number, z: number, facing = player.facing): void => {
    player.x = x;
    player.z = z;
    player.y = world.surfaceHeightAt(x, z);
    player.vx = 0;
    player.vy = 0;
    player.vz = 0;
    player.grounded = true;
    player.facing = facing;
    yaw = facing + Math.PI;
    if (active) {
      placeCamera(0, true);
      character.update(player);
      updatePoi();
    }
  };

  const update = (): void => {
    if (!active) return;
    const now = performance.now();
    let dt = (now - lastTime) / 1000;
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.05);
    lastTime = now;

    const k = (code: string): boolean => keys.has(code);
    const forward = (k('KeyW') || k('ArrowUp') ? 1 : 0) - (k('KeyS') || k('ArrowDown') ? 1 : 0) + joy.y;
    const right = (k('KeyD') || k('ArrowRight') ? 1 : 0) - (k('KeyA') || k('ArrowLeft') ? 1 : 0) + joy.x;
    // Camera-relative axes on the ground plane for the current yaw.
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    const cmd: PlayerCommand = {
      dirX: fx * forward + rx * right,
      dirZ: fz * forward + rz * right,
      run: k('ShiftLeft') || k('ShiftRight'),
      jump: k('Space') || touchJump,
    };
    stepPlayer(player, dt, cmd, world);
    character.update(player);
    updatePoi();
    placeCamera(dt);
  };

  const dispose = (): void => {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('mousemove', onMouseMove);
    canvas.removeEventListener('pointerdown', onCanvasPointerDown);
    canvas.removeEventListener('pointermove', onCanvasPointerMove);
    canvas.removeEventListener('pointerup', onCanvasPointerUp);
    canvas.removeEventListener('pointercancel', onCanvasPointerUp);
    canvas.removeEventListener('wheel', onWheel);
    joystick?.removeEventListener('pointerdown', onJoyDown);
    joystick?.removeEventListener('pointermove', onJoyMove);
    joystick?.removeEventListener('pointerup', onJoyUp);
    joystick?.removeEventListener('pointercancel', onJoyUp);
    jumpBtn?.removeEventListener('pointerdown', onJumpDown);
    jumpBtn?.removeEventListener('pointerup', onJumpUp);
    jumpBtn?.removeEventListener('pointercancel', onJumpUp);
    jumpBtn?.removeEventListener('pointerleave', onJumpUp);
    scene.remove(character.group);
    poiBar?.replaceChildren();
  };

  return {
    get active() {
      return active;
    },
    player,
    world,
    setActive,
    toggle,
    teleport,
    update,
    dispose,
  };
}
