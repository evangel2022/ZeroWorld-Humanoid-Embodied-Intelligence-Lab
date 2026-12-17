/* ==========================================================================
   ZW-CORE-ARCHITECTURE-001 · Schema, validation & serialization helpers (P3)

   - Deterministic id generation (`sim_`, `trn_`, `eva_`, `evt_`, `art_`).
   - JSON-safe validation of runtime configuration, persistence shape and
     event/result records (no external deps, no eval).
   - Stable digest (FNV-1a 64-bit hex) used for reproducible mock output and
     artifact metadata; also used for idempotent payload comparison.
   ========================================================================== */
import {
  ACTIVE_RUN_STATUSES,
  RUN_TRANSITIONS,
  RUNTIME_SCHEMA_VERSION,
  TERMINAL_RUN_STATUSES,
  type ArtifactMeta,
  type DataSource,
  type EvaluationConfigDomain,
  type EventType,
  type LogEntryDomain,
  type PersistedRuntimeState,
  type RunEvent,
  type RunKind,
  type RunRecordBase,
  type RunResult,
  type RunStatus,
  type RuntimeLabel,
  type SimulationConfigDomain,
  type TrainingConfigDomain,
  type TerrainId,
  type TaskId,
} from './types';

/* ------------------------------------------------------------ primitives -- */
export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function isString(v: unknown): v is string {
  return typeof v === 'string';
}

export function clampNumber(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

/** ISO timestamp helper (injectable clock used by tests for deterministic runs). */
export function nowIso(clock: () => number = Date.now): string {
  return new Date(clock()).toISOString();
}

/* ------------------------------------------------------------ id helpers -- */
export type IdPrefix = 'sim' | 'trn' | 'eva' | 'run' | 'evt' | 'art' | 'log' | 'task' | 'zk' | 'phys';

export function makeId(prefix: IdPrefix, clock: () => number = Date.now, salt = 0): string {
  const t = clock().toString(36);
  const r = Math.floor(Math.random() * 36 ** 3)
    .toString(36)
    .padStart(3, '0');
  return `${prefix}_${t}${r}${salt ? `_${salt.toString(36)}` : ''}`;
}

/** Deterministic counter-based id (used for events when a clock is fixed). */
export function seqId(prefix: IdPrefix, n: number): string {
  return `${prefix}_${n.toString(36).padStart(6, '0')}`;
}

/* ---------------------------------------------------------------- digest -- */
/** FNV-1a 64-bit -> 16 hex chars. Stable across runs/platforms for the same input. */
export function digestString(input: string): string {
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < input.length; i += 1) {
    h ^= BigInt(input.charCodeAt(i));
    h = (h * prime) & mask;
  }
  return h.toString(16).padStart(16, '0');
}

/** Stable JSON stringify (sorted object keys) for deterministic digests. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

export function digestValue(value: unknown): string {
  return digestString(stableStringify(value));
}

/* ------------------------------------------------------------ constants --- */
export const TERRAIN_IDS: ReadonlyArray<TerrainId> = ['flat', 'slopes', 'steps', 'rough', 'tilted'];
export const TASK_IDS: ReadonlyArray<TaskId> = ['flat-locomotion', 'slope-traversal', 'step-climbing', 'rough-terrain'];
export const RUN_KINDS: ReadonlyArray<RunKind> = ['simulation', 'training', 'evaluation'];
export const RUN_STATUSES: ReadonlyArray<RunStatus> = ['queued', 'running', 'paused', 'cancelling', 'cancelled', 'completed', 'failed'];
export const EVENT_TYPES: ReadonlyArray<EventType> = [
  'run.created',
  'run.queued',
  'run.started',
  'run.progress',
  'run.paused',
  'run.resumed',
  'run.cancelling',
  'run.cancelled',
  'run.completed',
  'run.failed',
  'run.log',
  'run.checkpoint',
  'run.recovered',
  'run.artifact',
  'runtime.recovered',
  'runtime.persistence-error',
  'runtime.persistence-ok',
  'runtime.tab-role',
  'runtime.tab-sync',
  'runtime.throttled',
  'runtime.capacity-trimmed',
];

export function isRunStatus(v: unknown): v is RunStatus {
  return typeof v === 'string' && (RUN_STATUSES as ReadonlyArray<string>).includes(v);
}

