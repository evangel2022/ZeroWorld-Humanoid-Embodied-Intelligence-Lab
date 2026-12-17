/* ==========================================================================
   ZW-PRODUCT-READINESS-001 · Experiments export (JSON / CSV).

   Browser-local preview export of selected experiment records + their latest
   run summary. Every payload is explicitly tagged as PREVIEW data and carries
   no real training/evaluation claims.
   ========================================================================== */
import type { Experiment, TrainingRun } from './types';
import { getRobot, getTask, getTerrain, METRIC_DEFS } from './data';

export interface ExperimentExportPayload {
  meta: {
    tool: string;
    report: string;
    dataSource: string;
    preview: true;
    backendConnected: false;
    generatedAt: string;
    note: string;
    count: number;
  };
  experiments: {
    id: string;
    shortId: string;
    name: string;
    status: string;
    robot: string;
    robotId: string;
    task: string;
    terrain: string;
    createdAt: string;
    updatedAt: string;
    notes: string;
    config: Experiment['config'];
    env: Experiment['env'];
    reward: Experiment['reward'];
    metrics: Experiment['metrics'];
    checkpointId: string | null;
    latestRun: {
      runId: string;
      status: string;
      currentUpdate: number;
      totalUpdates: number;
      seed: number;
      startedAt: string | null;
      finishedAt: string | null;
      failureReason: string | null;
    } | null;
    preview: true;
  }[];
}

export function buildExperimentsExportPayload(
  experiments: Experiment[],
  getLatestRun: (id: string) => TrainingRun | null,
): ExperimentExportPayload {
  return {
    meta: {
      tool: 'ZeroWorld UI',
      report: 'Preview experiment index export',
      dataSource: 'browser-local preview fixture data',
      preview: true,
      backendConnected: false,
      generatedAt: new Date().toISOString(),
      note: 'This file contains PREVIEW fixture records only. It is NOT the result of real training or evaluation. No simulator or training backend is attached.',
      count: experiments.length,
    },
    experiments: experiments.map((e) => {
      const latest = getLatestRun(e.id);
      return {
        id: e.id,
        shortId: e.shortId,
        name: e.name,
        status: e.status,
        robot: getRobot(e.robotId).name,
        robotId: e.robotId,
        task: getTask(e.task)?.name ?? e.task,
        terrain: getTerrain(e.terrain)?.name ?? e.terrain,
        createdAt: e.createdAt,
        updatedAt: e.updatedAt,
        notes: e.notes,
        config: e.config,
        env: e.env,
        reward: e.reward,
        metrics: e.metrics,
        checkpointId: e.checkpoint?.id ?? null,
        latestRun: latest
          ? {
              runId: latest.runId,
              status: latest.status,
              currentUpdate: latest.currentUpdate,
              totalUpdates: latest.totalUpdates,
              seed: latest.seed,
              startedAt: latest.startedAt,
              finishedAt: latest.finishedAt,
              failureReason: latest.failureReason,
            }
          : null,
        preview: true,
      };
    }),
  };
}

export function buildExperimentsCsv(experiments: Experiment[], getLatestRun: (id: string) => TrainingRun | null): string {
  const metricKeys = METRIC_DEFS.map((m) => m.key);
  const headers = [
    'experiment_id',
    'short_id',
    'name',
    'status',
    'robot',
    'task',
    'terrain',
    'seed',
    'created_at',
    'updated_at',
    'latest_run_status',
    'latest_run_update',
    'latest_run_total',
    'checkpoint_id',
    ...metricKeys,
    'preview',
  ];
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = experiments.map((e) => {
    const latest = getLatestRun(e.id);
    return [
      e.id,
      e.shortId,
      e.name,
      e.status,
      getRobot(e.robotId).name,
      getTask(e.task)?.name ?? e.task,
      getTerrain(e.terrain)?.name ?? e.terrain,
      e.config.seed,
      e.createdAt,
      e.updatedAt,
      latest?.status ?? '',
      latest?.currentUpdate ?? '',
      latest?.totalUpdates ?? '',
      e.checkpoint?.id ?? '',
      ...metricKeys.map((k) => (e.metrics[k] ?? '')),
      'TRUE',
    ]
      .map(esc)
      .join(',');
  });
  return [`# PREVIEW DATA — browser-local fixtures. Not real training/evaluation results.`].concat([headers.join(',')], rows).join('\r\n');
}

/* --------------------------------------------------------------------------
   Checkpoint manifest export (preview).
   No model weights exist in this preview — this file is a manifest only and
   says so explicitly, so "Export weights" performs a real, honest action.
   -------------------------------------------------------------------------- */
export interface CheckpointManifest {
  meta: {
    tool: string;
    kind: 'checkpoint-manifest-preview';
    dataSource: string;
    preview: true;
    hasWeights: false;
    backendConnected: false;
    generatedAt: string;
    note: string;
  };
  experiment: { id: string; shortId: string; name: string; seed: number; config: Experiment['config'] } | null;
  checkpoint: { id: string; label: string; update: number; meanReturn: number; status: string } | null;
  checkpoints: { id: string; label: string; update: number; meanReturn: number; status: string }[];
}

export function buildCheckpointManifest(experiment: Experiment, checkpointId?: string | null, checkpoints?: Experiment['checkpoint'][]): CheckpointManifest {
  const list = (checkpoints ?? (experiment.checkpoint ? [experiment.checkpoint] : [])).filter((c): c is NonNullable<typeof c> => Boolean(c));
  const chosen = checkpointId ? list.find((c) => c.id === checkpointId) ?? experiment.checkpoint : experiment.checkpoint ?? list[0] ?? null;
  return {
    meta: {
      tool: 'ZeroWorld UI',
      kind: 'checkpoint-manifest-preview',
      dataSource: 'browser-local preview fixture data',
      preview: true,
      hasWeights: false,
      backendConnected: false,
      generatedAt: new Date().toISOString(),
      note: 'PREVIEW manifest only. No model weights, optimizer state or policy artifacts exist in this UI preview; nothing can be loaded into a simulator.',
    },
    experiment: experiment
      ? { id: experiment.id, shortId: experiment.shortId, name: experiment.name, seed: experiment.config.seed, config: experiment.config }
      : null,
    checkpoint: chosen
      ? { id: chosen.id, label: chosen.label, update: chosen.update, meanReturn: chosen.meanReturn, status: chosen.status }
      : null,
    checkpoints: list.map((c) => ({ id: c.id, label: c.label, update: c.update, meanReturn: c.meanReturn, status: c.status })),
  };
}
