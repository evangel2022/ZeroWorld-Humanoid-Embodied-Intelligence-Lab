import { describe, expect, it, vi } from 'vitest';
import {
  CoreRuntime,
  MAX_EVENTS,
  MAX_LOGS,
  MAX_RUNS,
  MemoryPersistence,
  RUNTIME_LOCK_KEY,
  RUNTIME_REV_KEY,
  RUNTIME_STORAGE_KEY,
  SharedMemoryStorage,
  TabCoordinator,
  createMockEvaluationEngine,
  createMockSimulationEngine,
  createMockTrainingEngine,
  createRuntime,
} from '../core';
import { RuntimeError, type EngineAdapter, type RuntimePersistence } from '../core/contracts';
import { defaultEnvironmentConfig } from '../lib/data';
import type { RunEvent } from '../core/types';

const SIM = {
  robotId: 'zw-h1',
  envId: null,
  env: defaultEnvironmentConfig(),
  taskId: 'flat-locomotion' as const,
  camera: 'iso' as const,
  zoom: 1,
  showGrid: true,
  showLabels: false,
  seed: 7,
  steps: 4,
  stepIntervalMs: 0,
};

function simSubmission(steps = 4, extra: Record<string, unknown> = {}) {
  return { kind: 'simulation' as const, simulation: { ...SIM, steps, ...extra } };
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('waitFor timed out');
}

