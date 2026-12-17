import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export interface Viewer {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  controls: OrbitControls;
}

const SKY_COLOR = '#cfe0ee';

export type ViewName = 'village' | 'sura';

export const VIEWS: Record<ViewName, { position: [number, number, number]; target: [number, number, number] }> = {
  village: { position: [-700, 720, 1050], target: [150, 0, 0] },
  sura: { position: [2300, 2100, 2300], target: [3900, 0, 50] },
};

export function setView(viewer: Viewer, name: ViewName): void {
  const view = VIEWS[name];
  viewer.camera.position.set(...view.position);
  viewer.controls.target.set(...view.target);
  viewer.controls.update();
}

export function createViewer(container: HTMLElement): Viewer {
  const isMobile = window.matchMedia('(pointer: coarse)').matches;

  const renderer = new THREE.WebGLRenderer({ antialias: !isMobile });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, isMobile ? 1.5 : 2));
  renderer.shadowMap.enabled = !isMobile;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(SKY_COLOR);
  scene.fog = new THREE.Fog(SKY_COLOR, 4500, 14000);

  const hemi = new THREE.HemisphereLight('#ffffff', '#77835f', 1.1);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight('#fff2dc', 2.4);
  sun.position.set(500, 800, 300);
  sun.castShadow = !isMobile;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -1100;
  sun.shadow.camera.right = 1100;
  sun.shadow.camera.top = 1100;
  sun.shadow.camera.bottom = -1100;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 3000;
  sun.shadow.bias = -0.0005;
  scene.add(sun);
  scene.add(sun.target);

  const width = container.clientWidth || window.innerWidth;
  const height = container.clientHeight || window.innerHeight;
  const camera = new THREE.PerspectiveCamera(45, width / height, 1, 20000);
  camera.position.set(...VIEWS.village.position);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(...VIEWS.village.target);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI * 0.48;
  controls.minDistance = 25;
  controls.maxDistance = 9000;
  controls.update();

  const resize = () => {
    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    if (w === 0 || h === 0) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  };
  resize();
  window.addEventListener('resize', resize);
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(resize).observe(container);
  }

  renderer.setAnimationLoop(() => {
    controls.update();
    renderer.render(scene, camera);
  });

  return { scene, camera, renderer, controls };
}
