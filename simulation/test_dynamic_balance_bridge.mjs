// DSH-ZW-DYNAMIC-BALANCE-001 · bridge-level test for the dynamic-balance scenario.
// Starts the bridge on 8796 and verifies (real worker + MuJoCo):
//   1. reset/state/result carry scenario dynamic-balance, synthetic-sensor echo, and the
//      separated payload: sensor (SYNTHETIC_SENSOR), estimate (ESTIMATED), controller, steps;
//      standing 2.5 s (latency 20 ms, noise x1, stepping ON) → standing, no steps, assist 0.
//   2. 150 N forward push with stepping ON → a step is triggered & landed (step record with
//      planned/actual/error/contact), the fall (if any) is reported honestly with fall time.
//   3. 300 N push with stepping OFF → fallen, 0 steps, fall time present.
//   4. sensor options are sanitised (latency clamped, bad fault type dropped).
// Writes _audit/ZW-DYNAMIC-BALANCE-001/evidence/dynamic-balance-bridge.json
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(HERE);
const PORT = 8796;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = {};
function check(name, ok, detail) { checks[name] = { ok: Boolean(ok), detail: detail ?? null }; }
async function j(method, path, body) {
  const r = await fetch(`${BASE}${path}`, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
}
async function waitHealth(timeoutMs = 25000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) { try { const r = await fetch(`${BASE}/health`); if (r.ok) { const b = await r.json(); if (b.ok && b.worker?.alive) return b; } } catch { /* retry */ } await sleep(200); }
  throw new Error('bridge did not become healthy');
}
async function waitRunDone(timeoutMs = 90000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const s = await j('GET', '/sim/state');
    if (s.body?.run && s.body.run.status !== 'running' && s.body.run.status !== 'paused' && s.body.run.status !== 'queued') return s.body.run;
    await sleep(150);
  }
  throw new Error('run did not finish');
}