/* ======================================================================== */
describe('P1 cross-tab coordination (TabCoordinator)', () => {
  const makeCoordinator = (shared: SharedMemoryStorage, tabId: string, opts: { heartbeatMs?: number; lockTtlMs?: number; clock?: () => number } = {}) => {
    let timerFn: (() => void) | null = null;
    const coord = new TabCoordinator({
      storage: shared.forTab(),
      tabId,
      clock: opts.clock,
      heartbeatMs: opts.heartbeatMs ?? 999999, // manual heartbeat unless test uses real timer
      lockTtlMs: opts.lockTtlMs ?? 60000,
      setInterval: (fn) => {
        timerFn = fn;
        return 1;
      },
      clearInterval: () => {
        timerFn = null;
      },
    });
    return { coord, tick: () => timerFn?.() };
  };

  it('first tab becomes leader; a second tab becomes follower and cannot acquire the active lock', () => {
    const shared = new SharedMemoryStorage();
    const a = makeCoordinator(shared, 'tabA');
    const b = makeCoordinator(shared, 'tabB');
    a.coord.start();
    b.coord.start();
    expect(a.coord.isLeader()).toBe(true);
    expect(b.coord.isLeader()).toBe(false);
    // Lock key present with tabA
    expect(JSON.parse(shared.forTab()!.getItem(RUNTIME_LOCK_KEY) as string).tabId).toBe('tabA');
  });

  it('a follower takes over when the leader releases the lock (graceful shutdown)', () => {
    const shared = new SharedMemoryStorage();
    const a = makeCoordinator(shared, 'tabA');
    const b = makeCoordinator(shared, 'tabB');
    const roles: boolean[] = [];
    b.coord.setOnRoleChange((leader) => roles.push(leader));
    a.coord.start();
    b.coord.start();
    expect(b.coord.isLeader()).toBe(false);
    a.coord.release();
    b.tick(); // heartbeat attempts takeover
    expect(b.coord.isLeader()).toBe(true);
    expect(roles).toContain(true);
  });

  it('a follower takes over an expired lease (crashed leader) and renews it', () => {
    let now = 1000;
    const shared = new SharedMemoryStorage();
    const a = makeCoordinator(shared, 'tabA', { clock: () => now, lockTtlMs: 1000 });
    const b = makeCoordinator(shared, 'tabB', { clock: () => now, lockTtlMs: 1000 });
    a.coord.start();
    b.coord.start();
    expect(b.coord.isLeader()).toBe(false);
    // Leader stops heartbeating (crash). Time passes beyond the TTL.
    now += 5000;
    b.tick();
    expect(b.coord.isLeader()).toBe(true);
    const lock = JSON.parse(shared.forTab()!.getItem(RUNTIME_LOCK_KEY) as string) as { tabId: string; expiresAt: number };
    expect(lock.tabId).toBe('tabB');
    expect(lock.expiresAt).toBe(now + 1000);
  });

  it('leader demotes if another tab stole the lock while writes were blocked', () => {
    let now = 1000;
    const shared = new SharedMemoryStorage();
    const a = makeCoordinator(shared, 'tabA', { clock: () => now, lockTtlMs: 1000 });
    const roles: boolean[] = [];
    a.coord.setOnRoleChange((l) => roles.push(l));
    a.coord.start();
    expect(a.coord.isLeader()).toBe(true);
    // Another tab forcibly writes its lock.
    shared.forTab()!.setItem(RUNTIME_LOCK_KEY, JSON.stringify({ tabId: 'tabOther', expiresAt: now + 60000 }));
    a.tick();
    expect(a.coord.isLeader()).toBe(false);
    expect(roles).toEqual([false]);
  });

  it('state-key storage events deliver the authoritative state payload to the remote-change hook (cross-tab read lag safe path)', () => {
    const shared = new SharedMemoryStorage();
    const a = makeCoordinator(shared, 'tabA');
    const b = makeCoordinator(shared, 'tabB');
    const payloads: Array<string | null | undefined> = [];
    b.coord.setOnRemoteChange((raw) => payloads.push(raw));
    a.coord.start();
    b.coord.start();
    // Simulate a state-key storage event arriving at the follower with its newValue.
    const stateRaw = JSON.stringify({ schemaVersion: 1, runtimeId: 'x', savedAt: 't', runs: [], events: [], logs: [], results: {}, artifacts: {}, counters: { event: 0, run: 0 } });
    b.coord.handleStorageEvent('zeroworld:runtime:v1', stateRaw);
    expect(payloads).toEqual([stateRaw]);
    // A rev-key event (no payload) asks the runtime to re-read storage instead,
    // but only when the rev actually changed since the last observed one.
    shared.forTab()!.setItem(RUNTIME_REV_KEY, 'tabA:t:1');
    b.coord.handleStorageEvent(RUNTIME_REV_KEY, 'tabA:t:1');
    expect(payloads.length).toBe(2);
    expect(payloads[1]).toBeNull();
    // Same rev again → no duplicate reload.
    b.coord.handleStorageEvent(RUNTIME_REV_KEY, 'tabA:t:1');
    expect(payloads.length).toBe(2);
  });

  it('notifySaved writes a revision that followers observe; release notifies peers', () => {
    const shared = new SharedMemoryStorage();
    const a = makeCoordinator(shared, 'tabA');
    const b = makeCoordinator(shared, 'tabB');
    const remoteEvents: string[] = [];
    b.coord.setOnRemoteChange(() => remoteEvents.push('remote'));
    a.coord.start();
    b.coord.start();
    a.coord.notifySaved('2026-01-01T00:00:00.000Z');
    expect(shared.forTab()!.getItem(RUNTIME_REV_KEY)).toContain('tabA:');
    // Simulate storage event propagation to follower.
    b.coord.handleStorageEvent(RUNTIME_REV_KEY);
    expect(remoteEvents).toEqual(['remote']);
    // Same rev again → no duplicate reload.
    b.coord.handleStorageEvent(RUNTIME_REV_KEY);
    expect(remoteEvents).toEqual(['remote']);
  });

  it('graceful release allows immediate takeover; stop() clears the heartbeat', () => {
    const shared = new SharedMemoryStorage();
    const a = makeCoordinator(shared, 'tabA');
    a.coord.start();
    a.coord.stop();
    expect(shared.forTab()!.getItem(RUNTIME_LOCK_KEY)).toBeTruthy(); // stop() alone does not release
    a.coord.release();
    expect(shared.forTab()!.getItem(RUNTIME_LOCK_KEY)).toBeNull();
  });
});

