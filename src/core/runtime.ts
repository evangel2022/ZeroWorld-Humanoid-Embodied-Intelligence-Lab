/* ==========================================================================
   ZW-CORE-ARCHITECTURE-001 · Core Runtime (P5–P9)

   A framework-agnostic local runtime that owns the lifecycle of runs:
     - engine registry (per RunKind)
     - task submission with idempotency keys (duplicate submission protection)
     - run state machine (legal transitions only, terminal states immutable)
     - scheduler queue + concurrency limit
     - event bus (stable event ids/seq) + per-run logs
     - results + artifact metadata
     - persistence (injectable) & crash recovery: non-terminal runs found on
       load are marked FAILED with RECOVERY_INTERRUPTED — never fake-completed
   ========================================================================== */
import {
  RuntimeError,
  type EngineAdapter,
  type EngineContext,
  type PersistenceInfo,
  type RuntimeCoordinator,
  type RuntimeOptions,
  type RuntimePersistence,
  type RuntimeSnapshot,
  type Runtime as RuntimeContract,
  type SubmitOptions,
  type Submission,
  type SubscribeOptions,
} from './contracts';
import { EventBus, makeEventId, makeLogEntry, makeProgress } from './eventBus';
import { Scheduler } from './scheduler';
import { applyTransition, assertTransition, isTerminal } from './stateMachine';
import {
  digestValue,
  isRunKind,
  makeId,
  nowIso,
  parseRuntimeState,
  serializeRuntimeState,
  validateArtifact,
  validateResult,
  type ValidationIssue,
} from './schema';
import {
  RUNTIME_SCHEMA_VERSION,
  type ArtifactMeta,
  type LogEntryDomain,
  type PersistedRuntimeState,
  type RunConfig,
  type RunError,
  type RunEvent,
  type RunKind,
  type RunRecordBase,
  type RunResult,
  type RunStatus,
} from './types';

/** Default step delay for mock engines in the browser (0 in tests). */
const DEFAULT_STEP_DELAY_MS = 0;
/** How long cancel waits for an engine to acknowledge before forcing cancellation. */
const CANCEL_GRACE_MS = 4000;
/** Maximum events kept in memory (oldest dropped first). */
export const MAX_EVENTS = 4000;
/** Maximum log entries kept. */
export const MAX_LOGS = 1500;
/**
 * Maximum run records kept (oldest TERMINAL runs are trimmed first; non-terminal
 * runs and runs with an attached result/artifact are never dropped).
 */
export const MAX_RUNS = 200;
/** Maximum persisted state size (approximate chars) before the runtime trims more aggressively. */
export const MAX_PERSIST_CHARS = 4_000_000;
/** Log hint when background-tab timer throttling is detected. */
const THROTTLE_LOG_MESSAGE =
  'Background tab throttling detected: step pacing is slower than configured. Steps are deterministic and none are skipped; the run simply takes longer while the tab is hidden.';

interface ActiveExecution {
  controller: AbortController;
  /** Reason for abort: 'cancel' | 'shutdown'. */
  abortKind: 'cancel' | 'shutdown' | null;
  done: Promise<void>;
  paused: boolean;
  resumeWaiters: Array<() => void>;
  /** Why cancellation was requested (for error details). */
  cancelReason?: string;
  /** Background-throttle warning already emitted once for this execution. */
  throttleNotified?: boolean;
}

export class CoreRuntime implements RuntimeContract {
  readonly runtimeId: string;
  readonly label = 'MOCK' as const;
  private readonly clock: () => number;
  private readonly persistence: RuntimePersistence | null;
  private readonly scheduler: Scheduler;
  private readonly bus = new EventBus();
  private readonly enginesByKind = new Map<RunKind, EngineAdapter>();
  /** All engines by id (default + non-default adapters such as real physics). */
  private readonly enginesById = new Map<string, EngineAdapter>();
  private readonly runs = new Map<string, RunRecordBase>();
  private readonly runOrder: string[] = [];
  private readonly events: RunEvent[] = [];
  private readonly logs: LogEntryDomain[] = [];
  private readonly results = new Map<string, RunResult>();
  private readonly artifacts = new Map<string, ArtifactMeta>();
  private readonly executions = new Map<string, ActiveExecution>();
  /** Run ids aborted via the manual fail() hook → reason (failure instead of cancel). */
  private readonly failOverride = new Map<string, string>();
  /** Per-run step delay overrides (simulation speed control); falls back to stepDelayMs. */
  private readonly stepDelays = new Map<string, number>();
  /** Idempotency key → runId (only non-terminal runs are tracked for dedupe). */
  private readonly idempotency = new Map<string, string>();
  private readonly stepDelayMs: number;
  private readonly autoStart: boolean;
  private readonly onEventCb: RuntimeOptions['onEvent'];
  private counters: { event: number; run: number };
  private readonly eventSeqByRun = new Map<string, number>();
  private readonly runtimeEventSeq = { n: 0 };
  private readonly recoveredRunIds: string[] = [];
  private stopped = false;
  private pumpScheduled = false;
  private pumpTimer: ReturnType<typeof setTimeout> | null = null;

  /* ---- P1 reliability state ---- */
  private readonly coordinator: (RuntimeCoordinator | null) = null;
  private leader = true;
  private readonly isHidden: (() => boolean) | null;
  /** Persistence health. */
  private persistOk = true;
  private persistError: string | null = null;
  private persistFailures = 0;
  private persistWrites = 0;
  /** Last persisted savedAt (for coordinator notify). */
  private lastSavedAt: string | null = null;
  /** Last remote state payload mirrored (dedupes duplicate storage/BroadcastChannel wakeups). */
  private lastRemoteRaw: string | null = null;
  /** Runs that were trimmed by capacity (diagnostics). */
  private trimmedRuns = 0;

  constructor(options: RuntimeOptions = {}) {
    this.clock = options.clock ?? (() => Date.now());
    this.persistence = options.persistence ?? null;
    this.scheduler = new Scheduler({ maxConcurrency: options.maxConcurrency ?? 2 });
    this.stepDelayMs = options.stepDelayMs ?? DEFAULT_STEP_DELAY_MS;
    this.autoStart = options.autoStart ?? true;
    this.onEventCb = options.onEvent;
    this.isHidden = options.isHidden ?? null;
    this.runtimeId = makeId('zk', this.clock);
    this.counters = { event: 0, run: 0 };
    const coordinator = options.coordinator ?? null;
    if (coordinator) {
      this.coordinator = coordinator;
      coordinator.start();
      this.leader = coordinator.isLeader();
    } else {
      this.leader = true;
    }
    // Load persisted state first. Followers load WITHOUT recovering non-terminal runs
    // (the leader may still be executing them); the leader recovers on load.
    if (this.persistence) this.loadFromPersistence({ recover: this.leader });
    if (this.coordinator) {
      this.coordinator.setOnRemoteChange((raw) => this.onRemoteStateChange(raw));
      this.coordinator.setOnRoleChange((isLeader) => this.onRoleChange(isLeader));
    }
  }