export function isRunKind(v: unknown): v is RunKind {
  return typeof v === 'string' && (RUN_KINDS as ReadonlyArray<string>).includes(v);
}

export function isTerminalStatus(s: RunStatus): boolean {
  return TERMINAL_RUN_STATUSES.includes(s);
}

export function isActiveStatus(s: RunStatus): boolean {
  return ACTIVE_RUN_STATUSES.includes(s);
}

export function isTransitionAllowed(from: RunStatus, to: RunStatus): boolean {
  return RUN_TRANSITIONS[from].includes(to);
}

export function isTerrainId(v: unknown): v is TerrainId {
  return typeof v === 'string' && (TERRAIN_IDS as ReadonlyArray<string>).includes(v);
}

export function isTaskId(v: unknown): v is TaskId {
  return typeof v === 'string' && (TASK_IDS as ReadonlyArray<string>).includes(v);
}

export function isDataSource(v: unknown): v is DataSource {
  return v === 'runtime' || v === 'preview-v1';
}

/** Runtime / result / artifact mode labels (DSH-ZW-REAL-SIMULATION-001 adds REAL_PHYSICS_SIMULATION). */
export const RUNTIME_LABELS: ReadonlyArray<RuntimeLabel> = ['MOCK', 'PREVIEW', 'REAL_PHYSICS_SIMULATION'];
export function isRuntimeLabel(v: unknown): v is RuntimeLabel {
  return typeof v === 'string' && (RUNTIME_LABELS as ReadonlyArray<string>).includes(v);
}

/** The 19 H1 joint names (same order as the MJCF / UI 19-DoF model). */
export const H1_JOINT_NAMES: ReadonlyArray<string> = [
  'left_hip_yaw', 'left_hip_roll', 'left_hip_pitch', 'left_knee', 'left_ankle',
  'right_hip_yaw', 'right_hip_roll', 'right_hip_pitch', 'right_knee', 'right_ankle',
  'torso',
  'left_shoulder_pitch', 'left_shoulder_roll', 'left_shoulder_yaw', 'left_elbow',
  'right_shoulder_pitch', 'right_shoulder_roll', 'right_shoulder_yaw', 'right_elbow',
];
const JOINT_NAMES: ReadonlyArray<string> = H1_JOINT_NAMES;

/* ----------------------------------------------------- config validators -- */
export interface ValidationIssue {
  path: string;
  message: string;
}
export type ValidationResult<T> = { ok: true; value: T } | { ok: false; errors: ValidationIssue[] };

function fail(errors: ValidationIssue[]): { ok: false; errors: ValidationIssue[] } {
  return { ok: false, errors };
}
function push(errors: ValidationIssue[], path: string, message: string): void {
  errors.push({ path, message });
}

export function validateEnvironmentDomain(v: unknown): ValidationResult<SimulationConfigDomain['env']> {
  const errors: ValidationIssue[] = [];
  if (!isObject(v)) return fail([{ path: '', message: 'Environment must be an object.' }]);
  if (!isTerrainId(v.terrain)) push(errors, 'terrain', 'Unknown terrain id.');
  for (const [key, min, max] of [
    ['groundSize', 2, 60],
    ['gridResolution', 0.02, 1],
    ['restitution', 0, 1],
    ['slopeDeg', -45, 45],
    ['friction', 0, 2],
    ['frictionStatic', 0, 2],
    ['drag', 0, 5],
    ['massOffset', -10, 10],
    ['gravity', 0, 30],
    ['initialHeight', 0, 5],
    ['initialYaw', -180, 180],
    ['pushMagnitude', 0, 500],
    ['pushInterval', 0.1, 60],
  ] as const) {
    const val = v[key];
    if (!isFiniteNumber(val)) push(errors, key, `${key} must be a finite number.`);
    else if (val < min || val > max) push(errors, key, `${key} must be within [${min}, ${max}].`);
  }
  for (const key of ['pushEnabled', 'domainRand'] as const) {
    if (typeof v[key] !== 'boolean') push(errors, key, `${key} must be a boolean.`);
  }
  if (!isObject(v.randomization)) push(errors, 'randomization', 'randomization must be an object.');
  else {
    for (const key of ['friction', 'massOffset'] as const) {
      const range = v.randomization[key];
      if (!Array.isArray(range) || range.length !== 2 || !isFiniteNumber(range[0]) || !isFiniteNumber(range[1]) || range[0] > range[1]) {
        push(errors, `randomization.${key}`, 'Must be a [min, max] tuple with min <= max.');
      }
    }
  }
  return errors.length ? fail(errors) : { ok: true, value: v as unknown as SimulationConfigDomain['env'] };
}

