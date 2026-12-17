import { describe, expect, it } from 'vitest';
import { RuntimeError, createMujocoPhysicsEngine, createRuntime, type SimulationSubmission } from '../core';
import type { SimulationConfigDomain } from '../core/types';
import { defaultEnvironmentConfig } from '../lib/data';

/**
 * DSH-ZW-REAL-SIMULATION-001 · Real physics adapter contract tests (fake bridge fetch).
 * Covers: validate, real-physics label (never MOCK), start/poll/complete, bridge
 * unavailable → ENGINE_FAILED, worker exit → failed, cancel, pause/resume, state
 * mismatch, missing result, invalid (non-finite) final state, runtime dispatch by
 * engineId while the mock engine remains the default for kind 'simulation'.
 */

function simCfg(over: Partial<SimulationConfigDomain['physics']> = {}): SimulationConfigDomain {
  return {
    robotId: 'zw-h1',
    envId: null,
    env: defaultEnvironmentConfig(),
    taskId: 'flat-locomotion',
    camera: 'iso',
    zoom: 1,
    showGrid: true,
    showLabels: false,
    seed: 1,
    steps: 10,
    stepIntervalMs: 0,
    physics: { mode: 'real-physics', scenario: 'stand', seconds: 0.2, controller: 'gantry-pd', ...over },
  };
}
const submission = (over: Partial<SimulationConfigDomain['physics']> = {}, engineId = 'mujoco-physics'): SimulationSubmission => ({
  kind: 'simulation',
  engineId,
  simulation: simCfg(over),
});
/** A mock simulation config (no physics block) — must be handled by the mock engine, never the real one. */
function mockSimCfg(): SimulationConfigDomain {
  return { robotId: 'zw-h1', envId: null, env: defaultEnvironmentConfig(), taskId: 'flat-locomotion', camera: 'iso', zoom: 1, showGrid: true, showLabels: false, seed: 1, steps: 10, stepIntervalMs: 0 };
}

const state = (step: number, total: number, over: Record<string, unknown> = {}) => ({
  simTime: step * 0.002,
  step,
  totalSteps: total,
  scenario: 'stand',
  controller: 'gantry-pd',
  finite: true,
  pelvis: { pos: [0, 0, 0.9934], quat: [1, 0, 0, 0], eulerDeg: [0, 0, 0], vel: [0, 0, 0] },
  jointsDeg: Object.fromEntries(['left_hip_yaw', 'left_hip_roll', 'left_hip_pitch', 'left_knee', 'left_ankle', 'right_hip_yaw', 'right_hip_roll', 'right_hip_pitch', 'right_knee', 'right_ankle', 'torso', 'left_shoulder_pitch', 'left_shoulder_roll', 'left_shoulder_yaw', 'left_elbow', 'right_shoulder_pitch', 'right_shoulder_roll', 'right_shoulder_yaw', 'right_elbow'].map((n) => [n, 0])),
  contacts: { ncon: 8, floor_contacts: 8, floor_normal_force_sum: 489.9, max_normal_force: 200 },
  assistForceN: [0, 0, 15],
  com: [0.02, 0, 0.96],
  timestep: 0.002,
  ...over,
});

type Handler = (url: string, init?: RequestInit) => { status?: number; body: unknown };

/** Minimal fake fetch routing by path; records calls. No real network. */
function fakeFetch(handler: Handler) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method: init?.method ?? 'GET', body });
    const r = handler(url, init);
    return { ok: (r.status ?? 200) >= 200 && (r.status ?? 200) < 300, status: r.status ?? 200, json: async () => r.body } as unknown as Response;
  }) as unknown as typeof fetch;
  return { impl, calls };
}

async function waitFor(pred: () => boolean, timeoutMs = 5000): Promise<void> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('waitFor timed out');
}

function runtimeWith(engine: ReturnType<typeof createMujocoPhysicsEngine>) {
  return createRuntime({ stepDelayMs: 0, persistence: undefined, maxConcurrency: 1, autoStart: true }, [engine]);
}

