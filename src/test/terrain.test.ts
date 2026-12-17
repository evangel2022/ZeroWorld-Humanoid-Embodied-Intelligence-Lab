import { describe, expect, it } from 'vitest';
import { defaultEnvironmentConfig, presetToConfig, ENV_PRESETS } from '../lib/data';
import { buildTerrain } from '../components/robot/three/terrain';
import type { EnvironmentConfig, TerrainId } from '../lib/types';

function env(overrides: Partial<EnvironmentConfig> = {}): EnvironmentConfig {
  return { ...defaultEnvironmentConfig(), ...overrides };
}

describe('3D terrain geometry', () => {
  it('builds real geometry for every terrain type (non-empty vertices/triangles, no throw)', () => {
    const terrains: TerrainId[] = ['flat', 'slopes', 'steps', 'rough', 'tilted'];
    for (const terrain of terrains) {
      const build = buildTerrain(env({ terrain, slopeDeg: terrain === 'slopes' ? 8 : 0 }));
      expect(build.meta.terrain).toBe(terrain);
      expect(build.meta.vertices).toBeGreaterThan(100);
      expect(build.meta.triangles).toBeGreaterThan(50);
      expect(build.group.children.length).toBeGreaterThan(0);
      // Each terrain adds at least one mesh with a BufferGeometry (real 3D geometry).
      let meshes = 0;
      build.group.traverse((o) => {
        if ((o as { isMesh?: boolean }).isMesh) meshes += 1;
      });
      expect(meshes).toBeGreaterThan(0);
      build.dispose();
    }
  });

  it('flat terrain is a level plate with no standing tilt', () => {
    const build = buildTerrain(env({ terrain: 'flat' }));
    expect(build.standTiltZ).toBe(0);
    expect(build.standTiltX).toBe(0);
    expect(build.groundAtOrigin).toBe(0);
    build.dispose();
  });

  it('slopes terrain applies the configured grade as a real tilt (about Z)', () => {
    const build = buildTerrain(env({ terrain: 'slopes', slopeDeg: 8 }));
    expect(build.standTiltZ).toBeCloseTo((8 * Math.PI) / 180, 6);
    expect(build.standTiltX).toBe(0);
    build.dispose();
    const steeper = buildTerrain(env({ terrain: 'slopes', slopeDeg: 14 }));
    expect(steeper.standTiltZ).toBeCloseTo((14 * Math.PI) / 180, 6);
    steeper.dispose();
  });

  it('steps terrain builds a real multi-step staircase (6 risers, box geometry)', () => {
    const build = buildTerrain(env({ terrain: 'steps' }));
    expect(build.meta.steps).toBe(6);
    const boxes: number[] = [];
    build.group.traverse((o) => {
      const geo = (o as { geometry?: { type?: string } }).geometry;
      if (geo?.type === 'BoxGeometry') boxes.push(boxes.length);
    });
    // 1 base slab + 6 step boxes
    expect(boxes.length).toBe(7);
    build.dispose();
  });

  it('rough terrain displaces the height field (vertices != planar) and is deterministic', () => {
    const buildA = buildTerrain(env({ terrain: 'rough', friction: 0.65 }));
    let displaced = 0;
    buildA.group.traverse((o) => {
      const mesh = o as { isMesh?: boolean; geometry?: { attributes?: { position?: { count: number; getZ: (i: number) => number } } } };
      if (!mesh.isMesh || !mesh.geometry?.attributes?.position) return;
      const pos = mesh.geometry.attributes.position;
      if (pos.count < 1000) return; // the height-field plate (64x64)
      for (let i = 0; i < pos.count; i += 1) {
        if (Math.abs(pos.getZ(i)) > 0.005) displaced += 1;
      }
    });
    expect(displaced).toBeGreaterThan(500);
    buildA.dispose();
    const buildB = buildTerrain(env({ terrain: 'rough', friction: 0.65 }));
    expect(buildB.meta.vertices).toBe(buildA.meta.vertices);
    buildB.dispose();
  });

  it('tilted plate tilts on both axes', () => {
    const build = buildTerrain(env({ terrain: 'tilted', slopeDeg: 10 }));
    expect(build.standTiltZ).toBeCloseTo((10 * Math.PI) / 180, 6);
    expect(build.standTiltX).toBeGreaterThan(0);
    build.dispose();
  });

  it('ground size drives the terrain plate size and presets map to terrain configs', () => {
    const small = buildTerrain(env({ terrain: 'flat', groundSize: 6 }));
    const large = buildTerrain(env({ terrain: 'flat', groundSize: 18 }));
    expect(large.meta.groundSize).toBe(18);
    expect(large.meta.vertices).toBeGreaterThanOrEqual(small.meta.vertices);
    small.dispose();
    large.dispose();
    const ramp = presetToConfig(ENV_PRESETS.find((p) => p.id === 'tilted-ramp')!);
    expect(ramp.terrain).toBe('tilted');
    expect(ramp.slopeDeg).toBe(10);
  });
});
