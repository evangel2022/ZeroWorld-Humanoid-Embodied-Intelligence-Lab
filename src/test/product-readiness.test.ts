import { describe, expect, it, beforeEach } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  STORAGE_VERSION,
  buildExportFile,
  freshPreviewState,
  parseImportFile,
  validateImportPayload,
} from '../lib/persistence';
import { buildExperimentsCsv, buildExperimentsExportPayload } from '../lib/experimentExport';
import { buildExperiments, buildEvaluationTask, buildTrainingCurve, defaultTrainingConfig, defaultEnvironmentConfig } from '../lib/data';
import { renderApp } from './utils';
import type { Experiment, TrainingRun } from '../lib/types';

beforeEach(() => {
  window.localStorage.clear();
});

describe('Preview export / import validation (P10)', () => {
  it('builds a portable export file tagged as preview and validates round-trip', () => {
    const state = freshPreviewState();
    const file = buildExportFile(state);
    expect(file.format).toBe('zeroworld-preview-export');
    expect(file.preview).toBe(true);
    expect(file.formatVersion).toBe(1);
    expect(file.data.version).toBe(STORAGE_VERSION);
    const res = validateImportPayload(JSON.parse(JSON.stringify(file)));
    expect(res.ok).toBe(true);
    expect(res.summary?.experiments).toBe(state.experiments.length);
    expect(res.summary?.runs).toBe(state.runs.length);
  });

  it('accepts a raw persisted state (without the export envelope)', () => {
    const res = validateImportPayload(freshPreviewState());
    expect(res.ok).toBe(true);
  });

  it('rejects invalid JSON, wrong version and broken shapes without throwing', () => {
    expect(parseImportFile('{ nope').ok).toBe(false);
    expect(parseImportFile('null').ok).toBe(false);
    expect(parseImportFile('[]').ok).toBe(false);
    const wrongVersion = validateImportPayload({ format: 'zeroworld-preview-export', data: { ...freshPreviewState(), version: 99 } });
    expect(wrongVersion.ok).toBe(false);
    expect(wrongVersion.error).toMatch(/version/i);
    const badShape = validateImportPayload({ format: 'zeroworld-preview-export', data: { version: 1, experiments: 'x', runs: [], environments: [], trainingConfig: {}, envConfig: {} } });
    expect(badShape.ok).toBe(false);
    // Experiment missing config/env fails validation.
    const badExperiment = validateImportPayload({ format: 'zeroworld-preview-export', data: { ...freshPreviewState(), experiments: [{ id: 'x', name: 'X' }] } });
    expect(badExperiment.ok).toBe(false);
    const noData = validateImportPayload({ format: 'zeroworld-preview-export' });
    expect(noData.ok).toBe(false);
  });

  it('normalises missing optional fields (useStorage/lastExperimentId/rewardWeights)', () => {
    const base = freshPreviewState();
    const stripped = { ...base, useStorage: undefined, lastExperimentId: undefined, rewardWeights: undefined };
    const res = validateImportPayload(JSON.parse(JSON.stringify(stripped)));
    expect(res.ok).toBe(true);
    expect(res.state?.useStorage).toBe(true);
    expect(res.state?.lastExperimentId).toBeNull();
    expect(res.state?.rewardWeights).toBeTruthy();
  });
});