/* ======================================================================== */
describe('P1 two runtimes sharing one storage (leader / follower)', () => {
  function makeTabs(initialRaw: string | null = null) {
    const shared = new SharedMemoryStorage();
    if (initialRaw) shared.forTab()!.setItem(RUNTIME_STORAGE_KEY, initialRaw);
    const persistenceFor = (): RuntimePersistence => ({
      load: () => shared.forTab()!.getItem(RUNTIME_STORAGE_KEY),
      save: (raw) => {
        shared.forTab()!.setItem(RUNTIME_STORAGE_KEY, raw);
        return true;
      },
      clear: () => shared.forTab()!.removeItem(RUNTIME_STORAGE_KEY),
    });
    const makeCoord = (tabId: string) => {
      const c = new TabCoordinator({
        storage: shared.forTab(),
        tabId,
        heartbeatMs: 999999,
        lockTtlMs: 1000,
        setInterval: () => 1,
        clearInterval: () => undefined,
      });
      return c;
    };
    return { shared, persistenceFor, makeCoord };
  }

  function makeRuntime(persistence: RuntimePersistence, coord: TabCoordinator, stepDelayMs = 0) {
    const rt = createRuntime({ persistence, coordinator: coord, stepDelayMs, maxConcurrency: 1 });
    return { rt };
  }

  it('leader executes; follower mirrors state and rejects control with NOT_LEADER', async () => {
    const { shared, persistenceFor, makeCoord } = makeTabs();
    const coordA = makeCoord('tabA');
    const coordB = makeCoord('tabB');
    const { rt: rtA } = makeRuntime(persistenceFor(), coordA);
    const { rt: rtB } = makeRuntime(persistenceFor(), coordB);
    expect(rtA.role()).toBe('leader');
    expect(rtB.role()).toBe('follower');
    // Follower mirrors initial state (empty) and cannot submit.
    try {
      rtB.submit(simSubmission());
      throw new Error('expected NOT_LEADER');
    } catch (e) {
      expect(e).toBeInstanceOf(RuntimeError);
      expect((e as RuntimeError).code).toBe('NOT_LEADER');
    }
    expect(rtB.listRuns()).toHaveLength(0);
    // Leader submits & completes a run.
    const run = rtA.submit(simSubmission());
    await waitFor(() => rtA.getRun(run.runId)?.status === 'completed');
    // Followers observe the revision via the storage event → reload mirror.
    coordB.handleStorageEvent(RUNTIME_REV_KEY);
    expect(rtB.getRun(run.runId)?.status).toBe('completed');
    expect(rtB.getResult(run.runId)?.kind).toBe('simulation');
    expect(rtB.role()).toBe('follower');
    // Follower does not persist anything of its own (storage still written by leader).
    expect(shared.forTab()!.getItem(RUNTIME_LOCK_KEY)).toContain('tabA');
    await rtA.shutdown();
  });

  it('after the leader tab ends, the follower takes over and recovers interrupted runs as FAILED', async () => {
    const { persistenceFor, makeCoord } = makeTabs();
    const coordA = makeCoord('tabA');
    const coordB = makeCoord('tabB');
    const { rt: rtA } = makeRuntime(persistenceFor(), coordA, 3);
    const { rt: rtB } = makeRuntime(persistenceFor(), coordB);
    expect(rtB.role()).toBe('follower');
    // Leader starts a long running task.
    const run = rtA.submit(simSubmission(500));
    await waitFor(() => rtA.getRun(run.runId)?.status === 'running');
    await rtA.flush();
    // Leader tab closes abruptly: its shutdown persists "running" and releases the lease.
    await rtA.shutdown();
    // Follower heartbeat → acquires the lease → reloads → recovers the interrupted run.
    coordB.heartbeat();
    await waitFor(() => rtB.role() === 'leader');
    await waitFor(() => rtB.getRun(run.runId)?.status === 'failed');
    const rec = rtB.getRun(run.runId)!;
    expect(rec.error?.code).toBe('RECOVERY_INTERRUPTED');
    expect(rec.error?.retryable).toBe(true);
    expect(rtB.getResult(run.runId)).toBeNull();
    expect(rtB.getEvents(run.runId).some((e) => e.type === 'run.recovered')).toBe(true);
    expect(rtB.getEvents(run.runId).some((e) => e.type === 'run.completed')).toBe(false);
    // The new leader is now writable.
    const next = rtB.submit(simSubmission(2));
    await waitFor(() => rtB.getRun(next.runId)?.status === 'completed');
    await rtB.shutdown();
  });

  it('a follower does not recover runs (only the leader may); recovery is idempotent', async () => {
    const { persistenceFor, makeCoord, shared } = makeTabs();
    const coordA = makeCoord('tabA');
    const coordB = makeCoord('tabB');
    const { rt: rtA } = makeRuntime(persistenceFor(), coordA, 3);
    const run = rtA.submit(simSubmission(400));
    await waitFor(() => rtA.getRun(run.runId)?.status === 'running');
    await rtA.flush();
    // A second tab opens while the leader is alive: it mirrors the running state as-is.
    const { rt: rtB } = makeRuntime(persistenceFor(), coordB);
    expect(rtB.role()).toBe('follower');
    expect(rtB.getRun(run.runId)?.status).toBe('running');
    // Explicit recover() on a follower is a no-op (the leader may still be executing it).
    expect(rtB.recover()).toEqual({ recovered: [], repaired: false });
    expect(rtB.getRun(run.runId)?.status).toBe('running');
    // Leader ends; follower takes over → recovers once.
    await rtA.shutdown();
    coordB.heartbeat();
    await waitFor(() => rtB.role() === 'leader');
    await waitFor(() => rtB.getRun(run.runId)?.status === 'failed');
    const again = rtB.recover();
    expect(again.repaired).toBe(false); // second recovery is idempotent
    expect(rtB.snapshot().recoveredRunIds.filter((id) => id === run.runId)).toHaveLength(1);
    await rtB.shutdown();
    void shared;
  });

  it('shutdown releases the lease so the next tab can immediately lead and run', async () => {
    const { persistenceFor, makeCoord } = makeTabs();
    const coordA = makeCoord('tabA');
    const { rt: rtA } = makeRuntime(persistenceFor(), coordA);
    expect(rtA.role()).toBe('leader');
    await rtA.shutdown();
    const coordB = makeCoord('tabB');
    const { rt: rtB } = makeRuntime(persistenceFor(), coordB);
    expect(rtB.role()).toBe('leader');
    const r = rtB.submit(simSubmission(2));
    await waitFor(() => rtB.getRun(r.runId)?.status === 'completed');
    await rtB.shutdown();
  });
});