  /** Minimal structural type for the coordinator (avoids a hard import cycle in tests). */
  private get coord(): RuntimeCoordinator | null {
    return this.coordinator;
  }

  /* ============================================================ P1 APIs ==== */
  role(): 'leader' | 'follower' {
    return this.leader ? 'leader' : 'follower';
  }

  persistenceInfo(): PersistenceInfo {
    return {
      writable: this.leader,
      ok: this.persistOk,
      lastError: this.persistError,
      consecutiveFailures: this.persistFailures,
      writes: this.persistWrites,
    };
  }

  /** Diagnostics: write attempt that succeeded/failed counts + any trim counters. */
  capacityInfo(): { maxRuns: number; maxEvents: number; maxLogs: number; trimmedRuns: number; runs: number; events: number; logs: number } {
    return {
      maxRuns: MAX_RUNS,
      maxEvents: MAX_EVENTS,
      maxLogs: MAX_LOGS,
      trimmedRuns: this.trimmedRuns,
      runs: this.runs.size,
      events: this.events.length,
      logs: this.logs.length,
    };
  }

  /**
   * Re-read persisted state. Used by cross-tab sync and by tests:
   *  - leader: consumes any newer persisted state written by a previous leader
   *    (e.g. right after takeover) and recovers interrupted runs;
   *  - follower: mirrors the leader's persisted state read-only (never recovers).
   */
  reloadFromPersistence(): void {
    if (!this.persistence) return;
    if (!this.leader) {
      this.loadFromPersistence({ recover: false, replace: true });
      return;
    }
    this.loadFromPersistence({ recover: true, replace: true });
  }

  private onRemoteStateChange(raw?: string | null): void {
    if (this.stopped) return;
    if (this.leader) return; // leader never overwrites itself from remote
    // `raw` is the authoritative payload from a state-key storage event. When it
    // is absent (rev-key event / BroadcastChannel wakeup), re-read storage. A
    // follower may briefly observe an older snapshot right after a wakeup, so the
    // storage-event payload path is the reliable one; dedupe identical payloads.
    if (typeof raw === 'string') {
      if (raw === this.lastRemoteRaw) return;
      this.lastRemoteRaw = raw;
      this.loadFromPersistence({ recover: false, replace: true, raw });
    } else {
      this.loadFromPersistence({ recover: false, replace: true });
    }
    this.emitRuntime('runtime.tab-sync', { message: 'Reloaded persisted runtime state from the leading tab (read-only mirror).', data: { tabId: this.coord?.tabId ?? null } });
  }

  private onRoleChange(isLeader: boolean): void {
    if (this.stopped) return;
    if (isLeader === this.leader) return;
    this.leader = isLeader;
    if (isLeader) {
      // Takeover: reload the latest persisted state, recover runs left non-terminal
      // by the previous leader (failed, never completed), then continue.
      this.loadFromPersistence({ recover: true, replace: true });
      this.persist();
    } else {
      // Demoted (lease lost / stolen): stop executing. Active runs stay non-terminal for
      // the new leader to recover. Then reload the persisted (new leader's) state so this
      // tab mirrors it instead of keeping its stale in-memory view — this is the
      // old-leader conflict protection: it never writes and reconciles on demotion.
      for (const [runId, exec] of this.executions) {
        exec.abortKind = 'shutdown';
        if (exec.paused) {
          exec.paused = false;
          const waiters = exec.resumeWaiters.splice(0);
          for (const w of waiters) w();
        }
        exec.controller.abort('shutdown');
        void runId;
      }
      this.executions.clear();
      try {
        this.loadFromPersistence({ recover: false, replace: true });
      } catch {
        /* best effort: mirror reload must not break demotion */
      }
    }
    this.emitRuntime('runtime.tab-role', { message: isLeader ? 'This tab is now the runtime leader.' : 'Another tab became the runtime leader; this tab is read-only.', data: { role: isLeader ? 'leader' : 'follower', tabId: this.coord?.tabId ?? null } });
  }

  private requireLeader(): void {
    if (this.leader) return;
    throw new RuntimeError('NOT_LEADER', 'Another tab currently owns the runtime. This tab is a read-only follower; use that tab to submit or control runs.');
  }

  /* ================================================================ engines */
  registerEngine(adapter: EngineAdapter): void {
    // First adapter for a kind is the kind's default (keeps the 3 mock engines as defaults);
    // every adapter is also addressable by id via `submission.engineId`.
    if (!this.enginesByKind.has(adapter.kind)) this.enginesByKind.set(adapter.kind, adapter);
    this.enginesById.set(adapter.id, adapter);
  }

  engines() {
    return [...this.enginesByKind.values()].map((a) => a.capabilities);
  }

  allEngines() {
    return [...this.enginesById.values()].map((a) => a.capabilities);
  }

  private resolveAdapter(submission: Submission): EngineAdapter | undefined {
    const engineId = (submission as { engineId?: unknown }).engineId;
    if (typeof engineId === 'string' && engineId.length > 0) return this.enginesById.get(engineId);
    return this.enginesByKind.get(submission.kind);
  }

