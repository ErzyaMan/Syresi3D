import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export type ViewName = 'village' | 'sura';

export interface Viewer {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  controls: OrbitControls;
  framePoints: THREE.Vector3[] | null;
  userMoved: boolean;
  // True while the third-person walking mode drives the camera.
  walking: boolean;
  // Per-frame callbacks (HTML label overlay, walking mode, ...).
  onFrame: ((viewer: Viewer) => void)[];
}

const SKY_COLOR = '#cfe0ee';
// Direction from the target towards the camera for the default village view.
const VIEW_DIR = new THREE.Vector3(-0.55, 0.47, 0.68).normalize();

export const VIEWS: Record<ViewName, { position: [number, number, number]; target: [number, number, number] }> = {
  village: { position: [-700, 720, 1050], target: [150, 0, 0] },
  sura: { position: [2300, 2050, 2350], target: [3900, 80, 50] },
};

// Picks the closest camera distance along VIEW_DIR that keeps every frame
// point inside the viewport, so the whole village fits at any aspect ratio.
function fitCamera(viewer: Viewer): void {
  const points = viewer.framePoints;
  const { camera, controls } = viewer;
  if (!points || points.length === 0) return;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
    minZ = Math.min(minZ, p.z);
    maxZ = Math.max(maxZ, p.z);
  }
  const target = new THREE.Vector3((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2);
  const probe = camera.clone();
  const margin = 0.9;
  const fits = (dist: number): boolean => {
    probe.position.copy(target).addScaledVector(VIEW_DIR, dist);
    probe.lookAt(target);
    probe.updateMatrixWorld();
    probe.updateProjectionMatrix();
    const v = new THREE.Vector3();
    for (const p of points) {
      for (const dy of [0, 9]) {
        v.set(p.x, p.y + dy, p.z).project(probe);
        if (Math.abs(v.x) > margin || Math.abs(v.y) > margin || v.z > 1) return false;
      }
    }
    return true;
  };
  let lo = 50;
  let hi = 18000;
  for (let i = 0; i < 36; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) hi = mid;
    else lo = mid;
  }
  camera.position.copy(target).addScaledVector(VIEW_DIR, hi);
  controls.target.copy(target);
  controls.update();
}

export function frameVillage(viewer: Viewer, points: THREE.Vector3[]): void {
  viewer.framePoints = points;
  viewer.userMoved = false;
  fitCamera(viewer);
}

export function setView(viewer: Viewer, name: ViewName): void {
  if (name === 'village' && viewer.framePoints) {
    viewer.userMoved = false;
    fitCamera(viewer);
    return;
  }
  // Fixed presets keep their framing until the user moves the camera;
  // resizing must not snap back to the auto-fitted village view.
  viewer.userMoved = true;
  const view = VIEWS[name];
  viewer.camera.position.set(...view.position);
  viewer.controls.target.set(...view.target);
  viewer.controls.update();
}

export function createViewer(container: HTMLElement): Viewer {
  const isMobile = window.matchMedia('(pointer: coarse)').matches;

  // Logarithmic depth keeps thin layers (roads, water) from z-fighting far away.
  const renderer = new THREE.WebGLRenderer({ antialias: !isMobile, logarithmicDepthBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, isMobile ? 1.5 : 2));
  renderer.shadowMap.enabled = !isMobile;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(SKY_COLOR);
  scene.fog = new THREE.Fog(SKY_COLOR, 4500, 14000);

  const hemi = new THREE.HemisphereLight('#ffffff', '#77835f', 0.95);
  scene.add(hemi);

  // A lower side sun makes the slopes and ravines readable.
  // The shadow frustum covers the main village (outside clusters are not shadowed).
  const sun = new THREE.DirectionalLight('#fff2dc', 2.7);
  sun.position.set(650, 760, 550);
  sun.castShadow = !isMobile;
  sun.shadow.mapSize.set(4096, 4096);
  sun.shadow.camera.left = -1500;
  sun.shadow.camera.right = 1500;
  sun.shadow.camera.top = 1500;
  sun.shadow.camera.bottom = -1500;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 3600;
  sun.shadow.bias = -0.0005;
  sun.target.position.set(0, 100, 250);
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
  controls.minDistance = 6;
  controls.maxDistance = 12000;
  controls.zoomToCursor = true;

  // OrbitControls dollies by a fixed percentage per wheel notch: from the
  // overview that is hundreds of metres at once, but near the ground the same
  // step is only centimetres and zoom feels stuck. Scale the zoom speed up
  // logarithmically as the camera approaches its target.
  const ZOOM_SPEED_FAR = 1;
  const ZOOM_SPEED_NEAR = 3.4;
  const FAR_DISTANCE = 1400;
  const NEAR_DISTANCE = 35;
  const zoomSpeedFor = (distance: number): number => {
    const t = THREE.MathUtils.clamp(
      Math.log(FAR_DISTANCE / Math.max(distance, 1e-3)) / Math.log(FAR_DISTANCE / NEAR_DISTANCE),
      0,
      1,
    );
    return THREE.MathUtils.lerp(ZOOM_SPEED_FAR, ZOOM_SPEED_NEAR, t);
  };
  controls.zoomSpeed = zoomSpeedFor(camera.position.distanceTo(controls.target));
  controls.update();

  const viewer: Viewer = {
    scene,
    camera,
    renderer,
    controls,
    framePoints: null,
    userMoved: false,
    walking: false,
    onFrame: [],
  };
  controls.addEventListener('start', () => {
    viewer.userMoved = true;
  });

  const resize = () => {
    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    if (w === 0 || h === 0) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
    if (viewer.framePoints && !viewer.userMoved) fitCamera(viewer);
  };
  resize();
  window.addEventListener('resize', resize);
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(resize).observe(container);
  }

  renderer.setAnimationLoop(() => {
    if (!viewer.walking) {
      controls.zoomSpeed = zoomSpeedFor(camera.position.distanceTo(controls.target));
      controls.update();
    }
    for (const fn of viewer.onFrame) fn(viewer);
    renderer.render(scene, camera);
  });

  return viewer;
}
