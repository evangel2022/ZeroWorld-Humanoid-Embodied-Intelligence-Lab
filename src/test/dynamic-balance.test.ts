import { describe, expect, it } from 'vitest';
import {
  createMujocoPhysicsEngine,
  createRuntime,
  validateSimulationConfig,
  type SimulationSubmission,
} from '../core';
import type { SimulationConfigDomain } from '../core/types';
import { defaultEnvironmentConfig } from '../lib/data';
import {
  Q_C,
  PELVIS_LOCAL,
  mujocoToThree,
  mujocoOrientationToThree,
  qRotate,
  rootPoseFromPelvis,
  rootQuaternionFromPelvis,
  quatToEulerDeg,
  type QuatWXYZ,
} from '../lib/physicsSync';

/**
 * DSH-ZW-DYNAMIC-BALANCE-001 · contract tests (fast, no bridge):
 *  - schema: dynamic-balance scenario, controller, synthetic-sensor options, stepping
 *  - P4 pose math: MuJoCo (x,y,z) -> three (x,z,-y); pelvis -> GLB root pose (root = C·R_pelvis)
 *  - adapter (fake bridge): start payload carries sensor + stepping; result maps the
 *    dynamicBalance summary + sensor echo + assistApplied=false; a fallen outcome is
 *    completed & reported as fallen.
 */

const JOINT_NAMES = ['left_hip_yaw', 'left_hip_roll', 'left_hip_pitch', 'left_knee', 'left_ankle', 'right_hip_yaw', 'right_hip_roll', 'right_hip_pitch', 'right_knee', 'right_ankle', 'torso', 'left_shoulder_pitch', 'left_shoulder_roll', 'left_shoulder_yaw', 'left_elbow', 'right_shoulder_pitch', 'right_shoulder_roll', 'right_shoulder_yaw', 'right_elbow'];

function dynCfg(over: Partial<NonNullable<SimulationConfigDomain['physics']>> = {}): SimulationConfigDomain {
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
    physics: { mode: 'real-physics', scenario: 'dynamic-balance', seconds: 1.0, controller: 'dynamic-balance', ...over },
  };
}
const submission = (over: Partial<NonNullable<SimulationConfigDomain['physics']>> = {}): SimulationSubmission => ({
  kind: 'simulation',
  engineId: 'mujoco-physics',
  simulation: dynCfg(over),
});

describe('Dynamic balance — schema validation', () => {
  it('accepts dynamic-balance with controller, sensor options, stepping and perturbations', () => {
    const res = validateSimulationConfig(dynCfg({
      sensor: { noiseScale: 1, latencyMs: 20, seed: 7, fault: { type: 'accel_bias_step', tStart: 3, tEnd: 5 } },
      stepping: true,
      perturbations: [{ tStart: 2.0, duration: 0.1, fx: 150, fy: 0 }],
    }));
    expect(res.ok).toBe(true);
  });
  it('accepts dynamic-balance without sensor / stepping (defaults apply) and with a contact-dropout fault', () => {
    expect(validateSimulationConfig(dynCfg()).ok).toBe(true);
    expect(validateSimulationConfig(dynCfg({ sensor: { fault: { type: 'contact_dropout', tStart: 3, tEnd: 5 } } })).ok).toBe(true);
  });
  it('rejects dynamic-balance with a non-dynamic-balance controller', () => {
    expect(validateSimulationConfig(dynCfg({ controller: 'gantry-pd' })).ok).toBe(false);
    expect(validateSimulationConfig(dynCfg({ controller: 'balance-pd' })).ok).toBe(false);
  });
  it('rejects out-of-range sensor options / bad fault types', () => {
    expect(validateSimulationConfig(dynCfg({ sensor: { latencyMs: 999 } })).ok).toBe(false);
    expect(validateSimulationConfig(dynCfg({ sensor: { noiseScale: 99 } })).ok).toBe(false);
    expect(validateSimulationConfig(dynCfg({ sensor: { fault: { type: 'bogus' as never, tStart: 1, tEnd: 2 } } })).ok).toBe(false);
    expect(validateSimulationConfig(dynCfg({ sensor: { fault: { type: 'nan', tStart: 0.1, tEnd: 0.05 } } })).ok).toBe(false);
  });
  it('rejects sensor / stepping options outside the dynamic-balance scenario', () => {
    const fs: SimulationConfigDomain = { ...dynCfg(), physics: { mode: 'real-physics', scenario: 'free-stand', seconds: 1, controller: 'balance-pd', sensor: { latencyMs: 20 } } };
    expect(validateSimulationConfig(fs).ok).toBe(false);
  });
  it('rejects non-boolean stepping', () => {
    expect(validateSimulationConfig(dynCfg({ stepping: 'yes' as unknown as boolean })).ok).toBe(false);
  });
});