  /* ================================================================ submit */
  submit(submission: Submission, options: SubmitOptions = {}): RunRecordBase {
    this.requireLeader();
    const kind = submission.kind;
    if (!isRunKind(kind)) throw new RuntimeError('INVALID_CONFIG', `Unknown run kind: ${String(kind)}`);
    const adapter = this.resolveAdapter(submission);
    if (!adapter) throw new RuntimeError('ENGINE_NOT_REGISTERED', `No engine registered for ${kind} runs${(submission as { engineId?: string }).engineId ? ` (engineId ${(submission as { engineId?: string }).engineId})` : ''}.`, { retryable: false });

    // Validate + normalise config via the adapter (throws INVALID_CONFIG).
    const config = this.validateSubmission(adapter, submission);

    // Idempotency: derive a stable key from the submission when not provided.
    const key = submission.idempotencyKey ?? options.idempotencyKey ?? this.deriveIdempotencyKey(submission);
    const existingId = this.idempotency.get(key);
    if (existingId) {
      const existing = this.runs.get(existingId);
      if (existing && !isTerminal(existing.status)) {
        // Duplicate submission while non-terminal: return the SAME run (no new side effect).
        return existing;
      }
      // Terminal run: key can be reused for a legitimate retry.
      this.idempotency.delete(key);
    }

    const at = nowIso(this.clock);
    this.counters.run += 1;
    const engineLabel = adapter.capabilities.label;
    const isRealPhysics = engineLabel === 'REAL_PHYSICS_SIMULATION';
    const runId =
      kind === 'training'
        ? // Training run ids keep the legacy "run-<time>-<n>" shape so existing
          // UI/history expectations (and migrated preview runs) stay consistent.
          `run-${this.clock().toString(36)}-${this.counters.run.toString(36).padStart(3, '0')}`
        : isRealPhysics
          ? makeId('phys', this.clock, this.counters.run)
          : makeId(kind === 'simulation' ? 'sim' : 'eva', this.clock, this.counters.run);
    const totalSteps = this.totalStepsFor(kind, config);
    const meta = { ...(options.meta ?? {}) };
    const run: RunRecordBase = {
      runId,
      kind,
      status: 'queued',
      label: engineLabel,
      source: 'runtime',
      idempotencyKey: key,
      createdAt: at,
      startedAt: null,
      finishedAt: null,
      updatedAt: at,
      progress: makeProgress(0, totalSteps),
      error: null,
      artifacts: [],
      experimentId: kind === 'training' ? (submission as { experimentId?: string }).experimentId ?? null : null,
      engine: { id: adapter.id, version: adapter.version, label: engineLabel },
      ...(Object.keys(meta).length > 0 ? { meta } : {}),
    };
    this.runs.set(runId, run);
    this.runOrder.push(runId);
    this.idempotency.set(key, runId);
    this.configs.set(runId, config);
    this.enforceRunCapacity();

    this.emit(runId, 'run.created', {
      status: 'queued',
      progress: run.progress,
      message: isRealPhysics
        ? `Task submitted (${kind}). REAL_PHYSICS_SIMULATION engine — MuJoCo CPU rigid-body physics.`
        : `Task submitted (${kind}). Preview/MOCK engine — no real simulation or training.`,
    });
    this.addLog(runId, 'info', `Task submitted for ${kind} run ${runId}. Engine ${adapter.id}@${adapter.version} (${engineLabel}).`);

    const auto = options.autoStart ?? this.autoStart;
    if (auto) {
      this.scheduler.enqueue(runId);
      this.emit(runId, 'run.queued', { status: 'queued', progress: run.progress, message: `Queued (position ${this.scheduler.queuedCount}, concurrency ${this.scheduler.maxConcurrency}).` });
      this.schedulePump();
    }
    this.persist();
    return this.runs.get(runId) as RunRecordBase;
  }

  /**
   * Manual failure hook (demo/tests): force a non-terminal run to failed.
   * The engine is aborted (like cancellation) but the run records a failure
   * error (ENGINE_FAILED, retryable=true, detail "manual failure demonstration").
   */
  fail(runId: string, reason = 'Run marked as failed (manual demonstration).'): RunRecordBase {
    this.requireLeader();
    const run = this.requireRun(runId);
    if (isTerminal(run.status)) {
      throw new RuntimeError('STATE_TRANSITION_INVALID', `Cannot fail a run in terminal state ${run.status}.`);
    }
    if (run.status === 'queued') {
      this.scheduler.remove(runId);
      const err = new RuntimeError('ENGINE_FAILED', reason, { retryable: true, detail: 'manual failure demonstration' });
      this.failRun(runId, err);
      return this.requireRun(runId);
    }
    const exec = this.executions.get(runId);
    this.failOverride.set(runId, reason);
    if (exec) {
      exec.abortKind = 'cancel';
      if (exec.paused) {
        exec.paused = false;
        const waiters = exec.resumeWaiters.splice(0);
        for (const w of waiters) w();
      }
      exec.controller.abort('cancel');
    } else {
      this.failRun(runId, new RuntimeError('ENGINE_FAILED', reason, { retryable: true, detail: 'manual failure demonstration' }));
    }
    return this.requireRun(runId);
  }

  /** Change step delay for an active run (UI speed control for simulation preview). */
  setStepDelay(runId: string, delayMs: number): void {
    this.stepDelays.set(runId, Math.max(0, delayMs));
  }

  /* ================================================================ start */
  start(runId: string): RunRecordBase {
    this.requireLeader();
    const run = this.requireRun(runId);
    if (run.status === 'queued') {
      this.scheduler.enqueue(runId);
      this.schedulePump();
      return this.requireRun(runId);
    }
    if (run.status === 'paused') {
      return this.resume(runId);
    }
    // Starting a running run is a no-op; starting a terminal run is invalid.
    if (isTerminal(run.status)) {
      throw new RuntimeError('STATE_TRANSITION_INVALID', `Cannot start run in terminal state ${run.status}.`);
    }
    return run;
  }

  /* ================================================================ pause */
  pause(runId: string): RunRecordBase {
    this.requireLeader();
    const run = this.requireRun(runId);
    const at = nowIso(this.clock);
    assertTransition(run.status, 'paused');
    const next = applyTransition(run, 'paused', at);
    this.runs.set(runId, next);
    const exec = this.executions.get(runId);
    if (exec) exec.paused = true;
    this.emit(runId, 'run.paused', { status: 'paused', progress: next.progress, message: 'Run paused by user.' });
    this.addLog(runId, 'info', 'Run paused by user.');
    this.persist();
    return next;
  }

  /* =============================================================== resume */
  resume(runId: string): RunRecordBase {
    this.requireLeader();
    const run = this.requireRun(runId);
    const at = nowIso(this.clock);
    assertTransition(run.status, 'running');
    const next = applyTransition(run, 'running', at);
    this.runs.set(runId, next);
    const exec = this.executions.get(runId);
    if (exec) {
      exec.paused = false;
      const waiters = exec.resumeWaiters.splice(0);
      for (const w of waiters) w();
    }
    this.emit(runId, 'run.resumed', { status: 'running', progress: next.progress, message: 'Run resumed by user.' });
    this.addLog(runId, 'info', 'Run resumed by user.');
    this.persist();
    return next;
  }

