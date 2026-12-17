/* ==========================================================================
   DSH-ZW-REAL-SIMULATION-001 · Real Physics Engine Adapter (MuJoCo, CPU)

   An EngineAdapter that executes a *real* MuJoCo rigid-body simulation through
   the local worker bridge (`simulation/worker_bridge.mjs` → Python
   `simulation/mujoco_worker.py` → MuJoCo `mj_step` on CPU).

   Distinguishing labels (never mixed up with the mock engines):
     - MOCK                      : deterministic mock engines (existing)
     - REAL_PHYSICS_SIMULATION   : this engine (MuJoCo physics; real contacts,
                                   real gravity; result label is NOT 'MOCK')
     - REAL_TRAINING             : not implemented in this milestone

   The engine is registered as a non-default adapter on kind 'simulation' and
   is reached via `submission.engineId = 'mujoco-physics'`. The mock simulation
   engine stays the default for `kind: 'simulation'` submissions.

   The adapter talks HTTP to a localhost bridge only (fixed endpoints, no
   arbitrary commands). When the bridge/worker is not running, `execute` throws
   RuntimeError('ENGINE_FAILED') → the run fails (never fake-completed).
   ========================================================================== */
import { RuntimeError, type EngineAdapter, type EngineCapabilities, type EngineContext, type EngineOutput, type SimulationSubmission } from '../contracts';
import { H1_JOINT_NAMES, validateSimulationConfig, validateEnvironmentDomain, digestValue } from '../schema';
import type { DynamicBalanceSensorOptions, DynamicBalanceStepRecord, DynamicBalanceSummary, FreeStandPhysicsSummary, SimulationPhysicsController, SimulationPhysicsPerturbation, SimulationPhysicsScenario, SimulationResult } from '../types';

export const MUJOCO_ENGINE_ID = 'mujoco-physics';
export const MUJOCO_ENGINE_VERSION = '1.0.0';
export const DEFAULT_MUJOCO_BRIDGE_URL = 'http://127.0.0.1:8787';

export interface MujocoPhysicsEngineOptions {
  /** Bridge base URL (default http://127.0.0.1:8787). */
  bridgeUrl?: string;
  /** Poll interval for state updates (ms). */
  pollMs?: number;
  /** Injectable fetch (tests). */
  fetchImpl?: typeof fetch;
}

export interface MujocoBridgeHealth {
  reachable: boolean;
  ok: boolean;
  workerAlive: boolean;
  workerPid: number | null;
  mujocoVersion: string | null;
  pythonVersion: string | null;
  modelLoaded: boolean;
  modelError: string | null;
  runStatus: string | null;
  runId: string | null;
  error?: string;
}

