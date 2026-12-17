import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  createMujocoPhysicsEngine,
  createRuntime,
  validateSimulationConfig,
  type SimulationSubmission,
} from '../core';
import type { SimulationConfigDomain } from '../core/types';
import { defaultEnvironmentConfig } from '../lib/data';

/**
 * DSH-ZW-FREE-STANDING-001 · free-standing controller contract tests.
 *  - schema: free-stand scenario / balance-pd controller / perturbation validation
 *  - adapter (fake bridge): start request carries balance-pd + perturbations;
 *    result maps freeStand summary + assistApplied=false; a FALLEN outcome is a
 *    completed run whose result says fallen (never hidden, never labelled standing)
 *  - integration (real bridge + MuJoCo): free-stand stands; +400 N push falls and
 *    is reported as fallen with a fall time; assist is zero.
 */

const ROOT = process.cwd();
const PY = join(ROOT, '.venv-mujoco', 'Scripts', 'python.exe');
const BRIDGE = join(ROOT, 'simulation', 'worker_bridge.mjs');
const hasVenv = existsSync(PY);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function freeStandCfg(over: Partial<NonNullable<SimulationConfigDomain['physics']>> = {}): SimulationConfigDomain {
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
    physics: { mode: 'real-physics', scenario: 'free-stand', seconds: 0.6, controller: 'balance-pd', ...over },
  };
}
const submission = (over: Partial<NonNullable<SimulationConfigDomain['physics']>> = {}, engineId = 'mujoco-physics'): SimulationSubmission => ({
  kind: 'simulation',
  engineId,
  simulation: freeStandCfg(over),
});

describe('Free standing — schema validation', () => {
  it('accepts scenario free-stand with balance-pd and a valid perturbation list', () => {
    const res = validateSimulationConfig(freeStandCfg({ perturbations: [{ tStart: 1.0, duration: 0.1, fx: 150, fy: 0 }] }));
    expect(res.ok).toBe(true);
  });
  it('accepts free-stand with controller none (no-control baseline) and without controller', () => {
    expect(validateSimulationConfig(freeStandCfg({ controller: 'none' })).ok).toBe(true);
    const noCtrl = freeStandCfg();
    delete (noCtrl.physics as { controller?: string }).controller;
    expect(validateSimulationConfig(noCtrl).ok).toBe(true);
  });
  it('rejects free-stand with a legacy gantry controller', () => {
    const res = validateSimulationConfig(freeStandCfg({ controller: 'gantry-pd' }));
    expect(res.ok).toBe(false);
  });
  it('rejects invalid perturbation values (too large, bad duration, too many, non-finite)', () => {
    expect(validateSimulationConfig(freeStandCfg({ perturbations: [{ tStart: 1, duration: 0.1, fx: 5000, fy: 0 }] })).ok).toBe(false);
    expect(validateSimulationConfig(freeStandCfg({ perturbations: [{ tStart: 1, duration: 0.0, fx: 0, fy: 0 }] })).ok).toBe(false);
    expect(validateSimulationConfig(freeStandCfg({ perturbations: Array.from({ length: 21 }, () => ({ tStart: 1, duration: 0.1, fx: 10, fy: 0 })) })).ok).toBe(false);
  });
});

type Handler = (url: string, init?: RequestInit) => { status?: number; body: unknown };
function fakeFetch(handler: Handler) {
  const calls: { url: string; method: string; body: Record<string, unknown> | undefined }[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    calls.push({ url, method: init?.method ?? 'GET', body });
    const r = handler(url, init);
    return { ok: (r.status ?? 200) >= 200 && (r.status ?? 200) < 300, status: r.status ?? 200, json: async () => r.body } as unknown as Response;
  }) as unknown as typeof fetch;
  return { impl, calls };
}
async function waitFor(pred: () => boolean, timeoutMs = 8000): Promise<void> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (pred()) return;
    await sleep(10);
  }
  throw new Error('waitFor timed out');
}

