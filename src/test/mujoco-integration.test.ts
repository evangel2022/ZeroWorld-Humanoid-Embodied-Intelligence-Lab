import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createMujocoPhysicsEngine, createRuntime, type SimulationSubmission } from '../core';
import type { SimulationConfigDomain } from '../core/types';
import { defaultEnvironmentConfig } from '../lib/data';

/**
 * DSH-ZW-REAL-SIMULATION-001 · Real MuJoCo integration through the Core Runtime.
 * Spawns the real Node bridge (simulation/worker_bridge.mjs → Python venv →
 * MuJoCo 3.3.7) on a private port and runs the adapter end-to-end:
 *   stand scenario → completed (REAL_PHYSICS_SIMULATION label, feet contact,
 *   real result summary, metadata-only artifact); drop scenario; pause/resume;
 *   cancel; bridge unavailable → failed.
 *
 * Requires `.venv-mujoco` with MuJoCo (see simulation/README.md). If missing the
 * integration block is skipped (unit tests in mujoco-engine.test.ts still cover
 * the adapter contract with a fake bridge).
 */

const ROOT = process.cwd();
const PY = join(ROOT, '.venv-mujoco', 'Scripts', 'python.exe');
const BRIDGE = join(ROOT, 'simulation', 'worker_bridge.mjs');
const PORT = 8795;
const BASE = `http://127.0.0.1:${PORT}`;
const hasVenv = existsSync(PY);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitHealth(timeoutMs = 20000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { const r = await fetch(`${BASE}/health`); if (r.ok) { const j = (await r.json()) as { ok?: boolean; worker?: { alive?: boolean } }; return j.ok === true && j.worker?.alive === true; } } catch { /* retry */ }
    await sleep(200);
  }
  return false;
}

function sim(seconds: number, scenario: 'stand' | 'drop' = 'stand', controller: 'gantry-pd' | 'none' = 'gantry-pd'): SimulationConfigDomain {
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
    physics: { mode: 'real-physics', scenario, seconds, controller },
  };
}
const sub = (seconds: number, scenario: 'stand' | 'drop' = 'stand', controller: 'gantry-pd' | 'none' = 'gantry-pd'): SimulationSubmission => ({
  kind: 'simulation',
  engineId: 'mujoco-physics',
  simulation: sim(seconds, scenario, controller),
});

async function waitFor(pred: () => boolean, timeoutMs = 30000): Promise<void> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (pred()) return;
    await sleep(20);
  }
  throw new Error('waitFor timed out');
}