describe('Real physics adapter — contract & dispatch', () => {
  it('validate accepts a real-physics simulation submission and rejects missing/invalid physics', () => {
    const eng = createMujocoPhysicsEngine();
    const ok = eng.validate(submission());
    expect(ok.kind).toBe('simulation');
    expect(ok.simulation.physics?.mode).toBe('real-physics');
    // mock submission has no physics block → rejected by the real engine
    expect(() => eng.validate({ kind: 'simulation', engineId: 'mujoco-physics', simulation: simCfg({}) })).not.toThrow();
    expect(() => eng.validate({ kind: 'simulation', simulation: { ...simCfg(), physics: undefined } })).toThrowError(RuntimeError);
    expect(() => eng.validate({ kind: 'simulation', simulation: { ...simCfg({ seconds: 999 }) } })).toThrowError(RuntimeError);
    expect(() => eng.validate({ kind: 'training' })).toThrowError(RuntimeError);
  });

  it('capabilities declare REAL_PHYSICS_SIMULATION (mock=false) and are non-default', () => {
    const eng = createMujocoPhysicsEngine();
    expect(eng.capabilities.label).toBe('REAL_PHYSICS_SIMULATION');
    expect(eng.capabilities.mock).toBe(false);
    expect(eng.id).toBe('mujoco-physics');
    expect(eng.kind).toBe('simulation');
  });

  it('runtime: engineId "mujoco-physics" dispatches to the real engine; default kind simulation stays the MOCK engine', async () => {
    const { impl } = fakeFetch((url) => {
      if (url.endsWith('/sim/start')) return { body: { ok: true, runId: 'mujoco-1', totalSteps: 100, state: state(0, 100) } };
      if (url.endsWith('/sim/state')) return { body: { ok: true, run: { runId: 'mujoco-1', status: 'completed', seq: 1, scenario: 'stand', controller: 'gantry-pd', speed: 1, totalSteps: 100, state: state(100, 100), error: null } } };
      if (url.endsWith('/sim/result')) return { body: { ok: true, result: { runId: 'mujoco-1', scenario: 'stand', controller: 'gantry-pd', seconds: 0.2, timestep: 0.002, steps: 100, final: state(100, 100), diagnostics: { initialPelvis: [0, 0, 0.996], minPelvisZ: 0.9934, maxPelvisZ: 0.996, maxContactNormalForceN: 282.8, maxAssistForceN: 57.8 } } } };
      if (url.endsWith('/health')) return { body: { ok: true, worker: { alive: true, pid: 1, mujoco: '3.3.7', python: '3.12.13', modelLoaded: true } } };
      return { status: 404, body: { ok: false } };
    });
    const engine = createMujocoPhysicsEngine({ fetchImpl: impl, pollMs: 5, bridgeUrl: 'http://bridge.test' });
    const { createMockSimulationEngine } = await import('../core');
    const runtime = createRuntime({ stepDelayMs: 0, maxConcurrency: 2 }, [createMockSimulationEngine(), engine]);
    // default simulation submission → mock engine (label MOCK)
    const mockRun = runtime.submit({ kind: 'simulation', simulation: mockSimCfg() });
    // real physics submission → mujoco adapter
    const realRun = runtime.submit(submission(), { idempotencyKey: 'real-1' });
    expect(realRun.label).toBe('REAL_PHYSICS_SIMULATION');
    expect(realRun.engine?.id).toBe('mujoco-physics');
    expect(realRun.runId.startsWith('phys_')).toBe(true);
    await waitFor(() => runtime.getRun(realRun.runId)?.status === 'completed');
    await waitFor(() => runtime.getRun(mockRun.runId)?.status === 'completed');
    expect(runtime.getRun(mockRun.runId)?.label).toBe('MOCK');
    const res = runtime.getResult(realRun.runId) as { label: string; summary: { physics?: { engine: string; floorContacts: number; mujocoVersion: string } } };
    expect(res.label).toBe('REAL_PHYSICS_SIMULATION');
    expect(res.summary.physics?.engine).toBe('mujoco');
    expect(res.summary.physics?.floorContacts).toBe(8);
    expect(res.summary.physics?.mujocoVersion).toBe('3.3.7');
    const arts = runtime.getRun(realRun.runId)?.artifacts ?? [];
    expect(arts.length).toBe(1);
    const art = runtime.getArtifact(arts[0]!) as { label: string; hasWeights: boolean };
    expect(art.label).toBe('REAL_PHYSICS_SIMULATION');
    expect(art.hasWeights).toBe(false);
    // mock run has no physics summary
    const mres = runtime.getResult(mockRun.runId) as { summary: { physics?: unknown } };
    expect(mres.summary.physics).toBeUndefined();
    await runtime.shutdown();
  });

  it('bridge unreachable → run fails with ENGINE_FAILED (never completed, no result)', async () => {
    const engine = createMujocoPhysicsEngine({ pollMs: 5, bridgeUrl: 'http://127.0.0.1:1', fetchImpl: (async () => { throw new TypeError('fetch failed: ECONNREFUSED'); }) as unknown as typeof fetch });
    const runtime = runtimeWith(engine);
    const run = runtime.submit(submission());
    await waitFor(() => runtime.getRun(run.runId)?.status === 'failed');
    const rec = runtime.getRun(run.runId)!;
    expect(rec.error?.code).toBe('ENGINE_FAILED');
    expect(rec.error?.message).toMatch(/bridge is not reachable/i);
    expect(runtime.getResult(run.runId)).toBeNull();
    await runtime.shutdown();
  });

  it('worker exited mid-run → failed (WORKER_EXITED is not success)', async () => {
    const { impl } = fakeFetch((url) => {
      if (url.endsWith('/sim/start')) return { body: { ok: true, runId: 'mujoco-2', totalSteps: 100, state: state(0, 100) } };
      if (url.endsWith('/sim/state')) return { body: { ok: true, run: { runId: 'mujoco-2', status: 'failed', seq: 1, scenario: 'stand', controller: 'gantry-pd', speed: 1, totalSteps: 100, state: state(0, 100), error: { code: 'WORKER_EXITED', message: 'MuJoCo worker exited (code=3)' } } } };
      return { status: 404, body: { ok: false } };
    });
    const runtime = runtimeWith(createMujocoPhysicsEngine({ fetchImpl: impl, pollMs: 5 }));
    const run = runtime.submit(submission());
    await waitFor(() => runtime.getRun(run.runId)?.status === 'failed');
    expect(runtime.getRun(run.runId)?.error?.code).toBe('ENGINE_FAILED');
    expect(runtime.getRun(run.runId)?.error?.message).toMatch(/worker exited/i);
    expect(runtime.getResult(run.runId)).toBeNull();
    await runtime.shutdown();
  });

  it('cancel while running → runtime cancelled, bridge /sim/cancel called, no result', async () => {
    const { impl, calls } = fakeFetch((url) => {
      if (url.endsWith('/sim/start')) return { body: { ok: true, runId: 'mujoco-3', totalSteps: 100, state: state(0, 100) } };
      if (url.endsWith('/sim/state')) return { body: { ok: true, run: { runId: 'mujoco-3', status: 'running', seq: 1, scenario: 'stand', controller: 'gantry-pd', speed: 1, totalSteps: 100, state: state(3, 100), error: null } } };
      if (url.endsWith('/sim/cancel')) return { body: { ok: true, status: 'cancelled' } };
      return { status: 404, body: { ok: false } };
    });
    const runtime = runtimeWith(createMujocoPhysicsEngine({ fetchImpl: impl, pollMs: 20 }));
    const run = runtime.submit(submission());
    await waitFor(() => runtime.getRun(run.runId)?.status === 'running');
    await new Promise((r) => setTimeout(r, 30));
    const c = await runtime.cancel(run.runId);
    expect(c.status).toBe('cancelled');
    expect(runtime.getResult(run.runId)).toBeNull();
    expect(calls.some((c2) => c2.url.endsWith('/sim/cancel'))).toBe(true);
    await runtime.shutdown();
  });

  it('pause → bridge /sim/pause called; resume → /sim/resume called; run completes', async () => {
    let status = 'running';
    let step = 0;
    const { impl, calls } = fakeFetch((url, init) => {
      if (url.endsWith('/sim/start')) return { body: { ok: true, runId: 'mujoco-4', totalSteps: 50, state: state(0, 50) } };
      if (url.endsWith('/sim/state')) {
        if (status === 'running') step = Math.min(50, step + 2);
        return { body: { ok: true, run: { runId: 'mujoco-4', status: status === 'paused' ? 'paused' : 'running', seq: step, scenario: 'stand', controller: 'gantry-pd', speed: 1, totalSteps: 50, state: state(step, 50), error: null } } };
      }
      if (url.endsWith('/sim/pause')) { status = 'paused'; return { body: { ok: true, status: 'paused' } }; }
      if (url.endsWith('/sim/resume')) { status = 'running'; return { body: { ok: true, status: 'running' } }; }
      if (url.endsWith('/sim/cancel')) return { body: { ok: true } };
      void init;
      return { status: 404, body: { ok: false } };
    });
    // final completion: once resumed and step reached 50 → return completed
    const wrapped = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/sim/state') && status === 'running' && step >= 50) {
        return { ok: true, status: 200, json: async () => ({ ok: true, run: { runId: 'mujoco-4', status: 'completed', seq: 50, scenario: 'stand', controller: 'gantry-pd', speed: 1, totalSteps: 50, state: state(50, 50), error: null } }) } as unknown as Response;
      }
      if (url.endsWith('/sim/result')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, result: { runId: 'mujoco-4', scenario: 'stand', controller: 'gantry-pd', seconds: 0.1, timestep: 0.002, steps: 50, final: state(50, 50), diagnostics: { initialPelvis: [0, 0, 0.996], minPelvisZ: 0.993, maxPelvisZ: 0.996, maxContactNormalForceN: 100, maxAssistForceN: 20 } } }) } as unknown as Response;
      }
      return impl(input, init);
    }) as unknown as typeof fetch;
    const runtime = runtimeWith(createMujocoPhysicsEngine({ fetchImpl: wrapped, pollMs: 20 }));
    const run = runtime.submit(submission());
    await waitFor(() => runtime.getRun(run.runId)?.status === 'running');
    await new Promise((r) => setTimeout(r, 60));
    runtime.pause(run.runId);
    await new Promise((r) => setTimeout(r, 120));
    expect(calls.some((c) => c.url.endsWith('/sim/pause'))).toBe(true);
    expect(runtime.getRun(run.runId)?.status).toBe('paused');
    runtime.resume(run.runId);
    await waitFor(() => runtime.getRun(run.runId)?.status === 'completed', 5000);
    expect(calls.some((c) => c.url.endsWith('/sim/resume'))).toBe(true);
    expect(runtime.getRun(run.runId)?.label).toBe('REAL_PHYSICS_SIMULATION');
    await runtime.shutdown();
  });

  it('a mismatched runId from the bridge fails the run instead of reporting a wrong result', async () => {
    const { impl } = fakeFetch((url) => {
      if (url.endsWith('/sim/start')) return { body: { ok: true, runId: 'mujoco-5', totalSteps: 50, state: state(0, 50) } };
      if (url.endsWith('/sim/state')) return { body: { ok: true, run: { runId: 'mujoco-OTHER', status: 'completed', seq: 1, scenario: 'stand', controller: 'gantry-pd', speed: 1, totalSteps: 50, state: state(50, 50), error: null } } };
      return { status: 404, body: { ok: false } };
    });
    const runtime = runtimeWith(createMujocoPhysicsEngine({ fetchImpl: impl, pollMs: 5 }));
    const run = runtime.submit(submission());
    await waitFor(() => runtime.getRun(run.runId)?.status === 'failed');
    expect(runtime.getRun(run.runId)?.error?.message).toMatch(/different run/i);
    expect(runtime.getResult(run.runId)).toBeNull();
    await runtime.shutdown();
  });

  it('non-finite final state (numerical instability) → failed, not completed', async () => {
    const { impl } = fakeFetch((url) => {
      if (url.endsWith('/sim/start')) return { body: { ok: true, runId: 'mujoco-6', totalSteps: 50, state: state(0, 50) } };
      if (url.endsWith('/sim/state')) return { body: { ok: true, run: { runId: 'mujoco-6', status: 'completed', seq: 1, scenario: 'stand', controller: 'gantry-pd', speed: 1, totalSteps: 50, state: state(50, 50, { finite: false }), error: null } } };
      if (url.endsWith('/sim/result')) return { body: { ok: true, result: { runId: 'mujoco-6', scenario: 'stand', controller: 'gantry-pd', seconds: 0.1, timestep: 0.002, steps: 50, final: state(50, 50, { finite: false }), diagnostics: { initialPelvis: [0, 0, 0.996], minPelvisZ: 0.99, maxPelvisZ: 0.996, maxContactNormalForceN: 1, maxAssistForceN: 1 } } } };
      return { status: 404, body: { ok: false } };
    });
    const runtime = runtimeWith(createMujocoPhysicsEngine({ fetchImpl: impl, pollMs: 5 }));
    const run = runtime.submit(submission());
    await waitFor(() => runtime.getRun(run.runId)?.status === 'failed');
    expect(runtime.getRun(run.runId)?.error?.message).toMatch(/non-finite/i);
    expect(runtime.getResult(run.runId)).toBeNull();
    await runtime.shutdown();
  });

  it('bridge 503 (worker not running) → failed with retryable ENGINE_FAILED', async () => {
    const { impl } = fakeFetch(() => ({ status: 503, body: { ok: false, error: 'WORKER_NOT_RUNNING', message: 'MuJoCo worker is not running.' } }));
    const runtime = runtimeWith(createMujocoPhysicsEngine({ fetchImpl: impl, pollMs: 5 }));
    const run = runtime.submit(submission());
    await waitFor(() => runtime.getRun(run.runId)?.status === 'failed');
    expect(runtime.getRun(run.runId)?.error?.code).toBe('ENGINE_FAILED');
    expect(runtime.getRun(run.runId)?.error?.retryable).toBe(true);
    await runtime.shutdown();
  });
});