function bridgeState(over: Record<string, unknown> = {}) {
  return {
    simTime: 0.6, step: 300, totalSteps: 300, scenario: 'free-stand', controller: 'balance-pd', finite: true,
    pelvis: { pos: [0, 0, 0.99], quat: [1, 0, 0, 0], eulerDeg: [0, -1.8, 0], vel: [0, 0, 0] },
    jointsDeg: Object.fromEntries(['left_hip_yaw', 'left_hip_roll', 'left_hip_pitch', 'left_knee', 'left_ankle', 'right_hip_yaw', 'right_hip_roll', 'right_hip_pitch', 'right_knee', 'right_ankle', 'torso', 'left_shoulder_pitch', 'left_shoulder_roll', 'left_shoulder_yaw', 'left_elbow', 'right_shoulder_pitch', 'right_shoulder_roll', 'right_shoulder_yaw', 'right_elbow'].map((n) => [n, 0])),
    contacts: { ncon: 8, floor_contacts: 8, floor_normal_force_sum: 500, max_normal_force: 200 },
    assistForceN: [0, 0, 0], com: [0.016, 0.001, 0.96], timestep: 0.002,
    balance: {
      roll_deg: 0.02, pitch_deg: -1.8, yaw_deg: 0, pitch_rate: 0, roll_rate: 0, com: [0.016, 0.001, 0.96], com_vx: 0, com_vy: 0,
      com_dev_x_mm: -3, com_dev_y_mm: 0, com_ref_x: 0.019, com_ref_y: 0.001,
      support: { contacts: 8, cx: 0.016, cy: 0, x_min: -0.07, x_max: 0.103, y_min: -0.22, y_max: 0.22 },
      cop_x: 0.016, cop_y: 0, margin_x_mm: 84, margin_y_mm: 220, in_support: true, half_x_m: 0.087, half_y_m: 0.22, pelvis_z: 0.99,
      controller: { mode: 'balance-pd', fallen: false, fall_time_s: null as number | null, fall_reason: null as string | null, unstable_warn: false, warn_time_s: null as number | null, saturated_steps: 0, vel_limited_steps: 0, max_torque_ratio: 0.97, ankle_torque_nm: 13, assist_force_n: 0 },
    },
    perturbation: { active: false, forceN: [0, 0, 0], count: 0, activeCount: 0, assistNote: 'external push input' },
    ...over,
  };
}
function freeStandSummary(over: Record<string, unknown> = {}) {
  return {
    outcome: 'standing', fell: false, fallTimeS: null, fallReason: null, unstableWarn: false, warnTimeS: null,
    standTimeS: 0.6, simulatedTimeS: 0.6, steps: 300, maxAbsPitchDeg: 1.85, maxAbsRollDeg: 0.02, maxComDeviationMm: 5.3,
    minSupportMarginMm: 83.4, maxAnkleTorqueNm: 39.1, maxTorqueRatio: 0.978, saturatedSteps: 0, velLimitedSteps: 0, assistForceN: 0,
    ...over,
  };
}