describe('P4 — MuJoCo ↔ three pose conversion', () => {
  it('maps MuJoCo world (x,y,z) to three (x,z,-y)', () => {
    expect(mujocoToThree([1, 2, 3])).toEqual([1, 3, -2]);
    const up = mujocoToThree([0, 0, 1.06]);
    expect(up[0]).toBeCloseTo(0, 9);
    expect(up[1]).toBeCloseTo(1.06, 9);
    expect(up[2]).toBeCloseTo(0, 9);
  });
  it('Q_C is a rotation about +X by -90° (maps y -> -z, z -> y)', () => {
    const y = qRotate(Q_C, [0, 1, 0]);
    expect(y[0]).toBeCloseTo(0, 9);
    expect(y[1]).toBeCloseTo(0, 9);
    expect(y[2]).toBeCloseTo(-1, 9);
    const z = qRotate(Q_C, [0, 0, 1]);
    expect(z[1]).toBeCloseTo(1, 6);
    expect(z[2]).toBeCloseTo(0, 6);
  });
  it('GLB rest pelvis (0, 0, 1.06) → root at origin with orientation Q_C', () => {
    const p = rootPoseFromPelvis([0, 0, 1.06], [1, 0, 0, 0]);
    expect(p.position[0]).toBeCloseTo(0, 6);
    expect(p.position[1]).toBeCloseTo(0, 6);
    expect(p.position[2]).toBeCloseTo(0, 6);
    expect(p.quaternion[0]).toBeCloseTo(Q_C[0], 6);
    expect(p.quaternion[1]).toBeCloseTo(Q_C[1], 6);
  });
  it('for arbitrary pelvis poses the root pose lands the pelvis node at C·pelvisPos (incl. yaw/pitch/roll)', () => {
    const poses: { pos: [number, number, number]; quat: QuatWXYZ }[] = [
      { pos: [-0.0046, 0.0, 0.9886], quat: [0.99987, -0.00017, -0.01592, -0.00026] },
      { pos: [0.12, -0.03, 0.95], quat: quatFromEulerDeg(4, -9, 12) },
      { pos: [-0.2, 0.1, 0.6], quat: quatFromEulerDeg(40, 55, -30) },
      { pos: [0.3, -0.2, 0.7], quat: quatFromEulerDeg(120, 10, 80) },
    ];
    for (const { pos, quat } of poses) {
      const rp = rootPoseFromPelvis(pos, quat);
      const pelvisThree = [
        rp.position[0] + qRotate(rp.quaternion, PELVIS_LOCAL)[0],
        rp.position[1] + qRotate(rp.quaternion, PELVIS_LOCAL)[1],
        rp.position[2] + qRotate(rp.quaternion, PELVIS_LOCAL)[2],
      ];
      const want = mujocoToThree(pos);
      expect(pelvisThree[0]).toBeCloseTo(want[0], 5);
      expect(pelvisThree[1]).toBeCloseTo(want[1], 5);
      expect(pelvisThree[2]).toBeCloseTo(want[2], 5);
    }
  });
  it('root orientation = C · R_pelvis: a body-fixed vector rotates the same as in MuJoCo', () => {
    const q = quatFromEulerDeg(5, -12, 20);
    const rootQ = rootQuaternionFromPelvis(q);
    const v: [number, number, number] = [0.1, 0.2, 0.3];
    const got = qRotate(rootQ, v);
    const want = mujocoToThree(qRotate(q, v));
    expect(got[0]).toBeCloseTo(want[0], 6);
    expect(got[1]).toBeCloseTo(want[1], 6);
    expect(got[2]).toBeCloseTo(want[2], 6);
  });
  it('orientation change-of-basis: a pure MuJoCo pitch (about +y = left) is a rotation about three -z', () => {
    const q = quatFromEulerDeg(0, 10, 0);
    const e = quatToEulerDeg(mujocoOrientationToThree(q));
    expect(e[0]).toBeCloseTo(0, 5);
    expect(e[1]).toBeCloseTo(0, 5);
    expect(e[2]).toBeCloseTo(-10, 5);
    // and a pure MuJoCo roll (about +x = forward) stays a rotation about three +x
    const e2 = quatToEulerDeg(mujocoOrientationToThree(quatFromEulerDeg(7, 0, 0)));
    expect(e2[0]).toBeCloseTo(7, 5);
    expect(e2[1]).toBeCloseTo(0, 5);
    expect(e2[2]).toBeCloseTo(0, 5);
  });
});

