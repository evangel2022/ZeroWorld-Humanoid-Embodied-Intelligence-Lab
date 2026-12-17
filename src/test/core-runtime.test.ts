import { describe, expect, it, vi } from 'vitest';
import { createRuntime } from '../core';
import { CoreRuntime } from '../core/runtime';
import { RuntimeError, type EngineAdapter, type EngineContext, type EngineOutput } from '../core/contracts';
import { MemoryPersistence } from '../core/persistence';
import { defaultEnvironmentConfig, defaultTrainingConfig } from '../lib/data';
import type { RunEvent, SimulationResult } from '../core/types';

const SIM_CONFIG = {
  robotId: 'zw-h1',
  envId: null,
  env: defaultEnvironmentConfig(),
  taskId: 'flat-locomotion' as const,
  camera: 'iso' as const,
  zoom: 1,
  showGrid: true,
  showLabels: false,
  seed: 7,
  steps: 6,
  stepIntervalMs: 0,
};

function simSubmission(overrides: Record<string, unknown> = {}) {
  return { kind: 'simulation' as const, simulation: { ...SIM_CONFIG, ...overrides } };
}

function trainingSubmission(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'training' as const,
    experimentId: 'exp-0142',
    robotId: 'zw-h1',
    taskId: 'flat-locomotion' as const,
    training: { ...defaultTrainingConfig(), maxUpdates: 6, seed: 7 },
    environment: defaultEnvironmentConfig(),
    rewards: { forwardVelocity: 1.4 },
    ...overrides,
  };
}

function evalSubmission(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'evaluation' as const,
    evaluation: { checkpointId: null, environmentId: null, episodeCount: 3, seeds: [0, 1], episodeLengthSeconds: 20 },
    ...overrides,
  };
}

/** Wait until predicate true (poll). */
async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('waitFor timed out');
}

