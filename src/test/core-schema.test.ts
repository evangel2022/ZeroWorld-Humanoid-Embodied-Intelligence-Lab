import { describe, expect, it } from 'vitest';
import {
  digestString,
  digestValue,
  isTransitionAllowed,
  makeId,
  parseRuntimeState,
  serializeRuntimeState,
  seqId,
  stableStringify,
  validateArtifact,
  validateEnvironmentDomain,
  validateEvaluationConfig,
  validateEvent,
  validateLogEntry,
  validatePersistedRuntimeState,
  validateResult,
  validateRunRecord,
  validateSimulationConfig,
  validateTrainingConfig,
} from '../core/schema';
import { RUNTIME_SCHEMA_VERSION, type PersistedRuntimeState } from '../core/types';
import { defaultEnvironmentConfig, defaultTrainingConfig } from '../lib/data';

const ENV = defaultEnvironmentConfig();

describe('Schema & serialization (P3)', () => {
  it('produces stable ids and digests', () => {
    expect(seqId('evt', 5)).toBe('evt_000005');
    const a = makeId('sim', () => 1700000000000, 2);
    const b = makeId('sim', () => 1700000000000, 2);
    expect(a.startsWith('sim_')).toBe(true);
    expect(b.startsWith('sim_')).toBe(true);
    expect(a).not.toBe(b); // random component
    expect(digestString('abc')).toBe(digestString('abc'));
    expect(digestString('abc')).toMatch(/^[0-9a-f]{16}$/);
    expect(digestString('abc')).not.toBe(digestString('abd'));
    // stable stringify: key order does not matter
    expect(stableStringify({ b: 1, a: 2 })).toBe(stableStringify({ a: 2, b: 1 }));
    expect(digestValue({ b: 1, a: 2 })).toBe(digestValue({ a: 2, b: 1 }));
    expect(digestValue([1, 2])).not.toBe(digestValue([2, 1])); // array order matters
  });

  it('validates environment domain (ranges, booleans, randomization tuples)', () => {
    expect(validateEnvironmentDomain(ENV).ok).toBe(true);
    expect(validateEnvironmentDomain({ ...ENV, terrain: 'bogus' }).ok).toBe(false);
    expect(validateEnvironmentDomain({ ...ENV, friction: 5 }).ok).toBe(false);
    expect(validateEnvironmentDomain({ ...ENV, groundSize: 0 }).ok).toBe(false);
    expect(validateEnvironmentDomain({ ...ENV, pushEnabled: 'yes' }).ok).toBe(false);
    expect(validateEnvironmentDomain({ ...ENV, randomization: { friction: [2, 1], massOffset: [0, 0] } }).ok).toBe(false);
    expect(validateEnvironmentDomain(null).ok).toBe(false);
  });

  it('validates simulation, training and evaluation configs', () => {
    const sim = { robotId: 'zw-h1', envId: null, env: ENV, taskId: 'flat-locomotion', camera: 'iso', zoom: 1, showGrid: true, showLabels: false, seed: 7, steps: 10, stepIntervalMs: 0 };
    expect(validateSimulationConfig(sim).ok).toBe(true);
    expect(validateSimulationConfig({ ...sim, camera: 'bogus' }).ok).toBe(false);
    expect(validateSimulationConfig({ ...sim, steps: 0 }).ok).toBe(false);
    expect(validateSimulationConfig({ ...sim, steps: 10001 }).ok).toBe(false);
    expect(validateSimulationConfig({ ...sim, zoom: 99 }).ok).toBe(false);
    expect(validateSimulationConfig({ ...sim, taskId: 'nope' }).ok).toBe(false);
    expect(validateSimulationConfig({ ...sim, env: { ...ENV, friction: -1 } }).ok).toBe(false);

    const tr = defaultTrainingConfig();
    expect(validateTrainingConfig(tr).ok).toBe(true);
    expect(validateTrainingConfig({ ...tr, algorithm: 'SAC' }).ok).toBe(false);
    expect(validateTrainingConfig({ ...tr, maxUpdates: 0 }).ok).toBe(false);
    expect(validateTrainingConfig({ ...tr, hiddenUnits: 'abc' }).ok).toBe(false);
    expect(validateTrainingConfig({ ...tr, activation: 'gelu' }).ok).toBe(false);
    expect(validateTrainingConfig({ ...tr, gamma: 2 }).ok).toBe(false);

    const ev = { checkpointId: null, environmentId: null, episodeCount: 20, seeds: [0, 1], episodeLengthSeconds: 20 };
    expect(validateEvaluationConfig(ev).ok).toBe(true);
    expect(validateEvaluationConfig({ ...ev, seeds: [] }).ok).toBe(false);
    expect(validateEvaluationConfig({ ...ev, seeds: [1, 1] }).ok).toBe(false);
    expect(validateEvaluationConfig({ ...ev, seeds: [1, -1] }).ok).toBe(false);
    expect(validateEvaluationConfig({ ...ev, episodeCount: 0 }).ok).toBe(false);
    expect(validateEvaluationConfig({ ...ev, episodeCount: 1001 }).ok).toBe(false);
  });

  it('validates run records, events, results, artifacts and log entries', () => {
    const run = {
      runId: 'run-x', kind: 'training', status: 'completed', label: 'MOCK', source: 'runtime',
      createdAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:01.000Z', finishedAt: '2026-01-01T00:00:02.000Z',
      updatedAt: '2026-01-01T00:00:02.000Z', progress: { step: 10, totalSteps: 10, ratio: 1 }, error: null, artifacts: [],
    };
    expect(validateRunRecord(run).ok).toBe(true);
    expect(validateRunRecord({ ...run, status: 'weird' }).ok).toBe(false);
    expect(validateRunRecord({ ...run, label: 'REAL' }).ok).toBe(false);
    expect(validateRunRecord({ ...run, createdAt: 'not-a-date' }).ok).toBe(false);
    expect(validateRunRecord({ ...run, meta: 'nope' }).ok).toBe(false);
    expect(validateRunRecord({ ...run, meta: { ok: true } }).ok).toBe(true);

    expect(validateEvent({ eventId: 'evt_run-x_000001', runId: 'run-x', seq: 1, type: 'run.started', at: '2026-01-01T00:00:00.000Z', status: 'running' }).ok).toBe(true);
    expect(validateEvent({ eventId: 'e', runId: 'r', seq: 1, type: 'run.exploded', at: '2026-01-01T00:00:00.000Z' }).ok).toBe(false);
    expect(validateEvent({ eventId: 'e', runId: 'r', seq: -1, type: 'run.started', at: '2026-01-01T00:00:00.000Z' }).ok).toBe(false);

    expect(validateResult({ kind: 'simulation', label: 'MOCK', summary: {} }).ok).toBe(true);
    expect(validateResult({ kind: 'unknown', label: 'MOCK', summary: {} }).ok).toBe(false);
    expect(validateResult({ kind: 'simulation', label: 'REAL', summary: {} }).ok).toBe(false);

    // Artifacts are metadata only; hasWeights must be false.
    const art = { artifactId: 'art_1', runId: 'run-x', kind: 'checkpoint-manifest', name: 'm.json', mime: 'application/json', bytes: 10, label: 'MOCK', hasWeights: false, createdAt: '2026-01-01T00:00:00.000Z', digest: 'abc', description: 'x' };
    expect(validateArtifact(art).ok).toBe(true);
    expect(validateArtifact({ ...art, hasWeights: true }).ok).toBe(false);
    expect(validateArtifact({ ...art, label: 'REAL' }).ok).toBe(false);

    expect(validateLogEntry({ id: 'l1', runId: 'run-x', seq: 1, at: '2026-01-01T00:00:00.000Z', level: 'warn', message: 'm', source: 'runtime' }).ok).toBe(true);
    expect(validateLogEntry({ id: 'l1', runId: 'run-x', seq: 1, at: 'bad', level: 'info', message: 'm' }).ok).toBe(false);
  });

  it('round-trips a persisted runtime state and rejects corrupt/wrong-version/shape payloads', () => {
    const state: PersistedRuntimeState = {
      schemaVersion: RUNTIME_SCHEMA_VERSION,
      runtimeId: 'zk_1',
      savedAt: '2026-01-01T00:00:00.000Z',
      runs: [],
      events: [],
      logs: [],
      results: {},
      artifacts: {},
      counters: { event: 0, run: 0 },
    };
    const raw = serializeRuntimeState(state);
    const parsed = parseRuntimeState(raw);
    expect(parsed.ok).toBe(true);
    expect(parsed.state?.runtimeId).toBe('zk_1');
    expect(parsed.ok && parsed.state?.runs).toEqual([]);

    expect(parseRuntimeState('{ nope').ok).toBe(false);
    expect(parseRuntimeState('null').ok).toBe(false);
    expect(parseRuntimeState('[]').ok).toBe(false);
    const wrongVersion = JSON.parse(raw) as Record<string, unknown>;
    wrongVersion.schemaVersion = 99;
    const v = parseRuntimeState(JSON.stringify(wrongVersion));
    expect(v.ok).toBe(false);
    expect(v.errors[0]?.path).toBe('schemaVersion');
    // duplicate runId → invalid
    const dup = { ...state, runs: [state.runs[0] ?? { runId: 'run-a', kind: 'simulation', status: 'queued', label: 'MOCK', source: 'runtime', createdAt: '2026-01-01T00:00:00.000Z', startedAt: null, finishedAt: null, updatedAt: '2026-01-01T00:00:00.000Z', progress: { step: 0, totalSteps: 1, ratio: 0 }, error: null, artifacts: [] }] };
    const dupRuns = { ...dup, runs: [dup.runs[0], dup.runs[0]] };
    const res = validatePersistedRuntimeState(dupRuns);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => /Duplicate runId/.test(e.message))).toBe(true);
    // result/artifact entries validated
    const badResult = { ...state, results: { run_a: { kind: 'nope', label: 'MOCK', summary: {} } } };
    expect(validatePersistedRuntimeState(badResult).ok).toBe(false);
  });

  it('state-machine predicate matches the transition table', () => {
    expect(isTransitionAllowed('queued', 'running')).toBe(true);
    expect(isTransitionAllowed('completed', 'running')).toBe(false);
  });
});