function quatFromEulerDeg(rollDeg: number, pitchDeg: number, yawDeg: number): QuatWXYZ {
  const r = (rollDeg * Math.PI) / 180 / 2;
  const p = (pitchDeg * Math.PI) / 180 / 2;
  const y = (yawDeg * Math.PI) / 180 / 2;
  const cr = Math.cos(r), sr = Math.sin(r), cp = Math.cos(p), sp = Math.sin(p), cy = Math.cos(y), sy = Math.sin(y);
  return [cr * cp * cy + sr * sp * sy, sr * cp * cy - cr * sp * sy, cr * sp * cy + sr * cp * sy, cr * cp * sy - sr * sp * cy];
}

type Handler = (url: string, init?: RequestInit) => { status?: number; body: unknown };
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

const dynWire = (over: Record<string, unknown> = {}) => ({
  source: { groundTruth: 'GT', sensor: 'SYNTHETIC_SENSOR', estimate: 'ESTIMATED', controller: 'CONTROLLER_INTERNAL', result: 'GT' },
  sensor: { t: 0.02, gyro: [0.01, -0.02, 0.0], accel: [0.3, 0.0, 9.8], contacts: { left: true, right: true }, cop: [0.014, 0.001], normalForceN: 504.5, delayed: true, source: 'SYNTHETIC_SENSOR' },
  estimate: {
    t: 0.02,
    attitude: { quat: [0.99987, -0.00017, -0.01592, -0.00026], roll_deg: -0.02, pitch_deg: -1.82, yaw_deg: 0.0, yaw_observable: false },
    gyroBiasEst: [0, 0, 0], com: [0.0143, 0.0009, 0.9582], comVel: [0.0, 0.0, 0.0], pelvisPos: [-0.0046, 0, 0.9886],
    footPos: { left: [-0.0375, 0.244, 0.0688], right: [-0.0375, -0.244, 0.0688] },
    capturePoint: [0.0143, 0.0009], omega0: 3.2,
    support: { mode: 'double', contacts: { left: true, right: true }, polygon: { x_min: -0.072, x_max: 0.103, y_min: -0.249, y_max: 0.249 }, cop: [0.014, 0.001], in_support: true },
    anomaly: { degraded: false, quality: 'full', control_mode: 'full', accel_trusted: true, flags: [], samples: 2 },
    timing: { last_sample_t: 0.02, age_s: 0.0, samples: 2 },
    source: { type: 'ESTIMATED', estimator: 'mahony-attitude + stance-anchored-kinematic-com', gt_used: false },
  },
  controller: { mode: 'dynamic-balance', fsm: 'double', swingFoot: null, stepIndex: 0, phase: 0, cpRef: [0.0143, 0.0009], capturePoint: [0.0143, 0.0009], comErrorMm: [0, 0], fallen: false, fallTimeS: null, fallReason: null, saturatedSteps: 0, maxTorqueRatio: 0.8, steppingEnabled: true },
  steps: [],
  stepTriggers: [],
  ...over,
});