describe('Free standing — adapter (fake bridge)', () => {
  it('sends scenario free-stand + controller balance-pd + perturbations; result carries freeStand summary and assistApplied=false', async () => {
    const fs = freeStandSummary();
    const { impl, calls } = fakeFetch((url) => {
      if (url.endsWith('/sim/start')) return { body: { ok: true, runId: 'mujoco-fs-1', totalSteps: 300, scenario: 'free-stand', controller: 'balance-pd' } };
      if (url.endsWith('/sim/state')) return { body: { ok: true, run: { runId: 'mujoco-fs-1', status: 'completed', seq: 1, scenario: 'free-stand', controller: 'balance-pd', speed: 1, totalSteps: 300, state: bridgeState(), error: null } } };
      if (url.endsWith('/sim/result')) return { body: { ok: true, result: { runId: 'mujoco-fs-1', scenario: 'free-stand', controller: 'balance-pd', seconds: 0.6, timestep: 0.002, steps: 300, final: bridgeState(), diagnostics: { initialPelvis: [0, 0, 0.99], minPelvisZ: 0.989, maxPelvisZ: 0.99, maxContactNormalForceN: 200, maxAssistForceN: 0 }, freeStand: fs, assistApplied: false, perturbations: [{ tStart: 1.0, duration: 0.1, fx: 150, fy: 0 }] } } };
      if (url.endsWith('/health')) return { body: { ok: true, worker: { alive: true, pid: 1, mujoco: '3.3.7', python: '3.12.13', modelLoaded: true } } };
      return { status: 404, body: { ok: false } };
    });
    const rt = createRuntime({ stepDelayMs: 0, maxConcurrency: 2 }, [createMujocoPhysicsEngine({ fetchImpl: impl, pollMs: 5 })]);
    const rec = rt.submit(submission({ perturbations: [{ tStart: 1.0, duration: 0.1, fx: 150, fy: 0 }] }), { idempotencyKey: 'fs-1' });
    expect(rec.label).toBe('REAL_PHYSICS_SIMULATION');
    await waitFor(() => rt.getRun(rec.runId)?.status === 'completed');
    const startCall = calls.find((c) => c.url.endsWith('/sim/start'));
    expect(startCall?.body?.scenario).toBe('free-stand');
    expect(startCall?.body?.controller).toBe('balance-pd');
    expect(startCall?.body?.perturbations).toEqual([{ tStart: 1.0, duration: 0.1, fx: 150, fy: 0 }]);
    const res = rt.getResult(rec.runId) as { label: string; notes: string; summary: { physics: { freeStand: { outcome: string; standTimeS: number; maxAbsPitchDeg: number; assistForceN: number }; assistApplied: boolean; perturbations: unknown[]; controller: string } } };
    expect(res.label).toBe('REAL_PHYSICS_SIMULATION');
    expect(res.summary.physics.controller).toBe('balance-pd');
    expect(res.summary.physics.assistApplied).toBe(false);
    expect(res.summary.physics.freeStand.outcome).toBe('standing');
    expect(res.summary.physics.freeStand.maxAbsPitchDeg).toBe(1.85);
    expect(res.summary.physics.freeStand.assistForceN).toBe(0);
    expect(res.summary.physics.perturbations).toHaveLength(1);
    expect(res.notes).toMatch(/free standing/i);
    expect(res.notes).toMatch(/outcome: standing/);
    await rt.shutdown();
  });

  it('a FALLEN outcome completes the run but the result is explicitly "fallen" with the fall time (never reported as standing)', async () => {
    const fs = freeStandSummary({ outcome: 'fallen', fell: true, fallTimeS: 3.71, fallReason: 'pitch 30.2 deg > 30.0 deg', standTimeS: 3.71, maxAbsPitchDeg: 89.9 });
    const fallenState = bridgeState();
    fallenState.balance.controller.fallen = true;
    fallenState.balance.controller.fall_time_s = 3.71;
    fallenState.balance.controller.fall_reason = 'pitch 30.2 deg > 30.0 deg';
    const { impl } = fakeFetch((url) => {
      if (url.endsWith('/sim/start')) return { body: { ok: true, runId: 'mujoco-fs-2', totalSteps: 300, scenario: 'free-stand', controller: 'balance-pd' } };
      if (url.endsWith('/sim/state')) return { body: { ok: true, run: { runId: 'mujoco-fs-2', status: 'completed', seq: 1, scenario: 'free-stand', controller: 'balance-pd', speed: 1, totalSteps: 300, state: fallenState, error: null } } };
      if (url.endsWith('/sim/result')) return { body: { ok: true, result: { runId: 'mujoco-fs-2', scenario: 'free-stand', controller: 'balance-pd', seconds: 0.6, timestep: 0.002, steps: 300, final: fallenState, diagnostics: { initialPelvis: [0, 0, 0.99], minPelvisZ: 0.1, maxPelvisZ: 0.995, maxContactNormalForceN: 5000, maxAssistForceN: 0 }, freeStand: fs, assistApplied: false, perturbations: [] } } };
      if (url.endsWith('/health')) return { body: { ok: true, worker: { alive: true, pid: 1, mujoco: '3.3.7', python: '3.12.13', modelLoaded: true } } };
      return { status: 404, body: { ok: false } };
    });
    const rt = createRuntime({ stepDelayMs: 0, maxConcurrency: 2 }, [createMujocoPhysicsEngine({ fetchImpl: impl, pollMs: 5 })]);
    const rec = rt.submit(submission({ perturbations: [{ tStart: 1.0, duration: 0.1, fx: 400, fy: 0 }] }), { idempotencyKey: 'fs-2' });
    await waitFor(() => rt.getRun(rec.runId)?.status === 'completed');
    const res = rt.getResult(rec.runId) as { notes: string; summary: { physics: { freeStand: { outcome: string; fell: boolean; fallTimeS: number; fallReason: string; standTimeS: number } } } };
    expect(res.summary.physics.freeStand.outcome).toBe('fallen');
    expect(res.summary.physics.freeStand.fell).toBe(true);
    expect(res.summary.physics.freeStand.fallTimeS).toBe(3.71);
    expect(res.summary.physics.freeStand.fallReason).toMatch(/pitch/);
    expect(res.notes).toMatch(/outcome: fallen/);
    expect(res.notes).toMatch(/fell at 3.71s/);
    await rt.shutdown();
  });
});