/* ======================================================================== */
describe('P1 scheduler concurrency atomicity & long run', () => {
  it('never exceeds maxConcurrency when many runs are queued at once', async () => {
    const runtime = createRuntime({ stepDelayMs: 2, maxConcurrency: 2 });
    const A: { runId: string; status: string }[] = [];
    let maxSeen = 0;
    runtime.subscribe((e) => {
      if (e.type === 'run.progress' || e.type === 'run.started') {
        A.push({ runId: e.runId, status: 'x' });
        const active = runtime.listRuns({ status: ['running'] }).length;
        if (active > maxSeen) maxSeen = active;
      }
    });
    const runs: { runId: string }[] = [];
    for (let i = 0; i < 12; i += 1) runs.push(runtime.submit(simSubmission(2, { seed: i }), { autoStart: false }));
    // Start all runs in one synchronous burst.
    for (const r of runs) runtime.start(r.runId);
    await waitFor(() => runs.every((r) => runtime.getRun(r.runId)?.status === 'completed'), 8000);
    expect(maxSeen).toBeLessThanOrEqual(2);
    expect(maxSeen).toBeGreaterThanOrEqual(1);
    // Every run completed exactly once, no duplicates in the list.
    expect(runtime.listRuns({ status: ['completed'] })).toHaveLength(12);
    expect(new Set(runtime.listRuns().map((r) => r.runId)).size).toBe(12);
  });

  it('long run: 250-step simulation completes with complete, monotonic progress and bounded events', async () => {
    const runtime = createRuntime({ stepDelayMs: 0 });
    const run = runtime.submit(simSubmission(250));
    await waitFor(() => runtime.getRun(run.runId)?.status === 'completed', 10000);
    const events = runtime.getEvents(run.runId);
    const progressSteps = events.filter((e) => e.type === 'run.progress').map((e) => e.progress!.step);
    expect(progressSteps.length).toBe(250);
    expect(progressSteps[0]).toBe(1);
    expect(progressSteps[progressSteps.length - 1]).toBe(250);
    expect(progressSteps).toEqual([...progressSteps].sort((a, b) => a - b));
    expect(new Set(progressSteps).size).toBe(250);
    // seq strictly increasing, ids unique
    const seqs = events.map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(events.map((e) => e.eventId)).size).toBe(events.length);
    expect(runtime.getRun(run.runId)!.progress).toEqual({ step: 250, totalSteps: 250, ratio: 1 });
    expect(runtime.capacityInfo().events).toBeLessThanOrEqual(MAX_EVENTS);
  }, 15000);

  it('long run with pause/resume/cancel boundaries mid-flight', async () => {
    const runtime = createRuntime({ stepDelayMs: 1, maxConcurrency: 1 });
    const run = runtime.submit(simSubmission(400));
    await waitFor(() => runtime.getRun(run.runId)!.progress.step >= 3);
    runtime.pause(run.runId);
    const atPause = runtime.getRun(run.runId)!.progress.step;
    await new Promise((r) => setTimeout(r, 30));
    expect(runtime.getRun(run.runId)!.progress.step).toBe(atPause); // truly paused
    runtime.resume(run.runId);
    await waitFor(() => runtime.getRun(run.runId)!.progress.step > atPause);
    const cancelled = await runtime.cancel(run.runId);
    expect(cancelled.status).toBe('cancelled');
    expect(runtime.getRun(run.runId)!.progress.step).toBeLessThan(400);
    expect(runtime.getResult(run.runId)).toBeNull();
    // cancel again → idempotent, no new events
    const count = runtime.getEvents(run.runId).length;
    await runtime.cancel(run.runId);
    expect(runtime.getEvents(run.runId).length).toBe(count);
  }, 10000);
});

