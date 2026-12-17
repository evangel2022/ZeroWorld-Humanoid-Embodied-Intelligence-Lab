import { describe, expect, it, beforeEach } from 'vitest';
import {
  classifyLegacyRuns,
  isCompatibleLegacyEnvironment,
  isCompatibleLegacyExperiment,
  isLegacyFixtureRun,
  summarizeLegacyPreview,
} from '../lib/previewMigration';
import { RUNTIME_STORAGE_KEY as RUNTIME_KEY_FROM_CORE, MemoryPersistence, createRuntime } from '../core';
import { RUNTIME_STORAGE_KEY, LEGACY_PREVIEW_KEY } from '../core/persistence';
import {
  createAppRuntime,
  isRuntimeRunId,
  isRuntimeTrainingRun,
  mapRunStatusToUi,
  runtimeLogToUi,
  runtimeRunToUiTrainingRun,
} from '../lib/runtimeBridge';
import { freshPreviewState, savePreviewState, loadPreviewState } from '../lib/persistence';
import { buildSeedRuns } from '../lib/persistence';
import type { TrainingRun } from '../lib/types';

beforeEach(() => {
  window.localStorage.clear();
});

describe('Legacy preview compatibility / migration (P3/P14)', () => {
  it('summarizes a legacy preview snapshot without mutating it', () => {
    const state = freshPreviewState();
    const snapshot = JSON.parse(JSON.stringify(state));
    const report = summarizeLegacyPreview(state);
    expect(report.present).toBe(true);
    expect(report.schemaVersion).toBe(1);
    expect(report.compatible).toBe(true);
    expect(report.experiments).toBe(state.experiments.length);
    expect(report.savedEnvironments).toBe(0);
    expect(report.legacyFixtureRuns).toBe(state.runs.length);
    expect(report.legacyRuntimeShapedRuns).toBe(0);
    expect(report.legacyFixtureRunIds.every((id) => id.startsWith('run-seed-'))).toBe(true);
    expect(report.notes.join(' ')).toMatch(/zeroworld:preview:v1/);
    expect(report.notes.join(' ')).toMatch(/zeroworld:runtime:v1/);
    expect(state).toEqual(snapshot); // pure function: input untouched
  });

  it('reports absence of legacy state', () => {
    const report = summarizeLegacyPreview(null);
    expect(report.present).toBe(false);
    expect(report.compatible).toBe(true);
    expect(report.notes.length).toBeGreaterThan(0);
  });

  it('classifies fixture vs preview-timer runs', () => {
    const state = freshPreviewState();
    const timerRun: TrainingRun = {
      ...state.runs[0]!,
      runId: 'run-oldstyle-001',
    };
    const report = summarizeLegacyPreview({ ...state, runs: [...state.runs, timerRun] });
    expect(report.legacyFixtureRuns).toBe(state.runs.length);
    expect(report.legacyRuntimeShapedRuns).toBe(1);
    expect(report.notes.join(' ')).toMatch(/Legacy preview.*not resumable/);
    const { fixture, previewTimer } = classifyLegacyRuns([...state.runs, timerRun]);
    expect(fixture).toHaveLength(state.runs.length);
    expect(previewTimer).toHaveLength(1);
    expect(isLegacyFixtureRun(timerRun)).toBe(false);
    expect(isLegacyFixtureRun(state.runs[0]!)).toBe(true);
  });

  it('validates legacy record compatibility', () => {
    const state = freshPreviewState();
    expect(isCompatibleLegacyExperiment(state.experiments[0])).toBe(true);
    expect(isCompatibleLegacyExperiment({ id: 'x', name: 'X' })).toBe(false);
    expect(isCompatibleLegacyExperiment(null)).toBe(false);
    const env = { id: 'env-1', name: 'E', description: '', config: state.envConfig, createdAt: new Date().toISOString() };
    expect(isCompatibleLegacyEnvironment(env)).toBe(true);
    expect(isCompatibleLegacyEnvironment({ id: 'env-1' })).toBe(false);
  });

  it('legacy preview data remains loadable and readable after runtime activity; keys are separate', async () => {
    // Write legacy preview state.
    const legacy = freshPreviewState();
    expect(savePreviewState(legacy)).toBe(true);
    expect(window.localStorage.getItem(LEGACY_PREVIEW_KEY)).toBeTruthy();
    expect(window.localStorage.getItem(RUNTIME_STORAGE_KEY)).toBeNull();
    const legacyRaw = window.localStorage.getItem(LEGACY_PREVIEW_KEY);
    // Run the browser-backed runtime (createAppRuntime → zeroworld:runtime:v1):
    const runtime = createAppRuntime();
    const rec = runtime.submit(
      {
        kind: 'simulation',
        simulation: { robotId: 'zw-h1', envId: null, env: legacy.envConfig, taskId: 'flat-locomotion', camera: 'iso', zoom: 1, showGrid: true, showLabels: false, seed: 7, steps: 2, stepIntervalMs: 0 },
      },
      { idempotencyKey: 'migration-test-sim' },
    );
    const start = Date.now();
    while (runtime.getRun(rec.runId)?.status !== 'completed' && Date.now() - start < 3000) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(runtime.getRun(rec.runId)?.status).toBe('completed');
    // The runtime wrote its OWN key; the legacy key is untouched byte-for-byte.
    expect(window.localStorage.getItem(RUNTIME_STORAGE_KEY)).toBeTruthy();
    expect(window.localStorage.getItem(LEGACY_PREVIEW_KEY)).toBe(legacyRaw);
    // loadPreviewState still reads the legacy state intact.
    const loaded = loadPreviewState();
    expect(loaded.status).toBe('ok');
    expect(loaded.state?.experiments).toHaveLength(legacy.experiments.length);
    expect(loaded.state?.runs).toEqual(buildSeedRuns(legacy.experiments));
    // Separate storage key constants.
    expect(RUNTIME_KEY_FROM_CORE).toBe(RUNTIME_STORAGE_KEY);
    expect(RUNTIME_STORAGE_KEY).not.toBe(LEGACY_PREVIEW_KEY);
    await runtime.shutdown();
  });
});