export function validateTrainingConfig(v: unknown): ValidationResult<TrainingConfigDomain> {
  const errors: ValidationIssue[] = [];
  if (!isObject(v)) return fail([{ path: '', message: 'Training config must be an object.' }]);
  if (v.algorithm !== 'PPO') push(errors, 'algorithm', 'Only PPO is supported in this preview runtime.');
  for (const [key, min, max] of [
    ['learningRate', 1e-6, 1],
    ['gamma', 0, 1],
    ['gaeLambda', 0, 1],
    ['clipRange', 0, 1],
    ['entropyCoeff', 0, 1],
    ['rolloutSteps', 4, 100000],
    ['minibatchSize', 1, 100000],
    ['epochsPerUpdate', 1, 100],
    ['seed', 0, 999999],
    ['maxUpdates', 1, 100000],
  ] as const) {
    const val = v[key];
    if (!isFiniteNumber(val)) push(errors, key, `${key} must be a finite number.`);
    else if (val < min || val > max) push(errors, key, `${key} must be within [${min}, ${max}].`);
  }
  if (typeof v.hiddenUnits !== 'string' || !/^\d+(\s*,\s*\d+)*$/.test(v.hiddenUnits)) {
    push(errors, 'hiddenUnits', 'hiddenUnits must be comma-separated positive integers, e.g. "256, 256".');
  }
  if (!['tanh', 'relu', 'elu'].includes(v.activation as string)) push(errors, 'activation', 'activation must be tanh | relu | elu.');
  for (const key of ['obsNorm', 'rewardNorm'] as const) {
    if (typeof v[key] !== 'boolean') push(errors, key, `${key} must be a boolean.`);
  }
  for (const [k, val] of Object.entries(v)) {
    if (['algorithm', 'learningRate', 'gamma', 'gaeLambda', 'clipRange', 'entropyCoeff', 'rolloutSteps', 'minibatchSize', 'epochsPerUpdate', 'hiddenUnits', 'activation', 'seed', 'maxUpdates', 'obsNorm', 'rewardNorm'].includes(k)) continue;
    void val;
  }
  return errors.length ? fail(errors) : { ok: true, value: v as unknown as TrainingConfigDomain };
}