describe('CoreRuntime — submission & engines (P5)', () => {
  it('submits a simulation run, executes it deterministically and returns a structured result', async () => {
    const runtime = createRuntime({ stepDelayMs: 0 });
    const run = runtime.submit(simSubmission());
    expect(run.kind).toBe('simulation');
    expect(run.label).toBe('MOCK');
    expect(run.source).toBe('runtime');
    expect(run.runId).toMatch(/^sim_/);
    expect(run.engine?.id).toBe('mock-simulation');
    await waitFor(() => runtime.getRun(run.runId)?.status === 'completed');
    const done = runtime.getRun(run.runId)!;
    expect(done.status).toBe('completed');
    expect(done.finishedAt).not.toBeNull();
    expect(done.progress.ratio).toBe(1);
    expect(done.error).toBeNull();
    const result = runtime.getResult(run.runId) as SimulationResult;
    expect(result.kind).toBe('simulation');
    expect(result.label).toBe('MOCK');
    expect(result.summary.steps).toBe(6);
    expect(result.summary.terrain).toBe('flat');
    expect(result.summary.digest).toMatch(/^[0-9a-f]{16}$/);
    expect(Object.keys(result.summary.finalJointAnglesDeg).length).toBe(19);
    // deterministic: same submission → same digest
    const runtime2 = createRuntime({ stepDelayMs: 0 });
    const run2 = runtime2.submit(simSubmission());
    await waitFor(() => runtime2.getRun(run2.runId)?.status === 'completed');
    expect((runtime2.getResult(run2.runId) as SimulationResult).summary.digest).toBe(result.summary.digest);
    // artifact metadata (no weights) recorded
    expect(done.artifacts.length).toBe(1);
    const art = runtime.getArtifact(done.artifacts[0]!);
    expect(art?.kind).toBe('simulation-trace');
    expect(art?.hasWeights).toBe(false);
    expect(art?.label).toBe('MOCK');
  });

  it('rejects invalid configuration with INVALID_CONFIG and creates no run', () => {
    const runtime = createRuntime();
    expect(() => runtime.submit(simSubmission({ steps: 0 }))).toThrowError(RuntimeError);
    try {
      runtime.submit(simSubmission({ steps: 0 }));
    } catch (e) {
      expect((e as RuntimeError).code).toBe('INVALID_CONFIG');
    }
    expect(runtime.listRuns()).toHaveLength(0);
    expect(() => runtime.submit({ kind: 'simulation', simulation: { ...SIM_CONFIG, env: { ...SIM_CONFIG.env, terrain: 'nope' } } } as never)).toThrowError(RuntimeError);
    expect(() => runtime.submit(trainingSubmission({ training: { ...defaultTrainingConfig(), maxUpdates: 0 } }))).toThrowError(RuntimeError);
    expect(() => runtime.submit(evalSubmission({ evaluation: { checkpointId: null, environmentId: null, episodeCount: 3, seeds: [], episodeLengthSeconds: 20 } }))).toThrowError(RuntimeError);
  });

  it('throws ENGINE_NOT_REGISTERED when no adapter is registered for the kind', () => {
    const runtime = new CoreRuntime({ stepDelayMs: 0 });
    try {
      runtime.submit(simSubmission());
      throw new Error('expected throw');
    } catch (e) {
      expect(e).toBeInstanceOf(RuntimeError);
      expect((e as RuntimeError).code).toBe('ENGINE_NOT_REGISTERED');
    }
    expect(runtime.engines()).toEqual([]);
  });

  it('runs training and evaluation mocks with deterministic structured results', async () => {
    const runtime = createRuntime({ stepDelayMs: 0 });
    const trn = runtime.submit(trainingSubmission());
    const eva = runtime.submit(evalSubmission());
    await waitFor(() => runtime.getRun(trn.runId)?.status === 'completed' && runtime.getRun(eva.runId)?.status === 'completed');
    const tr = runtime.getResult(trn.runId);
    expect(tr?.kind).toBe('training');
    if (tr?.kind === 'training') {
      expect(tr.summary.updates).toBe(6);
      expect(tr.summary.seed).toBe(7);
      expect(tr.summary.checkpoints.length).toBeGreaterThan(0);
      expect(tr.summary.bestCheckpoint).not.toBeNull();
      expect(tr.label).toBe('MOCK');
    }
    const er = runtime.getResult(eva.runId);
    expect(er?.kind).toBe('evaluation');
    if (er?.kind === 'evaluation') {
      expect(er.summary.seeds).toEqual([0, 1]);
      expect(er.summary.perSeed).toHaveLength(2);
      expect(er.summary.perSeed.every((s) => s.status === 'mock' && typeof s.meanReturn === 'number')).toBe(true);
      expect(er.summary.summaries.find((s) => s.metric === 'meanReturn')?.validSamples).toBe(2);
      // deterministic again
      const runtime2 = createRuntime({ stepDelayMs: 0 });
      const eva2 = runtime2.submit(evalSubmission());
      await waitFor(() => runtime2.getRun(eva2.runId)?.status === 'completed');
      expect(runtime2.getResult(eva2.runId)).toEqual(er);
    }
    // training run is linked to the experiment
    expect(runtime.getRun(trn.runId)?.experimentId).toBe('exp-0142');
    expect(runtime.getRun(eva.runId)?.experimentId).toBeNull();
  });

  it('lists runs filtered by kind/status and exposes logs', async () => {
    const runtime = createRuntime({ stepDelayMs: 0 });
    const a = runtime.submit(simSubmission({ steps: 5 }));
    const b = runtime.submit(simSubmission({ steps: 6 }));
    const c = runtime.submit(trainingSubmission());
    await waitFor(() => [a, b, c].every((r) => runtime.getRun(r.runId)?.status === 'completed'));
    expect(runtime.listRuns({ kind: 'simulation' })).toHaveLength(2);
    expect(runtime.listRuns({ kind: 'training' })).toHaveLength(1);
    expect(runtime.listRuns({ status: ['completed'] })).toHaveLength(3);
    expect(runtime.listRuns({ kind: 'evaluation' })).toHaveLength(0);
    const logs = runtime.getLogs(a.runId);
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.every((l) => l.runId === a.runId && l.at)).toBe(true);
    expect(logs.some((l) => /Mock simulation started/.test(l.message))).toBe(true);
    expect(runtime.getLogs().length).toBeGreaterThanOrEqual(logs.length);
  });

  it('getRun returns copies (callers cannot mutate runtime state)', async () => {
    const runtime = createRuntime({ stepDelayMs: 0 });
    const run = runtime.submit(simSubmission());
    const copy = runtime.getRun(run.runId)!;
    copy.status = 'completed';
    copy.progress.step = 999;
    copy.artifacts.push('fake');
    const fresh = runtime.getRun(run.runId)!;
    expect(fresh.status).not.toBe('completed');
    expect(fresh.progress.step).not.toBe(999);
    expect(fresh.artifacts).not.toContain('fake');
    await waitFor(() => runtime.getRun(run.runId)?.status === 'completed');
  });
});