  /* ================================================================ cancel */
  async cancel(runId: string): Promise<RunRecordBase> {
    this.requireLeader();
    const run = this.requireRun(runId);
    if (isTerminal(run.status)) {
      // Repeated cancel on terminal run: idempotent, no new events/side effects.
      return run;
    }
    if (run.status === 'queued') {
      this.scheduler.remove(runId);
      const at = nowIso(this.clock);
      const error: RunError = { code: 'CANCELLED', message: 'Cancelled before execution started.', retryable: true, at };
      const next = applyTransition(this.requireRun(runId), 'cancelled', at, { error });
      this.runs.set(runId, next);
      this.idempotency.delete(run.idempotencyKey ?? '');
      this.emit(runId, 'run.cancelled', { status: 'cancelled', error, progress: next.progress, message: 'Run cancelled while queued.' });
      this.addLog(runId, 'warn', 'Run cancelled while queued.');
      this.persist();
      return next;
    }
    if (run.status === 'paused') {
      const at = nowIso(this.clock);
      const error: RunError = { code: 'CANCELLED', message: 'Cancelled while paused.', retryable: true, at };
      const exec = this.executions.get(runId);
      if (exec) exec.abortKind = 'cancel';
      const next = applyTransition(this.requireRun(runId), 'cancelled', at, { error });
      this.runs.set(runId, next);
      exec?.controller.abort('cancel');
      this.idempotency.delete(run.idempotencyKey ?? '');
      this.emit(runId, 'run.cancelled', { status: 'cancelled', error, progress: next.progress, message: 'Run cancelled while paused.' });
      this.addLog(runId, 'warn', 'Run cancelled while paused.');
      this.persist();
      return next;
    }
    // running / cancelling: request cancellation, wait for engine acknowledgement.
    if (run.status === 'running') {
      const at = nowIso(this.clock);
      const next = applyTransition(run, 'cancelling', at, { error: null });
      this.runs.set(runId, next);
      this.emit(runId, 'run.cancelling', { status: 'cancelling', progress: next.progress, message: 'Cancellation requested; waiting for engine acknowledgement.' });
      this.addLog(runId, 'warn', 'Cancellation requested by user.');
    }
    const exec = this.executions.get(runId);
    if (exec) {
      exec.abortKind = 'cancel';
      if (exec.paused) {
        exec.paused = false;
        const waiters = exec.resumeWaiters.splice(0);
        for (const w of waiters) w();
      }
      exec.controller.abort('cancel');
      await this.waitForExecution(runId, exec, CANCEL_GRACE_MS);
    } else {
      // No active execution (should not normally happen): force terminal cancelled.
      this.finalizeCancel(runId, 'Cancelled (no active execution).');
      return this.requireRun(runId);
    }
    // Engine may have already transitioned the run; if it is still cancelling, force cancelled.
    const after = this.requireRun(runId);
    if (after.status === 'cancelling') {
      this.finalizeCancel(runId, 'Cancellation acknowledged after engine abort.');
    }
    return this.requireRun(runId);
  }

  /* ============================================================ query APIs */
  getRun(runId: string): RunRecordBase | null {
    const r = this.runs.get(runId);
    return r ? { ...r, progress: { ...r.progress }, artifacts: [...r.artifacts] } : null;
  }

  listRuns(filter?: { kind?: RunKind; status?: RunStatus[] }): RunRecordBase[] {
    let list = this.runOrder.map((id) => this.runs.get(id)).filter((r): r is RunRecordBase => Boolean(r));
    if (filter?.kind) list = list.filter((r) => r.kind === filter.kind);
    if (filter?.status) list = list.filter((r) => filter!.status!.includes(r.status));
    return list.map((r) => ({ ...r, progress: { ...r.progress }, artifacts: [...r.artifacts] }));
  }

  getEvents(runId?: string): RunEvent[] {
    return runId ? this.events.filter((e) => e.runId === runId) : [...this.events];
  }

  getLogs(runId?: string): LogEntryDomain[] {
    return runId ? this.logs.filter((l) => l.runId === runId) : [...this.logs];
  }

  getResult(runId: string): RunResult | null {
    return this.results.get(runId) ?? null;
  }

  getArtifact(artifactId: string): ArtifactMeta | null {
    return this.artifacts.get(artifactId) ?? null;
  }

  subscribe(listener: (event: RunEvent) => void, opts?: SubscribeOptions): () => void {
    return this.bus.subscribe(listener, opts);
  }

  /* ================================================================= state */
  snapshot(): RuntimeSnapshot {
    return {
      runs: this.runOrder.map((id) => this.runs.get(id)).filter((r): r is RunRecordBase => Boolean(r)).map((r) => ({ ...r, progress: { ...r.progress }, artifacts: [...r.artifacts] })),
      events: [...this.events],
      logs: [...this.logs],
      results: Object.fromEntries(this.results.entries()),
      artifacts: Object.fromEntries(this.artifacts.entries()),
      counters: { ...this.counters },
      recoveredRunIds: [...this.recoveredRunIds],
    };
  }

  flush(): boolean {
    return this.persist();
  }

  async shutdown(): Promise<void> {
    // Persist current state FIRST (active runs remain non-terminal → next startup
    // recovery marks them failed, never fake-completed), then stop accepting writes.
    if (this.leader) this.persistSnapshot();
    this.stopped = true;
    if (this.pumpTimer) {
      clearTimeout(this.pumpTimer);
      this.pumpTimer = null;
    }
    // Release the cross-tab lease synchronously so another tab can take over
    // (and recover any runs that were active in this tab).
    this.releaseCoordination();
    // Abort active runs with 'shutdown' semantics: leave persisted status as-is.
    const pending: Promise<unknown>[] = [];
    for (const [runId, exec] of this.executions) {
      exec.abortKind = 'shutdown';
      if (exec.paused) {
        exec.paused = false;
        const waiters = exec.resumeWaiters.splice(0);
        for (const w of waiters) w();
      }
      exec.controller.abort('shutdown');
      pending.push(this.waitForExecution(runId, exec, 500));
    }
    await Promise.allSettled(pending);
  }

  private releaseCoordination(): void {
    const coord = this.coord as (RuntimeCoordinator & { release?: () => void }) | null;
    if (!coord) return;
    try {
      coord.setOnRemoteChange(null);
      coord.setOnRoleChange(null);
      if (typeof coord.release === 'function') coord.release();
      else if (coord.isLeader()) coord.stop();
      coord.stop();
    } catch {
      /* best effort */
    }
  }

  /**
   * Unload hook (P1): persist synchronously (active runs remain non-terminal →
   * recovered as FAILED by the next page/tab), release the lease so a new page
   * load or another tab can lead immediately, and stop the heartbeat.
   * Idempotent; safe to call on pagehide.
   */
  releaseForUnload(): void {
    if (this.stopped) return;
    if (this.leader) this.persistSnapshot();
    this.stopped = true;
    if (this.pumpTimer) {
      clearTimeout(this.pumpTimer);
      this.pumpTimer = null;
    }
    for (const exec of this.executions.values()) {
      exec.abortKind = 'shutdown';
      if (exec.paused) {
        exec.paused = false;
        const waiters = exec.resumeWaiters.splice(0);
        for (const w of waiters) w();
      }
      exec.controller.abort('shutdown');
    }
    this.executions.clear();
    this.releaseCoordination();
  }

  /* ============================================================== recovery */
  recover(): { recovered: string[]; repaired: boolean } {
    // A follower must not "recover" runs that the leader may still be executing.
    if (!this.leader) return { recovered: [], repaired: false };
    return this.recoverInternal();
  }

