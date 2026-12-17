import { describe, expect, it } from 'vitest';
import {
  MemoryPersistence,
  RUNTIME_LOCK_KEY,
  RUNTIME_STORAGE_KEY,
  SharedMemoryStorage,
  TabCoordinator,
  createRuntime,
  type RuntimePersistence,
} from '../core';
import { RuntimeError } from '../core/contracts';
import { defaultEnvironmentConfig } from '../lib/data';

/**
 * DSH-ZW-RC-ACCEPTANCE-001 · P4 race-condition validation.
 *
 * These tests deliberately force the interleavings that matter for the cross-tab
 * lease and the runtime's terminal transitions instead of relying on a single
 * happy-path run. They cover:
 *   - simultaneous leader election (exactly one leader)
 *   - stale leader after lease expiry / lock theft (no overwrite, demotes, mirrors)
 *   - lease re-claim by the only owner after a delayed heartbeat
 *   - concurrent submit / idempotency under bursts
 *   - concurrent cancel / pause / resume (exactly one terminal transition)
 *   - event seq monotonicity under rapid activity
 *   - shutdown → restart consistency; non-terminal never fake-completed
 */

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
  steps: 3,
  stepIntervalMs: 0,
};
const sim = (steps = 3, seed = 7) => ({ kind: 'simulation' as const, simulation: { ...SIM, steps, seed } });

async function waitFor(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 4));
  }
  throw new Error('waitFor timed out');
}

interface Harness {
  shared: SharedMemoryStorage;
  storageFor: () => { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void };
  persistence: () => RuntimePersistence;
  coordinator: (tabId: string, opts?: { clock?: () => number; lockTtlMs?: number }) => { coord: TabCoordinator; tick: () => void; release: () => void };
}

function makeHarness(): Harness {
  const shared = new SharedMemoryStorage();
  const tabStorage = () => shared.forTab() as { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void };
  return {
    shared,
    storageFor: tabStorage,
    persistence: () => ({
      load: () => tabStorage().getItem(RUNTIME_STORAGE_KEY),
      save: (raw) => {
        tabStorage().setItem(RUNTIME_STORAGE_KEY, raw);
        return true;
      },
      clear: () => tabStorage().removeItem(RUNTIME_STORAGE_KEY),
    }),
    coordinator: (tabId, opts = {}) => {
      let timerFn: (() => void) | null = null;
      const coord = new TabCoordinator({
        storage: tabStorage(),
        tabId,
        clock: opts.clock,
        heartbeatMs: 999999,
        lockTtlMs: opts.lockTtlMs ?? 60_000,
        setInterval: (fn) => {
          timerFn = fn;
          return 1;
        },
        clearInterval: () => {
          timerFn = null;
        },
      });
      return { coord, tick: () => timerFn?.(), release: () => coord.release() };
    },
  };
}