export function validateSimulationConfig(v: unknown): ValidationResult<SimulationConfigDomain> {
  const errors: ValidationIssue[] = [];
  if (!isObject(v)) return fail([{ path: '', message: 'Simulation config must be an object.' }]);
  if (typeof v.robotId !== 'string' || v.robotId.length === 0) push(errors, 'robotId', 'robotId is required.');
  if (typeof v.taskId !== 'string' || !isTaskId(v.taskId)) push(errors, 'taskId', 'taskId must be a known task.');
  if (!['front', 'side', 'top', 'iso'].includes(v.camera as string)) push(errors, 'camera', 'camera must be front | side | top | iso.');
  if (!isFiniteNumber(v.zoom) || v.zoom < 0.5 || v.zoom > 4) push(errors, 'zoom', 'zoom must be within [0.5, 4].');
  if (!isFiniteNumber(v.seed) || v.seed < 0 || v.seed > 999999) push(errors, 'seed', 'seed must be within [0, 999999].');
  if (!isFiniteNumber(v.steps) || v.steps < 1 || v.steps > 10000) push(errors, 'steps', 'steps must be within [1, 10000].');
  if (!isFiniteNumber(v.stepIntervalMs) || v.stepIntervalMs < 0 || v.stepIntervalMs > 5000) push(errors, 'stepIntervalMs', 'stepIntervalMs must be within [0, 5000].');
  if (typeof v.showGrid !== 'boolean') push(errors, 'showGrid', 'showGrid must be a boolean.');
  if (typeof v.showLabels !== 'boolean') push(errors, 'showLabels', 'showLabels must be a boolean.');
  if (v.env !== undefined) {
    const envRes = validateEnvironmentDomain(v.env);
    if (!envRes.ok) for (const e of envRes.errors) push(errors, `env.${e.path}`, e.message);
  } else push(errors, 'env', 'env is required.');
  // Optional real-physics options (DSH-ZW-REAL-SIMULATION-001).
  if (v.physics !== undefined) {
    const ph = v.physics;
    if (!isObject(ph)) push(errors, 'physics', 'physics must be an object when present.');
    else {
      if (ph.mode !== 'real-physics') push(errors, 'physics.mode', 'physics.mode must be "real-physics".');
      if (ph.scenario !== 'stand' && ph.scenario !== 'drop' && ph.scenario !== 'free-stand' && ph.scenario !== 'dynamic-balance') push(errors, 'physics.scenario', 'physics.scenario must be stand | drop | free-stand | dynamic-balance.');
      if (!['gantry-pd', 'none', 'balance-pd', 'dynamic-balance'].includes(ph.controller as string) && ph.controller !== undefined) push(errors, 'physics.controller', 'physics.controller must be gantry-pd | none | balance-pd | dynamic-balance.');
      if (ph.scenario === 'free-stand' && ph.controller !== undefined && ph.controller !== 'balance-pd' && ph.controller !== 'none') push(errors, 'physics.controller', 'free-stand only supports the balance-pd controller (or none for a no-control baseline).');
      if (ph.scenario === 'dynamic-balance' && ph.controller !== undefined && ph.controller !== 'dynamic-balance') push(errors, 'physics.controller', 'dynamic-balance only supports the dynamic-balance controller.');
      if (ph.scenario !== 'dynamic-balance' && (ph.sensor !== undefined || ph.stepping !== undefined)) push(errors, 'physics.sensor', 'sensor / stepping options are only valid for the dynamic-balance scenario.');
      if (ph.stepping !== undefined && typeof ph.stepping !== 'boolean') push(errors, 'physics.stepping', 'physics.stepping must be a boolean.');
      if (ph.sensor !== undefined) {
        const se = ph.sensor;
        if (!isObject(se)) push(errors, 'physics.sensor', 'physics.sensor must be an object.');
        else {
          if (se.noiseScale !== undefined && (!isFiniteNumber(se.noiseScale) || se.noiseScale < 0 || se.noiseScale > 6)) push(errors, 'physics.sensor.noiseScale', 'noiseScale must be within [0, 6].');
          if (se.latencyMs !== undefined && (!isFiniteNumber(se.latencyMs) || se.latencyMs < 0 || se.latencyMs > 250)) push(errors, 'physics.sensor.latencyMs', 'latencyMs must be within [0, 250].');
          if (se.seed !== undefined && (!isFiniteNumber(se.seed) || se.seed < 0 || se.seed > 1e6)) push(errors, 'physics.sensor.seed', 'seed must be within [0, 1000000].');
          if (se.fault !== undefined && se.fault !== null) {
            const f = se.fault;
            if (!isObject(f) || !['accel_bias_step', 'accel_spike', 'gyro_spike', 'nan', 'contact_dropout'].includes(f.type as string)) push(errors, 'physics.sensor.fault', 'fault.type must be accel_bias_step | accel_spike | gyro_spike | nan | contact_dropout.');
            else {
              if (!isFiniteNumber(f.tStart) || f.tStart < 0 || f.tStart > 115) push(errors, 'physics.sensor.fault.tStart', 'tStart must be within [0, 115] s.');
              if (!isFiniteNumber(f.tEnd) || f.tEnd < 0.1 || f.tEnd > 119) push(errors, 'physics.sensor.fault.tEnd', 'tEnd must be within [0.1, 119] s.');
            }
          }
        }
      }
      if (!isFiniteNumber(ph.seconds) || ph.seconds < 0.2 || ph.seconds > 120) push(errors, 'physics.seconds', 'physics.seconds must be within [0.2, 120].');
      if (ph.speed !== undefined && (!isFiniteNumber(ph.speed) || ph.speed < 0.25 || ph.speed > 8)) push(errors, 'physics.speed', 'physics.speed must be within [0.25, 8].');
      if (ph.perturbations !== undefined) {
        if (!Array.isArray(ph.perturbations)) push(errors, 'physics.perturbations', 'physics.perturbations must be an array.');
        else if (ph.perturbations.length > 20) push(errors, 'physics.perturbations', 'At most 20 perturbations are allowed.');
        else {
          ph.perturbations.forEach((item, i) => {
            if (!isObject(item)) { push(errors, `physics.perturbations[${i}]`, 'Perturbation must be an object.'); return; }
            if (!isFiniteNumber(item.tStart) || item.tStart < 0 || item.tStart > 120) push(errors, `physics.perturbations[${i}].tStart`, 'tStart must be within [0, 120] s.');
            if (!isFiniteNumber(item.duration) || item.duration < 0.01 || item.duration > 5) push(errors, `physics.perturbations[${i}].duration`, 'duration must be within [0.01, 5] s.');
            if (!isFiniteNumber(item.fx) || !isFiniteNumber(item.fy)) push(errors, `physics.perturbations[${i}]`, 'fx and fy must be finite numbers.');
            else if (Math.hypot(item.fx, item.fy, isFiniteNumber(item.fz) ? item.fz : 0) > 2000) push(errors, `physics.perturbations[${i}]`, 'Perturbation force magnitude must be <= 2000 N.');
            if (item.fz !== undefined && !isFiniteNumber(item.fz)) push(errors, `physics.perturbations[${i}].fz`, 'fz must be a finite number when present.');
          });
        }
      }
      if (ph.targetJointsDeg !== undefined) {
        if (!isObject(ph.targetJointsDeg)) push(errors, 'physics.targetJointsDeg', 'physics.targetJointsDeg must be an object.');
        else {
          for (const [k, val] of Object.entries(ph.targetJointsDeg)) {
            if (!JOINT_NAMES.includes(k)) push(errors, `physics.targetJointsDeg.${k}`, 'Unknown joint name.');
            else if (!isFiniteNumber(val) || val < -180 || val > 180) push(errors, `physics.targetJointsDeg.${k}`, 'Joint target must be a number within [-180, 180] degrees.');
          }
        }
      }
    }
  }
  return errors.length ? fail(errors) : { ok: true, value: v as unknown as SimulationConfigDomain };
}

