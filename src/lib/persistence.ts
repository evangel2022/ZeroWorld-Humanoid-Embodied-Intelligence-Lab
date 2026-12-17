/* ==========================================================================
   ZeroWorld local preview persistence.

   Preview data is stored in the browser's localStorage so that a page refresh
   restores the *local preview* session. It is NOT backend training data and
   never leaves the browser. Includes a schema version, shape validation and
   a recoverable error path.
   ========================================================================== */
import { buildExperiments, defaultEnvironmentConfig, defaultRewardWeights, defaultTrainingConfig } from './data';
import type {
  EnvironmentConfig,
  Experiment,
  RewardWeights,
  SavedEnvironment,
  TrainingConfig,
  TrainingRun,
} from './types';

export const STORAGE_KEY = 'zeroworld:preview:v1';
export const STORAGE_VERSION = 1;

export interface PersistedPreviewState {
  version: number;
  savedAt: string;
  experiments: Experiment[];
  runs: TrainingRun[];
  environments: SavedEnvironment[];
  trainingConfig: TrainingConfig;
  envConfig: EnvironmentConfig;
  rewardWeights: RewardWeights;
  lastExperimentId: string | null;
  /** user enabled "prefer local storage" (default true once saved). */
  useStorage: boolean;
}

export interface LoadResult {
  status: 'ok' | 'empty' | 'corrupt' | 'version_mismatch' | 'unavailable';
  state: PersistedPreviewState | null;
  message?: string;
}

function localStorageAvailable(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Minimal structural validation; invalid payloads are treated as corrupt. */
export function isValidPersistedState(v: unknown): v is PersistedPreviewState {
  if (!isObject(v)) return false;
  if (typeof v.version !== 'number') return false;
  if (!Array.isArray(v.experiments) || !Array.isArray(v.runs)) return false;
  if (!isObject(v.trainingConfig) || !isObject(v.envConfig)) return false;
  if (!Array.isArray(v.environments)) return false;
  for (const e of v.experiments) {
    if (!isObject(e) || typeof e.id !== 'string' || typeof e.name !== 'string') return false;
    if (!isObject(e.config) || !isObject(e.env)) return false;
  }
  for (const r of v.runs) {
    if (!isObject(r) || typeof r.runId !== 'string' || typeof r.experimentId !== 'string') return false;
  }
  return true;
}

export function loadPreviewState(): LoadResult {
  const storage = localStorageAvailable();
  if (!storage) return { status: 'unavailable', state: null, message: 'localStorage is not available.' };
  let raw: string | null;
  try {
    raw = storage.getItem(STORAGE_KEY);
  } catch {
    return { status: 'unavailable', state: null, message: 'localStorage read failed.' };
  }
  if (!raw) return { status: 'empty', state: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { status: 'corrupt', state: null, message: 'Stored preview data could not be parsed.' };
  }
  if (!isObject(parsed)) return { status: 'corrupt', state: null, message: 'Stored preview data has an invalid shape.' };
  if (parsed.version !== STORAGE_VERSION) {
    return {
      status: 'version_mismatch',
      state: null,
      message: `Stored preview data version ${String(parsed.version)} does not match ${STORAGE_VERSION}.`,
    };
  }
  if (!isValidPersistedState(parsed)) {
    return { status: 'corrupt', state: null, message: 'Stored preview data failed validation.' };
  }
  return { status: 'ok', state: parsed };
}

export function savePreviewState(state: PersistedPreviewState): boolean {
  const storage = localStorageAvailable();
  if (!storage) return false;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify({ ...state, version: STORAGE_VERSION, savedAt: new Date().toISOString() }));
    return true;
  } catch {
    return false;
  }
}