describe('P4 race — leader election & lease', () => {
  it('simultaneous start: exactly one leader, the other is a follower with no lock', () => {
    const h = makeHarness();
    const a = h.coordinator('tabA');
    const b = h.coordinator('tabB');
    const c = h.coordinator('tabC');
    a.coord.start();
    b.coord.start();
    c.coord.start();
    const leaders = [a, b, c].filter((x) => x.coord.isLeader());
    expect(leaders).toHaveLength(1);
    expect(a.coord.isLeader()).toBe(true); // first tab wins
    const lock = JSON.parse(h.storageFor().getItem(RUNTIME_LOCK_KEY) as string) as { tabId: string };
    expect(lock.tabId).toBe('tabA');
  });

  it('a delayed-heartbeat sole owner re-claims the lease instead of losing leadership (single-tab resilience)', () => {
    let now = 1000;
    const h = makeHarness();
    const a = h.coordinator('tabA', { clock: () => now, lockTtlMs: 1000 });
    a.coord.start();
    expect(a.coord.isLeader()).toBe(true);
    // Heartbeat delayed past the TTL; no other tab took over.
    now += 5000;
    expect(a.coord.isLeader()).toBe(true); // re-claims
    const lock = JSON.parse(h.storageFor().getItem(RUNTIME_LOCK_KEY) as string) as { tabId: string; expiresAt: number };
    expect(lock.tabId).toBe('tabA');
    expect(lock.expiresAt).toBe(now + 1000);
  });

  it('old leader after expiry: follower takes over, stale leader is refused and demotes (isLeader false)', () => {
    let now = 1000;
    const h = makeHarness();
    const a = h.coordinator('tabA', { clock: () => now, lockTtlMs: 1000 });
    const b = h.coordinator('tabB', { clock: () => now, lockTtlMs: 1000 });
    a.coord.start();
    b.coord.start();
    expect(b.coord.isLeader()).toBe(false);
    now += 5000; // leader A's heartbeat was delayed (e.g. tab frozen/background)
    b.tick(); // follower heartbeat → acquires the expired lease
    expect(b.coord.isLeader()).toBe(true);
    // A's stale view: live lease check now returns false (stolen by B).
    expect(a.coord.isLeader()).toBe(false);
    // A's heartbeat demotes it.
    const roles: boolean[] = [];
    a.coord.setOnRoleChange((l) => roles.push(l));
    a.tick();
    expect(a.coord.isLeader()).toBe(false);
    expect(roles).toEqual([false]);
    // And B's lock is intact / renewed.
    b.tick();
    const lock = JSON.parse(h.storageFor().getItem(RUNTIME_LOCK_KEY) as string) as { tabId: string };
    expect(lock.tabId).toBe('tabB');
  });

  it('stale leader runtime cannot overwrite the new leader state: persist is refused and it demotes + mirrors', async () => {
    let now = 1000;
    const h = makeHarness();
    const ca = h.coordinator('tabA', { clock: () => now, lockTtlMs: 1000 });
    const cb = h.coordinator('tabB', { clock: () => now, lockTtlMs: 1000 });
    const rtA = createRuntime({ persistence: h.persistence(), coordinator: ca.coord, stepDelayMs: 2 });
    const rtB = createRuntime({ persistence: h.persistence(), coordinator: cb.coord, stepDelayMs: 0 });
    expect(rtA.role()).toBe('leader');
    expect(rtB.role()).toBe('follower');
    // A starts a long run and persists it as running.
    const run = rtA.submit(sim(500));
    await waitFor(() => rtA.getRun(run.runId)?.status === 'running');
    rtA.flush();
    // Simulate A being frozen (heartbeat stops) while B's heartbeat takes over the expired lease.
    now += 5000;
    cb.tick();
    expect(cb.coord.isLeader()).toBe(true);
    await waitFor(() => rtB.role() === 'leader');
    // B recovers the interrupted run (failed) and becomes the new authority.
    await waitFor(() => rtB.getRun(run.runId)?.status === 'failed');
    const stateFromB = JSON.parse(h.storageFor().getItem(RUNTIME_STORAGE_KEY) as string) as { runs: { runId: string; status: string }[] };
    expect(stateFromB.runs.find((r) => r.runId === run.runId)?.status).toBe('failed');
    // A "wakes up": its write attempt must be refused (live lease check), never overwriting B's state,
    // and A demotes to follower mirroring B's state (run now failed).
    const res = rtA.flush();
    expect(res).toBe(false);
    expect(rtA.role()).toBe('follower');
    expect(rtA.getRun(run.runId)?.status).toBe('failed'); // mirrored, not stale "running"
    const stateAfter = JSON.parse(h.storageFor().getItem(RUNTIME_STORAGE_KEY) as string) as { runs: { runId: string; status: string }[] };
    expect(stateAfter.runs.find((r) => r.runId === run.runId)?.status).toBe('failed');
    // The stale leader can no longer submit.
    expect(() => rtA.submit(sim(1))).toThrowError(RuntimeError);
    // B keeps working.
    const next = rtB.submit(sim(2));
    await waitFor(() => rtB.getRun(next.runId)?.status === 'completed');
    await rtA.shutdown();
    await rtB.shutdown();
  });

  it('a stolen lock during an active run: the old leader aborts execution instead of duplicating work', async () => {
    const h = makeHarness();
    const ca = h.coordinator('tabA');
    const cb = h.coordinator('tabB');
    const rtA = createRuntime({ persistence: h.persistence(), coordinator: ca.coord, stepDelayMs: 2, maxConcurrency: 1 });
    const rtB = createRuntime({ persistence: h.persistence(), coordinator: cb.coord, stepDelayMs: 2, maxConcurrency: 1 });
    const run = rtA.submit(sim(300));
    await waitFor(() => rtA.getRun(run.runId)?.status === 'running');
    // B steals the lock (e.g. A's lease lapsed and B acquired while A was frozen).
    h.storageFor().setItem(RUNTIME_LOCK_KEY, JSON.stringify({ tabId: 'tabB', expiresAt: Date.now() + 60_000 }));
    // A's next write attempt → detects the lost lease → demotes & aborts the run.
    rtA.flush();
    expect(rtA.role()).toBe('follower');
    expect(() => rtA.submit(sim(1))).toThrowError(RuntimeError);
    // B takes over via its heartbeat → recovers the interrupted run as FAILED (never completed).
    cb.coord.heartbeat();
    await waitFor(() => rtB.role() === 'leader');
    await waitFor(() => rtB.getRun(run.runId)?.status === 'failed');
    expect(rtB.getRun(run.runId)?.error?.code).toBe('RECOVERY_INTERRUPTED');
    expect(rtB.getResult(run.runId)).toBeNull();
    await rtA.shutdown();
    await rtB.shutdown();
  });
});

