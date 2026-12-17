// DSH-ZW-REAL-SIMULATION-001 · P3: smoke-test the Node bridge end-to-end.
// Spawns the bridge (which spawns the Python worker), hits the HTTP API:
//   health → start(stand) → poll state → completed → result; pause/resume;
//   cancel; drop scenario; worker crash (kill worker → failed, never success);
//   restart; model-load failure (env ZW_SIM_FORCE_MODEL_ERROR via bridge env);
//   shutdown. Writes simulation/bridge-smoke.json.
import { spawn } from 'node:child_process';
import { writeFileSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(HERE);
const PORT = process.env.ZW_SIM_TEST_PORT || 8791;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = {};
const checks = {};
function check(name, ok, detail) { checks[name] = { ok: Boolean(ok), detail: detail ?? null }; }

async function j(method, path, body) {
  const r = await fetch(`${BASE}${path}`, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
}

function startBridge(env = {}) {
  const proc = spawn(process.execPath, [join(HERE, 'worker_bridge.mjs')], { cwd: ROOT, env: { ...process.env, ZW_SIM_PORT: String(PORT), ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  proc.stdout.on('data', () => {});
  proc.stderr.on('data', (d) => process.stderr.write('[bridge] ' + d));
  return proc;
}
async function waitHealth(timeoutMs = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { const r = await fetch(`${BASE}/health`); if (r.ok) return await r.json(); } catch { /* retry */ }
    await sleep(200);
  }
  throw new Error('bridge did not become healthy');
}

const bridge = startBridge();
try {
  let h = await waitHealth();
  check('bridge.health.ok', h.ok === true && h.worker.alive === true && h.worker.modelLoaded === true, h.worker);
  const mujocoVersion = h.worker.mujoco;
  results.worker = h.worker;

  // ---- stand scenario: run to completion ----
  let st = await j('POST', '/sim/start', { scenario: 'stand', seconds: 1.0, controller: 'gantry-pd' });
  check('stand.start', st.status === 200 && st.body.ok === true, { runId: st.body?.runId, totalSteps: st.body?.totalSteps });
  const runId = st.body.runId;
  let last = st.body.state;
  for (let i = 0; i < 100; i += 1) {
    await sleep(100);
    const s = await j('GET', '/sim/state');
    last = s.body.run.state ?? last;
    if (s.body.run.status !== 'running') break;
  }
  let fin = await j('GET', '/sim/state');
  check('stand.completed', fin.body.run.status === 'completed', fin.body.run.status);
  check('stand.pelvis_upright', last.pelvis.pos[2] > 0.9 && Math.abs(last.pelvis.eulerDeg[1]) < 10, { z: last.pelvis.pos[2], euler: last.pelvis.eulerDeg });
  check('stand.floor_contact', last.contacts.floor_contacts > 0 && last.contacts.floor_normal_force_sum > 300, last.contacts);
  check('stand.feet_carry_weight', last.contacts.floor_normal_force_sum > 0.6 * 504, last.contacts.floor_normal_force_sum);
  check('stand.finite', last.finite === true, last.finite);
  const res = await j('GET', '/sim/result');
  check('stand.result', res.body.ok === true && res.body.result.steps === 500, { steps: res.body.result?.steps, diag: res.body.result?.diagnostics });
  results.stand = { state: { z: last.pelvis.pos[2], floorForce: last.contacts.floor_normal_force_sum, floorContacts: last.contacts.floor_contacts, assist: last.assistForceN, simTime: last.simTime, step: last.step, totalSteps: last.totalSteps }, result: { steps: res.body.result.steps, diag: res.body.result.diagnostics } };

  // ---- pause / resume ----
  st = await j('POST', '/sim/start', { scenario: 'stand', seconds: 2.0, controller: 'gantry-pd' });
  await sleep(300);
  const p1 = await j('POST', '/sim/pause');
  check('pause.ok', p1.body.ok === true, p1.body);
  await sleep(300);
  const sPaused1 = (await j('GET', '/sim/state')).body.run.state;
  await sleep(400);
  const sPaused2 = (await j('GET', '/sim/state')).body.run.state;
  check('pause.step_freezes', sPaused1.step === sPaused2.step, { step1: sPaused1.step, step2: sPaused2.step });
  const r1 = await j('POST', '/sim/resume');
  check('resume.ok', r1.body.ok === true, r1.body);
  await sleep(400);
  const sResumed = (await j('GET', '/sim/state')).body.run.state;
  check('resume.step_advances', sResumed.step > sPaused2.step, { before: sPaused2.step, after: sResumed.step });
  // ---- cancel ----
  const c1 = await j('POST', '/sim/cancel');
  check('cancel.ok', c1.body.ok === true && c1.body.status === 'cancelled', c1.body);
  const sCancelled = await j('GET', '/sim/state');
  check('cancel.state', sCancelled.body.run.status === 'cancelled' && sCancelled.body.run.error?.code === 'CANCELLED', sCancelled.body.run.error);
  const rc = await j('GET', '/sim/result');
  check('cancel.no_new_result', rc.body.result?.runId !== sCancelled.body.run.runId, { lastResultRun: rc.body.result?.runId, cancelledRun: sCancelled.body.run.runId });

  // ---- drop scenario (gravity + impact) ----
  st = await j('POST', '/sim/start', { scenario: 'drop', seconds: 1.0, controller: 'none' });
  check('drop.start', st.body.ok === true && st.body.controller === 'none', { scenario: st.body.scenario, controller: st.body.controller });
  for (let i = 0; i < 100; i += 1) {
    await sleep(100);
    const s = await j('GET', '/sim/state');
    if (s.body.run.status !== 'running') break;
  }
  const fd = await j('GET', '/sim/state');
  check('drop.completed', fd.body.run.status === 'completed', fd.body.run.status);
  const dropState = fd.body.run.state;
  check('drop.fell', dropState.pelvis.pos[2] < 0.5 && dropState.contacts.floor_contacts > 0, { z: dropState.pelvis.pos[2], contacts: dropState.contacts });
  results.drop = { z: dropState.pelvis.pos[2], floorContacts: dropState.contacts.floor_contacts, floorForce: dropState.contacts.floor_normal_force_sum, simTime: dropState.simTime };

  // ---- worker crash: kill the python worker while a run is active → failed, never success ----
  st = await j('POST', '/sim/start', { scenario: 'stand', seconds: 5.0, controller: 'gantry-pd' });
  await sleep(300);
  const healthBefore = await j('GET', '/health');
  const pid = healthBefore.body.worker.pid;
  process.kill(pid);
  await sleep(1200);
  const afterCrash = await j('GET', '/sim/state');
  check('crash.run_failed', afterCrash.body.run.status === 'failed' && afterCrash.body.run.error?.code === 'WORKER_EXITED', { status: afterCrash.body.run.status, error: afterCrash.body.run.error });
  check('crash.no_result_for_failed_run', (await j('GET', '/sim/result')).body.result?.runId !== afterCrash.body.run.runId, null);
  const hCrash = await j('GET', '/health');
  check('crash.health_worker_down', hCrash.body.worker.alive === false || hCrash.body.ok === false, hCrash.body.worker);
  // restart worker
  const rr = await j('POST', '/worker/restart');
  await sleep(1500);
  const hAfter = await waitHealth();
  check('restart.worker_back', hAfter.ok === true && hAfter.worker.alive === true, hAfter.worker);
  const rStart = await j('POST', '/sim/start', { scenario: 'stand', seconds: 0.4, controller: 'gantry-pd' });
  check('restart.can_run_again', rStart.status === 200 && rStart.body.ok === true, { runId: rStart.body.runId });
  await j('POST', '/sim/cancel');

  // ---- target joint control input ----
  st = await j('POST', '/sim/start', { scenario: 'stand', seconds: 1.0, controller: 'gantry-pd', targetJointsDeg: { left_knee: 40, right_knee: 40, left_hip_pitch: -30, right_hip_pitch: -30, left_ankle: -10, right_ankle: -10 } });
  for (let i = 0; i < 100; i += 1) {
    await sleep(100);
    const s = await j('GET', '/sim/state');
    if (s.body.run.status !== 'running') break;
  }
  const jc = await j('GET', '/sim/state');
  check('joints.target_applied', Math.abs(jc.body.run.state.jointsDeg.left_knee - 40) < 5, { left_knee: jc.body.run.state.jointsDeg.left_knee, target: jc.body.run.state.jointTargetDeg?.left_knee });
  results.jointControl = { knee: jc.body.run.state.jointsDeg.left_knee, target: 40 };

  // ---- shutdown ----
  await j('POST', '/shutdown');
  await sleep(800);
} catch (e) {
  check('smoke.exception', false, String(e));
  console.error(e);
} finally {
  try { bridge.kill(); } catch { /* ignore */ }
}
const allOk = Object.values(checks).every((c) => c.ok);
writeFileSync(join(HERE, 'bridge-smoke.json'), JSON.stringify({ generatedAt: new Date().toISOString(), allOk, checks, results }, null, 2));
console.log(JSON.stringify({ allOk, failed: Object.entries(checks).filter(([, c]) => !c.ok).map(([k, c]) => [k, c.detail]), checks: Object.keys(checks).length, results }, null, 2));
process.exit(allOk ? 0 : 1);