/** Free-standing controller observation (DSH-ZW-FREE-STANDING-001). */
export interface BridgeBalanceState {
  roll_deg: number;
  pitch_deg: number;
  yaw_deg: number;
  pitch_rate: number;
  roll_rate: number;
  com: [number, number, number];
  com_vx: number;
  com_vy: number;
  com_dev_x_mm: number;
  com_dev_y_mm: number;
  com_ref_x: number;
  com_ref_y: number;
  support: { contacts: number; cx: number; cy: number; x_min: number; x_max: number; y_min: number; y_max: number } | null;
  cop_x: number | null;
  cop_y: number | null;
  margin_x_mm: number;
  margin_y_mm: number;
  in_support: boolean;
  half_x_m: number;
  half_y_m: number;
  pelvis_z: number;
  controller?: {
    mode: string;
    fallen: boolean;
    fall_time_s: number | null;
    fall_reason: string | null;
    unstable_warn: boolean;
    warn_time_s: number | null;
    saturated_steps: number;
    vel_limited_steps: number;
    max_torque_ratio: number;
    ankle_torque_nm: number;
    assist_force_n: number;
  };
}
export interface BridgePerturbationState {
  active: boolean;
  forceN: [number, number, number];
  count: number;
  activeCount: number;
  assistNote: string;
}
/** Dynamic-balance live payload (DSH-ZW-DYNAMIC-BALANCE-001): SYNTHETIC_SENSOR + ESTIMATED + CONTROLLER_INTERNAL. */
export interface BridgeDynamicBalance {
  source: { groundTruth: string; sensor: string; estimate: string; controller: string; result: string };
  sensor: {
    t: number;
    gyro: [number, number, number];
    accel: [number, number, number];
    contacts: { left: boolean; right: boolean };
    cop: [number, number] | null;
    normalForceN: number | null;
    delayed: boolean;
    fault?: unknown;
    source: string;
  } | null;
  estimate: {
    t: number;
    attitude: { quat: [number, number, number, number]; roll_deg: number; pitch_deg: number; yaw_deg: number; yaw_observable: boolean };
    gyroBiasEst: [number, number, number];
    com: [number, number, number];
    comVel: [number, number, number];
    pelvisPos: [number, number, number];
    footPos: { left: [number, number, number]; right: [number, number, number] } | null;
    capturePoint: [number, number] | null;
    omega0: number;
    support: {
      mode: string;
      contacts: { left: boolean; right: boolean };
      polygon: { x_min: number; x_max: number; y_min: number; y_max: number } | null;
      cop: [number, number] | null;
      in_support: boolean;
      footprints?: Record<string, { dx_min: number; dx_max: number; dy_min: number; dy_max: number }> | null;
    };
    anomaly: { degraded: boolean; quality: string; control_mode: string; accel_trusted: boolean; flags: string[]; accel_bad_reason?: string | null; samples: number };
    timing: { last_sample_t: number | null; age_s: number; samples: number };
    source: { type: string; estimator: string; gt_used: boolean };
  } | null;
  controller: {
    mode: string;
    fsm: string;
    swingFoot: string | null;
    stepIndex: number;
    phase: number;
    cpRef: [number, number] | null;
    capturePoint: [number, number] | null;
    comErrorMm: [number, number];
    ankleTorqueL?: number;
    ankleTorqueR?: number;
    kneeTorqueL?: number;
    hipPitchTorqueL?: number;
    hipRollTorqueL?: number;
    fallen: boolean;
    fallTimeS: number | null;
    fallReason: string | null;
    saturatedSteps?: number;
    maxTorqueRatio?: number;
    steppingEnabled?: boolean;
  } | null;
  steps: DynamicBalanceStepRecord[];
  stepTriggers: { t: number; foot: string; direction: string; cp: [number, number]; planned: [number, number] }[];
}
interface BridgeState {
  simTime: number;
  step: number;
  totalSteps: number;
  scenario: SimulationPhysicsScenario;
  controller: SimulationPhysicsController;
  finite: boolean;
  pelvis: { pos: [number, number, number]; quat: [number, number, number, number]; eulerDeg: [number, number, number]; vel: [number, number, number] };
  jointsDeg: Record<string, number>;
  jointTargetDeg?: Record<string, number> | null;
  contacts: { ncon: number; floor_contacts: number; floor_normal_force_sum: number; max_normal_force: number };
  assistForceN: [number, number, number];
  com: [number, number, number];
  timestep: number;
  balance?: BridgeBalanceState | null;
  dynamicBalance?: BridgeDynamicBalance | null;
  perturbation?: BridgePerturbationState | null;
}
interface BridgeRunState {
  runId: string;
  status: string;
  seq: number;
  scenario: string;
  controller: string;
  speed: number;
  totalSteps: number;
  state: BridgeState | null;
  error: { code: string; message: string } | null;
}
interface BridgeStateResponse {
  ok: boolean;
  run: BridgeRunState;
  logs?: { ts: string; level: string; message: string }[];
}
interface BridgeResultResponse {
  ok: boolean;
  result?: {
    runId: string;
    scenario: string;
    controller: string;
    seconds: number;
    timestep: number;
    steps: number;
    final: BridgeState;
    diagnostics: { initialPelvis: number[]; minPelvisZ: number; maxPelvisZ: number; maxContactNormalForceN: number; maxAssistForceN: number };
    freeStand?: FreeStandPhysicsSummary & { params?: Record<string, number | string> };
    dynamicBalance?: DynamicBalanceSummary & { params?: Record<string, number | string | boolean> };
    sensorModel?: DynamicBalanceSensorOptions & { source?: string };
    assistApplied?: boolean;
    assistNote?: string;
    perturbations?: SimulationPhysicsPerturbation[];
  };
  runStatus?: string;
  error?: { code: string; message: string } | null;
}

function bridgeUnreachableMessage(baseUrl: string, err: unknown): string {
  const detail = err instanceof Error ? err.message : String(err);
  return `Real physics bridge is not reachable at ${baseUrl} (${detail}). Start it with "node simulation/worker_bridge.mjs" (requires the project-local .venv-mujoco with MuJoCo). No real physics result was produced.`;
}