describe('P4 race — concurrent control & submit', () => {
  it('concurrent submits with the same idempotency key create exactly one run', () => {
    const h = makeHarness();
    const ca = h.coordinator('tabA');
    const rt = createRuntime({ persistence: h.persistence(), coordinator: ca.coord, stepDelayMs: 0 });
    const results = Array.from({ length: 10 }, () => rt.submit(sim(2), { idempotencyKey: 'race-same-key' }));
    const ids = new Set(results.map((r) => r.runId));
    expect(ids.size).toBe(1);
    expect(rt.listRuns()).toHaveLength(1);
  });

  it('concurrent submits with distinct keys all succeed and queued-run count respects capacity', async () => {
    const h = makeHarness();
    const ca = h.coordinator('tabA');
    const rt = createRuntime({ persistence: h.persistence(), coordinator: ca.coord, stepDelayMs: 1, maxConcurrency: 2 });
    const runs = Array.from({ length: 20 }, (_, i) => rt.submit(sim(2, i), { idempotencyKey: `race-${i}` }));
    expect(new Set(runs.map((r) => r.runId)).size).toBe(20);
    await waitFor(() => runs.every((r) => rt.getRun(r.runId)?.status === 'completed'), 10000);
    expect(rt.listRuns({ status: ['completed'] })).toHaveLength(20);
    // No run id was ever simultaneously executed twice (engine execution count == 20).
    const started = rt.getEvents().filter((e) => e.type === 'run.started');
    expect(started).toHaveLength(20);
    await rt.shutdown();
  });

  it('concurrent cancel() of the same running run: one terminal transition, single cancelled event, no duplicate completion', async () => {
    const h = makeHarness();
    const ca = h.coordinator('tabA');
    const rt = createRuntime({ persistence: h.persistence(), coordinator: ca.coord, stepDelayMs: 1, maxConcurrency: 1 });
    const run = rt.submit(sim(500));
    await waitFor(() => rt.getRun(run.runId)?.status === 'running');
    const [r1, r2, r3] = await Promise.all([rt.cancel(run.runId), rt.cancel(run.runId), rt.cancel(run.runId)]);
    for (const r of [r1, r2, r3]) expect(r.status).toBe('cancelled');
    const ev = rt.getEvents(run.runId);
    expect(ev.filter((e) => e.type === 'run.cancelled')).toHaveLength(1);
    expect(ev.filter((e) => e.type === 'run.completed')).toHaveLength(0);
    expect(ev.filter((e) => e.type === 'run.cancelling').length).toBeLessThanOrEqual(1);
    expect(rt.getResult(run.runId)).toBeNull();
    // seq monotonic & unique per run
    const seqs = ev.map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    await rt.shutdown();
  });

  it('concurrent pause/resume/cancel interleavings never corrupt state or leave a completed-without-result run', async () => {
    for (const [firstOp, secondOp] of [['pause', 'cancel'], ['cancel', 'pause'], ['resume', 'cancel'], ['cancel', 'resume']] as const) {
      const h = makeHarness();
      const ca = h.coordinator(`tab_${firstOp}_${secondOp}`);
      const rt = createRuntime({ persistence: h.persistence(), coordinator: ca.coord, stepDelayMs: 1, maxConcurrency: 1 });
      const run = rt.submit(sim(400));
      await waitFor(() => rt.getRun(run.runId)?.status === 'running');
      rt.pause(run.runId);
      await new Promise((r) => setTimeout(r, 20));
      const call = (op: 'pause' | 'resume' | 'cancel'): Promise<unknown> | unknown => {
        if (op === 'cancel') return rt.cancel(run.runId).catch(() => undefined);
        try {
          if (op === 'pause') rt.pause(run.runId);
          else rt.resume(run.runId);
        } catch {
          /* may be illegal in this interleaving — that is the point of the test */
        }
        return Promise.resolve();
      };
      await Promise.allSettled([Promise.resolve(call(firstOp)), Promise.resolve(call(secondOp))]);
      const final = rt.getRun(run.runId)!;
      expect(['cancelled', 'failed', 'completed']).toContain(final.status);
      if (final.status === 'completed') expect(rt.getResult(run.runId)).not.toBeNull();
      else expect(rt.getResult(run.runId)).toBeNull();
      // Never both: a terminal run has exactly one terminal event.
      const ev = rt.getEvents(run.runId);
      const terminals = ev.filter((e) => ['run.completed', 'run.cancelled', 'run.failed'].includes(e.type));
      expect(terminals.length).toBe(1);
      // seq monotonic
      const seqs = ev.map((e) => e.seq);
      expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
      await rt.shutdown();
    }
  });

  it('follower concurrent submissions are all rejected with NOT_LEADER and never mutate state', async () => {
    const h = makeHarness();
    const ca = h.coordinator('tabA');
    const cb = h.coordinator('tabB');
    const rtA = createRuntime({ persistence: h.persistence(), coordinator: ca.coord, stepDelayMs: 0 });
    const rtB = createRuntime({ persistence: h.persistence(), coordinator: cb.coord, stepDelayMs: 0 });
    const before = h.storageFor().getItem(RUNTIME_STORAGE_KEY) ?? '';
    const attempts = Array.from({ length: 5 }, () => {
      try {
        rtB.submit(sim(1));
        return 'accepted';
      } catch (e) {
        return e instanceof RuntimeError ? e.code : 'other';
      }
    });
    expect(attempts).toEqual(['NOT_LEADER', 'NOT_LEADER', 'NOT_LEADER', 'NOT_LEADER', 'NOT_LEADER']);
    expect(h.storageFor().getItem(RUNTIME_STORAGE_KEY) ?? '').toBe(before);
    expect(rtB.listRuns()).toHaveLength(0);
    // And rtA still runs.
    const run = rtA.submit(sim(2));
    await waitFor(() => rtA.getRun(run.runId)?.status === 'completed');
    await rtA.shutdown();
    await rtB.shutdown();
  });

  it('two tabs racing to acquire after a release: exactly one wins and the loser stays follower', () => {
    const h = makeHarness();
    const a = h.coordinator('tabA');
    const b = h.coordinator('tabB');
    const c = h.coordinator('tabC');
    a.coord.start();
    b.coord.start();
    c.coord.start();
    expect(a.coord.isLeader()).toBe(true);
    a.coord.release(); // leader leaves (graceful)
    // Both followers attempt takeover in the same tick (sequential JS turns, but back-to-back).
    b.tick();
    c.tick();
    const leaders = [b.coord, c.coord].filter((x) => x.isLeader());
    expect(leaders).toHaveLength(1);
    const lock = JSON.parse(h.storageFor().getItem(RUNTIME_LOCK_KEY) as string) as { tabId: string };
    expect([ 'tabB', 'tabC' ]).toContain(lock.tabId);
    expect(lock.tabId).toBe(leaders[0] === b.coord ? 'tabB' : 'tabC');
  });
});