describe('Runtime bridge mapping (P14)', () => {
  it('maps runtime statuses to the legacy UI TrainingRunStatus', () => {
    expect(mapRunStatusToUi('queued')).toBe('queued');
    expect(mapRunStatusToUi('running')).toBe('running');
    expect(mapRunStatusToUi('cancelling')).toBe('running');
    expect(mapRunStatusToUi('paused')).toBe('paused');
    expect(mapRunStatusToUi('completed')).toBe('completed');
    expect(mapRunStatusToUi('failed')).toBe('failed');
    expect(mapRunStatusToUi('cancelled')).toBe('stopped');
  });

  it('distinguishes runtime run ids from legacy fixture run ids', () => {
    expect(isRuntimeRunId('sim_abc')).toBe(true);
    expect(isRuntimeRunId('eva_abc')).toBe(true);
    expect(isRuntimeRunId('run-abc-001')).toBe(true);
    expect(isRuntimeRunId('run-seed-exp-0142')).toBe(false);
    expect(isRuntimeTrainingRun({ runId: 'run-seed-exp-0142' } as TrainingRun)).toBe(false);
    expect(isRuntimeTrainingRun({ runId: 'run-abc-001' } as TrainingRun)).toBe(true);
  });

  it('maps runtime logs to UI LogEntry', () => {
    const log = runtimeLogToUi({ id: 'log_x_000001', runId: 'run-x', seq: 1, at: '2026-01-01T10:20:30.000Z', level: 'warn', message: 'hello', source: 'engine' });
    expect(log).toMatchObject({ id: 'log_x_000001', level: 'warn', message: 'hello', source: 'mock-engine' });
    expect(log.time).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });

  it('rebuilds a UI TrainingRun from a completed runtime training run', async () => {
    const runtime = createRuntime({ persistence: new MemoryPersistence(), stepDelayMs: 0 });
    const rec = runtime.submit(
      {
        kind: 'training',
        experimentId: 'exp-0142',
        robotId: 'zw-h1',
        taskId: 'flat-locomotion',
        training: { ...(await import('../lib/data')).defaultTrainingConfig(), maxUpdates: 4, seed: 11 },
        environment: (await import('../lib/data')).defaultEnvironmentConfig(),
        rewards: { forwardVelocity: 1.4 },
      },
      { meta: { origin: 'runtime', seed: 11, totalUpdates: 4, experimentShortId: 'EXP-0142' } },
    );
    const start = Date.now();
    while (runtime.getRun(rec.runId)?.status !== 'completed' && Date.now() - start < 2000) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(runtime.getRun(rec.runId)?.status).toBe('completed');
    const ui = runtimeRunToUiTrainingRun(runtime, runtime.getRun(rec.runId)!, null);
    expect(ui.runId).toBe(rec.runId);
    expect(ui.experimentId).toBe('exp-0142');
    expect(ui.status).toBe('completed');
    expect(ui.currentUpdate).toBe(4);
    expect(ui.totalUpdates).toBe(4);
    expect(ui.checkpoints.length).toBeGreaterThan(0);
    expect(ui.checkpoints.every((c) => c.preview === true && c.status === 'candidate')).toBe(true);
    expect(ui.logs.length).toBeGreaterThan(0);
    expect(ui.failureReason).toBeNull();
    expect(ui.preview).toBe(true);
    expect(typeof ui.seed).toBe('number');
    expect(ui.trainingConfigSnapshot).toBeTruthy();
    expect(ui.environmentSnapshot).toBeTruthy();
    // result-based checkpoints match the runtime result
    const res = runtime.getResult(rec.runId);
    if (res?.kind === 'training') {
      expect(ui.checkpoints.map((c) => c.id)).toEqual(res.summary.checkpoints.map((c) => c.id));
    }
  });

  it('createAppRuntime registers the three mock engines', () => {
    const runtime = createAppRuntime();
    expect(runtime.engines().map((e) => e.kind).sort()).toEqual(['evaluation', 'simulation', 'training']);
    expect(runtime.engines().every((e) => e.mock === true && e.label === 'MOCK')).toBe(true);
    void runtime.shutdown();
  });
});