/* ======================================================================== */
describe('P1 capacity boundaries', () => {
  it('exports capacity constants and trims oldest TERMINAL runs beyond MAX_RUNS', async () => {
    expect(MAX_RUNS).toBe(200);
    expect(MAX_EVENTS).toBe(4000);
    expect(MAX_LOGS).toBe(1500);
    const runtime = createRuntime({ stepDelayMs: 0 });
    const done: string[] = [];
    for (let i = 0; i < MAX_RUNS + 15; i += 1) {
      const r = runtime.submit(simSubmission(1, { seed: i }), { idempotencyKey: `cap-${i}` });
      done.push(r.runId);
      await waitFor(() => runtime.getRun(r.runId)?.status === 'completed');
    }
    expect(runtime.listRuns()).toHaveLength(MAX_RUNS);
    expect(runtime.capacityInfo().trimmedRuns).toBe(15);
    // Oldest of the burst were trimmed; newest survive.
    expect(runtime.getRun(done[0]!)).toBeNull();
    expect(runtime.getRun(done[done.length - 1]!)).not.toBeNull();
    // The first trim emitted a diagnostic event.
    expect(runtime.getEvents('').some((e) => e.type === 'runtime.capacity-trimmed')).toBe(true);
  }, 30000);

  it('never trims non-terminal runs even when over the run cap', async () => {
    const runtime = createRuntime({ stepDelayMs: 5, maxConcurrency: 1 });
    // Block the single slot with a long run, then queue MAX_RUNS+5 queued (non-terminal) runs.
    const blocker = runtime.submit(simSubmission(100));
    await waitFor(() => runtime.getRun(blocker.runId)?.status === 'running');
    for (let i = 0; i < MAX_RUNS + 5; i += 1) runtime.submit(simSubmission(1, { seed: i }), { autoStart: false, idempotencyKey: `q-${i}` });
    const nonTerminalBefore = runtime.listRuns().filter((r) => !['completed', 'failed', 'cancelled'].includes(r.status)).length;
    expect(nonTerminalBefore).toBe(MAX_RUNS + 6);
    // All queued runs still exist (none dropped).
    expect(runtime.listRuns({ status: ['queued'] }).length).toBe(MAX_RUNS + 5);
    await runtime.cancel(blocker.runId);
    // Clean up: cancel queued runs (they are still tracked).
    expect(runtime.listRuns().length).toBe(MAX_RUNS + 6);
  }, 15000);

  it('events and logs are bounded (MAX_EVENTS / MAX_LOGS) during a long run', async () => {
    const runtime = new CoreRuntime({ stepDelayMs: 0 });
    runtime.registerEngine(createMockSimulationEngine());
    runtime.registerEngine(createMockTrainingEngine());
    runtime.registerEngine(createMockEvaluationEngine());
    // 250-step simulation → ~500 events; run 10 of them to exceed MAX_EVENTS (4000).
    const ids: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      const r = runtime.submit({ kind: 'simulation', simulation: { ...SIM, steps: 250, seed: i } }, { idempotencyKey: `ev-${i}` });
      ids.push(r.runId);
      await waitFor(() => runtime.getRun(r.runId)?.status === 'completed', 10000);
    }
    expect(runtime.capacityInfo().events).toBeLessThanOrEqual(MAX_EVENTS);
    expect(runtime.capacityInfo().logs).toBeLessThanOrEqual(MAX_LOGS);
    // Events are trimmed from the oldest — recent runs still have their completion events.
    const last = ids[ids.length - 1]!;
    expect(runtime.getEvents(last).some((e) => e.type === 'run.completed')).toBe(true);
  }, 30000);
});

