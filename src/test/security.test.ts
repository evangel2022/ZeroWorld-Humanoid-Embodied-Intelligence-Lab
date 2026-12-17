import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  MAX_IMPORT_EXPERIMENTS,
  MAX_IMPORT_RUNS,
  STORAGE_KEY,
  buildExportFile,
  freshPreviewState,
  loadPreviewState,
  parseImportFile,
  savePreviewState,
  validateImportPayload,
} from '../lib/persistence';
import { RUNTIME_STORAGE_KEY, validateArtifact, validateResult, parseRuntimeState, serializeRuntimeState, RUNTIME_SCHEMA_VERSION } from '../core';
import { createRuntime } from '../core';

/**
 * ZW-PRE-RELEASE-001 · P5 security & data governance tests.
 * Covers: credential scan of the source tree, hostile / malformed import
 * payloads (prototype pollution, oversized arrays, wrong shapes), localStorage
 * integrity (corrupt data never crashes), artifact metadata trust, and the
 * no-dangerous-HTML rule.
 */

const ROOT = process.cwd();
function walk(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop() as string;
    for (const name of readdirSync(cur)) {
      const full = join(cur, name);
      if (statSync(full).isDirectory()) {
        if (name === 'node_modules' || name === 'dist') continue;
        stack.push(full);
      } else if (exts.some((e) => full.endsWith(e))) out.push(full);
    }
  }
  return out;
}
const srcFiles = walk(join(ROOT, 'src'), ['.ts', '.tsx', '.css']);
const readAll = (files: string[]) => files.map((f) => ({ f, s: readFileSync(f, 'utf8') }));
/** Application source only (exclude the test directory itself — it contains the scan patterns). */
const appFiles = srcFiles.filter((f) => !relative(ROOT, f).replace(/\\/g, '/').startsWith('src/test/'));