describe('CoreRuntime — idempotency & duplicate protection (P9)', () => {
  it('returns the same run for duplicate submissions while non-terminal', async () => {
    const runtime = createRuntime({ stepDelayMs: 0 });
    const a = runtime.submit(simSubmission());
    // duplicate before execution finishes (same derived idempotency key)
    const b = runtime.submit(simSubmission());
    expect(b.runId).toBe(a.runId);
    expect(runtime.listRuns()).toHaveLength(1);
    await waitFor(() => runtime.getRun(a.runId)?.status === 'completed');
  });

  it('honours explicit idempotencyKey across different configs and allows retry after terminal', async () => {
    const runtime = createRuntime({ stepDelayMs: 0 });
    const a = runtime.submit({ ...simSubmission(), idempotencyKey: 'job-1' } as never);
    const b = runtime.submit({ ...simSubmission({ steps: 3 }), idempotencyKey: 'job-1' } as never);
    expect(b.runId).toBe(a.runId);
    expect(runtime.getRun(a.runId)!.progress.totalSteps).toBe(6);
    await waitFor(() => runtime.getRun(a.runId)?.status === 'completed');
    // after terminal, same key is a legitimate retry → new run
    const c = runtime.submit({ ...simSubmission(), idempotencyKey: 'job-1' } as never);
    expect(c.runId).not.toBe(a.runId);
    await waitFor(() => runtime.getRun(c.runId)?.status === 'completed');
    expect(runtime.listRuns()).toHaveLength(2);
  });

  it('double-submit via distinct keys runs both tasks (no accidental dedupe)', async () => {
    const runtime = createRuntime({ stepDelayMs: 0 });
    const a = runtime.submit({ ...simSubmission(), idempotencyKey: 'k-a' } as never);
    const b = runtime.submit({ ...simSubmission(), idempotencyKey: 'k-b' } as never);
    expect(a.runId).not.toBe(b.runId);
    await waitFor(() => runtime.getRun(a.runId)?.status === 'completed' && runtime.getRun(b.runId)?.status === 'completed');
    expect(runtime.listRuns()).toHaveLength(2);
  });
});