/* ======================================================================== */
describe('P1 persistence failure handling', () => {
  class FlakyPersistence implements RuntimePersistence {
    raw: string | null = null;
    failNext = false;
    saves = 0;
    savesFailed = 0;
    load(): string | null {
      return this.raw;
    }
    save(raw: string): boolean {
      this.saves += 1;
      if (this.failNext) {
        this.savesFailed += 1;
        return false;
      }
      this.raw = raw;
      return true;
    }
    clear(): void {
      this.raw = null;
    }
  }

  it('a failed write is never reported as success: error event, persistenceInfo and recovery event', async () => {
    const persistence = new FlakyPersistence();
    const runtime = createRuntime({ stepDelayMs: 0, persistence });
    const events: RunEvent[] = [];
    runtime.subscribe((e) => events.push(e));
    // Submit works in memory even while persistence fails.
    persistence.failNext = true;
    const run = runtime.submit(simSubmission(3));
    expect(runtime.getRun(run.runId)?.status).not.toBeNull();
    await waitFor(() => runtime.getRun(run.runId)?.status === 'completed');
    expect(runtime.persistenceInfo().ok).toBe(false);
    expect(runtime.persistenceInfo().lastError).toBeTruthy();
    expect(runtime.persistenceInfo().consecutiveFailures).toBeGreaterThan(0);
    expect(runtime.persistenceInfo().writes).toBe(0);
    // Only ONE error event for the failure streak (not one per progress step).
    const errEvents = events.filter((e) => e.type === 'runtime.persistence-error');
    expect(errEvents.length).toBe(1);
    expect(errEvents[0]?.message).toMatch(/NOT saved/i);
    // flush() reports false while writes fail.
    persistence.failNext = true;
    expect(runtime.flush()).toBe(false);
    // Persistence recovers → ok event once, writes counted, failures reset.
    persistence.failNext = false;
    expect(runtime.flush()).toBe(true);
    expect(runtime.persistenceInfo().ok).toBe(true);
    expect(runtime.persistenceInfo().consecutiveFailures).toBe(0);
    expect(runtime.persistenceInfo().writes).toBe(1);
    expect(events.filter((e) => e.type === 'runtime.persistence-ok').length).toBe(1);
    // The last successful write contains the completed run.
    const persisted = JSON.parse(persistence.raw as string) as { runs: { runId: string; status: string }[] };
    expect(persisted.runs.find((r) => r.runId === run.runId)?.status).toBe('completed');
  });

  it('an adapter that throws is treated as a failed write (no crash)', () => {
    const runtime = createRuntime({
      stepDelayMs: 0,
      persistence: {
        load: () => null,
        save: () => {
          throw new Error('QuotaExceededError: exceeded the quota');
        },
        clear: () => undefined,
      },
    });
    const events: RunEvent[] = [];
    runtime.subscribe((e) => events.push(e));
    expect(() => runtime.flush()).not.toThrow();
    expect(runtime.persistenceInfo().ok).toBe(false);
    expect(runtime.persistenceInfo().lastError).toContain('quota');
    expect(events.some((e) => e.type === 'runtime.persistence-error')).toBe(true);
  });

  it('localStorage quota failure via BrowserPersistence returns false and is surfaced', async () => {
    // Simulate an environment where setItem throws (quota exceeded).
    const prev = window.localStorage;
    try {
      const throwing = {
        getItem: () => null,
        setItem: () => {
          throw new Error('QuotaExceededError');
        },
        removeItem: () => undefined,
        clear: () => undefined,
        key: () => null,
        length: 0,
      } as unknown as Storage;
      Object.defineProperty(window, 'localStorage', { value: throwing, configurable: true });
      // BrowserPersistence probes write access → null storage → save() returns false.
      const { BrowserPersistence } = await import('../core/persistence');
      const persistence = new BrowserPersistence();
      expect(persistence.save('{}')).toBe(false);
      expect(persistence.load()).toBeNull();
    } finally {
      Object.defineProperty(window, 'localStorage', { value: prev, configurable: true });
    }
  });

  it('persistence-not-writable (follower) never reports success for writes', () => {
    const shared = new SharedMemoryStorage();
    const coordA = new TabCoordinator({ storage: shared.forTab(), tabId: 'tabA', heartbeatMs: 999999, lockTtlMs: 60000, setInterval: () => 1, clearInterval: () => undefined });
    const coordB = new TabCoordinator({ storage: shared.forTab(), tabId: 'tabB', heartbeatMs: 999999, lockTtlMs: 60000, setInterval: () => 1, clearInterval: () => undefined });
    const p = (): RuntimePersistence => ({
      load: () => shared.forTab()!.getItem(RUNTIME_STORAGE_KEY),
      save: (raw) => {
        shared.forTab()!.setItem(RUNTIME_STORAGE_KEY, raw);
        return true;
      },
      clear: () => shared.forTab()!.removeItem(RUNTIME_STORAGE_KEY),
    });
    const rtA = createRuntime({ persistence: p(), coordinator: coordA });
    const rtB = createRuntime({ persistence: p(), coordinator: coordB });
    expect(rtA.persistenceInfo().writable).toBe(true);
    expect(rtB.persistenceInfo().writable).toBe(false);
    // Follower flush() is a no-op that does not claim a write (writes stays 0).
    const before = rtB.persistenceInfo().writes;
    expect(rtB.flush()).toBe(true);
    expect(rtB.persistenceInfo().writes).toBe(before);
    expect(rtB.listRuns()).toHaveLength(0);
    void rtA;
    void rtB;
  });
});

