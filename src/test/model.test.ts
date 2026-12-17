import { describe, expect, it } from 'vitest';
import { existsSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  HUMANOID_MODEL_URL,
  HUMANOID_MODEL_VARIANT,
  HUMANOID_MODEL_VARIANTS,
} from '../components/robot/humanoidModel';

/**
 * ZW-3D-PERFORMANCE-001 invariants:
 *  - P1: optimized GLB + rollback variants exist with the recorded byte sizes;
 *    the original 20.6 MB GLB is preserved untouched.
 *  - P2: the public viewport entry (ProfessionalHumanoidViewport) has NO static
 *    three.js import and lazily imports the WebGL surface.
 */
const ROOT = process.cwd();

describe('3D model variants (P1)', () => {
  it('selected variant is the meshopt build and all recorded variants exist', () => {
    expect(HUMANOID_MODEL_VARIANT).toBe('meshopt');
    expect(HUMANOID_MODEL_URL).toBe('/models/h1/unitree-h1-meshopt.glb');
    for (const [name, v] of Object.entries(HUMANOID_MODEL_VARIANTS)) {
      const file = join(ROOT, 'public', v.url.replace(/^\//, ''));
      expect(existsSync(file), `${name} file exists: ${file}`).toBe(true);
      expect(statSync(file).size, `${name} byte size`).toBe(v.bytes);
    }
  });

  it('keeps the original unoptimized GLB for rollback (20,640,344 bytes)', () => {
    const original = join(ROOT, 'public', 'models', 'h1', 'unitree-h1.glb');
    expect(existsSync(original)).toBe(true);
    expect(statSync(original).size).toBe(20640344);
    expect(HUMANOID_MODEL_VARIANTS.original.url).toBe('/models/h1/unitree-h1.glb');
  });

  it('optimized GLB is >90% smaller than the original while both are GLB v2 containers', () => {
    const orig = readFileSync(join(ROOT, 'public', 'models', 'h1', 'unitree-h1.glb'));
    const opt = readFileSync(join(ROOT, 'public', 'models', 'h1', 'unitree-h1-meshopt.glb'));
    expect(orig.readUInt32LE(0)).toBe(0x46546c67);
    expect(opt.readUInt32LE(0)).toBe(0x46546c67);
    expect(opt.readUInt32LE(4)).toBe(2);
    expect(opt.length).toBeLessThan(orig.length * 0.1); // <10% of original
    // meshopt GLB declares the expected extensions
    const jsonLen = opt.readUInt32LE(12);
    const json = JSON.parse(opt.subarray(20, 20 + jsonLen).toString('utf8'));
    expect(json.extensionsUsed).toContain('EXT_meshopt_compression');
    expect(json.extensionsUsed).toContain('KHR_mesh_quantization');
    // 19 joint nodes with extras.joint preserved in the optimized GLB
    const jointNodes = (json.nodes as { extras?: { joint?: { name: string } } }[]).filter((n) => n.extras?.joint);
    expect(jointNodes).toHaveLength(19);
    expect(json.meshes).toHaveLength(21);
    expect(json.materials).toHaveLength(2);
  });
});

describe('P2 code-split entry invariants', () => {
  const wrapper = readFileSync(join(ROOT, 'src', 'components', 'robot', 'ProfessionalHumanoidViewport.tsx'), 'utf8');
  const model = readFileSync(join(ROOT, 'src', 'components', 'robot', 'humanoidModel.ts'), 'utf8');

  it('public viewport entry has no static three.js import and lazily loads the surface', () => {
    expect(wrapper).not.toMatch(/from ['"]three['"]/);
    expect(wrapper).not.toMatch(/from ['"]three\/addons/);
    expect(wrapper).not.toMatch(/from ['"]\.\/three\//);
    expect(wrapper).toMatch(/lazy\(async \(\) => \{/);
    expect(wrapper).toMatch(/await import\(['"]\.\/RobotViewportSurface['"]\)/);
  });

  it('humanoidModel.ts stays free of three.js / React imports (safe for non-3D code)', () => {
    expect(model).not.toMatch(/from ['"]three/);
    expect(model).not.toMatch(/from ['"]react/);
  });
});