describe('CoreRuntime — pause, resume, cancel (P6/P7/P9)', () => {
  it('pauses a running run, resumes it and completes', async () => {
    const runtime = createRuntime({ stepDelayMs: 8, maxConcurrency: 1 });
    const run = runtime.submit(simSubmission());
    await waitFor(() => runtime.getRun(run.runId)?.status === 'running');
    const paused = runtime.pause(run.runId);
    expect(paused.status).toBe('paused');
    const stepAtPause = runtime.getRun(run.runId)!.progress.step;
    await new Promise((r) => setTimeout(r, 60));
    expect(runtime.getRun(run.runId)!.status).toBe('paused');
    expect(runtime.getRun(run.runId)!.progress.step).toBe(stepAtPause); // no progress while paused
    const resumed = runtime.resume(run.runId);
    expect(resumed.status).toBe('running');
    await waitFor(() => runtime.getRun(run.runId)?.status === 'completed');
    expect(runtime.getResult(run.runId)?.kind).toBe('simulation');
    // events include paused/resumed in order
    const types = runtime.getEvents(run.runId).map((e) => e.type);
    expect(types).toContain('run.paused');
    expect(types).toContain('run.resumed');
    expect(types.indexOf('run.paused')).toBeLessThan(types.indexOf('run.resumed'));
  });

  it('cancels a running run: engine stops, state is cancelled, no result', async () => {
    const runtime = createRuntime({ stepDelayMs: 10, maxConcurrency: 1 });
    const run = runtime.submit(simSubmission());
    await waitFor(() => runtime.getRun(run.runId)?.status === 'running');
    await waitFor(() => runtime.getRun(run.runId)!.progress.step >= 1);
    const cancelled = await runtime.cancel(run.runId);
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.error?.code).toBe('CANCELLED');
    expect(cancelled.error?.retryable).toBe(true);
    expect(runtime.getResult(run.runId)).toBeNull();
    await new Promise((r) => setTimeout(r, 40));
    expect(runtime.getRun(run.runId)!.status).toBe('cancelled');
    expect(runtime.getRun(run.runId)!.progress.step).toBeLessThan(6); // engine really stopped early
    const events = runtime.getEvents(run.runId).map((e) => e.type);
    expect(events).toContain('run.cancelling');
    expect(events).toContain('run.cancelled');
    expect(events).not.toContain('run.completed');
  });

  it('cancel is idempotent: repeated cancel returns the same record with no extra events', async () => {
    const runtime = createRuntime({ stepDelayMs: 10, maxConcurrency: 1 });
    const run = runtime.submit(simSubmission());
    await waitFor(() => runtime.getRun(run.runId)?.status === 'running');
    const first = await runtime.cancel(run.runId);
    const eventCount = runtime.getEvents(run.runId).length;
    const second = await runtime.cancel(run.runId);
    const third = await runtime.cancel(run.runId);
    expect(second.runId).toBe(first.runId);
    expect(second.status).toBe('cancelled');
    expect(third.status).toBe('cancelled');
    expect(runtime.getEvents(run.runId).length).toBe(eventCount);
  });

  it('cancels a queued run (never started) directly to cancelled', async () => {
    const runtime = createRuntime({ stepDelayMs: 5, maxConcurrency: 1, autoStart: true });
    // Block the single slot with a long-running run.
    const long = runtime.submit(simSubmission({ steps: 200 }), { autoStart: false });
    runtime.start(long.runId);
    await waitFor(() => runtime.getRun(long.runId)?.status === 'running');
    const queued = runtime.submit(simSubmission());
    expect(queued.status).toBe('queued');
    const cancelled = await runtime.cancel(queued.runId);
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.error?.code).toBe('CANCELLED');
    expect(runtime.getEvents(queued.runId).map((e) => e.type)).not.toContain('run.started');
    // Let the long run finish (or cancel it) to avoid dangling timers.
    await runtime.cancel(long.runId);
  });

  it('cancels a paused run', async () => {
    const runtime = createRuntime({ stepDelayMs: 8, maxConcurrency: 1 });
    const run = runtime.submit(simSubmission());
    await waitFor(() => runtime.getRun(run.runId)?.status === 'running');
    runtime.pause(run.runId);
    expect(runtime.getRun(run.runId)!.status).toBe('paused');
    const cancelled = await runtime.cancel(run.runId);
    expect(cancelled.status).toBe('cancelled');
    expect(runtime.getRun(run.runId)!.error?.code).toBe('CANCELLED');
  });

  it('enforces concurrency: a second task waits until the first releases its slot', async () => {
    const runtime = createRuntime({ stepDelayMs: 6, maxConcurrency: 1 });
    const a = runtime.submit(simSubmission({ steps: 10 }), { autoStart: false });
    const b = runtime.submit(simSubmission({ steps: 3 }), { autoStart: false });
    runtime.start(a.runId);
    runtime.start(b.runId);
    await waitFor(() => runtime.getRun(a.runId)?.status === 'running');
    expect(runtime.getRun(b.runId)!.status).toBe('queued');
    expect(runtime.getRun(a.runId)!.status).toBe('running');
    await waitFor(() => runtime.getRun(a.runId)?.status === 'completed');
    await waitFor(() => runtime.getRun(b.runId)?.status === 'completed');
    // b started only after a completed (event timestamps order)
    const aDone = runtime.getEvents(a.runId).find((e) => e.type === 'run.completed')!;
    const bStart = runtime.getEvents(b.runId).find((e) => e.type === 'run.started')!;
    expect(Date.parse(bStart.at)).toBeGreaterThanOrEqual(Date.parse(aDone.at));
  });

  it('rejects illegal transitions (e.g. starting a completed run or pausing a queued run)', async () => {
    const runtime = createRuntime({ stepDelayMs: 0 });
    const run = runtime.submit(simSubmission());
    expect(() => runtime.pause(run.runId)).toThrowError(RuntimeError); // queued -> paused illegal
    await waitFor(() => runtime.getRun(run.runId)?.status === 'completed');
    expect(() => runtime.start(run.runId)).toThrowError(RuntimeError); // completed -> running illegal
    expect(() => runtime.pause(run.runId)).toThrowError(RuntimeError);
    expect(() => runtime.resume(run.runId)).toThrowError(RuntimeError);
    try {
      runtime.start(run.runId);
    } catch (e) {
      expect((e as RuntimeError).code).toBe('STATE_TRANSITION_INVALID');
    }
  });
});