  private recoverInternal(): { recovered: string[]; repaired: boolean } {
    const repaired: string[] = [];
    const at = nowIso(this.clock);
    for (const runId of this.runOrder) {
      const run = this.runs.get(runId);
      if (!run) continue;
      if (isTerminal(run.status)) continue;
      // Crash recovery: an interrupted run is FAILED, never fake-completed.
      const error: RunError = {
        code: 'RECOVERY_INTERRUPTED',
        message: `Run was interrupted before completion (status at recovery: ${run.status}). Marked failed; resubmit to run again.`,
        retryable: true,
        at,
      };
      const next: RunRecordBase = {
        ...run,
        status: 'failed',
        finishedAt: at,
        updatedAt: at,
        error,
        progress: { ...run.progress },
        artifacts: [...run.artifacts],
      };
      // Bypass assertTransition: recovery is a runtime-controlled terminal repair,
      // allowed from any non-terminal status (documented in DATA-MIGRATION/ISSUES).
      this.runs.set(runId, next);
      this.idempotency.delete(run.idempotencyKey ?? '');
      this.emit(runId, 'run.recovered', { status: 'failed', error, progress: next.progress, message: `Recovered interrupted run (${run.status} → failed).` });
      this.addLog(runId, 'error', `Recovery: run was ${run.status} when the previous session ended; marked failed (RECOVERY_INTERRUPTED). No result was produced.`);
      repaired.push(runId);
      if (!this.recoveredRunIds.includes(runId)) this.recoveredRunIds.push(runId);
    }
    if (repaired.length > 0) {
      this.emitRuntime('runtime.recovered', { message: `Recovered ${repaired.length} interrupted run(s) as failed.`, data: { recovered: repaired } });
      this.persist();
    }
    return { recovered: repaired, repaired: repaired.length > 0 };
  }

  /** Clear all runtime state and persisted data (used by demo reset / preview import). */
  reset(): void {
    // Only the leading tab may clear the shared runtime state.
    this.requireLeader();
    for (const exec of this.executions.values()) {
      exec.abortKind = 'shutdown';
      if (exec.paused) {
        exec.paused = false;
        const waiters = exec.resumeWaiters.splice(0);
        for (const w of waiters) w();
      }
      exec.controller.abort('shutdown');
    }
    this.executions.clear();
    this.runs.clear();
    this.runOrder.length = 0;
    this.events.length = 0;
    this.logs.length = 0;
    this.results.clear();
    this.artifacts.clear();
    this.idempotency.clear();
    this.eventSeqByRun.clear();
    this.configs.clear();
    this.failOverride.clear();
    this.stepDelays.clear();
    this.recoveredRunIds.length = 0;
    this.scheduler.clear();
    this.runtimeEventSeq.n = 0;
    this.counters = { event: 0, run: 0 };
    this.stopped = false;
    if (this.persistence) {
      try {
        this.persistence.clear();
      } catch {
        /* ignore */
      }
    }
    this.persist();
  }

  /* ============================================================== internal */
  private requireRun(runId: string): RunRecordBase {
    const run = this.runs.get(runId);
    if (!run) throw new RuntimeError('INTERNAL', `Unknown run ${runId}.`);
    return run;
  }

  private validateSubmission(adapter: EngineAdapter, submission: Submission): RunConfig {
    try {
      // Engine validate expects the full submission-shaped config (kind included).
      const cfg = adapter.validate(submission);
      return cfg as RunConfig;
    } catch (err) {
      if (err instanceof RuntimeError) throw err;
      throw new RuntimeError('INVALID_CONFIG', err instanceof Error ? err.message : 'Invalid task configuration.');
    }
  }

  private deriveIdempotencyKey(submission: Submission): string {
    // Stable digest of the whole submission (minus volatile fields).
    return `idem_${digestValue(submission)}`;
  }

  private totalStepsFor(kind: RunKind, config: RunConfig): number {
    if (kind === 'simulation') {
      const sim = (config as { simulation: { steps: number; physics?: { mode?: string; seconds?: number } } }).simulation;
      // Real physics: total steps = simulated seconds / timestep (0.002 s in the H1 MJCF).
      if (sim.physics?.mode === 'real-physics' && typeof sim.physics.seconds === 'number') return Math.max(1, Math.round(sim.physics.seconds / 0.002));
      return Math.max(1, sim.steps);
    }
    if (kind === 'training') return Math.max(1, (config as { training: { maxUpdates: number } }).training.maxUpdates);
    const ev = (config as { evaluation: { episodeCount: number; seeds: number[] } }).evaluation;
    return Math.max(1, ev.seeds.length * ev.episodeCount);
  }

  /** Schedule a pump after the current call stack (so submit returns before execution starts). */
  private schedulePump(): void {
    if (this.stopped || !this.autoStart) return;
    if (this.pumpScheduled) return;
    this.pumpScheduled = true;
    this.pumpTimer = setTimeout(() => {
      this.pumpScheduled = false;
      this.pumpTimer = null;
      this.pump();
    }, 0);
  }

  /** Synchronous pump: start queued runs while capacity allows. Also used by tests (via start()). */
  pump(): void {
    if (this.stopped) return;
    while (this.scheduler.hasCapacity()) {
      const nextId = this.scheduler.queuedIds()[0];
      if (!nextId) return;
      const run = this.runs.get(nextId);
      if (!run || run.status !== 'queued') {
        this.scheduler.remove(nextId);
        continue;
      }
      // Take the slot atomically: queued → active BEFORE execution so the
      // concurrency limit is enforced for all tasks in the same pump loop.
      if (!this.scheduler.takeQueued(nextId)) continue;
      void this.executeRun(nextId);
    }
  }

  private async executeRun(runId: string): Promise<void> {
    const run = this.runs.get(runId);
    if (!run || run.status !== 'queued') {
      this.scheduler.release(runId);
      return;
    }
    const adapter = (run.engine?.id ? this.enginesById.get(run.engine.id) : undefined) ?? this.enginesByKind.get(run.kind);
    if (!adapter) {
      this.failRun(runId, new RuntimeError('ENGINE_NOT_REGISTERED', `No engine registered for ${run.kind}.`));
      this.scheduler.release(runId);
      return;
    }
    // Transition queued -> running; register execution context and mark active.
    const at = nowIso(this.clock);
    const running = applyTransition(run, 'running', at);
    this.runs.set(runId, running);
    const controller = new AbortController();
    const exec: ActiveExecution = { controller, abortKind: null, done: Promise.resolve(), paused: false, resumeWaiters: [] };
    this.executions.set(runId, exec);
    this.emit(runId, 'run.started', { status: 'running', progress: running.progress, message: `Engine ${adapter.id}@${adapter.version} started.` });
    this.addLog(runId, 'info', `Engine ${adapter.id}@${adapter.version} (${adapter.capabilities.label}) started.`);
    this.persist();

    const ctx: EngineContext = {
      runId,
      signal: controller.signal,
      isPaused: () => exec.paused,
      log: (message, level = 'info') => this.addLog(runId, level, message, 'engine'),
      checkpoint: (cp) => {
        this.emit(runId, 'run.checkpoint', { status: this.runs.get(runId)?.status, checkpoint: cp, message: `Checkpoint ${cp.id} (update ${cp.update}, mean return ${cp.meanReturn}).` });
        this.addLog(runId, 'info', `Checkpoint metadata created: ${cp.id} (update ${cp.update}, mean return ${cp.meanReturn}). No weights exist.`, 'engine');
      },
      stepDelayMs: this.stepDelayMs,
      getStepDelayMs: () => this.stepDelays.get(runId) ?? this.stepDelayMs,
      delay: (ms: number) => this.delayFor(runId, exec, ms),
    };

    const config = this.configs.get(runId);
    if (!config) {
      this.failRun(runId, new RuntimeError('INTERNAL', 'Missing stored submission config for run.'));
      this.scheduler.release(runId);
      this.executions.delete(runId);
      return;
    }

    const emitProgress = (step: number, total: number, message?: string, data?: Record<string, unknown>) => {
      const cur = this.runs.get(runId);
      if (!cur || cur.status !== 'running') return;
      this.updateProgress(runId, step, total, message, data);
    };

    const work = (async () => {
      try {
        const output = await adapter.execute(config, ctx, emitProgress);
        // Engine must have finished (or abort) — handle shutdown vs success.
        if (exec.abortKind === 'shutdown') return; // leave running for recovery
        if (this.failOverride.has(runId)) {
          this.failRun(runId, new RuntimeError('ENGINE_FAILED', this.failOverride.get(runId)!, { retryable: true, detail: 'manual failure demonstration' }));
          return;
        }
        if (exec.abortKind === 'cancel') {
          // Engine returned without throwing even though cancellation was requested.
          this.finalizeCancel(runId, 'Engine stopped; cancellation acknowledged.');
          return;
        }
        this.completeRun(runId, output);
      } catch (err) {
        this.handleExecutionError(runId, exec, err);
      } finally {
        this.executions.delete(runId);
        this.scheduler.release(runId);
        this.configs.delete(runId);
        this.failOverride.delete(runId);
        this.stepDelays.delete(runId);
        this.persist();
        // Start the next queued run if any.
        this.schedulePump();
      }
    })();
    exec.done = work;
    await work;
  }

