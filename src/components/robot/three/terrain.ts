/* ==========================================================================
   ZeroWorld · 3D terrain geometry for the humanoid environment preview.

   Presentation-only geometry (no collision / no physics). Every terrain type
   is real 3D geometry:
     flat    level plate
     slopes  inclined plate (about Z, grade = env.slopeDeg)
     tilted  plate rotated on both axes (slope + cross tilt)
     steps   real risers/treads (box geometry staircase)
     rough   displaced height-field plate (deterministic noise)
   The robot stands at the origin, which is on the terrain surface (y = 0).
   ========================================================================== */
import * as THREE from 'three';
import type { EnvironmentConfig, TerrainId } from '../../../lib/types';

export interface TerrainBuild {
  group: THREE.Group;
  /** Height of the terrain surface at the world origin (metres). */
  groundAtOrigin: number;
  /** Tilt (radians) about +Z that a body standing on the surface should adopt. */
  standTiltZ: number;
  /** Tilt (radians) about +X for the stand pose (tilted plate only). */
  standTiltX: number;
  /** Diagnostic metadata, also used by tests. */
  meta: {
    terrain: TerrainId;
    slopeDeg: number;
    groundSize: number;
    steps: number;
    roughness: number;
    vertices: number;
    triangles: number;
  };
  dispose(): void;
}

const TERRAIN_COLORS: Record<TerrainId, number> = {
  flat: 0x151b25,
  slopes: 0x141a24,
  steps: 0x182030,
  rough: 0x1c1c1e,
  tilted: 0x171d29,
};

/** Deterministic 2D value noise in [0,1). */
function hash2(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
function valueNoise(x: number, y: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi, seed);
  const b = hash2(xi + 1, yi, seed);
  const c = hash2(xi, yi + 1, seed);
  const d = hash2(xi + 1, yi + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function makeMaterial(color: number, roughness: number): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness: 0.08 });
}

/**
 * Build the terrain geometry for an environment config.
 * Returns a group whose origin is the robot's standing point.
 */