describe('CoreRuntime — manual failure hook & step delay override (P9/P6)', () => {
  it('fail() forces a running run to failed with ENGINE_FAILED and aborts the engine', async () => {
    const runtime = createRuntime({ stepDelayMs: 10, maxConcurrency: 1 });
    const run = runtime.submit(simSubmission({ steps: 200 }));
    await waitFor(() => runtime.getRun(run.runId)?.status === 'running');
    await waitFor(() => runtime.getRun(run.runId)!.progress.step >= 1);
    runtime.fail(run.runId, 'manual demo failure');
    await waitFor(() => runtime.getRun(run.runId)?.status === 'failed');
    const failed = runtime.getRun(run.runId)!;
    expect(failed.error?.code).toBe('ENGINE_FAILED');
    expect(failed.error?.message).toBe('manual demo failure');
    expect(failed.error?.detail).toBe('manual failure demonstration');
    expect(runtime.getResult(run.runId)).toBeNull();
    const types = runtime.getEvents(run.runId).map((e) => e.type);
    expect(types).toContain('run.failed');
    expect(types).not.toContain('run.completed');
    expect(types).not.toContain('run.cancelled');
    // repeated fail on terminal run is rejected (illegal transition)
    expect(() => runtime.fail(run.runId)).toThrowError(RuntimeError);
  });

  it('fail() on a queued run marks it failed without executing', async () => {
    const runtime = createRuntime({ stepDelayMs: 6, maxConcurrency: 1 });
    const blocker = runtime.submit(simSubmission({ steps: 100 }), { autoStart: false });
    runtime.start(blocker.runId);
    await waitFor(() => runtime.getRun(blocker.runId)?.status === 'running');
    const queued = runtime.submit(simSubmission({ steps: 3 }));
    expect(queued.status).toBe('queued');
    const failed = runtime.fail(queued.runId, 'queued failure');
    expect(failed.status).toBe('failed');
    expect(failed.error?.code).toBe('ENGINE_FAILED');
    expect(runtime.getEvents(queued.runId).map((e) => e.type)).not.toContain('run.started');
    await runtime.cancel(blocker.runId);
  });

  it('setStepDelay changes the interval of an active run', async () => {
    const runtime = createRuntime({ stepDelayMs: 30, maxConcurrency: 1 });
    const run = runtime.submit(simSubmission({ steps: 5 }));
    await waitFor(() => runtime.getRun(run.runId)?.status === 'running');
    runtime.setStepDelay(run.runId, 1);
    const start = Date.now();
    await waitFor(() => runtime.getRun(run.runId)?.status === 'completed', 1500);
    expect(Date.now() - start).toBeLessThan(1000); // much faster than 5×30ms + overhead
  });
});