describe('Experiments preview export (P9)', () => {
  const experiments: Experiment[] = buildExperiments();
  const run: TrainingRun = {
    runId: 'run-test',
    experimentId: experiments[0]!.id,
    status: 'completed',
    createdAt: experiments[0]!.createdAt,
    startedAt: experiments[0]!.createdAt,
    finishedAt: experiments[0]!.updatedAt,
    trainingConfigSnapshot: defaultTrainingConfig(),
    environmentSnapshot: defaultEnvironmentConfig(),
    rewardSnapshot: {},
    robotId: experiments[0]!.robotId,
    taskId: experiments[0]!.task,
    seed: 7,
    currentUpdate: 200,
    totalUpdates: 200,
    checkpoints: [],
    logs: [],
    failureReason: null,
    preview: true,
  };
  const latest = (id: string) => (id === run.experimentId ? run : null);

  it('payload is preview-tagged and carries latest-run summary + metrics', () => {
    const payload = buildExperimentsExportPayload([experiments[0]!, experiments[1]!], latest);
    expect(payload.meta.preview).toBe(true);
    expect(payload.meta.backendConnected).toBe(false);
    expect(payload.meta.count).toBe(2);
    expect(payload.experiments[0]!.preview).toBe(true);
    expect(payload.experiments[0]!.latestRun?.status).toBe('completed');
    expect(payload.experiments[0]!.metrics).toHaveProperty('meanSpeed');
    expect(payload.experiments[1]!.latestRun).toBeNull();
    // JSON serialisable + parseable
    const parsed = JSON.parse(JSON.stringify(payload));
    expect(parsed.experiments).toHaveLength(2);
  });

  it('CSV includes PREVIEW header, one row per experiment and escaped values', () => {
    const csv = buildExperimentsCsv([experiments[0]!], latest);
    expect(csv).toContain('PREVIEW DATA');
    const lines = csv.split('\r\n').filter((l) => l && !l.startsWith('#'));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('experiment_id');
    expect(lines[0]).toContain('meanSpeed');
    expect(lines[1]).toContain(experiments[0]!.shortId);
  });
});

describe('Environment workflow in UI (P5)', () => {
  it('saves, duplicates, edits and deletes a named environment with validation', async () => {
    const user = userEvent.setup();
    renderApp('/environment');
    await screen.findByTestId('page-environment');

    // save
    await user.click(screen.getByTestId('save-environment'));
    await user.type(screen.getByTestId('save-environment-name'), 'My test env');
    await user.click(screen.getByTestId('save-environment-submit'));
    const firstRow = await screen.findByTestId(/^saved-env-row-/);
    expect(within(firstRow).getByText('My test env')).toBeInTheDocument();

    // duplicate-name validation
    await user.click(screen.getByTestId('save-environment'));
    await user.type(screen.getByTestId('save-environment-name'), 'my TEST env');
    await user.click(screen.getByTestId('save-environment-submit'));
    expect(screen.getByTestId('save-environment-dialog')).toHaveTextContent(/already exists/i);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    // duplicate
    await user.click(within(screen.getAllByTestId(/^saved-env-row-/)[0]!).getByRole('button', { name: /Duplicate saved environment/ }));
    expect(screen.getAllByTestId(/^saved-env-row-/)).toHaveLength(2);
    expect(screen.getByTestId('saved-environments-list')).toHaveTextContent('My test env copy');

    // edit (rename)
    await user.click(within(screen.getAllByTestId(/^saved-env-row-/)[1]!).getByRole('button', { name: /Edit saved environment/ }));
    const nameInput = screen.getByTestId('edit-environment-name');
    fireEvent.change(nameInput, { target: { value: 'Renamed env' } });
    await user.click(screen.getByTestId('edit-environment-submit'));
    expect(screen.getByTestId('saved-environments-list')).toHaveTextContent('Renamed env');

    // apply -> active badge
    await user.click(within(screen.getAllByTestId(/^saved-env-row-/)[1]!).getByRole('button', { name: 'Apply' }));
    expect(screen.getByTestId('active-saved-env-badge')).toHaveTextContent('Renamed env');

    // delete with confirm
    await user.click(within(screen.getAllByTestId(/^saved-env-row-/)[0]!).getByRole('button', { name: /Delete saved environment/ }));
    await user.click(within(screen.getByTestId('confirm-delete-environment')).getByTestId('confirm-action'));
    expect(screen.getAllByTestId(/^saved-env-row-/)).toHaveLength(1);
  });
});

describe('Data authenticity helpers (P11)', () => {
  it('evaluation task and preview curve builders stay preview-tagged / deterministic', () => {
    const task = buildEvaluationTask('eval-test', 'Test', { checkpointId: null, environmentId: null, episodeCount: 10, seeds: '0, 1', episodeLengthSeconds: 20 }, 'not_connected');
    expect(task.status).toBe('not_connected');
    expect(task.seedResults.every((s) => s.meanReturn === null && s.status !== 'preview')).toBe(true);
    const curve = buildTrainingCurve(7, 20);
    expect(curve.length).toBeGreaterThan(0);
    expect(JSON.stringify(curve)).toBe(JSON.stringify(buildTrainingCurve(7, 20)));
  });
});
