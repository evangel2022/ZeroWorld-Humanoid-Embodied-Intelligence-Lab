/* ==========================================================================
   ZW-3D-PERFORMANCE-001 · Single source of truth for the shared humanoid asset.
   Kept free of three.js imports so non-3D code/tests can reference the model
   without pulling the WebGL engine into the initial bundle.
   ========================================================================== */

/**
 * Shared Unitree H1 GLB used by every 3D viewport (Dashboard / Simulation Lab /
 * Environment Studio / Experiment Detail).
 *
 * Optimized build (P1): welded indexed geometry + angle-thresholded smooth
 * normals + EXT_meshopt_compression + KHR_mesh_quantization — 1.78 MB vs the
 * original 20.64 MB (91.4% smaller), same 21 meshes / 286,408 triangles / 19
 * joint nodes. The original unoptimized GLB stays in the same folder for
 * rollback: set HUMANOID_MODEL_VARIANT = 'original' (or point modelUrl at
 * '/models/h1/unitree-h1.glb') and the viewport loads it without any other change.
 */
export type HumanoidModelVariant = 'meshopt' | 'welded' | 'original' | 'draco';

export const HUMANOID_MODEL_VARIANTS: Record<HumanoidModelVariant, { url: string; bytes: number; note: string }> = {
  meshopt: {
    url: '/models/h1/unitree-h1-meshopt.glb',
    bytes: 1779628,
    note: 'P1 default: welded + smooth normals + EXT_meshopt_compression + KHR_mesh_quantization (pos 14-bit / normal 10-bit). Needs MeshoptDecoder (bundled in the lazy 3D chunk).',
  },
  welded: {
    url: '/models/h1/unitree-h1-welded.glb',
    bytes: 9278040,
    note: 'Rollback A: welded + smooth normals, no extension/decoder. Lossless float32 attributes.',
  },
  original: {
    url: '/models/h1/unitree-h1.glb',
    bytes: 20640344,
    note: 'Rollback B: original raw STL->GLB export (flat facet normals, 859k unindexed vertices), no decoder.',
  },
  draco: {
    url: '/models/h1/unitree-h1-draco.glb',
    bytes: 1095432,
    note: 'Evaluated alternative: KHR_draco_mesh_compression. Smaller but slower decode; not selected.',
  },
};

/** Selected variant for the app (rollback = change this one line / pass modelUrl). */
export const HUMANOID_MODEL_VARIANT: HumanoidModelVariant = 'meshopt';
export const HUMANOID_MODEL_URL = HUMANOID_MODEL_VARIANTS[HUMANOID_MODEL_VARIANT].url;
export const HUMANOID_MODEL_LABEL = 'UNITREE H1 · 19 DoF';

/** Renderer/scene statistics emitted by the 3D scene controller (type only - no runtime import). */
export interface H1SceneStats {
  fps: number;
  triangles: number;
  drawCalls: number;
  loadMs: number;
  initMs: number;
  /** Time from controller creation until the WebGL renderer/scene is initialised (before model load). */
  rendererInitMs?: number;
  webgl: string;
  /** Running average frame time (ms) over the sampled window. */
  frameMs?: number;
  /** GPU resource counts from renderer.info.memory. */
  geometries?: number;
  textures?: number;
}
