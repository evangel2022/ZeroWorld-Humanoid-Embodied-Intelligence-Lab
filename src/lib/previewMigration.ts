/* ==========================================================================
   ZW-CORE-ARCHITECTURE-001 · Legacy preview data compatibility (P3/P14)

   The pre-runtime browser data lives in `zeroworld:preview:v1` (experiments,
   fixture/seed runs, saved environments, forms). The Core Runtime stores its
   own records under a separate key (`zeroworld:runtime:v1`) and NEVER rewrites
   the legacy key. This module reads the legacy snapshot and produces a
   migration/compatibility report:

     - compatible & migrated (read-only into the UI view):
         experiments, saved environments, form configs, legacy preview runs
         (shown with a "Legacy preview" source marker; they are never
         executed or re-submitted to the runtime)
     - NOT migrated (kept as-is; clearly reported):
         legacy `run-seed-*` fixture runs are read-only history/demo data;
         they carry no runtime events/results/artifacts and cannot be resumed
         or cancelled by the runtime.
   ========================================================================== */
import type { Experiment, SavedEnvironment, TrainingRun } from './types';
import type { PersistedPreviewState } from './persistence';

export interface LegacyPreviewSummary {
  present: boolean;
  schemaVersion: number | null;
  experiments: number;
  savedEnvironments: number;
  legacyFixtureRuns: number;
  legacyRuntimeShapedRuns: number;
  compatible: boolean;
  notes: string[];
  /** Legacy run ids that are read-only preview fixtures (not runtime-owned). */
  legacyFixtureRunIds: string[];
}

/** Legacy fixture runs are the `run-seed-*` records created by the preview fixtures. */
export function isLegacyFixtureRun(run: Pick<TrainingRun, 'runId'>): boolean {
  return run.runId.startsWith('run-seed-');
}

/**
 * Classify runs in a legacy preview snapshot:
 *  - `run-seed-*` are fixture seed runs (compatible, read-only).
 *  - other `run-*` ids were created by the old preview timer (compatible history;
 *    shown as legacy, not resumable by the runtime).
 */
export function classifyLegacyRuns(runs: TrainingRun[]): { fixture: TrainingRun[]; previewTimer: TrainingRun[] } {
  const fixture: TrainingRun[] = [];
  const previewTimer: TrainingRun[] = [];
  for (const r of runs) {
    if (isLegacyFixtureRun(r)) fixture.push(r);
    else previewTimer.push(r);
  }
  return { fixture, previewTimer };
}

/**
 * Build a compatibility report for a persisted legacy preview state (or null).
 * Pure function — never mutates the input and never writes storage.
 */
export function summarizeLegacyPreview(state: PersistedPreviewState | null | undefined): LegacyPreviewSummary {
  const base: LegacyPreviewSummary = {
    present: Boolean(state),
    schemaVersion: state?.version ?? null,
    experiments: 0,
    savedEnvironments: 0,
    legacyFixtureRuns: 0,
    legacyRuntimeShapedRuns: 0,
    compatible: true,
    notes: [],
    legacyFixtureRunIds: [],
  };
  if (!state) {
    return { ...base, notes: ['No legacy preview state found — fresh fixtures will be created by the preview layer.'] };
  }
  const runs = Array.isArray(state.runs) ? state.runs : [];
  const { fixture, previewTimer } = classifyLegacyRuns(runs);
  const notes: string[] = [
    'Legacy preview data stays in "zeroworld:preview:v1" (read-only for the runtime); runtime records live in "zeroworld:runtime:v1".',
    'Experiments, saved environments and form configs are compatible and remain editable in the UI.',
    `${fixture.length} fixture seed run(s) are read-only preview history (not runtime tasks: no events/results/artifacts).`,
  ];
  if (previewTimer.length > 0) {
    notes.push(`${previewTimer.length} run(s) created by the old preview timer are shown as "Legacy preview" history — they are not resumable/cancellable by the Core Runtime.`);
  }
  return {
    ...base,
    experiments: Array.isArray(state.experiments) ? state.experiments.length : 0,
    savedEnvironments: Array.isArray(state.environments) ? state.environments.length : 0,
    legacyFixtureRuns: fixture.length,
    legacyRuntimeShapedRuns: previewTimer.length,
    compatible: true,
    notes,
    legacyFixtureRunIds: fixture.map((r) => r.runId),
  };
}

/** Check that a legacy experiment record has the fields the current UI requires. */
export function isCompatibleLegacyExperiment(exp: unknown): exp is Experiment {
  if (typeof exp !== 'object' || exp === null) return false;
  const e = exp as Record<string, unknown>;
  return (
    typeof e.id === 'string' &&
    typeof e.name === 'string' &&
    typeof e.config === 'object' &&
    e.config !== null &&
    typeof e.env === 'object' &&
    e.env !== null &&
    typeof e.status === 'string'
  );
}

/** Check that a legacy saved environment record is compatible. */
export function isCompatibleLegacyEnvironment(env: unknown): env is SavedEnvironment {
  if (typeof env !== 'object' || env === null) return false;
  const e = env as Record<string, unknown>;
  return typeof e.id === 'string' && typeof e.name === 'string' && typeof e.config === 'object' && e.config !== null;
}