  private handleExecutionError(runId: string, exec: ActiveExecution, err: unknown): void {
    const run = this.runs.get(runId);
    if (!run) return;
    if (exec.abortKind === 'shutdown') {
      // Shutdown: leave status as running so recovery marks it failed next session.
      return;
    }
    if (this.failOverride.has(runId)) {
      this.failRun(runId, new RuntimeError('ENGINE_FAILED', this.failOverride.get(runId)!, { retryable: true, detail: 'manual failure demonstration' }));
      return;
    }
    if (exec.abortKind === 'cancel' || (err instanceof AbortErrorLike)) {
      if (run.status === 'cancelling' || run.status === 'running') {
        this.finalizeCancel(runId, err instanceof Error ? err.message : 'Engine aborted by cancellation.');
      }
      return;
    }
    if (run.status === 'cancelling') {
      // Cancellation requested, but engine failed while stopping → failed (not cancelled).
      this.failRun(runId, err, 'Run failed while cancelling.');
      return;
    }
    this.failRun(runId, err);
  }

  private completeRun(runId: string, output: { result: RunResult; artifacts?: Omit<ArtifactMeta, 'artifactId' | 'runId' | 'createdAt' | 'digest'>[] }): void {
    const run = this.runs.get(runId);
    if (!run || run.status !== 'running') return;
    const at = nowIso(this.clock);
    // Validate the result before accepting.
    const resCheck = validateResult(output.result);
    if (!resCheck.ok) {
      this.failRun(runId, new RuntimeError('ENGINE_FAILED', `Engine returned an invalid result: ${resCheck.errors[0]?.message ?? 'validation failed'}.`));
      return;
    }
    const result = resCheck.value;
    this.results.set(runId, result);
    const artifactIds: string[] = [];
    for (const meta of output.artifacts ?? []) {
      const artifactId = makeId('art', this.clock, this.artifacts.size + 1);
      const art: ArtifactMeta = {
        ...meta,
        artifactId,
        runId,
        createdAt: at,
        digest: digestValue({ runId, kind: meta.kind, name: meta.name }),
      };
      const check = validateArtifact(art);
      if (!check.ok) continue;
      this.artifacts.set(artifactId, art);
      artifactIds.push(artifactId);
      this.emit(runId, 'run.artifact', { status: 'running', artifactId, message: `Artifact metadata: ${art.name} (${art.bytes} bytes, metadata only).` });
    }
    const next = applyTransition(run, 'completed', at, { artifacts: artifactIds, error: null, progress: makeProgress(run.progress.totalSteps, run.progress.totalSteps) });
    this.runs.set(runId, next);
    this.idempotency.delete(run.idempotencyKey ?? '');
    // Log first so the terminal state event is the LAST event of the run.
    const realPhysics = run.label === 'REAL_PHYSICS_SIMULATION';
    this.addLog(
      runId,
      'info',
      realPhysics
        ? `Real physics run completed (${run.kind}, ${run.progress.totalSteps} steps). Result is REAL_PHYSICS_SIMULATION (MuJoCo CPU rigid-body physics) — not MOCK/PREVIEW fixture data; no training or model weights were produced.`
        : `Preview run completed (${run.kind}, ${run.progress.totalSteps} steps). Result is MOCK/PREVIEW fixture data — not real ${run.kind} output; no model or physics state was produced.`,
    );
    this.emit(runId, 'run.completed', {
      status: 'completed',
      progress: next.progress,
      message: realPhysics
        ? `Real physics run completed (${run.kind}). MuJoCo CPU simulation result.`
        : `Mock run completed (${run.kind}). Deterministic fixture result; not real ${run.kind}.`,
    });
    this.persist();
  }

  private finalizeCancel(runId: string, detail: string): void {
    const run = this.runs.get(runId);
    if (!run || isTerminal(run.status)) return;
    const at = nowIso(this.clock);
    const error: RunError = { code: 'CANCELLED', message: 'Cancelled by user.', retryable: true, at, detail };
    let next: RunRecordBase;
    if (run.status === 'running') {
      // running -> cancelling -> cancelled (two-step: cancelling first for audit trail).
      const cancelling = applyTransition(run, 'cancelling', at);
      this.runs.set(runId, cancelling);
      this.emit(runId, 'run.cancelling', { status: 'cancelling', progress: cancelling.progress, message: 'Cancellation requested.' });
      next = applyTransition(this.requireRun(runId), 'cancelled', at, { error });
    } else {
      next = applyTransition(run, 'cancelled', at, { error });
    }
    this.runs.set(runId, next);
    this.idempotency.delete(run.idempotencyKey ?? '');
    this.addLog(runId, 'warn', `Run cancelled: ${detail}`);
    this.emit(runId, 'run.cancelled', { status: 'cancelled', error, progress: next.progress, message: detail });
    this.persist();
  }

