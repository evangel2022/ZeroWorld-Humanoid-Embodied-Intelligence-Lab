/* ==========================================================================
   ZW-CORE-ARCHITECTURE-001 · Runtime / Engine Adapter contracts (P4)

   The UI and pages talk to `CoreRuntime`; the runtime talks to `EngineAdapter`
   implementations (mock engines). Engines never touch React, localStorage or
   DOM. Everything is deterministic, cancellable and explicitly MOCK/PREVIEW.
   ========================================================================== */
import type {
  ArtifactMeta,
  EnvironmentDomain,
  EvaluationConfigDomain,
  EvaluationResult,
  LogEntryDomain,
  RunConfig,
  RunError,
  RunEvent,
  RunKind,
  RunRecordBase,
  RunResult,
  RunStatus,
  RuntimeLabel,
  SimulationConfigDomain,
  SimulationResult,
  TaskId,
  TrainingConfigDomain,
  TrainingResult,
} from './types';

/* ------------------------------------------------------------- errors ----- */
export class RuntimeError extends Error {
  readonly code: RunError['code'];
  readonly retryable: boolean;
  readonly detail?: string;
  constructor(code: RunError['code'], message: string, opts: { retryable?: boolean; detail?: string } = {}) {
    super(message);
    this.name = 'RuntimeError';
    this.code = code;
    this.retryable = opts.retryable ?? false;
    this.detail = opts.detail;
  }
  toRunError(at: string): RunError {
    return { code: this.code, message: this.message, retryable: this.retryable, at, detail: this.detail };
  }
}

export function isRuntimeError(e: unknown): e is RuntimeError {
  return e instanceof RuntimeError || (typeof e === 'object' && e !== null && 'code' in e && 'retryable' in e && (e as { name?: string }).name === 'RuntimeError');
}

/* ------------------------------------------------------ engine contract --- */
export interface EngineCapabilities {
  kind: RunKind;
  label: RuntimeLabel;
  /** Free-form capability list for UI disclosure / tests. */
  features: string[];
  supportsCancel: boolean;
  supportsPause: boolean;
  supportsResume: boolean;
  deterministic: boolean;
  /** True when the engine produces fixture/mock values — always true here. */
  mock: boolean;
  maxConcurrency: number;
}

export interface EngineContext {
  runId: string;
  /** Abort signal aborted by the runtime when cancel is requested or on shutdown. */
  signal: AbortSignal;
  /** Whether the run was paused (engine may check between steps; pause is applied by runtime). */
  isPaused: () => boolean;
  /** Emit a log line from the engine. */
  log: (message: string, level?: LogEntryDomain['level']) => void;
  /** Emit an intermediate checkpoint (training). */
  checkpoint?: (checkpoint: { id: string; update: number; meanReturn: number }) => void;
  /** Deterministic step delay (tests may pass 0). */
  stepDelayMs: number;
  /** Current step delay (may be changed mid-run via runtime.setStepDelay). Falls back to stepDelayMs. */
  getStepDelayMs?: () => number;
  /**
   * Runtime-controlled step delay: waits while the run is paused, rejects with an
   * abort marker when cancellation/shutdown is requested. Engines MUST await this
   * between steps so pause/cancel take effect without engine-specific logic.
   */
  delay: (ms: number) => Promise<void>;
}

export interface EngineOutput<TResult extends RunResult = RunResult, TConfig = RunConfig> {
  result: TResult;
  artifacts?: Omit<ArtifactMeta, 'artifactId' | 'runId' | 'createdAt' | 'digest'>[];
  /** The normalised config echoed back (optional; runtime keeps its own copy). */
  config?: TConfig;
}

/**
 * An EngineAdapter validates a submitted config and executes a run step by
 * step, emitting progress via the runtime's event emitter. It must be fully
 * cancellable via `ctx.signal` and must never claim real simulation/training.
 */
export interface EngineAdapter<TConfig = RunConfig, TResult extends RunResult = RunResult> {
  readonly id: string;
  readonly version: string;
  readonly kind: RunKind;
  readonly capabilities: EngineCapabilities;
  /** Validate + normalise config; throws RuntimeError('INVALID_CONFIG'). */
  validate(config: unknown): TConfig;
  /**
   * Execute the run, calling `emitProgress`/`ctx.log`; throw RuntimeError on failure/cancel.
   * Optional `data` is stored on the `run.progress` event (DSH-ZW-REAL-SIMULATION-001:
   * real physics state — pelvis pose, joints, contacts — for live UI sync).
   */
  execute(
    config: TConfig,
    ctx: EngineContext,
    emitProgress: (step: number, total: number, message?: string, data?: Record<string, unknown>) => void,
  ): Promise<EngineOutput<TResult, TConfig>>;
}

