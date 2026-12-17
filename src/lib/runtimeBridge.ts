/* ==========================================================================
   ZW-CORE-ARCHITECTURE-001 · UI ↔ Core Runtime bridge (P14)

   The React store and pages never talk to engines directly. They submit
   tasks to the CoreRuntime and subscribe to its events; this module maps
   runtime records onto the existing UI view shapes (TrainingRun, LogEntry,
   Checkpoint, evaluation result) so the product experience and tests stay
   intact while the runtime owns lifecycle, state machine, events and
   persistence.

   Source markers (DATA-MIGRATION.md):
     - runtime runs      : runId shapes sim_* / eva_* / run-* ; label 'MOCK'
     - legacy preview    : run-seed-* / run-* from 'zeroworld:preview:v1'
                           (never rewritten as runtime data; migrated read-only)
   ========================================================================== */
import {
  BrowserPersistence,
  RUNTIME_STORAGE_KEY,
  createBrowserTabCoordinator,
  createMockEvaluationEngine,
  createMockSimulationEngine,
  createMockTrainingEngine,
  createMujocoPhysicsEngine,
  createRuntime,
  type CoreRuntime,
  type RunRecordBase,
  type LogEntryDomain,
  type RunStatus,
} from '../core';
import type { Checkpoint, Experiment, LogEntry, TrainingRun, TrainingRunStatus } from './types';

/** Legacy preview key (read by persistence.ts); runtime key is separate. */
export const LEGACY_PREVIEW_KEY = 'zeroworld:preview:v1';

/** Probe whether the tab is currently hidden (background timer throttling applies). */
function tabIsHidden(): boolean {
  try {
    return typeof document !== 'undefined' && document.visibilityState === 'hidden';
  } catch {
    return false;
  }
}

/**
 * Factory used by the React store (one runtime per provider / browser tab).
 * Cross-tab coordination (P1): the first tab becomes the runtime LEADER; other
 * tabs become read-only FOLLOWERS mirroring the persisted state and taking over
 * if the leader's lease expires (crash) — recovering interrupted runs as failed.
 */
export function createAppRuntime(): CoreRuntime {
  return createRuntime(
    {
      persistence: new BrowserPersistence(RUNTIME_STORAGE_KEY),
      maxConcurrency: 2,
      // Pace for the browser: deterministic mock steps are visible without being slow.
      stepDelayMs: 120,
      autoStart: true,
      coordinator: createBrowserTabCoordinator(),
      isHidden: tabIsHidden,
    },
    // Three default MOCK engines + the non-default REAL_PHYSICS_SIMULATION engine
    // (reached via submission.engineId = 'mujoco-physics'; it talks to the local
    // MuJoCo bridge and fails cleanly when the bridge is not running).
    [createMockSimulationEngine(), createMockTrainingEngine(), createMockEvaluationEngine(), createMujocoPhysicsEngine()],
  );
}

/** Runtime status → legacy UI TrainingRunStatus (UI has no 'cancelling'). */
export function mapRunStatusToUi(status: RunStatus): TrainingRunStatus {
  switch (status) {
    case 'queued':
      return 'queued';
    case 'running':
    case 'cancelling':
      return 'running';
    case 'paused':
      return 'paused';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'stopped';
  }
}

/** UI label for a runtime run's display source. */
export function runSourceLabel(run: Pick<RunRecordBase, 'source' | 'label' | 'engine'>): string {
  if (run.source === 'preview-v1') return 'Legacy preview fixture';
  return `${run.label ?? 'MOCK'} · runtime (${run.engine?.id ?? 'unknown'}@${run.engine?.version ?? '?'})`;
}

function timeFromIso(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '00:00:00';
  return d.toTimeString().slice(0, 8);
}

/** Convert a runtime engine-log entry into the UI LogEntry shape. */
export function runtimeLogToUi(log: LogEntryDomain): LogEntry {
  return {
    id: log.id,
    time: timeFromIso(log.at),
    level: log.level,
    message: log.message,
    source: log.source === 'engine' ? 'mock-engine' : log.source === 'migrated-preview' ? 'preview-run' : 'runtime',
  };
}