  private failRun(runId: string, err: unknown, detail?: string): void {
    const run = this.runs.get(runId);
    if (!run || isTerminal(run.status)) return;
    const at = nowIso(this.clock);
    const runError: RunError =
      err instanceof RuntimeError
        ? err.toRunError(at)
        : {
            code: 'ENGINE_FAILED',
            message: err instanceof Error ? err.message : 'Engine failed.',
            retryable: false,
            at,
            detail,
          };
    // From queued/running/paused/cancelling any non-terminal can go to failed.
    // queued->failed allowed; running->failed allowed; paused->failed; cancelling->failed.
    let next: RunRecordBase;
    if (run.status === 'cancelling') {
      next = applyTransition(run, 'failed', at, { error: runError });
    } else {
      next = applyTransition(run, 'failed', at, { error: runError });
    }
    this.runs.set(runId, next);
    this.idempotency.delete(run.idempotencyKey ?? '');
    this.addLog(runId, 'error', `Run failed: ${runError.code} — ${runError.message}`);
    this.emit(runId, 'run.failed', { status: 'failed', error: runError, progress: next.progress, message: runError.message });
    this.persist();
  }

  private updateProgress(runId: string, step: number, total: number, message?: string, data?: Record<string, unknown>): void {
    const run = this.runs.get(runId);
    if (!run || run.status !== 'running') return;
    const progress = makeProgress(step, total, message);
    // Avoid emitting duplicate progress for the same step.
    if (progress.step === run.progress.step && progress.totalSteps === run.progress.totalSteps) return;
    const next = { ...run, progress, updatedAt: nowIso(this.clock) };
    this.runs.set(runId, next);
    this.emit(runId, 'run.progress', { status: 'running', progress, message: message ?? `Step ${progress.step}/${progress.totalSteps}`, ...(data ? { data } : {}) });
    this.persist();
  }