/* -------------------------------------------- concrete submission configs -- */
export interface SimulationSubmission {
  kind: 'simulation';
  simulation: SimulationConfigDomain;
  /**
   * Optional engine id for dispatch (DSH-ZW-REAL-SIMULATION-001). When present and
   * registered, the runtime uses that adapter (e.g. 'mujoco-physics' for real MuJoCo
   * physics); otherwise the kind's default engine (mock simulation) runs the task.
   */
  engineId?: string;
  idempotencyKey?: string;
}
export interface TrainingSubmission {
  kind: 'training';
  experimentId: string;
  robotId: string;
  taskId: TaskId;
  training: TrainingConfigDomain;
  environment: EnvironmentDomain;
  rewards: Record<string, number>;
  idempotencyKey?: string;
}
export interface EvaluationSubmission {
  kind: 'evaluation';
  evaluation: EvaluationConfigDomain;
  baselineExperimentId?: string | null;
  idempotencyKey?: string;
}
export type Submission = SimulationSubmission | TrainingSubmission | EvaluationSubmission;

/* ------------------------------------------------------- runtime contract -- */
export interface RuntimeOptions {
  /** Injectable clock (tests). */
  clock?: () => number;
  /** Inject a persisted state (tests) or a persistence adapter. */
  persistence?: RuntimePersistence;
  /** Maximum concurrently running tasks (scheduler concurrency). */
  maxConcurrency?: number;
  /** Engine step delay; tests use 0 for speed. */
  stepDelayMs?: number;
  /** Idle queue poll interval for queued tasks (ms). */
  pollIntervalMs?: number;
  /** Called on any state/event change (UI subscription). */
  onEvent?: (event: RunEvent) => void;
  /** If true, runs are executed immediately; false stops scheduling (tests). */
  autoStart?: boolean;
  /**
   * Cross-tab coordination (optional). With a coordinator the runtime becomes a
   * leader (may execute/submit/persist) or a follower (read-only mirror) based
   * on the shared lock. Without it the runtime is always leader of its own state.
   */
  coordinator?: RuntimeCoordinator | null;
  /** Injectable "tab hidden" probe for background-throttling detection (tests). */
  isHidden?: () => boolean;
}

/** Persistence write result info exposed by CoreRuntime. */
export interface PersistenceInfo {
  /** True while the runtime is a leader allowed to persist (or no coordinator is used). */
  writable: boolean;
  /** True when the last write attempt succeeded (or no write was attempted yet). */
  ok: boolean;
  /** Last persistence error message (e.g. quota exceeded), or null. */
  lastError: string | null;
  /** Consecutive failed write attempts since the last success. */
  consecutiveFailures: number;
  /** Number of successful writes so far. */
  writes: number;
}

/** Cross-tab coordinator contract (implemented by TabCoordinator / test doubles). */
export interface RuntimeCoordinator {
  readonly tabId: string;
  isLeader(): boolean;
  start(): void;
  stop(): void;
  /** Notify other tabs that the leader persisted a new state (after a successful save). */
  notifySaved(savedAt: string): void;
  /**
   * Hook the coordinator calls when it observes remote state changes. The optional
   * `raw` argument is the exact persisted state payload from a storage event (the
   * authoritative value, avoiding cross-tab read lag); null means "re-read storage".
   */
  setOnRemoteChange(cb: ((raw?: string | null) => void) | null): void;
  /** Optional hook the coordinator calls when the tab's role changes. */
  setOnRoleChange(cb: ((leader: boolean) => void) | null): void;
}

export interface RuntimePersistence {
  load(): string | null;
  save(raw: string): boolean;
  clear(): void;
}

export interface SubmitOptions {
  /** If false, task is only queued (default true). */
  autoStart?: boolean;
  /** Optional caller-supplied idempotency key; otherwise derived from config digest. */
  idempotencyKey?: string;
  /** Opaque caller metadata persisted with the run (e.g. UI snapshots). */
  meta?: Record<string, unknown>;
}