/** Custom meta persisted on training runs: config/env/reward snapshots for recovery. */
export interface RunUiMeta {
  experimentShortId?: string;
  trainingConfigSnapshot?: TrainingRun['trainingConfigSnapshot'];
  environmentSnapshot?: TrainingRun['environmentSnapshot'];
  rewardSnapshot?: TrainingRun['rewardSnapshot'];
  robotId?: string;
  taskId?: TrainingRun['taskId'];
  seed?: number;
  totalUpdates?: number;
  /** Where the run came from: runtime submission vs legacy preview. */
  origin?: 'runtime' | 'migration';
}

/**
 * Rebuild a UI TrainingRun from a runtime run record + its events/logs/results.
 * Used on startup recovery and when runtime events update the store.
 */
export function runtimeRunToUiTrainingRun(
  runtime: CoreRuntime,
  run: RunRecordBase,
  fallbackExperiment: Experiment | null,
): TrainingRun {
  const meta = (run.meta ?? {}) as RunUiMeta;
  const events = runtime.getEvents(run.runId);
  const logs = runtime.getLogs(run.runId).map(runtimeLogToUi);
  const result = runtime.getResult(run.runId);
  const exp = fallbackExperiment;
  // Checkpoints: prefer the deterministic engine result; fall back to checkpoint events.
  const fromResult =
    result && result.kind === 'training'
      ? result.summary.checkpoints.map((cp) => ({
          id: cp.id,
          label: `Update ${cp.update}`,
          update: cp.update,
          meanReturn: cp.meanReturn,
          preview: true as const,
          status: 'candidate' as const,
        }))
      : [];
  const fromEvents: Checkpoint[] = [];
  for (const e of events) {
    if (e.type === 'run.checkpoint' && e.checkpoint) {
      if (!fromResult.some((c) => c.id === e.checkpoint!.id)) {
        fromEvents.push({ id: e.checkpoint.id, label: `Update ${e.checkpoint.update}`, update: e.checkpoint.update, meanReturn: e.checkpoint.meanReturn, preview: true, status: 'candidate' });
      }
    }
  }
  const checkpoints = (fromResult.length ? fromResult : fromEvents).sort((a, b) => a.update - b.update);
  return {
    runId: run.runId,
    experimentId: run.experimentId ?? '',
    status: mapRunStatusToUi(run.status),
    createdAt: run.createdAt,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    trainingConfigSnapshot: meta.trainingConfigSnapshot ?? exp?.config ?? ({} as TrainingRun['trainingConfigSnapshot']),
    environmentSnapshot: meta.environmentSnapshot ?? exp?.env ?? ({} as TrainingRun['environmentSnapshot']),
    rewardSnapshot: meta.rewardSnapshot ?? exp?.reward ?? {},
    robotId: meta.robotId ?? exp?.robotId ?? 'zw-h1',
    taskId: meta.taskId ?? exp?.task ?? 'flat-locomotion',
    seed: meta.seed ?? exp?.config.seed ?? 0,
    currentUpdate: run.progress.step,
    totalUpdates: run.progress.totalSteps,
    checkpoints,
    logs: logs.length > 0 ? logs : [
      {
        id: `${run.runId}-log-0`,
        time: timeFromIso(run.createdAt),
        level: 'info',
        message: `Preview run ${run.runId} (MOCK runtime) — no model is trained.`,
        source: 'mock-run',
      },
    ],
    failureReason: run.error ? `${run.error.code}: ${run.error.message}` : null,
    preview: true,
  };
}

/** Does a UI run id belong to the runtime namespace (vs legacy preview fixtures)? */
export function isRuntimeRunId(runId: string): boolean {
  return /^(trn_|sim_|eva_)/.test(runId) || (/^run-/.test(runId) && !runId.startsWith('run-seed-'));
}

/** Does a UI run record come from the runtime (as opposed to the legacy fixture set)? */
export function isRuntimeTrainingRun(run: TrainingRun): boolean {
  return !run.runId.startsWith('run-seed-') && isRuntimeRunId(run.runId);
}

/** Run experiment association from a UI TrainingRun. */
export function runExperimentId(run: TrainingRun): string {
  return run.experimentId;
}