  /** Wait for steps respecting pause gate and abort signal. */
  private async delayFor(runId: string, exec: ActiveExecution, ms: number): Promise<void> {
    if (exec.abortKind || exec.controller.signal.aborted) throw new AbortErrorLike(exec.abortKind === 'shutdown' ? 'shutdown' : 'cancel');
    // Pause gate: wait while paused (resolved on resume/cancel).
    if (exec.paused) {
      await new Promise<void>((resolve) => exec.resumeWaiters.push(resolve));
      if (exec.abortKind || exec.controller.signal.aborted) throw new AbortErrorLike(exec.abortKind === 'shutdown' ? 'shutdown' : 'cancel');
    }
    if (ms <= 0) {
      // yield a microtask so cancel can interrupt between steps.
      await Promise.resolve();
      if (exec.abortKind || exec.controller.signal.aborted) throw new AbortErrorLike(exec.abortKind === 'shutdown' ? 'shutdown' : 'cancel');
      return;
    }
    const t0 = this.clock();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        exec.controller.signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        exec.controller.signal.removeEventListener('abort', onAbort);
        reject(new AbortErrorLike(exec.abortKind === 'shutdown' ? 'shutdown' : 'cancel'));
      };
      if (exec.controller.signal.aborted) onAbort();
      else exec.controller.signal.addEventListener('abort', onAbort);
    });
    // Background-tab throttle detection: browsers clamp timers in hidden tabs
    // (>= 1s). Steps stay deterministic and none are skipped; we only disclose
    // the slowdown once per run so the UI can explain slower progress.
    if (!exec.throttleNotified && this.isHidden && this.isHidden()) {
      const elapsed = this.clock() - t0;
      if (elapsed > Math.max(ms * 2, ms + 400)) {
        exec.throttleNotified = true;
        this.emit(runId, 'runtime.throttled', {
          message: THROTTLE_LOG_MESSAGE,
          data: { configuredMs: ms, observedMs: elapsed },
        });
        this.addLog(runId, 'warn', THROTTLE_LOG_MESSAGE);
      }
    }
    void runId;
  }

  private async waitForExecution(runId: string, exec: ActiveExecution, timeoutMs: number): Promise<void> {
    await Promise.race([
      exec.done.catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
    void runId;
  }

  /* ============================================================== emission */
  private emit(runId: string, type: RunEvent['type'], extra: Partial<RunEvent> = {}): RunEvent {
    const at = nowIso(this.clock);
    let seq: number;
    if (runId === '') {
      this.runtimeEventSeq.n += 1;
      seq = this.runtimeEventSeq.n;
    } else {
      const cur = this.eventSeqByRun.get(runId) ?? 0;
      seq = cur + 1;
      this.eventSeqByRun.set(runId, seq);
    }
    this.counters.event += 1;
    const event: RunEvent = {
      eventId: makeEventId(runId, seq),
      runId,
      seq,
      type,
      at,
      ...extra,
    };
    this.events.push(event);
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
    try {
      this.bus.publish(event);
    } catch {
      /* EventBus isolates listeners; never let publish break the runtime. */
    }
    try {
      this.onEventCb?.(event);
    } catch {
      /* callback errors must not break the runtime */
    }
    return event;
  }

  private emitRuntime(type: RunEvent['type'], extra: Partial<RunEvent> = {}): RunEvent {
    return this.emit('', type, extra);
  }

  private addLog(runId: string, level: LogEntryDomain['level'], message: string, source: LogEntryDomain['source'] = 'runtime'): void {
    const seq = (this.eventSeqByRun.get(runId) ?? 0) + 1;
    // Use the same per-run seq namespace as events for stable log ids: prefix log_.
    const at = nowIso(this.clock);
    const entry = makeLogEntry(runId, this.counters.event + 1, at, level, message, source);
    this.counters.event += 1;
    this.logs.push(entry);
    if (this.logs.length > MAX_LOGS) this.logs.splice(0, this.logs.length - MAX_LOGS);
    void seq;
    this.emit(runId, 'run.log', { log: entry, message });
  }

  /* ============================================================ persistence */
  /**
   * Persist current state (leader only). Never reports success when the write
   * failed: failures set `persistOk=false` + `persistError`, emit
   * `runtime.persistence-error` (once per failure streak) and are retried on
   * the next successful write (which emits `runtime.persistence-ok`).
   */
  private persist(): boolean {
    if (this.stopped) return true; // after shutdown, do not accept further writes
    if (!this.leader) {
      // A follower never writes the shared runtime key (the leading tab owns it).
      return true;
    }
    if (this.coord) {
      const coordinator = this.coord as RuntimeCoordinator & { isLeader?: () => boolean };
      if (typeof coordinator.isLeader === 'function' && !coordinator.isLeader()) {
        // Lost the lease without a role callback (e.g. lock stolen): demote and stop writing.
        this.onRoleChange(false);
        return false;
      }
    }
    return this.persistSnapshot();
  }

  private persistSnapshot(): boolean {
    if (!this.persistence) return true;
    let raw: string;
    try {
      const state: PersistedRuntimeState = {
        schemaVersion: RUNTIME_SCHEMA_VERSION,
        runtimeId: this.runtimeId,
        savedAt: nowIso(this.clock),
        runs: this.runOrder.map((id) => this.runs.get(id)).filter((r): r is RunRecordBase => Boolean(r)),
        events: this.events,
        logs: this.logs,
        results: Object.fromEntries(this.results.entries()),
        artifacts: Object.fromEntries(this.artifacts.entries()),
        counters: { ...this.counters },
      };
      raw = serializeRuntimeState(state);
    } catch (err) {
      this.recordPersistFailure(err instanceof Error ? err.message : 'Failed to serialise runtime state.');
      return false;
    }
    let ok = false;
    let errorMessage: string | null = null;
    try {
      ok = this.persistence.save(raw);
      if (!ok) errorMessage = 'Persistence adapter returned false (storage unavailable or quota exceeded).';
    } catch (err) {
      ok = false;
      errorMessage = err instanceof Error ? err.message : 'Persistence adapter threw.';
    }
    if (ok) {
      this.persistWrites += 1;
      const wasFailing = !this.persistOk;
      this.persistOk = true;
      this.persistError = null;
      this.persistFailures = 0;
      this.lastSavedAt = nowIso(this.clock);
      if (wasFailing) this.emitRuntime('runtime.persistence-ok', { message: 'Runtime persistence write recovered; state is saved again.' });
      try {
        this.coord?.notifySaved(this.lastSavedAt);
      } catch {
        /* ignore */
      }
      return true;
    }
    this.recordPersistFailure(errorMessage ?? 'Persistence write failed.');
    return false;
  }

  private recordPersistFailure(message: string): void {
    const wasOk = this.persistOk;
    this.persistOk = false;
    this.persistError = message;
    this.persistFailures += 1;
    if (wasOk) {
      this.emitRuntime('runtime.persistence-error', {
        message: `Runtime persistence write failed: ${message} The runtime keeps running in memory; the latest state is NOT saved and may be lost on reload.`,
        data: { error: message, failures: this.persistFailures },
      });
    }
  }

  /**
   * Trim oldest TERMINAL runs beyond MAX_RUNS. Non-terminal runs, runs referenced
   * by the active idempotency map, and runs whose results/artifacts would orphan
   * are never dropped (their results/artifacts are removed with them).
   */
  private enforceRunCapacity(): void {
    if (this.runOrder.length <= MAX_RUNS) return;
    let excess = this.runOrder.length - MAX_RUNS;
    for (let i = 0; i < this.runOrder.length && excess > 0; ) {
      const id = this.runOrder[i];
      const run = id ? this.runs.get(id) : undefined;
      if (!run || isTerminal(run.status)) {
        // Drop oldest terminal run (and its result/artifact metadata).
        this.runs.delete(id as string);
        this.results.delete(id as string);
        for (const artId of [...this.artifacts.keys()]) {
          if (this.artifacts.get(artId)?.runId === id) this.artifacts.delete(artId);
        }
        this.runOrder.splice(i, 1);
        this.trimmedRuns += 1;
        excess -= 1;
      } else {
        i += 1;
      }
    }
    if (excess < 0) excess = 0;
    this.emitRuntime('runtime.capacity-trimmed', {
      message: `Run history exceeded the ${MAX_RUNS}-run capacity; oldest terminal runs were trimmed. Non-terminal runs are never dropped.`,
      data: { maxRuns: MAX_RUNS, trimmedTotal: this.trimmedRuns },
    });
  }

  private clearInMemory(keepRecovered: boolean): void {
    this.runs.clear();
    this.runOrder.length = 0;
    this.events.length = 0;
    this.logs.length = 0;
    this.results.clear();
    this.artifacts.clear();
    this.idempotency.clear();
    this.eventSeqByRun.clear();
    if (!keepRecovered) this.recoveredRunIds.length = 0;
    // NOTE: runtimeEventSeq is intentionally NOT reset here: runtime events are
    // appended to the persisted event list, and reusing seq numbers after a reload
    // would reuse eventIds and make the EventBus drop them as duplicates (P2).
    this.counters = { event: 0, run: 0 };
  }

  private loadFromPersistence(opts: { recover: boolean; replace?: boolean; raw?: string | null }): void {
    let raw: string | null = opts.raw !== undefined ? opts.raw : null;
    if (opts.raw === undefined) {
      try {
        raw = this.persistence?.load() ?? null;
      } catch {
        raw = null;
      }
    }
    if (raw === null || raw === '') {
      if (opts.replace) this.clearInMemory(false);
      return;
    }
    const parsed = parseRuntimeState(raw);
    if (!parsed.ok || !parsed.state) {
      // Corrupt persisted runtime state: start clean (do not crash the app).
      // Surface the failure via a runtime-level event so UI can disclose it.
      this.emitRuntime('runtime.recovered', { message: 'Persisted runtime state was invalid and was discarded; starting with an empty runtime.', data: { discarded: true, errors: parsed.errors.map((e: ValidationIssue) => e.message) } });
      if (opts.replace) this.clearInMemory(false);
      return;
    }
    const s = parsed.state;
    this.clearInMemory(false);
    this.counters = { event: Math.max(0, Math.floor(s.counters?.event ?? 0)), run: Math.max(0, Math.floor(s.counters?.run ?? 0)) };
    for (const run of s.runs) {
      this.runs.set(run.runId, { ...run, progress: { ...run.progress }, artifacts: [...run.artifacts] });
      this.runOrder.push(run.runId);
      // Rebuild per-run event seq and idempotency for non-terminal runs.
      let maxSeq = 0;
      for (const ev of s.events ?? []) if (ev.runId === run.runId && ev.seq > maxSeq) maxSeq = ev.seq;
      this.eventSeqByRun.set(run.runId, maxSeq);
      if (run.idempotencyKey && !isTerminal(run.status)) this.idempotency.set(run.idempotencyKey, run.runId);
    }
    let maxRuntimeSeq = 0;
    for (const ev of s.events ?? []) {
      this.events.push(ev);
      if (ev.runId === '' && ev.seq > maxRuntimeSeq) maxRuntimeSeq = ev.seq;
    }
    // Continue the runtime-level event seq from the persisted maximum so freshly
    // emitted runtime events never reuse an existing eventId after a reload/recovery.
    this.runtimeEventSeq.n = Math.max(this.runtimeEventSeq.n, maxRuntimeSeq);
    for (const log of s.logs ?? []) this.logs.push(log);
    for (const [k, r] of Object.entries(s.results ?? {})) {
      const check = validateResult(r);
      if (check.ok) this.results.set(k, check.value);
    }
    for (const [k, a] of Object.entries(s.artifacts ?? {})) {
      const check = validateArtifact(a);
      if (check.ok) this.artifacts.set(k, check.value);
    }
    // Recovery of interrupted runs (leader only; followers mirror read-only).
    if (opts.recover) this.recoverInternal();
  }
  /* ======================================================== config storage */
  /** Validated submission configs kept in memory until execution finishes (not persisted). */
  private readonly configs = new Map<string, RunConfig>();
}

/** Abort marker used internally to distinguish engine abort from engine failure. */
class AbortErrorLike extends Error {
  constructor(kind: 'cancel' | 'shutdown') {
    super(`Run aborted (${kind}).`);
    this.name = 'AbortErrorLike';
  }
}

export { AbortErrorLike };