/* ======================================================================== */
describe('P1 background-tab throttling detection', () => {
  it('emits runtime.throttled once when a hidden tab experiences clamped step delays', async () => {
    let now = 0;
    // Clock advances by the timer duration (setTimeout is real; simulate 600ms clamp).
    const runtime = new CoreRuntime({
      stepDelayMs: 1,
      clock: () => now,
      isHidden: () => true,
    });
    const engine: EngineAdapter = {
      id: 'slow-engine',
      version: '1.0.0',
      kind: 'simulation',
      capabilities: { kind: 'simulation', label: 'MOCK', features: [], supportsCancel: true, supportsPause: true, supportsResume: true, deterministic: true, mock: true, maxConcurrency: 1 },
      validate: (raw) => raw as never,
      execute: async (_cfg, ctx, emit) => {
        for (let i = 1; i <= 3; i += 1) {
          await ctx.delay(1);
          emit(i, 3);
        }
        return { result: { kind: 'simulation', label: 'MOCK', summary: { steps: 3, robotId: 'zw-h1', terrain: 'flat', finalJointAnglesDeg: {}, digest: 'd' }, notes: 'mock' } as never };
      },
    };
    runtime.registerEngine(engine);
    // Simulate browser clamp: each ctx.delay(1) actually takes ~25ms wall time → clock advances 600ms.
    const origSetTimeout = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: (...a: unknown[]) => void, _ms?: number, ...args: unknown[]) => {
      return origSetTimeout(() => {
        now += 600; // clock jumps like a throttled timer
        fn(...args);
      }, 2);
    }) as typeof setTimeout);
    const events: RunEvent[] = [];
    runtime.subscribe((e) => events.push(e));
    const run = runtime.submit(simSubmission(3));
    await waitFor(() => runtime.getRun(run.runId)?.status === 'completed', 4000);
    spy.mockRestore();
    const throttled = events.filter((e) => e.type === 'runtime.throttled');
    expect(throttled.length).toBe(1); // once per run
    expect(throttled[0]?.message).toMatch(/throttl/i);
    expect(runtime.getLogs(run.runId).some((l) => /throttl/i.test(l.message) && l.level === 'warn')).toBe(true);
    expect(runtime.getRun(run.runId)?.status).toBe('completed'); // steps deterministic, none skipped
  });

  it('does not emit throttled when the tab is visible', async () => {
    let now = 0;
    const runtime = new CoreRuntime({ stepDelayMs: 1, clock: () => now, isHidden: () => false });
    const engine: EngineAdapter = {
      id: 'eng',
      version: '1.0.0',
      kind: 'simulation',
      capabilities: { kind: 'simulation', label: 'MOCK', features: [], supportsCancel: true, supportsPause: true, supportsResume: true, deterministic: true, mock: true, maxConcurrency: 1 },
      validate: (raw) => raw as never,
      execute: async (_c, ctx, emit) => {
        await ctx.delay(1);
        now += 500;
        emit(1, 1);
        return { result: { kind: 'simulation', label: 'MOCK', summary: { steps: 1, robotId: 'zw-h1', terrain: 'flat', finalJointAnglesDeg: {}, digest: 'd' }, notes: 'mock' } } as never;
      },
    };
    runtime.registerEngine(engine);
    const events: RunEvent[] = [];
    runtime.subscribe((e) => events.push(e));
    const run = runtime.submit(simSubmission(1));
    await waitFor(() => runtime.getRun(run.runId)?.status === 'completed', 2000);
    expect(events.some((e) => e.type === 'runtime.throttled')).toBe(false);
  });
});

