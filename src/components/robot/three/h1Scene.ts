/* ==========================================================================
   ZeroWorld · Unitree H1 3D scene controller (Three.js).

   Pure three.js controller (no React). The React component owns lifecycle:
     createH1Scene(canvas, opts) -> controller
     controller.loadModel(url)   -> loads GLB, builds joint bindings
     controller.setJoints(...)   -> rotates MJCF joint nodes
     controller.setSelectedJoint()
     controller.setCameraPreset()/setZoom()/resetView()
     controller.setShowGrid()/setShowLabels()/setEnv()
     controller.renderOnce() (rAF loop inside)
     controller.dispose()         -> releases renderer, geometries, materials, textures

   Model: Unitree H1 (MuJoCo Menagerie, BSD-3-Clause). GLB preserves the MJCF
   body hierarchy; joint nodes carry `userData.joint = { name, axis, rangeDeg }`.
   ========================================================================== */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { CameraPreset, EnvironmentConfig, RobotJoint } from '../../../lib/types';
import type { H1SceneStats } from '../humanoidModel';
import { buildTerrain, type TerrainBuild } from './terrain';
import { mujocoToThree, type PhysicsOverlay, type RootPoseThree } from '../../../lib/physicsSync';

export type ModelState = 'loading' | 'ready' | 'error' | 'unavailable';
export type { H1SceneStats } from '../humanoidModel';

export interface H1SceneOptions {
  modelUrl: string;
  showGrid: boolean;
  showLabels: boolean;
  selectedJoint: string | null;
  onJointPick?: (name: string) => void;
  onState?: (state: ModelState, detail?: string) => void;
  onStats?: (stats: H1SceneStats) => void;
  onZoomFromWheel?: (zoom: number) => void;
}

export interface H1SceneController {
  load(): Promise<void>;
  setJoints(joints: RobotJoint[]): void;
  setSelectedJoint(name: string | null): void;
  setShowGrid(v: boolean): void;
  setShowLabels(v: boolean): void;
  setEnv(env: EnvironmentConfig | null): void;
  /** DSH-ZW-DYNAMIC-BALANCE-001 · place the GLB root at the MuJoCo pelvis pose (null = rest pose). */
  setRootPose(pose: RootPoseThree | null): void;
  /** DSH-ZW-DYNAMIC-BALANCE-001 · estimate overlay: CoM, CoP, capture point, support footprint, foot contact. */
  setOverlay(overlay: PhysicsOverlay | null): void;
  setCameraPreset(preset: CameraPreset): void;
  setZoom(zoom: number): void;
  resetView(): void;
  resize(): void;
  dispose(): void;
  /** test/debug hooks */
  getInfo(): {
    ready: boolean;
    jointNames: string[];
    triangles: number;
    joints: string[];
    terrain: { terrain: string; slopeDeg: number; groundSize: number; steps: number; roughness: number; vertices: number; triangles: number; standTiltZ: number; standTiltX: number } | null;
  };
}

/* Camera presets. Robot faces +X, up is +Y, grounded at y=0 (height ≈1.81 m).
   Distances are measured from TARGET and leave margin so the full body fits. */
export const CAMERA_PRESETS: Record<CameraPreset, { dir: [number, number, number]; dist: number; label: string }> = {
  front: { dir: [1, 0.03, 0], dist: 4.15, label: 'FRONT' },
  side: { dir: [0, 0.03, 1], dist: 4.15, label: 'SIDE' },
  top: { dir: [0.001, 1, 0.02], dist: 2.9, label: 'TOP' },
  iso: { dir: [0.72, 0.42, 0.72], dist: 4.3, label: 'ISO 3/4' },
};

export const BASE_DISTANCE = 4.15;
export const TARGET = new THREE.Vector3(0, 0.9, 0);

const MODEL_CACHE = new Map<string, ArrayBuffer>();
export function clearModelCache(): void {
  MODEL_CACHE.clear();
}
async function fetchModel(url: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  const cached = MODEL_CACHE.get(url);
  if (cached) return cached;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const buf = await res.arrayBuffer();
  // Only cache a completed fetch that was not aborted by an unmount.
  if (!signal?.aborted) MODEL_CACHE.set(url, buf);
  return buf;
}

/**
 * Capability check WITHOUT creating a WebGL context.
 * A probe canvas + getContext('webgl') used to create a throwaway WebGL context on
 * every viewport mount, which was never released (one extra context per mount —
 * found by the P4 24-switch stress test). The real WebGLRenderer creation below is
 * wrapped in try/catch and reports the explicit "unavailable" state if it fails.
 */
function webglAvailable(): boolean {
  try {
    return typeof WebGLRenderingContext !== 'undefined' || typeof WebGL2RenderingContext !== 'undefined';
  } catch {
    return false;
  }
}