export function validateEvaluationConfig(v: unknown): ValidationResult<EvaluationConfigDomain> {
  const errors: ValidationIssue[] = [];
  if (!isObject(v)) return fail([{ path: '', message: 'Evaluation config must be an object.' }]);
  if (v.checkpointId !== null && typeof v.checkpointId !== 'string') push(errors, 'checkpointId', 'checkpointId must be a string or null.');
  if (v.environmentId !== null && typeof v.environmentId !== 'string') push(errors, 'environmentId', 'environmentId must be a string or null.');
  if (!isFiniteNumber(v.episodeCount) || v.episodeCount < 1 || v.episodeCount > 1000) push(errors, 'episodeCount', 'episodeCount must be within [1, 1000].');
  if (!isFiniteNumber(v.episodeLengthSeconds) || v.episodeLengthSeconds < 1 || v.episodeLengthSeconds > 600) push(errors, 'episodeLengthSeconds', 'episodeLengthSeconds must be within [1, 600].');
  if (!Array.isArray(v.seeds) || v.seeds.length === 0) push(errors, 'seeds', 'At least one integer seed is required.');
  else if (!v.seeds.every((s) => Number.isInteger(s) && (s as number) >= 0 && (s as number) <= 999999)) push(errors, 'seeds', 'seeds must be non-negative integers.');
  else if (new Set(v.seeds).size !== v.seeds.length) push(errors, 'seeds', 'seeds must be unique.');
  return errors.length ? fail(errors) : { ok: true, value: v as unknown as EvaluationConfigDomain };
}