/* ======================================================================== */
describe('P1 crash recovery edge cases', () => {
  it('recovers interrupted runs exactly once when the state is loaded twice', () => {
    const persistence = new MemoryPersistence();
    const runtime = createRuntime({ stepDelayMs: 20, persistence });
    const run = runtime.submit(simSubmission(500));
    // Simulate crash: persist while running WITHOUT shutdown.
    runtime.flush();
    const raw = persistence.load() as string;
    const restored = createRuntime({ stepDelayMs: 0, persistence: new MemoryPersistence(raw) });
    expect(restored.getRun(run.runId)?.status).toBe('failed');
    expect(restored.getRun(run.runId)?.error?.code).toBe('RECOVERY_INTERRUPTED');
    // Load the SAME persisted raw again: recovery is idempotent (still failed, no duplicate recovered entries).
    const restored2 = createRuntime({ stepDelayMs: 0, persistence: new MemoryPersistence(raw) });
    expect(restored2.getRun(run.runId)?.status).toBe('failed');
    expect(restored2.snapshot().recoveredRunIds.filter((id) => id === run.runId)).toHaveLength(1);
    expect(restored2.getEvents(run.runId).filter((e) => e.type === 'run.recovered')).toHaveLength(1);
    // Calling recover() again on the restored runtime does nothing.
    expect(restored2.recover().repaired).toBe(false);
    void runtime;
  });

  it('shutdown with queued + running runs leaves both non-terminal; recovery fails both', async () => {
    const persistence = new MemoryPersistence();
    const runtime = createRuntime({ stepDelayMs: 15, persistence, maxConcurrency: 1 });
    const running = runtime.submit(simSubmission(100));
    await waitFor(() => runtime.getRun(running.runId)?.status === 'running');
    const queued = runtime.submit(simSubmission(2));
    expect(queued.status).toBe('queued');
    await runtime.shutdown();
    const raw = persistence.load() as string;
    const persisted = JSON.parse(raw) as { runs: { runId: string; status: string }[] };
    expect(persisted.runs.find((r) => r.runId === running.runId)?.status).toBe('running');
    expect(persisted.runs.find((r) => r.runId === queued.runId)?.status).toBe('queued');
    const restored = createRuntime({ stepDelayMs: 0, persistence: new MemoryPersistence(raw) });
    for (const id of [running.runId, queued.runId]) {
      expect(restored.getRun(id)?.status).toBe('failed');
      expect(restored.getRun(id)?.error?.code).toBe('RECOVERY_INTERRUPTED');
      expect(restored.getResult(id)).toBeNull();
    }
  });

  it('runtime-level event ids stay unique across reloads (no duplicate eventId suppression)', async () => {
    // Regression: clearing the runtime-level event seq on reload reused eventIds, so the
    // EventBus dropped subsequent runtime.tab-sync events as duplicates (P1/P2).
    const persistence = new MemoryPersistence();
    const a = createRuntime({ stepDelayMs: 20, persistence });
    const run = a.submit(simSubmission(500));
    a.flush(); // persisted while running (simulated crash)
    // (1) Restored runtime recovers the interrupted run → emits runtime.recovered (seq 1) + persists it.
    const restored = createRuntime({ stepDelayMs: 0, persistence: new MemoryPersistence(persistence.load()) });
    expect(restored.getRun(run.runId)?.status).toBe('failed');
    expect(restored.getEvents('').some((e) => e.type === 'runtime.recovered')).toBe(true);
    const recoveredState = (restored as unknown as { persistence: MemoryPersistence }).persistence.load();
    expect(JSON.parse(recoveredState as string).events.some((e: RunEvent) => e.runId === '' && e.type === 'runtime.recovered')).toBe(true);
    // (2) A runtime loading that persisted state (which already contains the runtime-level
    // event with seq 1) emits a NEW runtime-level event: it must get seq 2 and a unique
    // eventId, and the subscriber must actually receive it (no silent duplicate drop).
    let failNext = false;
    const probePersistence: RuntimePersistence = {
      load: () => recoveredState,
      save: () => !failNext,
      clear: () => undefined,
    };
    const r2 = createRuntime({ stepDelayMs: 0, persistence: probePersistence });
    const delivered: RunEvent[] = [];
    r2.subscribe((e) => delivered.push(e));
    failNext = true;
    r2.flush(); // fails → runtime.persistence-error
    expect(delivered.some((e) => e.type === 'runtime.persistence-error')).toBe(true);
    const rtEvents = r2.getEvents('').filter((e) => e.runId === '');
    const recoveredSeq = rtEvents.find((e) => e.type === 'runtime.recovered')!.seq;
    const errorEvent = rtEvents.find((e) => e.type === 'runtime.persistence-error')!;
    expect(errorEvent.seq).toBeGreaterThan(recoveredSeq);
    expect(errorEvent.eventId).not.toBe(rtEvents.find((e) => e.type === 'runtime.recovered')!.eventId);
    // Unique ids + strictly increasing seq across all runtime-level events.
    expect(new Set(rtEvents.map((e) => e.eventId)).size).toBe(rtEvents.length);
    const seqs = rtEvents.map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
  });

  it('a corrupt lock record does not block leader acquisition', () => {
    const shared = new SharedMemoryStorage();
    shared.forTab()!.setItem(RUNTIME_LOCK_KEY, '{ broken');
    const coord = new TabCoordinator({ storage: shared.forTab(), tabId: 'tabX', heartbeatMs: 999999, lockTtlMs: 60000, setInterval: () => 1, clearInterval: () => undefined });
    coord.start();
    expect(coord.isLeader()).toBe(true);
  });

  it('a persistence write failure during shutdown does not throw', async () => {
    const runtime = createRuntime({ stepDelayMs: 0, persistence: { load: () => null, save: () => false, clear: () => undefined } });
    await expect(runtime.shutdown()).resolves.toBeUndefined();
  });
});