/** Query the bridge /health. Never throws. */
export async function mujocoBridgeHealth(bridgeUrl: string = DEFAULT_MUJOCO_BRIDGE_URL, fetchImpl: typeof fetch = fetch): Promise<MujocoBridgeHealth> {
  const base: MujocoBridgeHealth = {
    reachable: false,
    ok: false,
    workerAlive: false,
    workerPid: null,
    mujocoVersion: null,
    pythonVersion: null,
    modelLoaded: false,
    modelError: null,
    runStatus: null,
    runId: null,
  };
  try {
    // NB: no AbortSignal is passed to fetch — in jsdom (unit tests) the runtime's
    // AbortSignal is not the Node realm's, and undici rejects it. A Promise.race
    // timeout is realm-safe and sufficient for a 1.5 s health probe.
    const res = await Promise.race<Response>([
      fetchImpl(`${bridgeUrl.replace(/\/$/, '')}/health`),
      new Promise<Response>((_, reject) => setTimeout(() => reject(new Error('health probe timed out')), 1500)),
    ]);
    if (!res.ok) return { ...base, reachable: true, error: `HTTP ${res.status}` };
    const body = (await res.json()) as {
      ok?: boolean;
      worker?: { alive?: boolean; pid?: number | null; mujoco?: string | null; python?: string | null; modelLoaded?: boolean };
      modelError?: string | null;
      run?: { runId?: string | null; status?: string | null };
    };
    return {
      reachable: true,
      ok: body.ok === true,
      workerAlive: body.worker?.alive === true,
      workerPid: body.worker?.pid ?? null,
      mujocoVersion: body.worker?.mujoco ?? null,
      pythonVersion: body.worker?.python ?? null,
      modelLoaded: body.worker?.modelLoaded === true,
      modelError: body.modelError ?? null,
      runStatus: body.run?.status ?? null,
      runId: body.run?.runId ?? null,
    };
  } catch (e) {
    return { ...base, error: bridgeUnreachableMessage(bridgeUrl, e) };
  }
}