export interface EngineSubmissionExtras {
  /** Caller metadata persisted on the run record. */
  meta?: Record<string, unknown>;
}

export interface RuntimeSnapshot {
  runs: RunRecordBase[];
  events: RunEvent[];
  logs: LogEntryDomain[];
  results: Record<string, RunResult>;
  artifacts: Record<string, ArtifactMeta>;
  counters: { event: number; run: number };
  recoveredRunIds: string[];
}

export interface SubscribeOptions {
  runId?: string;
  types?: RunEvent['type'][];
  /** Only events after this seq for the given run (default all). */
  afterSeq?: number;
}

/**
 * Core Runtime contract. Implemented by `CoreRuntime` (P5). All methods are
 * synchronous unless noted; `start()` returns immediately and execution is
 * advanced by the scheduler/engine promises.
 */
export interface Runtime {
  readonly runtimeId: string;
  readonly label: RuntimeLabel;
  /**
   * Register an engine adapter. The first adapter registered for a run kind becomes
   * that kind's default (existing behaviour); additional adapters (e.g. the real
   * physics engine on kind 'simulation') are reachable by submission.engineId.
   */
  registerEngine(adapter: EngineAdapter): void;
  /** Default engine capabilities per run kind (unchanged: mock engines). */
  engines(): EngineCapabilities[];
  /** All registered engine capabilities (including non-default adapters such as real physics). */
  allEngines(): EngineCapabilities[];
  /** Submit a task. Idempotent by idempotencyKey within the pending/active set. */
  submit(submission: Submission, options?: SubmitOptions): RunRecordBase;
  /** Start a queued/paused run. */
  start(runId: string): RunRecordBase;
  /** Pause a running run (if engine supports it). */
  pause(runId: string): RunRecordBase;
  /** Resume a paused run. */
  resume(runId: string): RunRecordBase;
  /** Request cancellation; resolves when the run reaches cancelled/failed. */
  cancel(runId: string): Promise<RunRecordBase>;
  /**
   * Manual failure hook (demo/tests): force a non-terminal run to failed with
   * code ENGINE_FAILED. Used by the "demonstrate failure" control; aborts the
   * engine like a cancellation but records a failure error.
   */
  fail(runId: string, reason?: string): RunRecordBase;
  /** Change the step delay for a running run (UI speed control). */
  setStepDelay(runId: string, delayMs: number): void;
  /** Retrieve a run record. */
  getRun(runId: string): RunRecordBase | null;
  /** List runs (optionally filtered by kind/status). */
  listRuns(filter?: { kind?: RunKind; status?: RunStatus[] }): RunRecordBase[];
  getEvents(runId?: string): RunEvent[];
  getLogs(runId?: string): LogEntryDomain[];
  getResult(runId: string): RunResult | null;
  getArtifact(artifactId: string): ArtifactMeta | null;
  /** Subscribe to runtime events; returns an unsubscribe function. */
  subscribe(listener: (event: RunEvent) => void, opts?: SubscribeOptions): () => void;
  /** Snapshot + persistence flush for crash recovery tests. */
  snapshot(): RuntimeSnapshot;
  /** Flush persistence now. */
  flush(): boolean;
  /** Stop the scheduler timer and abort active runs gracefully (shutdown). */
  shutdown(): Promise<void>;
  /** Recover state from persistence: interrupted runs become failed (never fake-completed). */
  recover(): { recovered: string[]; repaired: boolean };
  /** Clear all runtime records, results, artifacts and persisted state (demo reset / data import). */
  reset(): void;
  /** Persistence health + cross-tab writability info (P1). */
  persistenceInfo(): PersistenceInfo;
  /** Re-read persisted state (leader: merge + recover; follower: mirror). Used by cross-tab sync. */
  reloadFromPersistence(): void;
  /** 'leader' (may submit/execute/persist) or 'follower' (read-only mirror of another tab). */
  role(): 'leader' | 'follower';
  /**
   * Synchronous unload hook (pagehide, not persisted): persist current state
   * (active runs stay non-terminal for recovery) and release the cross-tab lease
   * so the next page load / another tab can lead immediately. Idempotent.
   */
  releaseForUnload(): void;
}

export type { SimulationResult, TrainingResult, EvaluationResult };