describe.skipIf(!hasVenv)('Real MuJoCo integration via Core Runtime', () => {
  let bridge: ChildProcess | null = null;

  beforeAll(async () => {
    bridge = spawn(process.execPath, [BRIDGE], { cwd: ROOT, env: { ...process.env, ZW_SIM_PORT: String(PORT), ZW_SIM_TICK_MS: '40' }, stdio: 'ignore', windowsHide: true });
    const ok = await waitHealth();
    expect(ok, 'bridge + worker should become healthy').toBe(true);
  }, 40000);

  afterAll(async () => {
    try { await fetch(`${BASE}/shutdown`, { method: 'POST' }); } catch { /* ignore */ }
    await sleep(400);
    try { bridge?.kill(); } catch { /* ignore */ }
  });

  function runtime() {
    return createRuntime({ stepDelayMs: 0, maxConcurrency: 1, autoStart: true }, [createMujocoPhysicsEngine({ bridgeUrl: BASE, pollMs: 40 })]);
  }

  it('stand: run completes with REAL_PHYSICS_SIMULATION result, feet contact, metadata-only artifact; state/events consistent', async () => {
    const rt = runtime();
    const rec = rt.submit(sub(0.6, 'stand', 'gantry-pd'), { idempotencyKey: 'it-stand-1' });
    expect(rec.label).toBe('REAL_PHYSICS_SIMULATION');
    expect(rec.engine?.id).toBe('mujoco-physics');
    expect(rec.label).not.toBe('MOCK');
    expect(rec.progress.totalSteps).toBe(300); // 0.6 s / 0.002 s
    await waitFor(() => rt.getRun(rec.runId)?.status === 'completed');
    const result = rt.getResult(rec.runId) as { kind: string; label: string; summary: { steps: number; physics?: Record<string, unknown>; digest: string; finalJointAnglesDeg: Record<string, number> } };
    expect(result.label).toBe('REAL_PHYSICS_SIMULATION');
    expect(result.summary.physics?.engine).toBe('mujoco');
    expect(result.summary.physics?.scenario).toBe('stand');
    expect(result.summary.physics?.steps).toBe(300);
    expect(Number(result.summary.physics?.floorContacts)).toBeGreaterThan(0);
    expect(Number(result.summary.physics?.floorNormalForceSumN)).toBeGreaterThan(300); // feet carry ~97% of 504 N
    expect(Number(result.summary.physics?.finalPelvisPos && (result.summary.physics.finalPelvisPos as number[])[2])).toBeGreaterThan(0.9);
    expect(result.summary.physics?.finite).toBe(true);
    expect(Object.keys(result.summary.finalJointAnglesDeg)).toHaveLength(19);
    // count/positions: 19 H1 joints with finite angles
    expect(Object.values(result.summary.finalJointAnglesDeg).every((v) => Number.isFinite(v))).toBe(true);
    // events: terminal run.completed last; progress events exist; labels never claim MOCK
    const evs = rt.getEvents(rec.runId);
    expect(evs[evs.length - 1]?.type).toBe('run.completed');
    expect(evs.filter((e) => e.type === 'run.progress').length).toBeGreaterThan(0);
    const seqs = evs.map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    // artifact metadata only, labelled REAL_PHYSICS_SIMULATION
    const artIds = rt.getRun(rec.runId)!.artifacts;
    expect(artIds).toHaveLength(1);
    const art = rt.getArtifact(artIds[0]!) as unknown as { label: string; hasWeights: boolean };
    expect(art.label).toBe('REAL_PHYSICS_SIMULATION');
    expect(art.hasWeights).toBe(false);
    // real physics log messages
    const logs = rt.getLogs(rec.runId);
    expect(logs.some((l) => /Real physics run completed/i.test(l.message))).toBe(true);
    expect(logs.some((l) => /MuJoCo t=/.test(l.message))).toBe(true);
    // persisted run record carries the real label
    const snap = rt.snapshot();
    expect(snap.runs.find((r) => r.runId === rec.runId)?.label).toBe('REAL_PHYSICS_SIMULATION');
    await rt.shutdown();
  }, 60000);

  it('drop: free fall + floor impact (no controller); contacts reached and pelvis fell', async () => {
    const rt = runtime();
    const rec = rt.submit(sub(0.6, 'drop', 'none'), { idempotencyKey: 'it-drop-1' });
    await waitFor(() => rt.getRun(rec.runId)?.status === 'completed');
    const result = rt.getResult(rec.runId) as { label: string; summary: { physics?: { finalPelvisPos: number[]; floorContacts: number; controller: string; maxContactNormalForceN: number } } };
    expect(result.label).toBe('REAL_PHYSICS_SIMULATION');
    expect(result.summary.physics?.controller).toBe('none');
    expect(result.summary.physics?.finalPelvisPos[2]).toBeLessThan(0.6);
    expect(result.summary.physics?.floorContacts).toBeGreaterThan(0);
    expect(result.summary.physics?.maxContactNormalForceN).toBeGreaterThan(0);
    await rt.shutdown();
  }, 60000);

  it('pause / resume through the runtime pause gate (bridge paused → step freezes; resume → completes)', async () => {
    const rt = runtime();
    const rec = rt.submit(sub(1.0, 'stand'), { idempotencyKey: 'it-pause-1' });
    await waitFor(() => rt.getRun(rec.runId)?.status === 'running');
    await sleep(200);
    rt.pause(rec.runId);
    await sleep(200);
    const stepAtPause = rt.getRun(rec.runId)!.progress.step;
    await sleep(400);
    const stepLater = rt.getRun(rec.runId)!.progress.step;
    expect(rt.getRun(rec.runId)?.status).toBe('paused');
    expect(stepLater).toBe(stepAtPause); // no progress while paused
    rt.resume(rec.runId);
    await waitFor(() => rt.getRun(rec.runId)?.status === 'completed', 30000);
    const result = rt.getResult(rec.runId) as { summary: { physics?: { steps: number } } };
    expect(result.summary.physics?.steps).toBe(500);
    await rt.shutdown();
  }, 60000);

  it('cancel while running → cancelled, no result; bridge cancels its run', async () => {
    const rt = runtime();
    const rec = rt.submit(sub(5.0, 'stand'), { idempotencyKey: 'it-cancel-1' });
    await waitFor(() => rt.getRun(rec.runId)?.status === 'running');
    await sleep(250);
    const c = await rt.cancel(rec.runId);
    expect(c.status).toBe('cancelled');
    expect(rt.getResult(rec.runId)).toBeNull();
    // bridge run is cancelled too (not left running)
    const h = (await (await fetch(`${BASE}/sim/state`)).json()) as { run: { status: string } };
    expect(['cancelled', 'completed']).toContain(h.run.status);
    await rt.shutdown();
  }, 60000);

  it('real engine not reachable (wrong port) → failed ENGINE_FAILED, never completed', async () => {
    const rt = createRuntime({ stepDelayMs: 0, maxConcurrency: 1 }, [createMujocoPhysicsEngine({ bridgeUrl: 'http://127.0.0.1:9', pollMs: 20 })]);
    const rec = rt.submit(sub(0.4), { idempotencyKey: 'it-unreach-1' });
    await waitFor(() => rt.getRun(rec.runId)?.status === 'failed');
    expect(rt.getRun(rec.runId)?.error?.code).toBe('ENGINE_FAILED');
    expect(rt.getResult(rec.runId)).toBeNull();
    await rt.shutdown();
  }, 30000);
});