function dynResult(finalOver: Record<string, unknown> = {}) {
  return {
    runId: 'mujoco-9', scenario: 'dynamic-balance', controller: 'dynamic-balance', seconds: 1.0, timestep: 0.002, steps: 500,
    final: {
      simTime: 1.0, step: 500, totalSteps: 500, scenario: 'dynamic-balance', controller: 'dynamic-balance', finite: true,
      pelvis: { pos: [0.25, 0.0, 0.62], quat: [0.9, 0.0, 0.43, 0.0], eulerDeg: [0, 52.0, 0], vel: [0, 0, 0] },
      jointsDeg: Object.fromEntries(JOINT_NAMES.map((n) => [n, 0])),
      contacts: { ncon: 2, floor_contacts: 2, floor_normal_force_sum: 320.0, max_normal_force: 180.0 },
      assistForceN: [0, 0, 0], com: [0.3, 0.0, 0.62], timestep: 0.002, dynamicBalance: dynWire(), ...finalOver,
    },
    diagnostics: { initialPelvis: [0, 0, 0.9886], minPelvisZ: 0.62, maxPelvisZ: 0.99, maxContactNormalForceN: 505.0, maxAssistForceN: 0.0 },
    perturbations: [{ tStart: 0.5, duration: 0.1, fx: 250, fy: 0 }],
    dynamicBalance: {
      mode: 'dynamic-balance', outcome: 'fallen', fell: true, fallTimeS: 0.82, fallReason: 'pitch 52 deg', standTimeS: 0.82, simulatedTimeS: 1.0, steps: 500,
      stepsPlanned: 1, stepsLanded: 1, stepsSuccess: 0, stepSuccessRate: 0, maxAbsPitchDeg: 52.0, maxAbsRollDeg: 1.1, maxComSpeedMs: 0.42,
      maxCapturePointExcursionM: 0.34, minCapturePointMarginMm: -33.2, maxTorqueRatio: 1.0, saturatedSteps: 48, saturatedFraction: 0.096,
      ikFailures: 0, controllerSteps: 500, maxStepLandingErrorM: 0.031, stepTriggers: [{ t: 0.55, foot: 'left', direction: 'forward', cp: [0.12, 0.0], planned: [0.18, 0.245] }],
      stepRecords: [{ index: 1, direction: 'forward', swingFoot: 'left', tStart: 0.55, tEnd: 0.79, durationS: 0.24, plannedXY: [0.18, 0.245], actualXY: [0.15, 0.23], landingErrorM: 0.031, swingHeightM: 0.056, landedContact: true, success: false, reason: 'landed' }],
      assistForceN: 0, params: { k_cp: 1200, kp: 600 },
    },
    sensorModel: { noiseScale: 1, latencyMs: 20, seed: 7, fault: null, source: 'SYNTHETIC_SENSOR' },
    assistApplied: false,
    assistNote: 'DYNAMIC BALANCE: no virtual gantry, no fixed root, no external support',
  };
}

