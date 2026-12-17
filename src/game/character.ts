import * as THREE from 'three';
import { RUN_SPEED, WALK_SPEED, type PlayerState } from './player.ts';

export interface Character {
  group: THREE.Group;
  update(state: PlayerState): void;
}

function material(color: string): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ color, flatShading: true });
}

function part(geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number): THREE.Mesh {
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = false;
  return mesh;
}

/**
 * Low-poly village walker, about 1.7 m tall, facing +Z in local space.
 * Legs and arms are pivoted groups so the walk/run cycle is a pure rotation.
 */
export function createCharacter(): Character {
  const root = new THREE.Group();
  root.name = 'character';
  const rig = new THREE.Group();
  rig.name = 'character-rig';
  root.add(rig);

  const jacket = material('#2f6f9e');
  const pants = material('#343b45');
  const skin = material('#e3b28c');
  const hair = material('#4a3526');
  const boots = material('#2a2420');
  const pack = material('#b4512f');

  // Torso and hips.
  rig.add(part(new THREE.BoxGeometry(0.42, 0.58, 0.25), jacket, 0, 1.16, 0));
  rig.add(part(new THREE.BoxGeometry(0.4, 0.14, 0.24), pants, 0, 0.89, 0));
  // Backpack: makes the character readable from the usual behind-the-back camera.
  rig.add(part(new THREE.BoxGeometry(0.3, 0.36, 0.14), pack, 0, 1.17, -0.19));
  // Neck, head, hair, nose (the nose marks the facing direction).
  rig.add(part(new THREE.BoxGeometry(0.12, 0.08, 0.12), skin, 0, 1.47, 0));
  rig.add(part(new THREE.BoxGeometry(0.24, 0.25, 0.25), skin, 0, 1.58, 0));
  rig.add(part(new THREE.BoxGeometry(0.26, 0.085, 0.27), hair, 0, 1.685, -0.005));
  rig.add(part(new THREE.BoxGeometry(0.055, 0.06, 0.05), skin, 0, 1.57, 0.145));

  // Legs: pivots at the hips.
  const makeLeg = (side: number): THREE.Group => {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.11, 0.88, 0);
    pivot.add(part(new THREE.BoxGeometry(0.15, 0.8, 0.17), pants, 0, -0.4, 0));
    pivot.add(part(new THREE.BoxGeometry(0.17, 0.12, 0.28), boots, 0, -0.78, 0.05));
    rig.add(pivot);
    return pivot;
  };
  const leftLeg = makeLeg(-1);
  const rightLeg = makeLeg(1);

  // Arms: pivots at the shoulders.
  const makeArm = (side: number): THREE.Group => {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.275, 1.4, 0);
    pivot.add(part(new THREE.BoxGeometry(0.12, 0.58, 0.14), jacket, 0, -0.29, 0));
    pivot.add(part(new THREE.BoxGeometry(0.1, 0.1, 0.12), skin, 0, -0.61, 0));
    rig.add(pivot);
    return pivot;
  };
  const leftArm = makeArm(-1);
  const rightArm = makeArm(1);

  const update = (state: PlayerState): void => {
    root.position.set(state.x, state.y, state.z);
    rig.rotation.y = state.facing;
    const stride = Math.min(1, state.speed / WALK_SPEED);
    const running = state.speed > (WALK_SPEED + RUN_SPEED) / 2;
    const swing = Math.sin(state.phase);
    if (state.grounded) {
      const legAmp = (running ? 0.85 : 0.6) * stride;
      leftLeg.rotation.x = swing * legAmp;
      rightLeg.rotation.x = -swing * legAmp;
      leftArm.rotation.x = -swing * legAmp * 0.85;
      rightArm.rotation.x = swing * legAmp * 0.85;
      // Slight bob and forward lean while moving.
      rig.position.y = Math.abs(Math.cos(state.phase)) * 0.035 * stride;
      rig.rotation.x = 0.1 * Math.min(1, state.speed / RUN_SPEED);
    } else {
      // Airborne: legs tucked, arms raised.
      leftLeg.rotation.x = 0.4;
      rightLeg.rotation.x = -0.35;
      leftArm.rotation.x = -0.9;
      rightArm.rotation.x = -0.75;
      rig.position.y = 0;
      rig.rotation.x = 0.05;
    }
  };

  return { group: root, update };
}