describe('P5 credential / secret hygiene', () => {
  it('no credentials, API keys, private keys or tokens in src/ (pattern scan)', () => {
    const patterns: RegExp[] = [
      /sk-[A-Za-z0-9]{20,}/,
      /AKIA[0-9A-Z]{16}/,
      /ghp_[A-Za-z0-9]{20,}/,
      /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY/,
      /(api[_-]?key|secret|password|passwd|token)\s*[:=]\s*['"][A-Za-z0-9_\-]{12,}['"]/i,
      /Authorization\s*:\s*['"]?Bearer\s+[A-Za-z0-9._\-]{10,}/i,
    ];
    const hits: string[] = [];
    for (const { f, s } of readAll(appFiles)) {
      for (const re of patterns) if (re.test(s)) hits.push(`${relative(ROOT, f)} matches ${re}`);
    }
    expect(hits).toEqual([]);
  });

  it('no dangerouslySetInnerHTML / eval / new Function in UI source', () => {
    const hits: string[] = [];
    for (const { f, s } of readAll(appFiles)) {
      expect(/dangerouslySetInnerHTML/.test(s), `${relative(ROOT, f)} uses dangerouslySetInnerHTML`).toBe(false);
      expect(/\beval\s*\(/.test(s), `${relative(ROOT, f)} uses eval`).toBe(false);
      expect(/new Function\s*\(/.test(s), `${relative(ROOT, f)} uses new Function`).toBe(false);
    }
    expect(hits).toEqual([]);
  });

  it('no .env files, credentials or private keys inside the repository tree', () => {
    const top = readdirSync(ROOT);
    const envFiles = top.filter((n) => /^\.env(\.|$)/.test(n) || n === 'credentials.json' || n === 'id_rsa');
    expect(envFiles).toEqual([]);
  });
});

describe('P5 hostile / malformed import payloads', () => {
  it('rejects non-JSON, non-object and structurally invalid payloads without throwing', () => {
    for (const bad of ['', 'not json', 'null', '[]', '"str"', '123', 'true', '{}', '{"format":"zeroworld-preview-export"}', '{"format":"zeroworld-preview-export","data":null}', '{"format":"zeroworld-preview-export","data":{"version":2}}']) {
      const res = parseImportFile(bad);
      expect(res.ok, `payload ${bad}`).toBe(false);
      expect(typeof res.error).toBe('string');
    }
    // Raw (non-export) persisted state with the right shape/version is accepted.
    const raw = JSON.stringify(freshPreviewState());
    expect(parseImportFile(raw).ok).toBe(true);
  });

  it('prototype pollution payloads are rejected or safely contained (Object.prototype not polluted)', () => {
    const before = ({} as Record<string, unknown>).polluted;
    expect(before).toBeUndefined();
    const payloads = [
      '{"format":"zeroworld-preview-export","__proto__":{"polluted":true},"data":{"version":1,"experiments":[],"runs":[],"environments":[],"trainingConfig":{},"envConfig":{}}}',
      '{"__proto__":{"polluted":true},"version":1,"experiments":[],"runs":[],"environments":[],"trainingConfig":{},"envConfig":{}}',
      '{"format":"zeroworld-preview-export","data":{"version":1,"experiments":[{"__proto__":{"polluted":true},"id":"exp-1","name":"X","config":{},"env":{}}],"runs":[],"environments":[],"trainingConfig":{},"envConfig":{}}}',
      '{"format":"zeroworld-preview-export","data":{"version":1,"experiments":[],"runs":[],"environments":[],"trainingConfig":{"constructor":{"prototype":{"polluted":true}}},"envConfig":{}}}',
    ];
    for (const p of payloads) {
      const res = parseImportFile(p);
      // Either rejected or accepted as plain data; in no case may Object.prototype change.
      expect(() => JSON.stringify(res)).not.toThrow();
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted')).toBe(false);
    }
  });

  it('rejects oversized arrays before applying (experiments/runs/environments limits)', () => {
    const base = freshPreviewState();
    const tooManyExperiments = { ...base, experiments: Array.from({ length: MAX_IMPORT_EXPERIMENTS + 1 }, (_, i) => ({ ...base.experiments[0], id: `exp-${i}` })) };
    expect(validateImportPayload(tooManyExperiments).ok).toBe(false);
    const tooManyRuns = { ...base, runs: Array.from({ length: MAX_IMPORT_RUNS + 1 }, (_, i) => ({ ...base.runs[0], runId: `run-${i}` })) };
    expect(validateImportPayload(tooManyRuns).ok).toBe(false);
    const tooManyEnv = { ...base, environments: Array.from({ length: 201 }, (_, i) => ({ id: `env-${i}`, name: `E${i}`, description: '', config: { ...base.envConfig } })) };
    expect(validateImportPayload(tooManyEnv).ok).toBe(false);
    // Limits are above any legitimate demo payload (the fresh state is tiny).
    expect(base.experiments.length).toBeLessThan(MAX_IMPORT_EXPERIMENTS);
    expect(base.runs.length).toBeLessThan(MAX_IMPORT_RUNS);
  });

  it('rejects an import payload above the 8 MB text limit without parsing it', () => {
    const big = `{"format":"zeroworld-preview-export","data":{"pad":"${'x'.repeat(8 * 1024 * 1024)}"}}`;
    const res = parseImportFile(big);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/too large/i);
  });

  it('rejects tampered export version / preview flag mismatches', () => {
    const file = buildExportFile(freshPreviewState());
    expect(validateImportPayload(file).ok).toBe(true);
    const wrongFormat = { ...file, format: 'something-else', data: { ...freshPreviewState() } };
    const res = validateImportPayload(wrongFormat);
    // A non-export object with a `format` field is treated as raw state → missing/invalid version rejected.
    expect(res.ok).toBe(false);
  });
});

describe('P5 localStorage integrity', () => {
  it('corrupt preview state is reported as corrupt (never throws) and the app-level loader keeps working', () => {
    window.localStorage.setItem(STORAGE_KEY, '{ broken json');
    expect(loadPreviewState().status).toBe('corrupt');
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 99, experiments: [], runs: [] }));
    expect(loadPreviewState().status).toBe('version_mismatch');
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, experiments: [{ id: 1 }], runs: [], environments: [], trainingConfig: {}, envConfig: {} }));
    expect(loadPreviewState().status).toBe('corrupt');
    // Saving a valid state works again after the corrupt one.
    expect(savePreviewState(freshPreviewState())).toBe(true);
    expect(loadPreviewState().status).toBe('ok');
  });

  it('corrupt runtime state is discarded on load with a disclosed event, and the runtime remains usable', () => {
    const runtime = createRuntime({ stepDelayMs: 0, persistence: { load: () => '{ not valid', save: () => true, clear: () => undefined } });
    const discarded = runtime.getEvents('').some((e) => e.type === 'runtime.recovered' && e.data?.discarded === true);
    expect(discarded).toBe(true);
    expect(runtime.listRuns()).toHaveLength(0);
    // Still usable after discarding corrupt state.
    const run = runtime.submit({ kind: 'simulation', simulation: { robotId: 'zw-h1', envId: null, env: { ...freshPreviewState().envConfig }, taskId: 'flat-locomotion', camera: 'iso', zoom: 1, showGrid: true, showLabels: false, seed: 1, steps: 1, stepIntervalMs: 0 } });
    expect(runtime.getRun(run.runId)?.status).toBe('queued');
  });

  it('runtime state with a tampered artifact (hasWeights:true) is rejected by the persisted-state validator', () => {
    const state = {
      schemaVersion: RUNTIME_SCHEMA_VERSION,
      runtimeId: 'zk_t',
      savedAt: new Date().toISOString(),
      runs: [],
      events: [],
      logs: [],
      results: {},
      artifacts: { art_x: { artifactId: 'art_x', runId: 'r1', kind: 'checkpoint-manifest', name: 'x', mime: 'application/json', bytes: 1, label: 'MOCK', hasWeights: true, createdAt: new Date().toISOString(), digest: 'd', description: 'x' } },
      counters: { event: 0, run: 0 },
    };
    const parsed = parseRuntimeState(serializeRuntimeState(state as never));
    expect(parsed.ok).toBe(false);
    // Direct artifact validation also rejects it.
    expect(validateArtifact(state.artifacts.art_x).ok).toBe(false);
    // A label other than MOCK/PREVIEW is not accepted for results.
    const badResult = { kind: 'training', label: 'REAL', summary: {} };
    expect(validateResult(badResult).ok).toBe(false);
  });

  it('runtime loads only valid artifacts/results from persisted state (tampered entries filtered)', () => {
    const raw = serializeRuntimeState({
      schemaVersion: RUNTIME_SCHEMA_VERSION,
      runtimeId: 'zk_t2',
      savedAt: new Date().toISOString(),
      runs: [],
      events: [],
      logs: [],
      results: { bad: { kind: 'training', label: 'REAL', summary: {} } as never },
      artifacts: { art_bad: { artifactId: 'art_bad', runId: 'r1', kind: 'checkpoint-manifest', name: 'x', mime: 'application/json', bytes: 1, label: 'MOCK', hasWeights: true, createdAt: new Date().toISOString(), digest: 'd', description: 'x' } as never },
      counters: { event: 0, run: 0 },
    });
    void raw;
    // The persisted validator rejects the state (defence in depth); the runtime discards it.
    const runtime = createRuntime({ stepDelayMs: 0, persistence: { load: () => raw, save: () => true, clear: () => undefined } });
    expect(runtime.getResult('bad')).toBeNull();
    expect(runtime.getArtifact('art_bad')).toBeNull();
    expect(runtime.getEvents('').some((e) => e.type === 'runtime.recovered' && e.data?.discarded === true)).toBe(true);
  });

  it('runtime key and preview key stay independent (integrity: corrupt runtime key never touches preview data)', () => {
    const preview = freshPreviewState();
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preview));
    window.localStorage.setItem(RUNTIME_STORAGE_KEY, '{ corrupted runtime');
    const runtime = createRuntime({ stepDelayMs: 0, persistence: { load: () => window.localStorage.getItem(RUNTIME_STORAGE_KEY), save: () => true, clear: () => undefined } });
    expect(runtime.getEvents('').some((e) => e.type === 'runtime.recovered' && e.data?.discarded === true)).toBe(true);
    // Preview data is intact.
    const loaded = loadPreviewState();
    expect(loaded.status).toBe('ok');
    expect(loaded.state?.experiments.length).toBe(preview.experiments.length);
  });
});