describe('CoreRuntime — events & subscription (P8)', () => {
  it('emits ordered events with stable ids, per-run seq and timestamps', async () => {
    const runtime = createRuntime({ stepDelayMs: 0 });
    const run = runtime.submit(simSubmission({ steps: 4 }));
    await waitFor(() => runtime.getRun(run.runId)?.status === 'completed');
    const events = runtime.getEvents(run.runId);
    expect(events.length).toBeGreaterThan(4);
    const seqs = events.map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length); // unique seq
    for (const e of events) {
      expect(e.runId).toBe(run.runId);
      expect(e.eventId).toBe(`evt_${run.runId}_${e.seq.toString(36).padStart(6, '0')}`);
      expect(Number.isNaN(Date.parse(e.at))).toBe(false);
      expect(e.type).toMatch(/^run\./);
    }
    expect(events[0]?.type).toBe('run.created');
    expect(events.map((e) => e.type)).toContain('run.queued');
    expect(events.map((e) => e.type)).toContain('run.started');
    expect(events.map((e) => e.type)).toContain('run.progress');
    expect(events[events.length - 1]?.type).toBe('run.completed');
    expect(events.find((e) => e.type === 'run.completed')?.status).toBe('completed');
    // progress events carry monotonically increasing step
    const steps = events.filter((e) => e.type === 'run.progress').map((e) => e.progress!.step);
    expect(steps).toEqual([1, 2, 3, 4]);
  });

  it('subscribe delivers events in order and unsubscribe stops delivery', async () => {
    const runtime = createRuntime({ stepDelayMs: 0 });
    const seen: RunEvent[] = [];
    const unsub = runtime.subscribe((e) => seen.push(e));
    const run = runtime.submit(simSubmission({ steps: 3 }));
    await waitFor(() => runtime.getRun(run.runId)?.status === 'completed');
    const unsubscribedCount = seen.length;
    expect(unsubscribedCount).toBeGreaterThan(3);
    expect(seen.every((e) => e.runId === run.runId)).toBe(true);
    const recorded = runtime.getEvents(run.runId);
    expect(seen.map((e) => e.eventId)).toEqual(recorded.map((e) => e.eventId)); // same order/content as recorded events
    unsub();
    // after unsubscribe, new events are not delivered
    const run2 = runtime.submit(simSubmission({ steps: 2 }));
    await waitFor(() => runtime.getRun(run2.runId)?.status === 'completed');
    expect(seen.every((e) => e.runId === run.runId)).toBe(true);
    // filtered subscription
    const created: RunEvent[] = [];
    runtime.subscribe((e) => created.push(e), { types: ['run.created'] });
    const run3 = runtime.submit(simSubmission({ steps: 2 }));
    await waitFor(() => runtime.getRun(run3.runId)?.status === 'completed');
    expect(created).toHaveLength(1);
    expect(created[0]?.type).toBe('run.created');
  });

  it('a throwing subscriber does not break the runtime; event is delivered once per subscriber', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const runtime = createRuntime({ stepDelayMs: 0 });
    runtime.subscribe(() => {
      throw new Error('listener boom');
    });
    const seen: string[] = [];
    runtime.subscribe((e) => seen.push(e.eventId));
    const run = runtime.submit(simSubmission({ steps: 2 }));
    await waitFor(() => runtime.getRun(run.runId)?.status === 'completed');
    expect(seen.length).toBe(runtime.getEvents(run.runId).length);
    expect(new Set(seen).size).toBe(seen.length); // no duplicate delivery
    expect(warn).toHaveBeenCalled();
  });

  it('event/ log records contain no credential-like values', async () => {
    const runtime = createRuntime({ stepDelayMs: 0 });
    const run = runtime.submit(simSubmission({ steps: 2 }));
    await waitFor(() => runtime.getRun(run.runId)?.status === 'completed');
    const text = JSON.stringify({ events: runtime.getEvents(run.runId), logs: runtime.getLogs(run.runId) });
    expect(text).not.toMatch(/password|secret|token|api[_-]?key|bearer/i);
  });
});