export function clearPreviewState(): void {
  const storage = localStorageAvailable();
  if (!storage) return;
  try {
    storage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

/** Fresh preview demo state (no saved data). */
export function freshPreviewState(): PersistedPreviewState {
  const experiments = buildExperiments();
  return {
    version: STORAGE_VERSION,
    savedAt: new Date().toISOString(),
    experiments,
    runs: buildSeedRuns(experiments),
    environments: [],
    trainingConfig: defaultTrainingConfig(),
    envConfig: defaultEnvironmentConfig(),
    rewardWeights: defaultRewardWeights(),
    lastExperimentId: experiments[0]?.id ?? null,
    useStorage: true,
  };
}

/**
 * Build one preview TrainingRun for each fixture experiment that has started
 * (completed/running/archived fixtures). Draft fixtures have no runs.
 */
export function buildSeedRuns(experiments: Experiment[]): TrainingRun[] {
  const runs: TrainingRun[] = [];
  for (const exp of experiments) {
    if (exp.status === 'draft' || exp.status === 'failed') continue;
    const runId = `run-seed-${exp.id}`;
    const startedAt = exp.updatedAt;
    const totalUpdates = exp.config.maxUpdates;
    const running = exp.status === 'running';
    runs.push({
      runId,
      experimentId: exp.id,
      status: running ? 'running' : 'completed',
      createdAt: exp.createdAt,
      startedAt,
      finishedAt: running ? null : exp.updatedAt,
      trainingConfigSnapshot: { ...exp.config },
      environmentSnapshot: { ...exp.env },
      rewardSnapshot: { ...exp.reward },
      robotId: exp.robotId,
      taskId: exp.task,
      seed: exp.config.seed,
      currentUpdate: running ? Math.round(totalUpdates * 0.4) : totalUpdates,
      totalUpdates,
      checkpoints: exp.checkpoint ? [exp.checkpoint] : [],
      logs: [
        {
          id: `${runId}-log-0`,
          time: '00:00:00',
          level: 'info',
          source: 'seed',
          message: `Preview fixture run for ${exp.shortId} (${exp.name}).`,
        },
        {
          id: `${runId}-log-1`,
          time: '00:00:01',
          level: 'warn',
          source: 'seed',
          message: 'Seed run is demonstration data. No engine or policy artifact exists.',
        },
      ],
      failureReason: null,
      preview: true,
    });
  }
  return runs;
}

/** Normalise the seeded experiment statuses from their seed runs (draft stays draft). */
export function deriveSeedRunState(state: PersistedPreviewState): PersistedPreviewState {
  return state;
}

/* ==========================================================================
   ZW-PRODUCT-READINESS-001 · Portable preview data export / import (P10).

   The export is a single JSON document tagged with the schema version and a
   "ZeroWorld preview" header. Import validates the structure + version and
   either replaces or merges local preview state; invalid payloads are
   rejected with a human-readable reason and never partially applied.
   ========================================================================== */

export interface PreviewExportFile {
  format: 'zeroworld-preview-export';
  formatVersion: 1;
  exportedAt: string;
  preview: true;
  note: string;
  data: PersistedPreviewState;
}

export interface ImportValidation {
  ok: boolean;
  error?: string;
  state?: PersistedPreviewState;
  summary?: { experiments: number; runs: number; environments: number };
}

export function buildExportFile(state: PersistedPreviewState): PreviewExportFile {
  return {
    format: 'zeroworld-preview-export',
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    preview: true,
    note: 'ZeroWorld browser-local preview state. Not backend/training data. Restore via Experiments/Workspace "Import preview data".',
    data: { ...state, version: STORAGE_VERSION, savedAt: new Date().toISOString() },
  };
}

/**
 * Validate an imported JSON value. The payload must be a preview export file
 * (or a raw persisted state) whose `data` passes `isValidPersistedState` and
 * matches the current storage version.
 */
export function validateImportPayload(v: unknown): ImportValidation {
  if (!isObject(v)) return { ok: false, error: 'File is not a JSON object.' };
  const isExport = v.format === 'zeroworld-preview-export';
  const candidate: unknown = isExport ? v.data : v;
  if (!isObject(candidate)) return { ok: false, error: 'Missing "data" object in the import file.' };
  if (typeof candidate.version !== 'number') return { ok: false, error: 'Missing schema version.' };
  if (candidate.version !== STORAGE_VERSION) {
    return { ok: false, error: `Unsupported preview data version ${String(candidate.version)} (expected ${STORAGE_VERSION}).` };
  }
  if (!isValidPersistedState(candidate)) {
    return { ok: false, error: 'The file failed preview-state validation (experiments/runs/environments or config shape is invalid).' };
  }
  // P5 size limits (arrays): reject hostile/oversized payloads before they are applied.
  if ((candidate.experiments as unknown[]).length > MAX_IMPORT_EXPERIMENTS) return { ok: false, error: `Too many experiments in import (${(candidate.experiments as unknown[]).length}; limit ${MAX_IMPORT_EXPERIMENTS}).` };
  if ((candidate.runs as unknown[]).length > MAX_IMPORT_RUNS) return { ok: false, error: `Too many runs in import (${(candidate.runs as unknown[]).length}; limit ${MAX_IMPORT_RUNS}).` };
  if ((candidate.environments as unknown[]).length > MAX_IMPORT_ENVIRONMENTS) return { ok: false, error: `Too many saved environments in import (${(candidate.environments as unknown[]).length}; limit ${MAX_IMPORT_ENVIRONMENTS}).` };
  // Normalise optional fields so older payloads without useStorage still work.
  const state: PersistedPreviewState = {
    ...candidate,
    version: STORAGE_VERSION,
    savedAt: typeof candidate.savedAt === 'string' ? candidate.savedAt : new Date().toISOString(),
    useStorage: candidate.useStorage !== false,
    lastExperimentId: typeof candidate.lastExperimentId === 'string' ? candidate.lastExperimentId : null,
    rewardWeights: isObject(candidate.rewardWeights) ? (candidate.rewardWeights as RewardWeights) : defaultRewardWeights(),
  } as PersistedPreviewState;
  return {
    ok: true,
    state,
    summary: { experiments: state.experiments.length, runs: state.runs.length, environments: state.environments.length },
  };
}

export function parseImportFile(text: string): ImportValidation {
  // Import size guard (P5): an import file above 8 MB is not a ZeroWorld preview
  // export and would risk freezing the tab (huge arrays / strings).
  if (typeof text !== 'string') return { ok: false, error: 'Import payload must be text.' };
  if (text.length > MAX_IMPORT_CHARS) return { ok: false, error: `Import file is too large (${Math.round(text.length / 1024 / 1024)} MB; limit ${MAX_IMPORT_CHARS / 1024 / 1024} MB).` };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: 'File is not valid JSON.' };
  }
  return validateImportPayload(parsed);
}

/** P5 import limits: cap array sizes so a hostile/huge payload cannot freeze the UI. */
export const MAX_IMPORT_CHARS = 8 * 1024 * 1024;
export const MAX_IMPORT_EXPERIMENTS = 500;
export const MAX_IMPORT_RUNS = 5000;
export const MAX_IMPORT_ENVIRONMENTS = 200;