function makeLabel(name: string): HTMLElement {
  const el = document.createElement('div');
  el.className = 'zw-j3d-label';
  el.textContent = name;
  el.dataset.joint = name;
  return el;
}

interface JointBinding {
  node: THREE.Object3D;
  baseQuat: THREE.Quaternion;
  axis: THREE.Vector3;
  meshes: THREE.Mesh[];
}

export function createH1Scene(canvas: HTMLCanvasElement, opts: H1SceneOptions): H1SceneController {
  const t0 = performance.now();
  let renderer: THREE.WebGLRenderer | null = null;
  let camera: THREE.PerspectiveCamera | null = null;
  let scene: THREE.Scene | null = null;
  let controls: OrbitControls | null = null;
  let envRT: THREE.WebGLRenderTarget | null = null;
  let envTex: THREE.Texture | null = null;
  let raf = 0;
  let disposed = false;
  let ready = false;
  let loadMs = 0;
  let initMs = 0;
  let rendererInitMs = 0;
  let webglLabel = '';
  let modelRoot: THREE.Object3D | null = null;
  const joints = new Map<string, JointBinding>();
  const baseMats = new Map<THREE.Mesh, { base: THREE.MeshStandardMaterial; baseEmissive: THREE.Color; baseIntensity: number }>();
  const labelEls = new Map<string, HTMLElement>();
  const labelsLayer = document.createElement('div');
  labelsLayer.className = 'zw-j3d-labels';
  let gridHelper: THREE.GridHelper | null = null;
  /** Current terrain build (real 3D ground geometry for the environment preview). */
  let terrain: TerrainBuild | null = null;
  /** Base transform of the grounded robot root (before env tilt/yaw is applied). */
  let robotBaseY = 0;
  let robotBaseRotation = new THREE.Euler(0, 0, 0, 'XYZ');
  /** Active MuJoCo->three root pose (null = rest pose from the GLB). */
  let activeRootPose: RootPoseThree | null = null;
  let baseQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 0, 'XYZ'));
  /** Estimate overlay markers (CoM / CoP / capture point / support box / feet). */
  let overlayGroup: THREE.Group | null = null;
  let currentEnv: EnvironmentConfig | null = null;
  let rimLight: THREE.DirectionalLight | null = null;
  let keyLight: THREE.DirectionalLight | null = null;
  let fillLight: THREE.DirectionalLight | null = null;
  let selected: string | null = opts.selectedJoint;
  let showLabels = opts.showLabels;
  let showGrid = opts.showGrid;
  let currentPreset: CameraPreset = 'iso';
  let zoomRef = 1;
  let tween: { fromPos: THREE.Vector3; toPos: THREE.Vector3; fromTgt: THREE.Vector3; toTgt: THREE.Vector3; start: number; dur: number } | null = null;
  /** True while programmatic camera moves run (suppresses change->zoom feedback). */
  let syncingZoom = false;
  let frameTimes: number[] = [];
  let lastStatsAt = 0;
  let hovered: string | null = null;
  let pointerDown: { x: number; y: number; t: number } | null = null;
  /** Last sampled render statistics (from renderer.info after a frame). */
  let lastCalls = 0;
  let lastGeometries = 0;
  let lastTextures = 0;
  let contextLost = false;
  /** Pointer ids of currently pressed touch pointers (for pinch-zoom sync gating). */
  const activeTouchPointers = new Set<number>();
  /** wheel zoom state (zoomRef mirrors the store zoom) */

  const setState = (s: ModelState, detail?: string) => {
    if (disposed) return;
    opts.onState?.(s, detail);
  };

  if (!webglAvailable()) {
    setState('unavailable', 'WebGL is not available in this browser/environment.');
    return {
      load: async () => undefined,
      setJoints: () => undefined,
      setSelectedJoint: () => undefined,
      setShowGrid: () => undefined,
      setShowLabels: () => undefined,
      setEnv: () => undefined,
      setRootPose: () => undefined,
      setOverlay: () => undefined,
      setCameraPreset: () => undefined,
      setZoom: () => undefined,
      resetView: () => undefined,
      resize: () => undefined,
      dispose: () => undefined,
      getInfo: () => ({ ready: false, jointNames: [], triangles: 0, joints: [], terrain: null }),
    };
  }

  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
  } catch (e) {
    setState('unavailable', e instanceof Error ? e.message : 'WebGL initialisation failed.');
    return {
      load: async () => undefined,
      setJoints: () => undefined,
      setSelectedJoint: () => undefined,
      setShowGrid: () => undefined,
      setShowLabels: () => undefined,
      setEnv: () => undefined,
      setRootPose: () => undefined,
      setOverlay: () => undefined,
      setCameraPreset: () => undefined,
      setZoom: () => undefined,
      resetView: () => undefined,
      resize: () => undefined,
      dispose: () => undefined,
      getInfo: () => ({ ready: false, jointNames: [], triangles: 0, joints: [], terrain: null }),
    };
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  // PCFSoftShadowMap was deprecated in three r186 (r187 logs a warning and silently
  // falls back to PCFShadowMap) — use PCFShadowMap directly (same effective result).
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const gl = renderer.getContext();
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  webglLabel = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : 'WebGL';

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b0e13);
  scene.fog = new THREE.Fog(0x0b0e13, 9, 22);

  camera = new THREE.PerspectiveCamera(30, 1, 0.05, 100);
  camera.position.set(2.66, 2.57, 2.66);

  controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.rotateSpeed = 0.8;
  controls.panSpeed = 0.8;
  // Mouse wheel zoom is handled by the viewport container (non-passive capture listener
  // that stopPropagation's, so OrbitControls never sees wheel events). OrbitControls'
  // own dolly stays enabled ONLY for two-finger touch pinch zoom (P3); its result is
  // synced back into zoomRef / the store via the change listener below.
  controls.enableZoom = true;
  controls.zoomSpeed = 0.8;
  controls.minDistance = 1.2;
  controls.maxDistance = 9;
  controls.minPolarAngle = 0.02;
  controls.maxPolarAngle = Math.PI * 0.495;
  controls.target.copy(TARGET);
  controls.addEventListener('change', () => {
    if (disposed || !camera || !controls || syncingZoom || tween) return;
    // Only a two-finger touch pinch changes the camera distance through OrbitControls;
    // ignore all other camera changes so tweens/damping can never feed back into zoom.
    if (activeTouchPointers.size < 2) return;
    const dist = camera.position.distanceTo(controls.target);
    const base = CAMERA_PRESETS[currentPreset].dist;
    if (dist <= 0.001) return;
    const z = Math.min(2.4, Math.max(0.65, base / dist));
    const rounded = Math.round(z * 100) / 100;
    if (Math.abs(rounded - zoomRef) > 0.005) {
      zoomRef = rounded;
      opts.onZoomFromWheel?.(rounded);
    }
  });

  // --- lighting: studio key + rim + fill + environment IBL ---
  const hemi = new THREE.HemisphereLight(0xdfe7ff, 0x11151c, 0.55);
  scene.add(hemi);
  keyLight = new THREE.DirectionalLight(0xffffff, 2.2);
  keyLight.position.set(3.2, 5.0, 2.6);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.camera.left = -2.4;
  keyLight.shadow.camera.right = 2.4;
  keyLight.shadow.camera.top = 3.2;
  keyLight.shadow.camera.bottom = -1.2;
  keyLight.shadow.camera.near = 0.5;
  keyLight.shadow.camera.far = 14;
  keyLight.shadow.bias = -0.0004;
  keyLight.shadow.normalBias = 0.02;
  scene.add(keyLight);
  rimLight = new THREE.DirectionalLight(0x8fa8ff, 1.35);
  rimLight.position.set(-3.5, 2.4, -2.2);
  scene.add(rimLight);
  fillLight = new THREE.DirectionalLight(0xfff2e0, 0.55);
  fillLight.position.set(-1.0, 1.4, 3.0);
  scene.add(fillLight);

  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();
    const room = new RoomEnvironment();
    envRT = pmrem.fromScene(room, 0.035);
    envTex = envRT.texture;
    scene.environment = envTex;
    (scene as THREE.Scene & { environmentIntensity?: number }).environmentIntensity = 0.55;
    room.dispose?.();
    pmrem.dispose();
  } catch {
    /* env is optional */
  }

  // --- terrain (real 3D ground geometry) + grid ---
  const setTerrain = (env: EnvironmentConfig | null) => {
    if (!scene) return;
    // Dispose the previous terrain geometry/material before building the next one.
    if (terrain) {
      scene.remove(terrain.group);
      terrain.dispose();
      terrain = null;
    }
    currentEnv = env;
    const build = buildTerrain(env);
    terrain = build;
    scene.add(build.group);
    if (gridHelper) {
      gridHelper.position.y = env && (env.terrain === 'steps' || env.terrain === 'rough') ? 0.004 : 0.002;
      gridHelper.visible = showGrid;
    }
    // Keep the robot standing on the terrain surface with the configured heading.
    if (modelRoot) {
      const yaw = env ? (env.initialYaw * Math.PI) / 180 : 0;
      modelRoot.position.y = robotBaseY + build.groundAtOrigin;
      modelRoot.rotation.set(robotBaseRotation.x + build.standTiltX, robotBaseRotation.y + yaw, robotBaseRotation.z + build.standTiltZ);
      if (activeRootPose) {
        // The MuJoCo pose takes precedence over the static env tilt/yaw.
        modelRoot.position.set(activeRootPose.position[0], activeRootPose.position[1], activeRootPose.position[2]);
        modelRoot.quaternion.set(activeRootPose.quaternion[1], activeRootPose.quaternion[2], activeRootPose.quaternion[3], activeRootPose.quaternion[0]);
      }
    }
  };

  gridHelper = new THREE.GridHelper(9, 36, 0x33405a, 0x1c2330);
  gridHelper.position.y = 0;
  (gridHelper.material as THREE.Material).transparent = true;
  (gridHelper.material as THREE.Material).opacity = 0.55;
  gridHelper.visible = showGrid;
  scene.add(gridHelper);
  setTerrain(null);
  /** Renderer + scene + environment + terrain initialisation time (before model load). */
  rendererInitMs = Math.round(performance.now() - t0);

  // runtime label layer (positioned by projecting joint world positions each frame)
  labelsLayer.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden';
  canvas.parentElement?.appendChild(labelsLayer);

  /* ------------------------------------------------------------------ resize */
  const resize = () => {
    if (!renderer || !camera) return;
    const parent = canvas.parentElement;
    const w = Math.max(1, parent?.clientWidth ?? canvas.clientWidth ?? 1);
    const h = Math.max(1, parent?.clientHeight ?? canvas.clientHeight ?? 1);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => resize()) : null;
  if (canvas.parentElement) ro?.observe(canvas.parentElement);
  resize();

  /* ------------------------------------------------------------------ camera */
  const applyPreset = (preset: CameraPreset, smooth: boolean) => {
    if (!camera || !controls) return;
    currentPreset = preset;
    const p = CAMERA_PRESETS[preset];
    const dir = new THREE.Vector3(...p.dir).normalize();
    const dist = p.dist / Math.max(0.1, zoomRef);
    const toPos = TARGET.clone().add(dir.multiplyScalar(dist));
    if (!smooth) {
      syncingZoom = true;
      camera.position.copy(toPos);
      controls.target.copy(TARGET);
      controls.update();
      syncingZoom = false;
      tween = null;
      return;
    }
    tween = {
      fromPos: camera.position.clone(),
      toPos,
      fromTgt: controls.target.clone(),
      toTgt: TARGET.clone(),
      start: performance.now(),
      dur: 380,
    };
  };

  const applyZoom = (zoom: number, smooth = false) => {
    if (!camera || !controls) return;
    const clamped = Math.min(2.4, Math.max(0.65, zoom));
    const p = CAMERA_PRESETS[currentPreset];
    const dist = p.dist / clamped;
    const dir = camera.position.clone().sub(controls.target).normalize();
    const toPos = controls.target.clone().add(dir.multiplyScalar(dist));
    if (!smooth) {
      syncingZoom = true;
      camera.position.copy(toPos);
      controls.update();
      syncingZoom = false;
    } else {
      tween = {
        fromPos: camera.position.clone(),
        toPos,
        fromTgt: controls.target.clone(),
        toTgt: controls.target.clone(),
        start: performance.now(),
        dur: 140,
      };
    }
  };

  /* ------------------------------------------------------------------ wheel */
  // Non-passive wheel listener on the viewport container (not the canvas) so wheel
  // anywhere inside the 3D viewport zooms the camera only — the page never scrolls.
  const viewportEl = canvas.closest('.zw-viewport') as HTMLElement | null;
  const onWheel = (e: WheelEvent) => {
    if (disposed || !viewportEl) return;
    // Only handle wheel events inside the viewport (defensive; capture is on viewport).
    if (!viewportEl.contains(e.target as Node)) return;
    e.preventDefault();
    e.stopPropagation();
    // Normalise delta across mouse wheel (100/row) and trackpad (pixel-ish), and pinch (ctrlKey).
    const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
    const dy = e.deltaY * unit;
    const factor = Math.exp(dy * (e.ctrlKey ? 0.0022 : 0.0011));
    zoomRef = Math.min(2.4, Math.max(0.65, zoomRef / factor));
    zoomRef = Math.round(zoomRef * 100) / 100;
    applyZoom(zoomRef, false);
    opts.onZoomFromWheel?.(zoomRef);
  };
  viewportEl?.addEventListener('wheel', onWheel, { passive: false, capture: true });

  /* --------------------------------------------------------- joint highlight */
  const HIGHLIGHT_COLOR = 0x6b8afd;
  const setHighlight = (name: string | null, intensity: number) => {
    if (!name) return;
    const binding = joints.get(name);
    if (!binding) return;
    for (const mesh of binding.meshes) {
      const info = baseMats.get(mesh);
      if (!info) continue;
      if (intensity > 0) {
        info.base.emissive.setHex(HIGHLIGHT_COLOR);
        info.base.emissiveIntensity = intensity;
      } else {
        info.base.emissive.copy(info.baseEmissive);
        info.base.emissiveIntensity = info.baseIntensity;
      }
      info.base.needsUpdate = true;
    }
  };
  /** Recompute emissive: selection (0.6) > hover (0.3) > none. */
  const refreshHighlight = () => {
    for (const name of joints.keys()) {
      if (name === selected) setHighlight(name, 0.6);
      else if (name === hovered) setHighlight(name, 0.3);
      else setHighlight(name, 0);
    }
  };

  /* ------------------------------------------------------------------ picking */
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const pickAt = (clientX: number, clientY: number): string | null => {
    if (!camera || !modelRoot) return null;
    const rect = canvas.getBoundingClientRect();
    ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObject(modelRoot, true);
    for (const h of hits) {
      let o: THREE.Object3D | null = h.object;
      while (o) {
        const j = (o.userData as { joint?: { name: string } }).joint;
        if (j) return j.name;
        o = o.parent;
      }
      // mesh-level extras (geom node) -> walk to body node that has joint
    }
    return null;
  };
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    pointerDown = { x: e.clientX, y: e.clientY, t: performance.now() };
  };
  const onPointerUp = (e: PointerEvent) => {
    if (!pointerDown) return;
    const dx = e.clientX - pointerDown.x;
    const dy = e.clientY - pointerDown.y;
    const moved = Math.hypot(dx, dy);
    const dt_ = performance.now() - pointerDown.t;
    pointerDown = null;
    if (moved > 5 || dt_ > 450) return;
    const name = pickAt(e.clientX, e.clientY);
    if (name && opts.onJointPick) opts.onJointPick(name);
  };
  const onPointerMove = (e: PointerEvent) => {
    // hover feedback (cheap: only when no buttons pressed)
    if (e.buttons !== 0 || !ready) return;
    const name = pickAt(e.clientX, e.clientY);
    if (name === hovered) return;
    hovered = name;
    refreshHighlight();
    canvas.style.cursor = hovered ? 'pointer' : 'grab';
  };
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.style.cursor = 'grab';
  canvas.style.touchAction = 'none';
  /* Track active touch pointers: OrbitControls' dolly (two-finger pinch) is the only
     zoom source that is not driven by our own wheel/button code, so the change→zoom
     sync below is gated on a two-finger touch to avoid feedback from camera tweens. */
  const onTouchPointer = (e: PointerEvent) => {
    if (e.pointerType !== 'touch') return;
    if (e.type === 'pointerdown') activeTouchPointers.add(e.pointerId);
    else if (e.type === 'pointerup' || e.type === 'pointercancel') activeTouchPointers.delete(e.pointerId);
  };
  canvas.addEventListener('pointerdown', onTouchPointer, true);
  canvas.addEventListener('pointerup', onTouchPointer, true);
  canvas.addEventListener('pointercancel', onTouchPointer, true);

  /* ------------------------------------------------------------------ model */
  /** Abort controller for the in-flight GLB fetch (aborted if the viewport unmounts mid-load). */
  let loadAbort: AbortController | null = null;
  const load = async () => {
    if (disposed || !scene || !renderer || !camera) return;
    setState('loading');
    const tl = performance.now();
    loadAbort = new AbortController();
    try {
      const buf = await fetchModel(opts.modelUrl, loadAbort.signal);
      if (disposed) return;
      const loader = new GLTFLoader();
      // P1: the optimized GLB uses EXT_meshopt_compression + KHR_mesh_quantization.
      loader.setMeshoptDecoder(MeshoptDecoder);
      const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
        loader.parse(buf, '', (g) => resolve(g as unknown as { scene: THREE.Group }), (err) => reject(err));
      });
      if (disposed) {
        // Component unmounted while parsing: release everything created meanwhile (no leak).
        gltf.scene.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) {
            const m = o as THREE.Mesh;
            m.geometry?.dispose();
            const mat = Array.isArray(m.material) ? m.material : [m.material];
            mat.forEach((x) => x?.dispose?.());
          }
        });
        return;
      }
      const root = gltf.scene;
      root.rotation.x = -Math.PI / 2; // MJCF Z-up → three Y-up (robot faces +X)
      root.updateMatrixWorld(true);
      // Ground the robot so its lowest point sits at y=0.
      const box = new THREE.Box3().setFromObject(root);
      root.position.y -= box.min.y;
      robotBaseY = root.position.y;
      robotBaseRotation = root.rotation.clone();
      baseQuat = new THREE.Quaternion().setFromEuler(robotBaseRotation);
      if (activeRootPose) {
        root.position.set(activeRootPose.position[0], activeRootPose.position[1], activeRootPose.position[2]);
        root.quaternion.set(activeRootPose.quaternion[1], activeRootPose.quaternion[2], activeRootPose.quaternion[3], activeRootPose.quaternion[0]);
      }

      let triangles = 0;
      root.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        // Clone material per mesh so emissive highlighting is per-joint.
        const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
        if (mat && (mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
          const cloned = (mat as THREE.MeshStandardMaterial).clone();
          cloned.envMapIntensity = 0.85;
          mesh.material = cloned;
          baseMats.set(mesh, {
            base: cloned,
            baseEmissive: cloned.emissive.clone(),
            baseIntensity: cloned.emissiveIntensity,
          });
        }
        const geo = mesh.geometry;
        if (geo) {
          const idx = geo.index;
          triangles += idx ? idx.count / 3 : (geo.getAttribute('position')?.count ?? 0) / 3;
        }
        // bind joint node ancestry
        let p: THREE.Object3D | null = o;
        while (p) {
          const j = (p.userData as { joint?: { name: string; axis: number[] } }).joint;
          if (j) {
            const b = joints.get(j.name);
            if (b) b.meshes.push(mesh);
            break;
          }
          p = p.parent;
        }
      });

      // Build joint bindings from body nodes (extras.joint).
      root.traverse((o) => {
        const j = (o.userData as { joint?: { name: string; axis: number[]; rangeDeg: number[] } }).joint;
        if (!j) return;
        joints.set(j.name, {
          node: o,
          baseQuat: o.quaternion.clone(),
          axis: new THREE.Vector3(j.axis[0], j.axis[1], j.axis[2]).normalize(),
          meshes: [],
        });
        const el = makeLabel(j.name);
        el.style.display = showLabels ? '' : 'none';
        labelsLayer.appendChild(el);
        labelEls.set(j.name, el);
      });

      // Second pass: attach meshes to joint bindings (children of body nodes).
      root.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        let p: THREE.Object3D | null = o;
        while (p) {
          const j = (p.userData as { joint?: { name: string } }).joint;
          if (j) {
            const b = joints.get(j.name);
            if (b && !b.meshes.includes(mesh)) b.meshes.push(mesh);
            break;
          }
          p = p.parent;
        }
      });

      scene.add(root);
      modelRoot = root;
      root.updateMatrixWorld(true);
      // Re-apply the current environment (ground tilt / initial yaw) to the new root.
      const savedEnv = currentEnv;
      currentEnv = null;
      if (terrain) {
        scene.remove(terrain.group);
        terrain.dispose();
        terrain = null;
      }
      setTerrain(savedEnv);
      // Re-apply selection/highlight
      refreshHighlight();
      ready = true;
      loadMs = performance.now() - tl;
      initMs = performance.now() - t0;
      resize();
      applyPreset(currentPreset, false);
      renderer.info.autoReset = true;
      setState('ready');
      opts.onStats?.({
        fps: 0,
        triangles: Math.round(triangles),
        drawCalls: renderer.info.render.calls,
        loadMs: Math.round(loadMs),
        initMs: Math.round(initMs),
        rendererInitMs,
        webgl: webglLabel,
      });
      currentTriangles = Math.round(triangles);
    } catch (e) {
      // AbortError = the viewport unmounted mid-load; not an error state.
      if (disposed || (e instanceof DOMException && e.name === 'AbortError')) return;
      setState('error', e instanceof Error ? e.message : 'Unknown model load error');
    }
  };

  let currentTriangles = 0;

  /* ------------------------------------------------------------------ render */
  const tmpV = new THREE.Vector3();
  const loop = () => {
    if (disposed || !renderer || !scene || !camera || !controls) return;
    raf = requestAnimationFrame(loop);
    if (contextLost) return; // paused until the browser restores the WebGL context
    const now = performance.now();
    if (tween) {
      const t = Math.min(1, (now - tween.start) / tween.dur);
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      camera.position.lerpVectors(tween.fromPos, tween.toPos, e);
      const tgt = controls.target;
      tgt.lerpVectors(tween.fromTgt, tween.toTgt, e);
      if (t >= 1) tween = null;
    }
    controls.update();
    // labels: project joint nodes to screen
    if (showLabels && labelEls.size > 0) {
      const rect = canvas.getBoundingClientRect();
      for (const [name, el] of labelEls) {
        const b = joints.get(name);
        if (!b) continue;
        b.node.getWorldPosition(tmpV);
        tmpV.project(camera);
        const x = (tmpV.x * 0.5 + 0.5) * rect.width;
        const y = (-tmpV.y * 0.5 + 0.5) * rect.height;
        const visible = tmpV.z < 1 && x > 0 && x < rect.width && y > 0 && y < rect.height;
        el.style.display = visible ? '' : 'none';
        el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translate(-50%, -140%)`;
      }
    }
    renderer.render(scene, camera);
    lastCalls = renderer.info.render.calls;
    lastGeometries = renderer.info.memory.geometries;
    lastTextures = renderer.info.memory.textures;
    // fps measurement (rolling window of the last 40 frames = stable running average)
    frameTimes.push(now);
    if (frameTimes.length > 40) frameTimes = frameTimes.slice(-40);
    if (now - lastStatsAt > 500 && frameTimes.length > 10) {
      lastStatsAt = now;
      const span = (frameTimes[frameTimes.length - 1]! - frameTimes[0]!) / 1000;
      const frames = frameTimes.length - 1;
      const fps = span > 0 ? Math.round(frames / span) : 0;
      opts.onStats?.({
        fps,
        triangles: currentTriangles,
        drawCalls: lastCalls,
        loadMs: Math.round(loadMs),
        initMs: Math.round(initMs),
        rendererInitMs,
        webgl: webglLabel,
        frameMs: span > 0 ? Math.round((span / frames) * 1000 * 10) / 10 : 0,
        geometries: lastGeometries,
        textures: lastTextures,
      });
    }
  };
  raf = requestAnimationFrame(loop);

  /* ---------------------------------------- WebGL context lost / restored (P4) */
  const onContextLost = (e: Event) => {
    e.preventDefault(); // allow the browser to restore the context
    contextLost = true;
    if (!disposed) {
      setState('loading', 'WebGL context lost — restoring…');
    }
  };
  const onContextRestored = () => {
    if (disposed) return;
    contextLost = false;
    // three re-uploads textures/buffers lazily on the next render; re-render and re-arm.
    resize();
    if (ready) {
      setState('ready');
      applyPreset(currentPreset, false);
    }
    frameTimes = [];
    lastStatsAt = 0;
  };
  canvas.addEventListener('webglcontextlost', onContextLost, false);
  canvas.addEventListener('webglcontextrestored', onContextRestored, false);

  /* ------------------------------------------------------------------ env */
  const setEnv = (env: EnvironmentConfig | null) => {
    if (disposed) return;
    setTerrain(env);
  };

  /* ---------------------------------------------------------------- dispose */
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(raf);
    loadAbort?.abort(); // abort an in-flight GLB fetch; a late parse is disposed in load()
    viewportEl?.removeEventListener('wheel', onWheel, { capture: true } as EventListenerOptions);
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointerup', onPointerUp);
    canvas.removeEventListener('pointermove', onPointerMove);
    canvas.removeEventListener('webglcontextlost', onContextLost, false);
    canvas.removeEventListener('webglcontextrestored', onContextRestored, false);
    canvas.removeEventListener('pointerdown', onTouchPointer, true);
    canvas.removeEventListener('pointerup', onTouchPointer, true);
    canvas.removeEventListener('pointercancel', onTouchPointer, true);
    activeTouchPointers.clear();
    ro?.disconnect();
    controls?.dispose();
    frameTimes = [];
    lastCalls = 0;
    lastGeometries = 0;
    lastTextures = 0;
    scene?.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.geometry?.dispose();
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
          if (!m) continue;
          const std = m as THREE.MeshStandardMaterial;
          std.map?.dispose?.();
          std.normalMap?.dispose?.();
          std.roughnessMap?.dispose?.();
          std.metalnessMap?.dispose?.();
          std.emissiveMap?.dispose?.();
          std.dispose?.();
        }
      }
    });
    envRT?.dispose();
    envTex?.dispose();
    gridHelper?.geometry.dispose();
    (gridHelper?.material as THREE.Material | undefined)?.dispose?.();
    if (scene && terrain) scene.remove(terrain.group);
    terrain?.dispose();
    terrain = null;
    renderer?.dispose();
    renderer?.forceContextLoss?.();
    labelsLayer.remove();
    joints.clear();
    baseMats.clear();
    labelEls.clear();
    modelRoot = null;
    if (overlayGroup) {
      overlayGroup.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
        const mm = m.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mm)) mm.forEach((x) => x.dispose());
        else mm?.dispose?.();
      });
      overlayGroup = null;
    }
    activeRootPose = null;
    scene = null;
    camera = null;
    controls = null;
    renderer = null;
  };

  const controller: H1SceneController = {
    load,
    setJoints: (list) => {
      for (const j of list) {
        const b = joints.get(j.name);
        if (!b) continue;
        const rad = (j.angle * Math.PI) / 180;
        b.node.quaternion.copy(b.baseQuat).multiply(new THREE.Quaternion().setFromAxisAngle(b.axis, rad));
      }
    },
    setSelectedJoint: (name) => {
      if (selected === name) return;
      selected = name;
      refreshHighlight();
    },
    setShowGrid: (v) => {
      showGrid = v;
      if (gridHelper) gridHelper.visible = v;
    },
    setShowLabels: (v) => {
      showLabels = v;
      for (const el of labelEls.values()) el.style.display = v ? '' : 'none';
    },
    setEnv,
    setRootPose: (pose) => {
      activeRootPose = pose;
      if (!modelRoot) return;
      if (pose) {
        modelRoot.position.set(pose.position[0], pose.position[1], pose.position[2]);
        modelRoot.quaternion.set(pose.quaternion[1], pose.quaternion[2], pose.quaternion[3], pose.quaternion[0]);
      } else {
        modelRoot.position.set(0, robotBaseY, 0);
        modelRoot.quaternion.copy(baseQuat);
      }
    },
    setOverlay: (ov) => {
      if (!scene) return;
      if (overlayGroup) {
        scene.remove(overlayGroup);
        overlayGroup.traverse((o) => {
          const m = o as THREE.Mesh;
          if (m.geometry) m.geometry.dispose();
          const mm = m.material as THREE.Material | THREE.Material[] | undefined;
          if (Array.isArray(mm)) mm.forEach((x) => x.dispose());
          else mm?.dispose?.();
        });
        overlayGroup = null;
      }
      if (!ov) return;
      const g = new THREE.Group();
      g.name = 'zw-physics-overlay';
      const flatRing = (radius: number, color: number) => {
        const ring = new THREE.Mesh(new THREE.RingGeometry(radius * 0.72, radius, 24), new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthTest: false }));
        ring.rotation.x = -Math.PI / 2;
        ring.renderOrder = 20;
        return ring;
      };
      const ball = (radius: number, color: number) => {
        const s = new THREE.Mesh(new THREE.SphereGeometry(radius, 16, 12), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.92, depthTest: false }));
        s.renderOrder = 21;
        return s;
      };
      if (ov.support) {
        const y = 0.012;
        const corners: [number, number][] = [
          [ov.support.x_min, ov.support.y_min], [ov.support.x_max, ov.support.y_min],
          [ov.support.x_max, ov.support.y_max], [ov.support.x_min, ov.support.y_max],
        ];
        const pts = corners.map(([x, yy]) => { const p3 = mujocoToThree([x, yy, y]); return new THREE.Vector3(p3[0], p3[1], p3[2]); });
        const geo = new THREE.BufferGeometry().setFromPoints([...pts, pts[0]!]);
        const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0x39d0a0, transparent: true, opacity: 0.9, depthTest: false }));
        line.renderOrder = 19;
        g.add(line);
      }
      if (ov.com) { const b = ball(0.035, 0xff8a3d); const p3 = mujocoToThree(ov.com); b.position.set(p3[0], p3[1], p3[2]); g.add(b); }
      if (ov.cop) { const r = flatRing(0.05, 0x39d0a0); const p3 = mujocoToThree([ov.cop[0], ov.cop[1], 0.02]); r.position.set(p3[0], p3[1], p3[2]); g.add(r); }
      if (ov.capturePoint) { const r = flatRing(0.042, 0x5aa9ff); const p3 = mujocoToThree([ov.capturePoint[0], ov.capturePoint[1], 0.025]); r.position.set(p3[0], p3[1], p3[2]); g.add(r); }
      (['left', 'right'] as const).forEach((side) => {
        const f = ov.feet[side];
        if (!f) return;
        const b = ball(0.026, ov.contacts[side] ? 0x39d0a0 : 0x9aa7b8);
        const p3 = mujocoToThree(f);
        b.position.set(p3[0], p3[1], p3[2]);
        g.add(b);
      });
      overlayGroup = g;
      scene.add(g);
    },
    setCameraPreset: (preset) => {
      applyPreset(preset, true);
    },
    setZoom: (zoom) => {
      const z = Math.min(2.4, Math.max(0.65, zoom));
      if (Math.abs(z - zoomRef) < 0.001) return;
      zoomRef = z;
      applyZoom(z, false);
    },
    resetView: () => {
      zoomRef = 1;
      applyPreset('iso', true);
    },
    resize,
    dispose,
    getInfo: () => ({
      ready,
      jointNames: Array.from(joints.keys()),
      triangles: currentTriangles,
      joints: Array.from(joints.keys()),
      terrain: terrain ? { ...terrain.meta, standTiltZ: terrain.standTiltZ, standTiltX: terrain.standTiltX } : null,
    }),
  };
  return controller;
}