describe('CoreRuntime — faults & recovery (P9/P15)', () => {
  it('a failing engine marks the run failed with a structured error, no result', async () => {
    const runtime = new CoreRuntime({ stepDelayMs: 0 });
    const failing: EngineAdapter = {
      id: 'failing-engine',
      version: '1.0.0',
      kind: 'simulation',
      capabilities: { kind: 'simulation', label: 'MOCK', features: [], supportsCancel: true, supportsPause: false, supportsResume: false, deterministic: true, mock: true, maxConcurrency: 1 },
      validate: (raw) => raw as never,
      execute: async (_c, ctx: EngineContext): Promise<EngineOutput> => {
        await ctx.delay(0);
        throw new RuntimeError('ENGINE_FAILED', 'engine exploded', { retryable: true });
      },
    };
    runtime.registerEngine(failing);
    const run = runtime.submit(simSubmission());
    await waitFor(() => runtime.getRun(run.runId)?.status === 'failed');
    const failed = runtime.getRun(run.runId)!;
    expect(failed.error?.code).toBe('ENGINE_FAILED');
    expect(failed.error?.message).toBe('engine exploded');
    expect(failed.error?.retryable).toBe(true);
    expect(runtime.getResult(run.runId)).toBeNull();
    expect(runtime.getEvents(run.runId).map((e) => e.type)).toContain('run.failed');
  });

  it('recovery marks interrupted (running/paused/queued) runs as FAILED — never fake-completed', async () => {
    const persistence = new MemoryPersistence();
    const runtime = createRuntime({ stepDelayMs: 10, persistence, maxConcurrency: 1 });
    const run = runtime.submit(simSubmission({ steps: 500 }));
    await waitFor(() => runtime.getRun(run.runId)?.status === 'running');
    // Simulate crash: snapshot without shutdown (state persisted as running).
    await runtime.flush();
    const persisted = JSON.parse(persistence.load() as string) as { runs: { runId: string; status: string }[] };
    expect(persisted.runs.find((r) => r.runId === run.runId)?.status).toBe('running');
    // Stop old runtime without clean transitions (detach listeners/executions by aborting a copy).
    const raw = persistence.load() as string;
    const restored = createRuntime({ stepDelayMs: 0, persistence: new MemoryPersistence(raw) });
    const recovered = restored.getRun(run.runId)!;
    expect(recovered.status).toBe('failed');
    expect(recovered.error?.code).toBe('RECOVERY_INTERRUPTED');
    expect(recovered.error?.retryable).toBe(true);
    expect(recovered.finishedAt).not.toBeNull();
    expect(restored.getResult(run.runId)).toBeNull();
    const types = restored.getEvents(run.runId).map((e) => e.type);
    expect(types).toContain('run.recovered');
    expect(types).not.toContain('run.completed');
    expect(restored.snapshot().recoveredRunIds).toContain(run.runId);
    // runtime-level recovered event
    expect(restored.getEvents('').map((e) => e.type)).toContain('runtime.recovered');
    // clean up the original runtime
    await runtime.shutdown();
  });

  it('recovers queued and paused runs as failed as well (never completed)', async () => {
    const persistence = new MemoryPersistence();
    const runtime = createRuntime({ stepDelayMs: 20, persistence, maxConcurrency: 1 });
    const pausedRun = runtime.submit(simSubmission({ steps: 100 }));
    await waitFor(() => runtime.getRun(pausedRun.runId)?.status === 'running');
    runtime.pause(pausedRun.runId);
    const queuedRun = runtime.submit(simSubmission({ steps: 2 }));
    await runtime.flush();
    const raw = persistence.load() as string;
    const restored = createRuntime({ stepDelayMs: 0, persistence: new MemoryPersistence(raw) });
    for (const id of [pausedRun.runId, queuedRun.runId]) {
      const r = restored.getRun(id)!;
      expect(['failed']).toContain(r.status);
      expect(r.error?.code).toBe('RECOVERY_INTERRUPTED');
    }
    await runtime.shutdown();
  });

  it('persisted state survives save → load round-trip with results, artifacts and events', async () => {
    const persistence = new MemoryPersistence();
    const runtime = createRuntime({ stepDelayMs: 0, persistence });
    const run = runtime.submit(simSubmission({ steps: 3 }));
    await waitFor(() => runtime.getRun(run.runId)?.status === 'completed');
    const before = runtime.snapshot();
    const raw = persistence.load() as string;
    const restored = createRuntime({ stepDelayMs: 0, persistence: new MemoryPersistence(raw) });
    expect(restored.getRun(run.runId)?.status).toBe('completed');
    expect(restored.getResult(run.runId)).toEqual(before.results[run.runId]);
    expect(restored.getArtifact(before.runs[0]!.artifacts[0]!)).toEqual(before.artifacts[before.runs[0]!.artifacts[0]!]);
    expect(restored.getEvents(run.runId).length).toBe(before.events.length);
    expect(restored.getLogs(run.runId).length).toBe(before.logs.length);
    // new events after restore get fresh, non-colliding ids
    const run2 = restored.submit(simSubmission({ steps: 2 }));
    await waitFor(() => restored.getRun(run2.runId)?.status === 'completed');
    const allIds = restored.getEvents().map((e) => e.eventId);
    expect(new Set(allIds).size).toBe(allIds.length);
  });

  it('corrupt persisted state is discarded safely (no crash) and disclosed via runtime event', () => {
    const persistence = new MemoryPersistence('{ not json');
    const runtime = createRuntime({ stepDelayMs: 0, persistence });
    expect(runtime.listRuns()).toEqual([]);
    const ev = runtime.getEvents('').filter((e) => e.type === 'runtime.recovered');
    expect(ev.length).toBe(1);
    expect(ev[0]?.data?.discarded).toBe(true);
    // wrong schema version also discarded
    const p2 = new MemoryPersistence(JSON.stringify({ schemaVersion: 99, runs: [] }));
    const r2 = createRuntime({ stepDelayMs: 0, persistence: p2 });
    expect(r2.listRuns()).toEqual([]);
    expect(r2.getEvents('').length).toBeGreaterThan(0);
  });

  it('shutdown aborts active runs without marking them completed; recovery handles them', async () => {
    const persistence = new MemoryPersistence();
    const runtime = createRuntime({ stepDelayMs: 15, persistence, maxConcurrency: 1 });
    const run = runtime.submit(simSubmission({ steps: 100 }));
    await waitFor(() => runtime.getRun(run.runId)?.status === 'running');
    await runtime.shutdown();
    // status remains running (for recovery) and no completed event was emitted
    const types = runtime.getEvents(run.runId).map((e) => e.type);
    expect(types).not.toContain('run.completed');
    expect(runtime.getRun(run.runId)!.status).toBe('running');
    const raw = persistence.load() as string;
    const restored = createRuntime({ stepDelayMs: 0, persistence: new MemoryPersistence(raw) });
    expect(restored.getRun(run.runId)!.status).toBe('failed');
    expect(restored.getRun(run.runId)!.error?.code).toBe('RECOVERY_INTERRUPTED');
  });

  it('a run cancelled mid-way does not emit a result; a resubmitted identical task runs fresh', async () => {
    const runtime = createRuntime({ stepDelayMs: 8 });
    const run = runtime.submit(simSubmission({ steps: 100 }));
    await waitFor(() => runtime.getRun(run.runId)?.status === 'running');
    await runtime.cancel(run.runId);
    expect(runtime.getResult(run.runId)).toBeNull();
    const retry = runtime.submit(simSubmission({ steps: 100 }));
    expect(retry.runId).not.toBe(run.runId); // key freed after terminal
    await runtime.cancel(retry.runId);
  });
});
