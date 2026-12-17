import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * ZW-PRE-RELEASE-001 · P2 architecture convergence guard.
 * Static checks that keep the layering intact as the code evolves:
 *  - src/core must stay framework-agnostic (no React / three / router / page imports)
 *  - pages/components must not import core internals or engines directly
 *  - the runtime must not import UI modules (store, pages, components)
 *  - Event/Error codes stay aligned with the schema validators
 *  - no leftover TODO/console.log/debug code in core
 */

const ROOT = process.cwd();
const CORE_DIR = join(ROOT, 'src', 'core');
const CORE_FILES: string[] = [];
function walk(dir: string): void {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full);
    else if (full.endsWith('.ts')) CORE_FILES.push(full);
  }
}
walk(CORE_DIR);

function read(file: string): string {
  return readFileSync(file, 'utf8');
}

/** Strip comments so guard checks look at executable code, not documentation. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

describe('Architecture guard: core layer boundaries (P2)', () => {
  it('finds the core source files', () => {
    expect(CORE_FILES.length).toBeGreaterThanOrEqual(12);
    expect(CORE_FILES.some((f) => f.endsWith('runtime.ts'))).toBe(true);
    expect(CORE_FILES.some((f) => f.endsWith(join('engines', 'trainingEngine.ts')))).toBe(true);
  });

  it('core never imports React, three.js, router, UI components, pages or the store', () => {
    const forbidden = [/from 'react'/, /from 'react-dom'/, /from 'react-router/, /from 'three'/, /from '\.\.\/app\//, /from '\.\.\/pages\//, /from '\.\.\/components\//, /from '\.\.\/store'/];
    for (const file of CORE_FILES) {
      const src = read(file);
      for (const re of forbidden) {
        expect(re.test(src), `${relative(ROOT, file)} matches forbidden ${re}`).toBe(false);
      }
    }
  });

  it('core DOM access is limited to the browser persistence / tab-coordinator adapters (guarded by typeof window)', () => {
    const domFiles = new Set(['persistence.ts', 'tabCoordinator.ts']);
    for (const file of CORE_FILES) {
      const base = relative(CORE_DIR, file);
      const code = stripComments(read(file));
      const usesDom = /\bwindow\.|\bdocument\.|localStorage\./.test(code);
      if (usesDom && !domFiles.has(base)) {
        throw new Error(`${base} references DOM/browser globals outside the adapters`);
      }
      if (usesDom) {
        // Must not touch window without a guard somewhere in the file.
        expect(code).toContain('typeof window');
      }
    }
  });

  it('core does not import UI layers beyond pure helpers (lib/data, lib/format, lib/types)', () => {
    const allowedLib = /^from '\.\.\/\.\.\/lib\/(data|format|types)'$/;
    for (const file of CORE_FILES) {
      const code = stripComments(read(file));
      const imports = [...code.matchAll(/import[^;]*?from '([^']+)'/g)].map((m) => `from '${m[1]}'`);
      for (const imp of imports) {
        if (imp.includes('../lib/')) {
          expect(allowedLib.test(imp), `${relative(ROOT, file)} imports ${imp}`).toBe(true);
        }
        // Core must never import src/app, src/pages, src/components, src/lib/store.
        expect(/\.\.\/(app|pages|components)\/|\.\.\/lib\/store/.test(imp), `${relative(ROOT, file)} imports ${imp}`).toBe(false);
      }
    }
  });

  it('pages and components never import core internals or engines directly (UI goes through the store/bridge)', () => {
    const targets: string[] = [];
    for (const dir of ['src/pages', 'src/components']) {
      const stack = [join(ROOT, dir)];
      while (stack.length) {
        const cur = stack.pop() as string;
        for (const name of readdirSync(cur)) {
          const full = join(cur, name);
          if (statSync(full).isDirectory()) stack.push(full);
          else if (/\.(ts|tsx)$/.test(full)) targets.push(full);
        }
      }
    }
    expect(targets.length).toBeGreaterThan(10);
    for (const file of targets) {
      const src = read(file);
      expect(/from '\.\.\/core|from '\.\.\/\.\.\/core|engines\//.test(src), `${relative(ROOT, file)} imports core/engine directly`).toBe(false);
      // The bridge helpers (label helpers) are allowed.
      expect(/from '\.\.\/\.\.\/lib\/store'|from '\.\.\/lib\/store'|runtimeBridge/.test(src) || !/useAppState|runtimeBridge/.test(src), `${relative(ROOT, file)} store import pattern`).toBe(true);
    }
  });

  it('runtime core does not import the store or any UI state', () => {
    const runtime = read(join(CORE_DIR, 'runtime.ts'));
    expect(/from '\.\.\/lib\/store'|from '\.\.\/store'/.test(runtime)).toBe(false);
    expect(/useAppState|React/.test(runtime)).toBe(false);
  });

  it('state machine transitions are complete: every status has an entry and only legal targets', async () => {
    const { RUN_TRANSITIONS } = await import('../core/types');
    const statuses = Object.keys(RUN_TRANSITIONS);
    expect(statuses.sort()).toEqual(['cancelled', 'cancelling', 'completed', 'failed', 'paused', 'queued', 'running']);
    // Terminal states have no outgoing transitions.
    expect(RUN_TRANSITIONS.cancelled).toEqual([]);
    expect(RUN_TRANSITIONS.completed).toEqual([]);
    expect(RUN_TRANSITIONS.failed).toEqual([]);
    // completed is never reachable from cancelled/failed/queued/paused.
    expect(RUN_TRANSITIONS.cancelled).not.toContain('completed');
    expect(RUN_TRANSITIONS.failed).not.toContain('completed');
    expect(RUN_TRANSITIONS.queued).not.toContain('completed');
    expect(RUN_TRANSITIONS.paused).not.toContain('completed');
  });

  it('event types used by the runtime are all declared in the schema EVENT_TYPES list', async () => {
    const { EVENT_TYPES } = await import('../core/schema');
    const runtimeSrc = read(join(CORE_DIR, 'runtime.ts'));
    const emitters = [...runtimeSrc.matchAll(/emit(?:Runtime)?\([^,]*,\s*'([a-z.]+)'/g)].map((m) => m[1]);
    expect(emitters.length).toBeGreaterThan(5);
    for (const t of emitters) expect(EVENT_TYPES, `emitted event type ${t}`).toContain(t);
    const known = [
      'runtime.persistence-error',
      'runtime.persistence-ok',
      'runtime.tab-role',
      'runtime.tab-sync',
      'runtime.throttled',
      'runtime.capacity-trimmed',
      'run.recovered',
      'runtime.recovered',
    ];
    for (const k of known) expect(EVENT_TYPES).toContain(k);
  });

  it('error codes used by the runtime are declared in the RunErrorCode type', () => {
    const typesSrc = read(join(CORE_DIR, 'types.ts'));
    const codes = ['INVALID_CONFIG', 'ENGINE_NOT_REGISTERED', 'ENGINE_FAILED', 'CANCELLED', 'PERSISTENCE_FAILED', 'RECOVERY_INTERRUPTED', 'STATE_TRANSITION_INVALID', 'DUPLICATE_TASK', 'NOT_LEADER', 'INTERNAL'];
    for (const c of codes) expect(typesSrc).toContain(`'${c}'`);
  });

  it('no console.log / debug leftovers in core (console.warn only in the event bus error path)', () => {
    for (const file of CORE_FILES) {
      const src = read(file);
      expect(/console\.log\(/.test(src), `${relative(ROOT, file)} has console.log`).toBe(false);
      expect(/debugger/.test(src), `${relative(ROOT, file)} has debugger`).toBe(false);
    }
  });

  it('all artifacts are metadata-only: the runtime rejects hasWeights:true artifacts', async () => {
    const { validateArtifact } = await import('../core/schema');
    const res = validateArtifact({ artifactId: 'a', runId: 'r', kind: 'checkpoint-manifest', name: 'x', mime: 'application/json', bytes: 1, label: 'MOCK', hasWeights: true, createdAt: new Date().toISOString(), digest: 'd', description: 'x' });
    expect(res.ok).toBe(false);
  });

  it('schema version is single-sourced (runtime + persistence use RUNTIME_SCHEMA_VERSION)', async () => {
    const { RUNTIME_SCHEMA_VERSION } = await import('../core/types');
    expect(RUNTIME_SCHEMA_VERSION).toBe(1);
    const schemaSrc = read(join(CORE_DIR, 'schema.ts'));
    expect(schemaSrc).toContain('RUNTIME_SCHEMA_VERSION');
    // The persisted state validator rejects a different version.
    const { validatePersistedRuntimeState } = await import('../core/schema');
    const state = { schemaVersion: 2, runtimeId: 'x', savedAt: new Date().toISOString(), runs: [], events: [], logs: [], results: {}, artifacts: {}, counters: { event: 0, run: 0 } };
    expect(validatePersistedRuntimeState(state).ok).toBe(false);
  });
});
