/* ==========================================================================
   Evaluation report export (JSON / CSV) for the preview evaluation structure.

   Every export is explicitly tagged as PREVIEW data. When a task is "not
   connected", no metric values are produced — only the seed plan/summary
   structure with null means and 0 valid samples.
   ========================================================================== */
import type { EvaluationTask, Experiment, TrainingRun } from './types';
import { METRIC_DEFS, getRobot, getTask, getTerrain, formatMetricValue } from './data';

export interface ExportPayload {
  meta: Record<string, unknown>;
  task: EvaluationTask | null;
  baseline: Experiment | null;
  baselineRun: TrainingRun | null;
}

export function buildExportPayload(task: EvaluationTask | null, baseline: Experiment | null, baselineRun: TrainingRun | null): ExportPayload {
  return {
    meta: {
      tool: 'ZeroWorld UI',
      report: 'UI evaluation structure',
      dataSource: 'browser-local preview fixture data',
      preview: true,
      backendConnected: false,
      generatedAt: new Date().toISOString(),
      note: 'This file contains PREVIEW structure and fixture values only. It is NOT a real evaluation of a trained policy. No MuJoCo/Gymnasium/PPO backend is attached.',
    },
    task,
    baseline,
    baselineRun,
  };
}

export function buildJsonReport(payload: ExportPayload): string {
  return JSON.stringify(
    {
      ...payload.meta,
      evaluationTask: payload.task
        ? {
            id: payload.task.id,
            name: payload.task.name,
            status: payload.task.status,
            error: payload.task.error,
            config: payload.task.config,
            seedResults: payload.task.seedResults,
            summaries: payload.task.summaries,
          }
        : null,
      baseline: payload.baseline
        ? {
            experimentId: payload.baseline.id,
            shortId: payload.baseline.shortId,
            name: payload.baseline.name,
            status: payload.baseline.status,
            robot: getRobot(payload.baseline.robotId).name,
            task: getTask(payload.baseline.task)?.name ?? payload.baseline.task,
            terrain: getTerrain(payload.baseline.terrain)?.name ?? payload.baseline.terrain,
            metrics: payload.baseline.metrics,
            preview: true,
          }
        : null,
      baselineRun: payload.baselineRun
        ? {
            runId: payload.baselineRun.runId,
            status: payload.baselineRun.status,
            currentUpdate: payload.baselineRun.currentUpdate,
            totalUpdates: payload.baselineRun.totalUpdates,
            checkpoints: payload.baselineRun.checkpoints.length,
          }
        : null,
    },
    null,
    2,
  );
}

function csvCell(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function csvRow(cells: (string | number | null | undefined)[]): string {
  return cells.map(csvCell).join(',');
}

export function buildCsvReport(payload: ExportPayload): string {
  const rows: string[] = [];
  rows.push(csvRow(['# ZeroWorld UI evaluation export — PREVIEW DATA ONLY — generated at', payload.meta.generatedAt as string]));
  rows.push(csvRow(['# preview', 'true', 'backendConnected', 'false', 'note', String(payload.meta.note)]));
  rows.push('');

  rows.push(csvRow(['section', 'evaluationTask']));
  rows.push(csvRow(['taskId', 'taskName', 'status', 'error', 'checkpointId', 'environmentId', 'episodeCount', 'seeds']));
  if (payload.task) {
    rows.push(
      csvRow([
        payload.task.id,
        payload.task.name,
        payload.task.status,
        payload.task.error ?? '',
        payload.task.config.checkpointId ?? '',
        payload.task.config.environmentId ?? '',
        payload.task.config.episodeCount,
        payload.task.config.seeds,
      ]),
    );
  } else {
    rows.push(csvRow(['—', '—', 'not_created', '', '', '', '', '']));
  }
  rows.push('');

  rows.push(csvRow(['section', 'seedPlan', 'note: status not_connected means no real metric values exist']));
  rows.push(csvRow(['seed', 'status', 'meanReturn', 'fallRate', 'survivalTime']));
  if (payload.task) {
    for (const r of payload.task.seedResults) {
      rows.push(csvRow([r.seed, r.status, r.meanReturn ?? '', r.fallRate ?? '', r.survivalTime ?? '']));
    }
  }
  rows.push('');

  rows.push(csvRow(['section', 'multiSeedSummary']));
  rows.push(csvRow(['metric', 'mean', 'std', 'validSamples', 'totalSeeds']));
  if (payload.task) {
    for (const s of payload.task.summaries) {
      rows.push(csvRow([s.metric, s.mean ?? '', s.std ?? '', s.validSamples, s.totalSeeds]));
    }
  }
  rows.push('');

  rows.push(csvRow(['section', 'baselineExperiment', 'note: fixture values from the selected preview baseline']));
  rows.push(csvRow(['experimentId', 'shortId', 'name', 'status', 'robot', 'task', 'terrain']));
  if (payload.baseline) {
    rows.push(
      csvRow([
        payload.baseline.id,
        payload.baseline.shortId,
        payload.baseline.name,
        payload.baseline.status,
        getRobot(payload.baseline.robotId).name,
        getTask(payload.baseline.task)?.name ?? payload.baseline.task,
        getTerrain(payload.baseline.terrain)?.name ?? payload.baseline.terrain,
      ]),
    );
    rows.push('');
    rows.push(csvRow(['metricKey', 'metricLabel', 'value', 'unit', 'formatted', 'direction']));
    for (const def of METRIC_DEFS) {
      const v = payload.baseline.metrics[def.key];
      if (typeof v !== 'number') continue;
      rows.push(
        csvRow([
          def.key,
          def.label,
          v,
          def.unit,
          formatMetricValue(def.key, v),
          def.higherIsBetter ? 'higher_is_better' : 'lower_is_better',
        ]),
      );
    }
  } else {
    rows.push(csvRow(['—', '—', 'no baseline selected', '', '', '', '']));
  }
  rows.push('');
  return rows.join('\r\n');
}

/** Trigger a browser download of a string. Returns true if a download was initiated. */
export function downloadTextFile(filename: string, content: string, mime: string): boolean {
  try {
    const blob = new Blob([content], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

export function exportTimestamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}