/* ------------------------------------------------ record-shape validators -- */
export function validateRunRecord(v: unknown): ValidationResult<RunRecordBase> {
  const errors: ValidationIssue[] = [];
  if (!isObject(v)) return fail([{ path: '', message: 'Run record must be an object.' }]);
  if (typeof v.runId !== 'string' || v.runId.length === 0) push(errors, 'runId', 'runId is required.');
  if (!isRunKind(v.kind)) push(errors, 'kind', 'kind must be simulation | training | evaluation.');
  if (!isRunStatus(v.status)) push(errors, 'status', 'Unknown run status.');
  if (!isRuntimeLabel(v.label)) push(errors, 'label', 'label must be MOCK | PREVIEW | REAL_PHYSICS_SIMULATION.');
  if (!isDataSource(v.source)) push(errors, 'source', 'source must be runtime | preview-v1.');
  for (const key of ['createdAt', 'updatedAt'] as const) {
    if (typeof v[key] !== 'string' || Number.isNaN(Date.parse(v[key] as string))) push(errors, key, `${key} must be an ISO timestamp.`);
  }
  for (const key of ['startedAt', 'finishedAt'] as const) {
    if (v[key] !== null && (typeof v[key] !== 'string' || Number.isNaN(Date.parse(v[key] as string)))) push(errors, key, `${key} must be an ISO timestamp or null.`);
  }
  if (!Array.isArray(v.artifacts)) push(errors, 'artifacts', 'artifacts must be an array.');
  if (!isObject(v.progress) || !isFiniteNumber(v.progress.step) || !isFiniteNumber(v.progress.totalSteps) || !isFiniteNumber(v.progress.ratio)) {
    push(errors, 'progress', 'progress must contain numeric step/totalSteps/ratio.');
  }
  if (v.error !== null && v.error !== undefined) {
    if (!isObject(v.error) || typeof v.error.code !== 'string' || typeof v.error.message !== 'string') push(errors, 'error', 'error must be a RunError or null.');
  }
  if (v.meta !== undefined && !isObject(v.meta)) push(errors, 'meta', 'meta must be an object when present.');
  return errors.length ? fail(errors) : { ok: true, value: v as unknown as RunRecordBase };
}

export function validateEvent(v: unknown): ValidationResult<RunEvent> {
  const errors: ValidationIssue[] = [];
  if (!isObject(v)) return fail([{ path: '', message: 'Event must be an object.' }]);
  if (typeof v.eventId !== 'string' || v.eventId.length === 0) push(errors, 'eventId', 'eventId is required.');
  if (typeof v.runId !== 'string') push(errors, 'runId', 'runId must be a string (empty for runtime events).');
  if (!isFiniteNumber(v.seq) || v.seq < 0) push(errors, 'seq', 'seq must be a non-negative number.');
  if (typeof v.type !== 'string' || !(EVENT_TYPES as ReadonlyArray<string>).includes(v.type)) push(errors, 'type', 'Unknown event type.');
  if (typeof v.at !== 'string' || Number.isNaN(Date.parse(v.at))) push(errors, 'at', 'at must be an ISO timestamp.');
  if (v.status !== undefined && !isRunStatus(v.status)) push(errors, 'status', 'status must be a valid RunStatus.');
  return errors.length ? fail(errors) : { ok: true, value: v as unknown as RunEvent };
}

export function validateResult(v: unknown): ValidationResult<RunResult> {
  if (!isObject(v)) return fail([{ path: '', message: 'Result must be an object.' }]);
  if (!['simulation', 'training', 'evaluation'].includes(v.kind as string)) return fail([{ path: 'kind', message: 'Unknown result kind.' }]);
  if (!isRuntimeLabel(v.label)) return fail([{ path: 'label', message: 'Result label must be MOCK | PREVIEW | REAL_PHYSICS_SIMULATION.' }]);
  if (!isObject(v.summary)) return fail([{ path: 'summary', message: 'Result summary is required.' }]);
  return { ok: true, value: v as unknown as RunResult };
}

export function validateArtifact(v: unknown): ValidationResult<ArtifactMeta> {
  const errors: ValidationIssue[] = [];
  if (!isObject(v)) return fail([{ path: '', message: 'Artifact must be an object.' }]);
  if (typeof v.artifactId !== 'string') push(errors, 'artifactId', 'artifactId is required.');
  if (typeof v.runId !== 'string') push(errors, 'runId', 'runId is required.');
  if (typeof v.kind !== 'string') push(errors, 'kind', 'kind is required.');
  if (v.hasWeights !== false) push(errors, 'hasWeights', 'Artifacts are metadata only; hasWeights must be false.');
  if (!isRuntimeLabel(v.label)) push(errors, 'label', 'label must be MOCK | PREVIEW | REAL_PHYSICS_SIMULATION.');
  return errors.length ? fail(errors) : { ok: true, value: v as unknown as ArtifactMeta };
}

export function validateLogEntry(v: unknown): ValidationResult<LogEntryDomain> {
  const errors: ValidationIssue[] = [];
  if (!isObject(v)) return fail([{ path: '', message: 'Log entry must be an object.' }]);
  if (typeof v.id !== 'string' || typeof v.runId !== 'string' || typeof v.message !== 'string') push(errors, '', 'Log entry requires id, runId and message.');
  if (!['info', 'warn', 'error'].includes(v.level as string)) push(errors, 'level', 'level must be info | warn | error.');
  if (typeof v.at !== 'string' || Number.isNaN(Date.parse(v.at))) push(errors, 'at', 'at must be an ISO timestamp.');
  return errors.length ? fail(errors) : { ok: true, value: v as unknown as LogEntryDomain };
}