describe('Dynamic balance — adapter (fake bridge)', () => {
  it('start payload carries scenario/controller/sensor/stepping; result maps dynamicBalance + sensor + assistApplied=false', async () => {
    const { impl, calls } = fakeFetch((url) => {
      if (url.endsWith('/sim/start')) {
        return { body: { ok: true, runId: 'mujoco-9', totalSteps: 500, state: { simTime: 0, step: 0, totalSteps: 500, scenario: 'dynamic-balance', controller: 'dynamic-balance', finite: true, pelvis: { pos: [0, 0, 0.9886], quat: [1, 0, 0, 0], eulerDeg: [0, 0, 0], vel: [0, 0, 0] }, jointsDeg: {}, contacts: { ncon: 0, floor_contacts: 0, floor_normal_force_sum: 0, max_normal_force: 0 }, assistForceN: [0, 0, 0], com: [0.0143, 0.0009, 0.9582], timestep: 0.002, dynamicBalance: dynWire() } } };
      }
      if (url.endsWith('/sim/state')) {
        return { body: { ok: true, run: { runId: 'mujoco-9', status: 'completed', seq: 1, scenario: 'dynamic-balance', controller: 'dynamic-balance', speed: 1, totalSteps: 500, state: { simTime: 1.0, step: 500, totalSteps: 500, scenario: 'dynamic-balance', controller: 'dynamic-balance', finite: true, pelvis: { pos: [0.25, 0, 0.62], quat: [0.9, 0, 0.43, 0], eulerDeg: [0, 52, 0], vel: [0, 0, 0] }, jointsDeg: {}, contacts: { ncon: 2, floor_contacts: 2, floor_normal_force_sum: 320, max_normal_force: 180 }, assistForceN: [0, 0, 0], com: [0.3, 0, 0.62], timestep: 0.002, dynamicBalance: dynWire() }, error: null } } };
      }
      if (url.endsWith('/sim/result')) return { body: { ok: true, result: dynResult() } };
      if (url.endsWith('/health')) return { body: { ok: true, worker: { alive: true, pid: 1, mujoco: '3.3.7', python: '3.12.13', modelLoaded: true } } };
      if (url.endsWith('/sim/cancel')) return { body: { ok: true } };
      return { status: 404, body: { ok: false } };
    });
    const engine = createMujocoPhysicsEngine({ fetchImpl: impl, pollMs: 5, bridgeUrl: 'http://bridge.test' });
    const runtime = createRuntime({ stepDelayMs: 0, maxConcurrency: 2 }, [engine]);
    const run = runtime.submit(submission({
      sensor: { noiseScale: 1, latencyMs: 20, seed: 7 },
      stepping: true,
      perturbations: [{ tStart: 0.5, duration: 0.1, fx: 250, fy: 0 }],
    }));
    await waitFor(() => runtime.getRun(run.runId)?.status === 'completed');
    const startCall = calls.find((c) => c.url.endsWith('/sim/start'));
    expect(startCall?.body).toMatchObject({ scenario: 'dynamic-balance', controller: 'dynamic-balance', stepping: true, sensor: { noiseScale: 1, latencyMs: 20, seed: 7 } });
    const res = runtime.getResult(run.runId) as { label: string; summary: { physics?: { dynamicBalance?: { outcome: string; stepsPlanned: number; stepsSuccess: number; stepRecords: unknown[] }; sensor?: { source: string }; assistApplied?: boolean; assistNote: string } } };
    expect(res.label).toBe('REAL_PHYSICS_SIMULATION');
    const ph = res.summary.physics!;
    expect(ph.dynamicBalance?.outcome).toBe('fallen');
    expect(ph.dynamicBalance?.stepsPlanned).toBe(1);
    expect(ph.dynamicBalance?.stepsSuccess).toBe(0);
    expect(ph.dynamicBalance?.stepRecords.length).toBe(1);
    expect(ph.sensor?.source).toBe('SYNTHETIC_SENSOR');
    expect(ph.assistApplied).toBe(false);
    expect(ph.assistNote).toMatch(/DYNAMIC BALANCE/);
    await runtime.shutdown();
  });
});