export function createMujocoPhysicsEngine(options: MujocoPhysicsEngineOptions = {}): EngineAdapter<SimulationSubmission, SimulationResult> {
  const bridgeUrl = (options.bridgeUrl ?? DEFAULT_MUJOCO_BRIDGE_URL).replace(/\/$/, '');
  const pollMs = options.pollMs ?? 100;
  const fetchImpl: typeof fetch = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  const capabilities: EngineCapabilities = {
    kind: 'simulation',
    label: 'REAL_PHYSICS_SIMULATION',
    features: ['mujoco-cpu-physics', 'real-contacts', 'gravity', 'stand', 'drop', 'joint-targets', 'worker-process', 'cancellable'],
    supportsCancel: true,
    supportsPause: true,
    supportsResume: true,
    deterministic: false, // real physics runs on wall-clock driven steps; same seed is not part of this MVP
    mock: false,
    maxConcurrency: 1,
  };

  async function post(path: string, body?: unknown): Promise<Response> {
    // No AbortSignal on fetch: the runtime's AbortSignal (jsdom realm in tests) is
    // rejected by Node's undici. Abort is honoured cooperatively via ctx.signal.aborted
    // before/after each await, plus the bridge's /sim/cancel.
    return Promise.race<Response>([
      fetchImpl(`${bridgeUrl}${path}`, {
        method: 'POST',
        headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
      new Promise<Response>((_, reject) => setTimeout(() => reject(new Error(`POST ${path} timed out`)), 10000)),
    ]);
  }

  const adapter: EngineAdapter<SimulationSubmission, SimulationResult> = {
    id: MUJOCO_ENGINE_ID,
    version: MUJOCO_ENGINE_VERSION,
    kind: 'simulation',
    capabilities,
    validate(raw: unknown): SimulationSubmission {
      if (typeof raw !== 'object' || raw === null || (raw as { kind?: unknown }).kind !== 'simulation') {
        throw new RuntimeError('INVALID_CONFIG', 'Expected a simulation submission (kind: "simulation").');
      }
      const sub = raw as SimulationSubmission;
      const res = validateSimulationConfig(sub.simulation);
      if (!res.ok) throw new RuntimeError('INVALID_CONFIG', `Invalid simulation config: ${res.errors[0]?.message ?? ''}`);
      const envRes = validateEnvironmentDomain(res.value.env);
      if (!envRes.ok) throw new RuntimeError('INVALID_CONFIG', `Environment is invalid: ${envRes.errors[0]?.message ?? ''}`);
      if (!res.value.physics || res.value.physics.mode !== 'real-physics') {
        throw new RuntimeError('INVALID_CONFIG', 'Real physics engine requires simulation.physics = { mode: "real-physics", scenario, seconds, ... }.');
      }
      return { ...sub, simulation: res.value };
    },
    async execute(config: SimulationSubmission, ctx: EngineContext, emitProgress): Promise<EngineOutput<SimulationResult, SimulationSubmission>> {
      const simCfg = config.simulation;
      const physics = simCfg.physics;
      if (!physics || physics.mode !== 'real-physics') {
        throw new RuntimeError('INVALID_CONFIG', 'Real physics engine requires simulation.physics.mode = "real-physics".');
      }
      // Let the runtime deliver a pause request before we start (no busy wait).
      if (ctx.signal.aborted) throw new RuntimeError('CANCELLED', 'Run aborted before the simulation started.');
      let started: { runId: string; totalSteps: number } | null = null;
      let bridgePaused = false;
      let lastEmittedStep = -1;
      let lastLogAt = -1;
      const cleanup = async () => {
        if (!started) return;
        try {
          await post('/sim/cancel');
        } catch {
          /* bridge may be down — nothing to cancel */
        }
      };
      try {
        // --- start the run on the bridge ---
        let startRes: Response;
        try {
          startRes = await post('/sim/start', {
            scenario: physics.scenario,
            seconds: physics.seconds,
            controller: physics.controller ?? (physics.scenario === 'drop' ? 'none' : physics.scenario === 'free-stand' ? 'balance-pd' : physics.scenario === 'dynamic-balance' ? 'dynamic-balance' : 'gantry-pd'),
            targetJointsDeg: physics.targetJointsDeg ?? null,
            speed: physics.speed ?? 1,
            perturbations: physics.perturbations ?? null,
            ...(physics.scenario === 'dynamic-balance'
              ? { ...(physics.sensor ? { sensor: physics.sensor } : {}), ...(physics.stepping !== undefined ? { stepping: physics.stepping } : {}) }
              : {}),
          });
        } catch (e) {
          if (ctx.signal.aborted) throw new RuntimeError('CANCELLED', 'Run aborted.');
          throw new RuntimeError('ENGINE_FAILED', bridgeUnreachableMessage(bridgeUrl, e), { retryable: true, detail: 'real-physics bridge unavailable' });
        }
        const startBody = (await startRes.json().catch(() => ({}))) as { ok?: boolean; runId?: string; totalSteps?: number; error?: string; message?: string };
        if (!startRes.ok || !startBody.ok || !startBody.runId) {
          throw new RuntimeError('ENGINE_FAILED', `MuJoCo bridge rejected the simulation: ${startBody.message ?? startBody.error ?? `HTTP ${startRes.status}`}`, { retryable: startRes.status >= 500 || startRes.status === 503 });
        }
        started = { runId: startBody.runId, totalSteps: Math.max(1, startBody.totalSteps ?? 1) };
        const effectiveController = physics.controller ?? (physics.scenario === 'drop' ? 'none' : physics.scenario === 'free-stand' ? 'balance-pd' : physics.scenario === 'dynamic-balance' ? 'dynamic-balance' : 'gantry-pd');
        ctx.log(
          `MuJoCo bridge accepted run ${started.runId} (scenario=${physics.scenario}, ${physics.seconds}s, controller=${effectiveController}${physics.scenario === 'free-stand' ? ' — free standing, no gantry/assist' : ''}${physics.scenario === 'dynamic-balance' ? ' — SYNTHETIC_SENSOR → independent estimator → dynamic balance controller, no gantry/assist' : ''}${physics.perturbations?.length ? `, ${physics.perturbations.length} perturbation(s)` : ''}${physics.scenario === 'dynamic-balance' && physics.sensor ? `, sensor latency ${physics.sensor.latencyMs ?? 20} ms, noise x${physics.sensor.noiseScale ?? 1}${physics.sensor.fault ? `, fault ${physics.sensor.fault.type}` : ''}` : ''}${physics.scenario === 'dynamic-balance' && physics.stepping === false ? '; stepping OFF' : ''}).`,
          'info',
        );

        // --- poll loop ---
        // `ctx.delay` is the runtime's pause gate + abort-aware wait.
        for (;;) {
          if (ctx.signal.aborted) {
            await cleanup();
            throw new RuntimeError('CANCELLED', 'Run aborted.');
          }
          if (ctx.isPaused() && !bridgePaused) {
            try { await post('/sim/pause'); } catch { /* bridge may be down; state read will fail */ }
            bridgePaused = true;
          }
          await ctx.delay(pollMs);
          if (ctx.signal.aborted) {
            await cleanup();
            throw new RuntimeError('CANCELLED', 'Run aborted.');
          }
          if (bridgePaused && !ctx.isPaused()) {
            try { await post('/sim/resume'); } catch { /* handled by state read */ }
            bridgePaused = false;
          }
          let stateRes: Response;
          try {
            stateRes = await Promise.race<Response>([
              fetchImpl(`${bridgeUrl}/sim/state`),
              new Promise<Response>((_, rej) => setTimeout(() => rej(new Error('state request timed out')), 5000)),
            ]);
          } catch (e) {
            if (ctx.signal.aborted) {
              await cleanup();
              throw new RuntimeError('CANCELLED', 'Run aborted.');
            }
            throw new RuntimeError('ENGINE_FAILED', `Lost connection to the MuJoCo bridge: ${e instanceof Error ? e.message : String(e)}`, { retryable: true });
          }
          const stateBody = (await stateRes.json().catch(() => null)) as BridgeStateResponse | null;
          if (!stateBody?.ok || !stateBody.run) {
            throw new RuntimeError('ENGINE_FAILED', 'MuJoCo bridge returned an invalid state response.', { retryable: true });
          }
          const run = stateBody.run;
          if (run.runId !== started.runId) {
            throw new RuntimeError('ENGINE_FAILED', 'MuJoCo bridge started a different run (another client?) — aborting to avoid a mismatched result.', { retryable: false });
          }
          if (run.status === 'failed') {
            throw new RuntimeError('ENGINE_FAILED', run.error?.code === 'WORKER_EXITED' ? `MuJoCo worker exited during the run: ${run.error.message}` : run.error?.message ?? 'MuJoCo simulation failed.', { retryable: run.error?.code === 'WORKER_EXITED' });
          }
          if (run.status === 'cancelled') {
            throw new RuntimeError('CANCELLED', 'MuJoCo simulation was cancelled.');
          }
          const st = run.state;
          if (st) {
            if (st.step > lastEmittedStep) {
              lastEmittedStep = st.step;
              const bal = st.balance ?? null;
              const dbal = st.dynamicBalance ?? null;
              const msg = dbal?.estimate
                ? `Dynamic balance t=${st.simTime.toFixed(2)}s · GT pitch=${st.pelvis.eulerDeg[1].toFixed(1)}° roll=${st.pelvis.eulerDeg[0].toFixed(1)}° · est pitch=${dbal.estimate.attitude.pitch_deg.toFixed(1)}° · CP=(${dbal.estimate.capturePoint?.[0]?.toFixed(3) ?? '—'}, ${dbal.estimate.capturePoint?.[1]?.toFixed(3) ?? '—'}) · quality=${dbal.estimate.anomaly.quality} · FSM=${dbal.controller?.fsm ?? '—'} · steps=${dbal.steps.length}${dbal.controller?.fallen ? ' · FALLEN' : ''}`
                : bal
                ? `Free stand t=${st.simTime.toFixed(2)}s · pitch=${bal.pitch_deg.toFixed(1)}° · roll=${bal.roll_deg.toFixed(1)}° · CoM dev=${bal.com_dev_x_mm.toFixed(1)}mm · support=${bal.support?.contacts ?? 0} contacts · ${bal.in_support ? 'in support' : 'CoM outside support'}${bal.controller?.fallen ? ' · FALLEN' : ''}`
                : `MuJoCo t=${st.simTime.toFixed(2)}s · pelvis z=${st.pelvis.pos[2].toFixed(3)} m · floor contacts=${st.contacts.floor_contacts} · normal force=${st.contacts.floor_normal_force_sum.toFixed(0)} N`;
              emitProgress(
                Math.max(1, Math.min(started.totalSteps, st.step)),
                started.totalSteps,
                msg,
                // Live real-physics state for the UI (3D viewport joint sync, readouts).
                {
                  engine: 'mujoco',
                  simTime: st.simTime,
                  step: st.step,
                  scenario: st.scenario,
                  controller: st.controller,
                  pelvis: st.pelvis,
                  jointsDeg: st.jointsDeg,
                  contacts: st.contacts,
                  assistForceN: st.assistForceN,
                  com: st.com,
                  balance: bal,
                  dynamicBalance: dbal,
                  perturbation: st.perturbation ?? null,
                },
              );
            }
            if (st.simTime - lastLogAt >= 1) {
              lastLogAt = st.simTime;
              const bal = st.balance;
              const dbal = st.dynamicBalance;
              if (dbal?.estimate) {
                const e = dbal.estimate;
                const c = dbal.controller;
                ctx.log(
                  `Dynamic balance t=${st.simTime.toFixed(2)}s step ${st.step}/${started.totalSteps}: GT pitch=${st.pelvis.eulerDeg[1].toFixed(2)}° roll=${st.pelvis.eulerDeg[0].toFixed(2)}° | est pitch=${e.attitude.pitch_deg.toFixed(2)}° roll=${e.attitude.roll_deg.toFixed(2)}° | CoM est=(${e.com[0].toFixed(3)}, ${e.com[1].toFixed(3)}) GT=(${st.com[0].toFixed(3)}, ${st.com[1].toFixed(3)}) | support=${e.support.mode} quality=${e.anomaly.quality} | FSM=${c?.fsm ?? '—'} foot=${c?.swingFoot ?? '—'} steps=${dbal.steps.length}${c?.fallen ? ' — FALLEN: ' + c.fallReason : ''}.`,
                  c?.fallen ? 'warn' : 'info',
                );
              } else if (bal) {
                ctx.log(
                  `Free stand t=${st.simTime.toFixed(2)}s step ${st.step}/${started.totalSteps}: pitch=${bal.pitch_deg.toFixed(2)}°, roll=${bal.roll_deg.toFixed(2)}°, CoM x=${bal.com[0].toFixed(3)}m (dev ${bal.com_dev_x_mm.toFixed(1)}mm), support=${bal.support?.contacts ?? 0} contacts, margin=${Math.min(bal.margin_x_mm, bal.margin_y_mm).toFixed(1)}mm, ankle=${bal.controller?.ankle_torque_nm ?? 0}Nm, assist=0N${bal.controller?.fallen ? ' — FALLEN: ' + bal.controller.fall_reason : ''}.`,
                  bal.controller?.fallen ? 'warn' : 'info',
                );
              } else {
                ctx.log(`MuJoCo t=${st.simTime.toFixed(2)}s step ${st.step}/${started.totalSteps}: pelvis z=${st.pelvis.pos[2].toFixed(3)}m, contacts=${st.contacts.floor_contacts}, floor normal force=${st.contacts.floor_normal_force_sum.toFixed(1)} N, assist=${Math.hypot(st.assistForceN[0], st.assistForceN[1], st.assistForceN[2]).toFixed(1)} N.`, 'info');
              }
            }
          }
          if (run.status === 'completed') {
            let resultRes: Response;
            try {
              resultRes = await Promise.race<Response>([
                fetchImpl(`${bridgeUrl}/sim/result`),
                new Promise<Response>((_, rej) => setTimeout(() => rej(new Error('result request timed out')), 5000)),
              ]);
            } catch (e) {
              throw new RuntimeError('ENGINE_FAILED', `Could not read the MuJoCo result: ${e instanceof Error ? e.message : String(e)}`, { retryable: true });
            }
            const resultBody = (await resultRes.json().catch(() => null)) as BridgeResultResponse | null;
            if (!resultBody?.ok || !resultBody.result) {
              throw new RuntimeError('ENGINE_FAILED', `MuJoCo bridge has no result for the completed run: ${resultBody?.error?.message ?? 'missing result'}`, { retryable: true });
            }
            const r = resultBody.result;
            if (r.runId !== started.runId) {
              throw new RuntimeError('ENGINE_FAILED', 'MuJoCo result runId mismatch.', { retryable: false });
            }
            const final = r.final;
            if (!final.finite) {
              throw new RuntimeError('ENGINE_FAILED', 'MuJoCo simulation produced a non-finite state (numerical instability).', { retryable: true });
            }
            started = null; // completed — no cancel cleanup
            const health = await mujocoBridgeHealth(bridgeUrl, fetchImpl);
            const finalJointAnglesDeg: Record<string, number> = {};
            for (const name of H1_JOINT_NAMES) finalJointAnglesDeg[name] = final.jointsDeg[name] ?? 0;
            const physicsSummary: SimulationResult['summary']['physics'] = {
              engine: 'mujoco',
              mujocoVersion: health.mujocoVersion ?? 'unknown',
              scenario: final.scenario,
              controller: final.controller,
              simulatedSeconds: r.seconds,
              timestepSeconds: r.timestep,
              steps: r.steps,
              finalPelvisPos: final.pelvis.pos,
              finalPelvisEulerDeg: final.pelvis.eulerDeg,
              floorContacts: final.contacts.floor_contacts,
              floorNormalForceSumN: final.contacts.floor_normal_force_sum,
              maxContactNormalForceN: r.diagnostics.maxContactNormalForceN,
              maxAssistForceN: r.diagnostics.maxAssistForceN,
              minPelvisZ: r.diagnostics.minPelvisZ,
              maxPelvisZ: r.diagnostics.maxPelvisZ,
              finite: final.finite,
              assistNote:
                final.controller === 'balance-pd'
                  ? 'FREE STANDING: no virtual gantry, no external support, no equality constraints (xfrc_applied = 0 except the listed disturbance pushes). Only the balance-pd joint torques act on the robot. See _audit/ZW-FREE-STANDING-001/CONTROLLER-DESIGN.md.'
                  : final.controller === 'dynamic-balance'
                    ? 'DYNAMIC BALANCE: no virtual gantry, no fixed root, no external support (xfrc_applied = 0 except the listed disturbance pushes). Torques come only from the dynamic-balance controller, which consumes SYNTHETIC_SENSOR frames through an independent state estimator (never ground truth). See _audit/ZW-DYNAMIC-BALANCE-001/CONTROLLER-DESIGN.md.'
                  : final.controller === 'gantry-pd'
                    ? 'ASSISTED stand (legacy): a virtual gantry (pelvis spring-damper) stabilises the robot; the feet carry the body weight. Not a free-standing result. See _audit/ZW-REAL-SIMULATION-001/MODEL-PARAMETERS.md.'
                    : 'No assist and no controller (free fall / contact only).',
              assistApplied: r.assistApplied ?? final.controller === 'gantry-pd',
              perturbations: r.perturbations ?? physics.perturbations ?? [],
            };
            if (r.freeStand) {
              physicsSummary.freeStand = {
                outcome: r.freeStand.outcome,
                fell: r.freeStand.fell,
                fallTimeS: r.freeStand.fallTimeS ?? null,
                fallReason: r.freeStand.fallReason ?? null,
                unstableWarn: r.freeStand.unstableWarn,
                warnTimeS: r.freeStand.warnTimeS ?? null,
                standTimeS: r.freeStand.standTimeS,
                simulatedTimeS: r.freeStand.simulatedTimeS,
                steps: r.freeStand.steps,
                maxAbsPitchDeg: r.freeStand.maxAbsPitchDeg,
                maxAbsRollDeg: r.freeStand.maxAbsRollDeg,
                maxComDeviationMm: r.freeStand.maxComDeviationMm,
                minSupportMarginMm: r.freeStand.minSupportMarginMm ?? null,
                maxAnkleTorqueNm: r.freeStand.maxAnkleTorqueNm,
                maxTorqueRatio: r.freeStand.maxTorqueRatio,
                saturatedSteps: r.freeStand.saturatedSteps,
                velLimitedSteps: r.freeStand.velLimitedSteps,
                assistForceN: r.freeStand.assistForceN,
              };
            }
            if (r.dynamicBalance) {
              const db = r.dynamicBalance;
              physicsSummary.dynamicBalance = {
                mode: 'dynamic-balance',
                outcome: db.outcome,
                fell: db.fell,
                fallTimeS: db.fallTimeS ?? null,
                fallReason: db.fallReason ?? null,
                standTimeS: db.standTimeS,
                simulatedTimeS: db.simulatedTimeS,
                steps: db.steps,
                stepsPlanned: db.stepsPlanned,
                stepsLanded: db.stepsLanded,
                stepsSuccess: db.stepsSuccess,
                stepSuccessRate: db.stepSuccessRate ?? null,
                maxAbsPitchDeg: db.maxAbsPitchDeg,
                maxAbsRollDeg: db.maxAbsRollDeg,
                maxComSpeedMs: db.maxComSpeedMs,
                maxCapturePointExcursionM: db.maxCapturePointExcursionM,
                minCapturePointMarginMm: db.minCapturePointMarginMm ?? null,
                maxTorqueRatio: db.maxTorqueRatio,
                saturatedSteps: db.saturatedSteps,
                saturatedFraction: db.saturatedFraction,
                ikFailures: db.ikFailures,
                controllerSteps: db.controllerSteps,
                maxStepLandingErrorM: db.maxStepLandingErrorM,
                stepTriggers: db.stepTriggers ?? [],
                stepRecords: db.stepRecords ?? [],
                assistForceN: db.assistForceN,
              };
              if (r.sensorModel) physicsSummary.sensor = r.sensorModel;
            }
            const dynNote = physicsSummary.dynamicBalance
              ? ` (dynamic balance — SYNTHETIC_SENSOR → independent estimator → controller; no gantry/assist; outcome: ${physicsSummary.dynamicBalance.outcome}, steps ${physicsSummary.dynamicBalance.stepsPlanned} planned / ${physicsSummary.dynamicBalance.stepsLanded} landed / ${physicsSummary.dynamicBalance.stepsSuccess} successful)`
              : '';
            const result: SimulationResult = {
              kind: 'simulation',
              label: 'REAL_PHYSICS_SIMULATION',
              summary: {
                steps: r.steps,
                robotId: simCfg.robotId,
                terrain: simCfg.env.terrain,
                finalJointAnglesDeg,
                digest: digestValue({ engine: 'mujoco', scenario: final.scenario, controller: final.controller, steps: r.steps, pelvis: final.pelvis.pos, euler: final.pelvis.eulerDeg, floorNormalForce: final.contacts.floor_normal_force_sum }),
                physics: physicsSummary,
              },
              notes: `Real MuJoCo ${physicsSummary.mujocoVersion} (CPU) rigid-body simulation — scenario ${physicsSummary.scenario}${physicsSummary.freeStand ? ` (free standing, controller balance-pd — no gantry/assist; outcome: ${physicsSummary.freeStand.outcome}, stood ${physicsSummary.freeStand.standTimeS}s${physicsSummary.freeStand.fell ? `, fell at ${physicsSummary.freeStand.fallTimeS}s` : ''})` : ''}${dynNote}, ${physicsSummary.steps} physics steps @ ${physicsSummary.timestepSeconds}s. Result label REAL_PHYSICS_SIMULATION (not MOCK/PREVIEW). No training, no model weights.`,
            };
            const traceBytes = JSON.stringify({ runId: r.runId, scenario: r.scenario, diagnostics: r.diagnostics, final: final }).length;
            if (r.freeStand) {
              ctx.log(
                `Free standing result: outcome=${r.freeStand.outcome}, stood ${r.freeStand.standTimeS.toFixed(2)}s of ${r.freeStand.simulatedTimeS.toFixed(2)}s, max |pitch|=${r.freeStand.maxAbsPitchDeg.toFixed(2)}°, max |roll|=${r.freeStand.maxAbsRollDeg.toFixed(2)}°, max CoM dev=${r.freeStand.maxComDeviationMm.toFixed(1)}mm, max ankle torque=${r.freeStand.maxAnkleTorqueNm.toFixed(1)}Nm, assist=0N.`,
                r.freeStand.fell ? 'warn' : 'info',
              );
            } else if (r.dynamicBalance) {
              const db = r.dynamicBalance;
              ctx.log(
                `Dynamic balance result: outcome=${db.outcome}, stood ${db.standTimeS.toFixed(2)}s of ${db.simulatedTimeS.toFixed(2)}s, max |pitch|=${db.maxAbsPitchDeg.toFixed(2)}°, max |roll|=${db.maxAbsRollDeg.toFixed(2)}°, steps ${db.stepsPlanned} planned / ${db.stepsLanded} landed / ${db.stepsSuccess} successful (success rate ${db.stepSuccessRate === null ? '—' : (db.stepSuccessRate * 100).toFixed(0) + '%'}), max step landing error=${(db.maxStepLandingErrorM * 100).toFixed(1)}cm, max torque ratio=${db.maxTorqueRatio.toFixed(2)}, assist=0N.`,
                db.fell ? 'warn' : 'info',
              );
            } else {
              ctx.log(`MuJoCo simulation completed: ${r.steps} steps, ${r.seconds}s sim time, ${final.contacts.floor_contacts} floor contacts, final pelvis z=${final.pelvis.pos[2].toFixed(4)} m.`, 'info');
            }
            return {
              result,
              artifacts: [
                {
                  kind: 'simulation-trace',
                  name: 'mujoco-simulation-trace.json',
                  mime: 'application/json',
                  bytes: traceBytes,
                  label: 'REAL_PHYSICS_SIMULATION',
                  hasWeights: false,
                  description: 'MuJoCo simulation summary metadata (run diagnostics + final state). No model weights exist.',
                },
              ],
            };
          }
          // status running / paused / queued → keep polling
        }
      } catch (err) {
        // Best-effort cancel of any bridge run that we started but did not complete.
        await cleanup();
        if (err instanceof RuntimeError) throw err;
        throw new RuntimeError('ENGINE_FAILED', `MuJoCo simulation failed: ${err instanceof Error ? err.message : String(err)}`, { retryable: true });
      }
    },
  };
  return adapter;
}