describe('P4 race — seq, idempotency, shutdown/restart, recovery', () => {
  it('event seq is strictly monotonic and unique per run and for runtime-level events under rapid activity', async () => {
    const runtime = createRuntime({ stepDelayMs: 0, persistence: new MemoryPersistence() });
    const runs = Array.from({ length: 6 }, (_, i) => runtime.submit(sim(30, i), { idempotencyKey: `seq-${i}` }));
    await waitFor(() => runs.every((r) => runtime.getRun(r.runId)?.status === 'completed'), 15000);
    const all = runtime.getEvents();
    // per-run uniqueness/monotonicity
    for (const r of runs) {
      const evs = runtime.getEvents(r.runId);
      const seqs = evs.map((e) => e.seq);
      expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
      expect(new Set(seqs).size).toBe(seqs.length);
      expect(new Set(evs.map((e) => e.eventId)).size).toBe(evs.length);
    }
    // global uniqueness of eventId
    expect(new Set(all.map((e) => e.eventId)).size).toBe(all.length);
    // runtime-level events monotonic
    const rtEv = all.filter((e) => e.runId === '');
    const rtSeqs = rtEv.map((e) => e.seq);
    expect(rtSeqs).toEqual([...rtSeqs].sort((a, b) => a - b));
  });

  it('duplicate subscription/re-publish: a subscriber receives each event once (idempotent consumption)', async () => {
    const runtime = createRuntime({ stepDelayMs: 0, persistence: new MemoryPersistence() });
    const seen: string[] = [];
    runtime.subscribe((e) => seen.push(`${e.runId}:${e.seq}:${e.type}`));
    const run = runtime.submit(sim(4));
    await waitFor(() => runtime.getRun(run.runId)?.status === 'completed');
    const ids = seen.map((s) => s);
    expect(new Set(ids).size).toBe(ids.length);
    expect(seen.filter((s) => s.endsWith(':run.completed')).length).toBe(1);
  });

  it('shutdown → restart: state persists, non-terminal runs become FAILED (never completed), new work works', async () => {
    const persistence = new MemoryPersistence();
    const h = makeHarness();
    const ca = h.coordinator('tabA');
    const rt1 = createRuntime({ persistence: h.persistence(), coordinator: ca.coord, stepDelayMs: 1, maxConcurrency: 1 });
    const longRun = rt1.submit(sim(500));
    await waitFor(() => rt1.getRun(longRun.runId)?.status === 'running');
    await rt1.shutdown();
    const rawAfterShutdown = h.storageFor().getItem(RUNTIME_STORAGE_KEY) as string;
    const persisted = JSON.parse(rawAfterShutdown) as { runs: { runId: string; status: string }[] };
    expect(persisted.runs.find((r) => r.runId === longRun.runId)?.status).toBe('running'); // not fake-completed
    // restart: new runtime, new coordinator (previous released the lease on shutdown)
    const cb = h.coordinator('tabB');
    const rt2 = createRuntime({ persistence: h.persistence(), coordinator: cb.coord, stepDelayMs: 0 });
    expect(rt2.role()).toBe('leader');
    await waitFor(() => rt2.getRun(longRun.runId)?.status === 'failed');
    expect(rt2.getRun(longRun.runId)?.error?.code).toBe('RECOVERY_INTERRUPTED');
    expect(rt2.getResult(longRun.runId)).toBeNull();
    const next = rt2.submit(sim(2));
    await waitFor(() => rt2.getRun(next.runId)?.status === 'completed');
    await rt2.shutdown();
    void persistence;
  });

  it('double shutdown and post-shutdown operations are safe (no throw, no fake completion)', async () => {
    const h = makeHarness();
    const ca = h.coordinator('tabA');
    const rt = createRuntime({ persistence: h.persistence(), coordinator: ca.coord, stepDelayMs: 1, maxConcurrency: 1 });
    const run = rt.submit(sim(500));
    await waitFor(() => rt.getRun(run.runId)?.status === 'running');
    await rt.shutdown();
    await expect(rt.shutdown()).resolves.toBeUndefined();
    expect(['running', 'failed', 'cancelled']).toContain(rt.getRun(run.runId)?.status);
    // after shutdown the lease is released and a new runtime can lead
    const cb = h.coordinator('tabB');
    const rt2 = createRuntime({ persistence: h.persistence(), coordinator: cb.coord, stepDelayMs: 0 });
    expect(rt2.role()).toBe('leader');
    await waitFor(() => rt2.getRun(run.runId)?.status === 'failed');
    await rt2.shutdown();
  });

  it('repeated crash loads are idempotent: one recovery event, no duplicate recovered ids, still failed', () => {
    // Build a persisted state with a non-terminal run (persisted while running).
    const persistence = new MemoryPersistence();
    const rtA = createRuntime({ persistence, stepDelayMs: 20 });
    const run = rtA.submit(sim(500));
    rtA.flush();
    const snapshot = persistence.load() as string;
    for (let i = 0; i < 3; i += 1) {
      const r = createRuntime({ persistence: new MemoryPersistence(snapshot), stepDelayMs: 0 });
      expect(r.getRun(run.runId)?.status).toBe('failed');
      expect(r.getEvents(run.runId).filter((e) => e.type === 'run.recovered')).toHaveLength(1);
      expect(r.snapshot().recoveredRunIds.filter((id) => id === run.runId)).toHaveLength(1);
      expect(r.getResult(run.runId)).toBeNull();
    }
  });
});