export function buildTerrain(env: EnvironmentConfig | null): TerrainBuild {
  const terrain: TerrainId = env?.terrain ?? 'flat';
  const slopeDeg = env?.slopeDeg ?? 0;
  const groundSize = Math.max(4, Math.min(24, env?.groundSize ?? 12));
  const friction = env?.friction ?? 0.9;
  const roughness = terrain === 'rough' ? 0.7 : terrain === 'steps' ? 0.35 : 0;
  const slopeRad = (slopeDeg * Math.PI) / 180;
  const seed = Math.round((env?.friction ?? 0.9) * 1000 + slopeDeg * 37 + groundSize * 13 + (env?.gridResolution ?? 0.1) * 100);
  const color = TERRAIN_COLORS[terrain] ?? 0x151b25;
  const matRoughness = Math.min(1, 0.95 - friction * 0.25);

  const group = new THREE.Group();
  group.name = `terrain:${terrain}`;
  const disposables: { dispose(): void }[] = [];
  const track = <T extends { dispose(): void }>(x: T): T => {
    disposables.push(x);
    return x;
  };

  let vertices = 0;
  let triangles = 0;
  let groundAtOrigin = 0;
  let standTiltZ = 0;
  let standTiltX = 0;
  let steps = 0;

  const addMesh = (geo: THREE.BufferGeometry, mat: THREE.Material, castShadow = false, receiveShadow = true) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    group.add(mesh);
    return mesh;
  };

  if (terrain === 'steps') {
    // Real staircase: flat approach around the robot, then treads/risers rising along +X.
    steps = 6;
    const rise = 0.12;
    const run = 0.42;
    const width = 2.6;
    const startZ = 0.9;
    const totalDepth = startZ + steps * run + 0.5;
    const half = Math.max(groundSize / 2, totalDepth / 2 + 0.5);

    // Build the staircase rising along -Z (robot's left, visible in the default iso
    // camera and in the side camera) on a level approach platform.
    const stepsGroup = new THREE.Group();
    stepsGroup.name = 'terrain:steps:staircase';
    stepsGroup.rotation.y = Math.PI / 2; // rotate +X build axis onto -Z
    group.add(stepsGroup);

    // Approach platform: robot (origin) stands on this level slab at y = 0.
    const baseGeo = track(new THREE.BoxGeometry(totalDepth, 0.12, width + 2.4));
    const baseMat = track(makeMaterial(color, matRoughness));
    const base = new THREE.Mesh(baseGeo, baseMat);
    base.receiveShadow = true;
    base.position.set(totalDepth / 2 - 0.6, -0.06, 0);
    stepsGroup.add(base);

    for (let i = 0; i < steps; i += 1) {
      const h = rise * (i + 1);
      const geo = track(new THREE.BoxGeometry(run, h, width));
      const m = track(makeMaterial(i % 2 === 0 ? color : color + 0x040608, matRoughness));
      const box = new THREE.Mesh(geo, m);
      box.castShadow = true;
      box.receiveShadow = true;
      box.position.set(startZ + run / 2 + i * run, h / 2, 0);
      stepsGroup.add(box);
      const vc = geo.getAttribute('position')?.count ?? 0;
      vertices += vc;
      triangles += geo.index ? geo.index.count / 3 : vc / 3;
    }

    // Ground skirt (large plate below the slab) so the scene reads as a floor.
    const skirtGeo = track(new THREE.CircleGeometry(Math.max(half + 2.2, 5.4), 56));
    const skirtMat = track(makeMaterial(0x0e131b, Math.min(1, matRoughness + 0.08)));
    const skirt = addMesh(skirtGeo, skirtMat);
    skirt.rotation.x = -Math.PI / 2;
    skirt.position.y = -0.121;

    const bc = baseGeo.getAttribute('position')?.count ?? 0;
    const sc = skirtGeo.getAttribute('position')?.count ?? 0;
    vertices += bc + sc;
    triangles += (bc + sc) / 3;
    groundAtOrigin = 0;
    standTiltZ = 0;
  } else if (terrain === 'rough') {
    // Displaced height-field plate; flat near the robot's standing point.
    const size = Math.max(groundSize, 6);
    const seg = 64;
    const geo = track(new THREE.PlaneGeometry(size, size, seg, seg));
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const amp = 0.16;
    for (let i = 0; i < pos.count; i += 1) {
      const x = pos.getX(i);
      const y = pos.getY(i); // plane local Y -> world Z after rotation
      const r = Math.hypot(x, y);
      // Fade the displacement near the standing point so feet sit on y≈0.
      const ramp = Math.min(1, Math.max(0, (r - 0.35) / 0.9));
      const n =
        valueNoise(x * 0.7 + 3.1, y * 0.7 - 1.7, seed) * 0.6 +
        valueNoise(x * 1.8 - 2.0, y * 1.8 + 4.0, seed + 17) * 0.4;
      pos.setZ(i, (n - 0.5) * 2 * amp * ramp);
    }
    geo.computeVertexNormals();
    const mat = track(makeMaterial(color, matRoughness));
    const mesh = addMesh(geo, mat);
    mesh.rotation.x = -Math.PI / 2;
    // Skirt to hide the plate edge
    const skirtGeo = track(new THREE.CircleGeometry(size * 0.72, 56));
    const skirtMat = track(makeMaterial(0x0d1117, 0.95));
    const skirt = addMesh(skirtGeo, skirtMat);
    skirt.rotation.x = -Math.PI / 2;
    skirt.position.y = -0.16;
    const gcnt = geo.getAttribute('position')?.count ?? 0;
    const sgcnt = skirtGeo.getAttribute('position')?.count ?? 0;
    vertices = gcnt + sgcnt;
    triangles = (gcnt + sgcnt) / 3;
    groundAtOrigin = 0;
    standTiltZ = 0;
  } else {
    // flat / slopes / tilted: a plate (grid mesh for lighting), rotated as needed.
    const size = Math.max(groundSize, 6);
    const seg = 32;
    const geo = track(new THREE.PlaneGeometry(size, size, seg, seg));
    geo.rotateX(-Math.PI / 2);
    const mat = track(makeMaterial(color, matRoughness));
    const mesh = addMesh(geo, mat);
    if (terrain === 'slopes' && slopeDeg !== 0) {
      mesh.rotation.z = slopeRad;
      standTiltZ = slopeRad;
    } else if (terrain === 'tilted') {
      const tilt = slopeDeg !== 0 ? slopeRad : (10 * Math.PI) / 180;
      const cross = (4 * Math.PI) / 180;
      mesh.rotation.z = tilt;
      mesh.rotation.x = cross;
      standTiltZ = tilt;
      standTiltX = cross;
    }
    const skirtGeo = track(new THREE.CircleGeometry(size * 0.5 + 3.2, 56));
    const skirtMat = track(makeMaterial(0x0b1017, 0.94));
    const skirt = addMesh(skirtGeo, skirtMat);
    skirt.rotation.x = -Math.PI / 2;
    skirt.position.y = -0.03;
    const gcnt = geo.getAttribute('position')?.count ?? 0;
    const sgcnt = skirtGeo.getAttribute('position')?.count ?? 0;
    vertices = gcnt + sgcnt;
    triangles = (gcnt + sgcnt) / 3;
    groundAtOrigin = 0;
  }

  return {
    group,
    groundAtOrigin,
    standTiltZ,
    standTiltX,
    meta: { terrain, slopeDeg, groundSize, steps, roughness, vertices, triangles },
    dispose() {
      for (const d of disposables) d.dispose();
      group.removeFromParent();
    },
  };
}
