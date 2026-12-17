import { describe, expect, it, beforeEach } from 'vitest';
import {
  STORAGE_KEY,
  STORAGE_VERSION,
  freshPreviewState,
  isValidPersistedState,
  loadPreviewState,
  savePreviewState,
  clearPreviewState,
} from '../lib/persistence';
import { deriveExperimentStatus } from '../lib/store';
import type { Experiment, TrainingRun } from '../lib/types';

beforeEach(() => {
  window.localStorage.clear();
});

describe('preview persistence layer', () => {
  it('writes and reads a versioned persisted state', () => {
    const state = freshPreviewState();
    expect(savePreviewState(state)).toBe(true);
    const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) as string) as { version: number };
    expect(raw.version).toBe(STORAGE_VERSION);
    const loaded = loadPreviewState();
    expect(loaded.status).toBe('ok');
    expect(loaded.state?.experiments.length).toBe(8);
    expect(loaded.state?.runs.length).toBeGreaterThan(0);
  });

  it('reports empty when nothing is stored', () => {
    expect(loadPreviewState().status).toBe('empty');
  });

  it('reports corrupt on invalid JSON and never throws', () => {
    window.localStorage.setItem(STORAGE_KEY, '{ not-json');
    const res = loadPreviewState();
    expect(res.status).toBe('corrupt');
    expect(res.state).toBeNull();
  });

  it('reports version_mismatch for a different schema version', () => {
    const state = { ...freshPreviewState(), version: 99 };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    const res = loadPreviewState();
    expect(res.status).toBe('version_mismatch');
  });

  it('validates the persisted shape', () => {
    expect(isValidPersistedState(freshPreviewState())).toBe(true);
    expect(isValidPersistedState({ version: 1 })).toBe(false);
    expect(isValidPersistedState(null)).toBe(false);
    expect(isValidPersistedState({ version: 1, experiments: [{ id: 1 }], runs: [], trainingConfig: {}, envConfig: {}, environments: [] })).toBe(false);
  });

  it('clears stored state', () => {
    savePreviewState(freshPreviewState());
    clearPreviewState();
    expect(loadPreviewState().status).toBe('empty');
  });
});

describe('deriveExperimentStatus (derived status model)', () => {
  const baseExp = { id: 'e1', status: 'draft' } as Pick<Experiment, 'id' | 'status'>;
  const makeRun = (patch: Partial<TrainingRun>): TrainingRun => ({
    runId: `r-${Math.random()}`,
    experimentId: 'e1',
    status: 'running',
    createdAt: '2026-12-15T00:00:00.000Z',
    startedAt: '2026-12-15T00:00:00.000Z',
    finishedAt: null,
    trainingConfigSnapshot: {} as TrainingRun['trainingConfigSnapshot'],
    environmentSnapshot: {} as TrainingRun['environmentSnapshot'],
    rewardSnapshot: {},
    robotId: 'zw-h1',
    taskId: 'flat-locomotion',
    seed: 1,
    currentUpdate: 0,
    totalUpdates: 10,
    checkpoints: [],
    logs: [],
    failureReason: null,
    preview: true,
    ...patch,
  });

  it('derives draft when no runs', () => {
    expect(deriveExperimentStatus(baseExp, [], new Set())).toBe('draft');
  });
  it('derives running when a run is active (running or paused)', () => {
    expect(deriveExperimentStatus(baseExp, [makeRun({ status: 'running' })], new Set())).toBe('running');
    expect(deriveExperimentStatus(baseExp, [makeRun({ status: 'paused' })], new Set())).toBe('running');
  });
  it('derives completed for latest completed or stopped run', () => {
    expect(deriveExperimentStatus(baseExp, [makeRun({ status: 'completed' })], new Set())).toBe('completed');
    expect(deriveExperimentStatus(baseExp, [makeRun({ status: 'stopped' })], new Set())).toBe('completed');
  });
  it('derives failed for latest failed run', () => {
    expect(deriveExperimentStatus(baseExp, [makeRun({ status: 'failed' })], new Set())).toBe('failed');
  });
  it('archive flag applies to settled experiments; an active run still shows running', () => {
    expect(deriveExperimentStatus(baseExp, [], new Set(['e1']))).toBe('archived');
    expect(deriveExperimentStatus(baseExp, [makeRun({ status: 'completed' })], new Set(['e1']))).toBe('archived');
    expect(deriveExperimentStatus(baseExp, [makeRun({ status: 'failed' })], new Set(['e1']))).toBe('archived');
    expect(deriveExperimentStatus(baseExp, [makeRun({ status: 'running' })], new Set(['e1']))).toBe('running');
    expect(deriveExperimentStatus(baseExp, [makeRun({ status: 'paused' })], new Set(['e1']))).toBe('running');
  });
});