/* --------------------------------------------- persisted-state validator -- */
export interface PersistedStateValidation {
  ok: boolean;
  errors: ValidationIssue[];
  state?: PersistedRuntimeState;
  /** Non-fatal repairs applied while loading (e.g. interrupted run normalisation). */
  repairs: string[];
}

export function validatePersistedRuntimeState(v: unknown): PersistedStateValidation {
  const errors: ValidationIssue[] = [];
  const repairs: string[] = [];
  if (!isObject(v)) return { ok: false, errors: [{ path: '', message: 'Persisted runtime state must be an object.' }], repairs };
  if (v.schemaVersion !== RUNTIME_SCHEMA_VERSION) {
    return { ok: false, errors: [{ path: 'schemaVersion', message: `Unsupported runtime schema version ${String(v.schemaVersion)} (expected ${RUNTIME_SCHEMA_VERSION}).` }], repairs };
  }
  if (!Array.isArray(v.runs)) errors.push({ path: 'runs', message: 'runs must be an array.' });
  if (v.events !== undefined && !Array.isArray(v.events)) errors.push({ path: 'events', message: 'events must be an array.' });
  if (v.logs !== undefined && !Array.isArray(v.logs)) errors.push({ path: 'logs', message: 'logs must be an array.' });
  if (!isObject(v.results)) errors.push({ path: 'results', message: 'results must be an object.' });
  if (!isObject(v.artifacts)) errors.push({ path: 'artifacts', message: 'artifacts must be an object.' });
  if (errors.length) return { ok: false, errors, repairs };

  const runs = v.runs as unknown[];
  const seenIds = new Set<string>();
  for (let i = 0; i < runs.length; i += 1) {
    const res = validateRunRecord(runs[i]);
    if (!res.ok) {
      for (const e of res.errors) errors.push({ path: `runs[${i}].${e.path}`, message: e.message });
      continue;
    }
    if (seenIds.has(res.value.runId)) errors.push({ path: `runs[${i}].runId`, message: `Duplicate runId ${res.value.runId}.` });
    seenIds.add(res.value.runId);
  }
  for (let i = 0; i < ((v.events as unknown[]) ?? []).length; i += 1) {
    const res = validateEvent((v.events as unknown[])[i]);
    if (!res.ok) for (const e of res.errors) errors.push({ path: `events[${i}].${e.path}`, message: e.message });
  }
  for (let i = 0; i < ((v.logs as unknown[]) ?? []).length; i += 1) {
    const res = validateLogEntry((v.logs as unknown[])[i]);
    if (!res.ok) for (const e of res.errors) errors.push({ path: `logs[${i}].${e.path}`, message: e.message });
  }
  for (const [k, r] of Object.entries(v.results as Record<string, unknown>)) {
    const res = validateResult(r);
    if (!res.ok) errors.push({ path: `results.${k}`, message: res.errors[0]?.message ?? 'Invalid result.' });
  }
  for (const [k, a] of Object.entries(v.artifacts as Record<string, unknown>)) {
    const res = validateArtifact(a);
    if (!res.ok) errors.push({ path: `artifacts.${k}`, message: res.errors[0]?.message ?? 'Invalid artifact.' });
  }
  if (errors.length) return { ok: false, errors, repairs };
  return { ok: true, errors: [], state: v as unknown as PersistedRuntimeState, repairs };
}

/** Normalise a persisted state for serialisation (stable key order, schema version). */
export function serializeRuntimeState(state: PersistedRuntimeState): string {
  return JSON.stringify({
    schemaVersion: RUNTIME_SCHEMA_VERSION,
    runtimeId: state.runtimeId,
    savedAt: state.savedAt,
    runs: state.runs,
    events: state.events,
    logs: state.logs,
    results: state.results,
    artifacts: state.artifacts,
    counters: state.counters,
  });
}

export function parseRuntimeState(raw: string): PersistedStateValidation {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, errors: [{ path: '', message: 'Runtime state is not valid JSON.' }], repairs: [] };
  }
  return validatePersistedRuntimeState(parsed);
}