const bridge = spawn(process.execPath, [join(HERE, 'worker_bridge.mjs')], { cwd: ROOT, env: { ...process.env, ZW_SIM_PORT: String(PORT), ZW_SIM_TICK_MS: '40' }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
bridge.stderr.on('data', (d) => process.stderr.write('[bridge] ' + d));
const evidence = {};
try {
  const h = await waitHealth();
  check('health', h.ok === true, { mujoco: h.worker?.mujoco });

  // ---- 1. standing 2.5 s, stepping ON, nominal sensors ----
  let st = await j('POST', '/sim/start', { scenario: 'dynamic-balance', seconds: 2.5, controller: 'dynamic-balance', stepping: true, sensor: { noiseScale: 1, latencyMs: 20, seed: 7 } });
  check('start', st.status === 200 && st.body?.scenario === 'dynamic-balance' && st.body?.controller === 'dynamic-balance' && st.body?.sensor?.latencyMs === 20, { scenario: st.body?.scenario, controller: st.body?.controller, sensor: st.body?.sensor });
  const s0 = st.body?.state;
  check('start.payload', s0?.dynamicBalance?.source?.sensor === 'SYNTHETIC_SENSOR' && s0?.dynamicBalance?.source?.estimate === 'ESTIMATED' && s0?.dynamicBalance?.estimate?.source?.gt_used === false, s0?.dynamicBalance?.source);
  const run1 = await waitRunDone();
  const res1 = await j('GET', '/sim/result');
  const r1 = res1.body?.result;
  const d1 = r1?.dynamicBalance;
  check('standing.outcome', d1?.outcome === 'standing' && d1?.fell === false && d1?.stepsPlanned === 0, { outcome: d1?.outcome, standTimeS: d1?.standTimeS, maxAbsPitchDeg: d1?.maxAbsPitchDeg, maxAbsRollDeg: d1?.maxAbsRollDeg, stepsPlanned: d1?.stepsPlanned });
  check('standing.no_assist', r1?.assistApplied === false && d1?.assistForceN === 0 && run1.state?.assistForceN?.every((v) => v === 0), { assistApplied: r1?.assistApplied, assistForceN: d1?.assistForceN });
  check('standing.state.layers', Boolean(run1.state?.dynamicBalance?.sensor?.gyro && run1.state?.dynamicBalance?.estimate?.attitude && run1.state?.dynamicBalance?.controller?.fsm === 'double' && run1.state?.pelvis?.pos && run1.state?.com), { sensorT: run1.state?.dynamicBalance?.sensor?.t, estPitch: run1.state?.dynamicBalance?.estimate?.attitude?.pitch_deg, gtPitch: run1.state?.pelvis?.eulerDeg?.[1] });
  check('standing.sensor_echo', r1?.sensorModel?.source === 'SYNTHETIC_SENSOR' && r1?.sensorModel?.latencyMs === 20 && r1?.sensorModel?.seed === 7, r1?.sensorModel);
  evidence.standing = { outcome: d1?.outcome, maxAbsPitchDeg: d1?.maxAbsPitchDeg, maxAbsRollDeg: d1?.maxAbsRollDeg, standTimeS: d1?.standTimeS, stepsPlanned: d1?.stepsPlanned, sensor: r1?.sensorModel, finalEst: run1.state?.dynamicBalance?.estimate?.attitude };

  // ---- 2. 150 N forward push, stepping ON → step lands, honest outcome ----
  const swingSeen = [];
  await j('POST', '/sim/start', { scenario: 'dynamic-balance', seconds: 4.0, controller: 'dynamic-balance', stepping: true, sensor: { noiseScale: 1, latencyMs: 20, seed: 7 }, perturbations: [{ tStart: 1.0, duration: 0.1, fx: 150, fy: 0 }] });
  let lastState = null;
  for (let i = 0; i < 500; i += 1) {
    await sleep(50);
    const s = await j('GET', '/sim/state');
    const ru = s.body?.run;
    if (!ru) break;
    lastState = ru.state;
    const db = ru.state?.dynamicBalance;
    if (db?.controller?.fsm === 'swing' && swingSeen.length < 3) swingSeen.push({ t: ru.state?.simTime, foot: db.controller.swingFoot, stepIndex: db.controller.stepIndex, sensorT: db.sensor?.t, estPitch: db.estimate?.attitude?.pitch_deg });
    if (ru.status !== 'running' && ru.status !== 'paused' && ru.status !== 'queued') break;
  }
  const res2 = await j('GET', '/sim/result');
  const d2 = res2.body?.result?.dynamicBalance;
  check('push150.step_triggered', d2?.stepsPlanned >= 1 && d2?.stepsLanded >= 1 && Array.isArray(d2?.stepRecords) && d2.stepRecords.length >= 1, { stepsPlanned: d2?.stepsPlanned, stepsLanded: d2?.stepsLanded, stepsSuccess: d2?.stepsSuccess, swingSeen });
  const sr = d2?.stepRecords?.[0];
  check('push150.step_record', Boolean(sr && Array.isArray(sr.plannedXY) && Array.isArray(sr.actualXY) && typeof sr.landingErrorM === 'number' && sr.landedContact === true && typeof sr.swingHeightM === 'number'), sr);
  check('push150.honest_outcome', d2?.outcome === 'standing' || (d2?.outcome === 'fallen' && typeof d2?.fallTimeS === 'number'), { outcome: d2?.outcome, fell: d2?.fell, fallTimeS: d2?.fallTimeS, fallReason: d2?.fallReason, landed: d2?.stepsLanded, success: d2?.stepsSuccess });
  evidence.push150 = { outcome: d2?.outcome, fell: d2?.fell, fallTimeS: d2?.fallTimeS, fallReason: d2?.fallReason, stepsPlanned: d2?.stepsPlanned, stepsLanded: d2?.stepsLanded, stepsSuccess: d2?.stepsSuccess, stepRecords: d2?.stepRecords, swingSeen };

  // ---- 3. 300 N push, stepping OFF → fallen, 0 steps ----
  await j('POST', '/sim/start', { scenario: 'dynamic-balance', seconds: 4.0, controller: 'dynamic-balance', stepping: false, sensor: { noiseScale: 1, latencyMs: 20, seed: 7 }, perturbations: [{ tStart: 1.0, duration: 0.1, fx: 300, fy: 0 }] });
  const run3 = await waitRunDone();
  const res3 = await j('GET', '/sim/result');
  const d3 = res3.body?.result?.dynamicBalance;
  check('push300.fallen_honest', d3?.outcome === 'fallen' && d3?.fell === true && typeof d3?.fallTimeS === 'number' && d3?.fallTimeS > 1.0 && d3?.stepsPlanned === 0, { outcome: d3?.outcome, fell: d3?.fell, fallTimeS: d3?.fallTimeS, fallReason: d3?.fallReason, stepsPlanned: d3?.stepsPlanned, maxAbsPitchDeg: d3?.maxAbsPitchDeg, maxAbsRollDeg: d3?.maxAbsRollDeg });
  check('push300.rootpose_gt', Array.isArray(run3.state?.pelvis?.pos) && run3.state.pelvis.pos[2] < 0.6 && Array.isArray(run3.state?.pelvis?.quat), { finalPelvis: run3.state?.pelvis?.pos, quat: run3.state?.pelvis?.quat });
  evidence.push300 = { outcome: d3?.outcome, fallTimeS: d3?.fallTimeS, fallReason: d3?.fallReason, stepsPlanned: d3?.stepsPlanned, maxAbsPitchDeg: d3?.maxAbsPitchDeg, maxAbsRollDeg: d3?.maxAbsRollDeg, finalPelvis: run3.state?.pelvis?.pos };

  // ---- 4. sensor sanitisation ----
  const st4 = await j('POST', '/sim/start', { scenario: 'dynamic-balance', seconds: 0.4, controller: 'dynamic-balance', stepping: true, sensor: { noiseScale: 99, latencyMs: 9999, seed: 5, fault: { type: 'bogus', tStart: 0, tEnd: 1 } } });
  const echo = st4.body?.sensor;
  check('sensor.sanitised', st4.status === 200 && echo?.latencyMs === 250 && echo?.noiseScale === 6 && echo?.seed === 5 && !echo?.fault, echo);
  await waitRunDone(30000);
  check('controller.forced', st4.body?.controller === 'dynamic-balance', { controller: st4.body?.controller });
} catch (e) {
  check('exception', false, String(e?.stack || e));
} finally {
  try { await fetch(`${BASE}/shutdown`, { method: 'POST' }); } catch { /* ignore */ }
  await sleep(600);
  try { bridge.kill(); } catch { /* ignore */ }
}
const passed = Object.values(checks).filter((c) => c.ok).length;
const out = { generatedAt: new Date().toISOString(), passed, total: Object.keys(checks).length, checks, evidence };
mkdirSync(join(ROOT, '_audit', 'ZW-DYNAMIC-BALANCE-001', 'evidence'), { recursive: true });
writeFileSync(join(ROOT, '_audit', 'ZW-DYNAMIC-BALANCE-001', 'evidence', 'dynamic-balance-bridge.json'), JSON.stringify(out, null, 1), 'utf-8');
for (const [k, v] of Object.entries(checks)) console.log((v.ok ? 'PASS ' : 'FAIL ') + k);
console.log(`${passed}/${Object.keys(checks).length} passed`);
process.exit(passed === Object.keys(checks).length ? 0 : 1);