describe.skipIf(!hasVenv)('Free standing — integration (real bridge + MuJoCo)', () => {
  const PORT = 8797;
  const BASE = `http://127.0.0.1:${PORT}`;
  let bridge: ChildProcess | null = null;
  beforeAll(async () => {
    bridge = spawn(process.execPath, [BRIDGE], { cwd: ROOT, env: { ...process.env, ZW_SIM_PORT: String(PORT), ZW_SIM_TICK_MS: '40' }, stdio: 'ignore', windowsHide: true });
    const t0 = Date.now();
    while (Date.now() - t0 < 20000) {
      try {
        const r = await fetch(`${BASE}/health`);
        if (r.ok) {
          const j = (await r.json()) as { ok?: boolean };
          if (j.ok) return;
        }
      } catch { /* retry */ }
      await sleep(200);
    }
    throw new Error('bridge did not become healthy');
  }, 40000);
  afterAll(async () => {
    try { await fetch(`${BASE}/shutdown`, { method: 'POST' }); } catch { /* ignore */ }
    await sleep(400);
    try { bridge?.kill(); } catch { /* ignore */ }
  });
  function rt() {
    return createRuntime({ stepDelayMs: 0, maxConcurrency: 1, autoStart: true }, [createMujocoPhysicsEngine({ bridgeUrl: BASE, pollMs: 40 })]);
  }

  it('free-stand (no perturbation) → completed, outcome standing, assist 0, pitch small, CoM in support', async () => {
    const r = rt();
    const rec = r.submit(submission({ seconds: 1.5 }), { idempotencyKey: 'fs-int-stand' });
    await waitFor(() => r.getRun(rec.runId)?.status === 'completed', 30000);
    const res = r.getResult(rec.runId) as { notes: string; summary: { physics: { freeStand: { outcome: string; fell: boolean; standTimeS: number; maxAbsPitchDeg: number; maxAbsRollDeg: number; maxComDeviationMm: number; assistForceN: number; minSupportMarginMm: number | null; saturatedSteps: number }; assistApplied: boolean; floorContacts: number; floorNormalForceSumN: number } } };
    const fs = res.summary.physics.freeStand;
    expect(res.summary.physics.assistApplied).toBe(false);
    expect(fs.assistForceN).toBe(0);
    expect(fs.outcome).toBe('standing');
    expect(fs.fell).toBe(false);
    expect(fs.standTimeS).toBe(1.5);
    expect(fs.maxAbsPitchDeg).toBeLessThan(5);
    expect(fs.maxAbsRollDeg).toBeLessThan(2);
    expect(fs.maxComDeviationMm).toBeLessThan(15);
    expect(fs.minSupportMarginMm).not.toBeNull();
    expect(res.summary.physics.floorContacts).toBeGreaterThan(0);
    expect(res.notes).toMatch(/free standing/i);
    // real-physics label is unchanged
    expect((r.getResult(rec.runId) as { label: string }).label).toBe('REAL_PHYSICS_SIMULATION');
    await r.shutdown();
  }, 60000);

  it('free-stand + 150 N push (0.1 s) → recovered, outcome standing; +400 N push → outcome fallen with fall time (honest)', async () => {
    const r = rt();
    const recOk = r.submit(submission({ seconds: 2.0, perturbations: [{ tStart: 1.0, duration: 0.1, fx: 150, fy: 0 }] }), { idempotencyKey: 'fs-int-push150' });
    await waitFor(() => r.getRun(recOk.runId)?.status === 'completed', 30000);
    const resOk = r.getResult(recOk.runId) as { summary: { physics: { freeStand: { outcome: string; fell: boolean; perturbations?: unknown[] } ; perturbations: unknown[] } } };
    expect(resOk.summary.physics.freeStand.outcome).toBe('standing');
    expect(resOk.summary.physics.freeStand.fell).toBe(false);
    expect(resOk.summary.physics.perturbations).toHaveLength(1);

    const recFall = r.submit(submission({ seconds: 3.0, perturbations: [{ tStart: 1.0, duration: 0.1, fx: 400, fy: 0 }] }), { idempotencyKey: 'fs-int-push400' });
    await waitFor(() => r.getRun(recFall.runId)?.status === 'completed', 40000);
    const resFall = r.getResult(recFall.runId) as { notes: string; summary: { physics: { freeStand: { outcome: string; fell: boolean; fallTimeS: number | null; fallReason: string | null; standTimeS: number; maxAbsPitchDeg: number; assistForceN: number } ; assistApplied: boolean } } };
    expect(resFall.summary.physics.assistApplied).toBe(false);
    expect(resFall.summary.physics.freeStand.outcome).toBe('fallen');
    expect(resFall.summary.physics.freeStand.fell).toBe(true);
    expect(typeof resFall.summary.physics.freeStand.fallTimeS).toBe('number');
    expect(resFall.summary.physics.freeStand.fallTimeS!).toBeGreaterThan(1.0);
    expect(resFall.summary.physics.freeStand.fallTimeS!).toBeLessThan(3.0);
    expect(resFall.summary.physics.freeStand.standTimeS).toBe(resFall.summary.physics.freeStand.fallTimeS);
    expect(resFall.summary.physics.freeStand.fallReason).toMatch(/pitch|roll|pelvis/);
    expect(resFall.summary.physics.freeStand.assistForceN).toBe(0);
    expect(resFall.notes).toMatch(/outcome: fallen/);
    // the run is "completed" (the simulation ran to its end) but the outcome is a fall — not hidden
    expect(r.getRun(recFall.runId)?.status).toBe('completed');
    await r.shutdown();
  }, 90000);
});
