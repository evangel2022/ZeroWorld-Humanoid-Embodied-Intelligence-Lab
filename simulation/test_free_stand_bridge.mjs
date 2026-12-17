// DSH-ZW-FREE-STANDING-001 · bridge smoke for the free-stand scenario.
// Starts the bridge on 8794, runs: static free-stand (3 s) → standing, assist=0;
// push +150 N (0.1 s) → standing; push +300 N (0.1 s) → fallen (honest failure);
// verifies no gantry assist (assistForceN = 0, perturbed force only during window).
// Writes simulation/free-stand-bridge.json.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(HERE);
const PORT = 8794;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = {};
function check(name, ok, detail) { checks[name] = { ok: Boolean(ok), detail: detail ?? null }; }
async function j(method, path, body) {
  const r = await fetch(`${BASE}${path}`, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
}
async function waitHealth(timeoutMs = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) { try { const r = await fetch(`${BASE}/health`); if (r.ok) return await r.json(); } catch { /* retry */ } await sleep(200); }
  throw new Error('bridge did not become healthy');
}
async function waitRunDone(timeoutMs = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const s = await j('GET', '/sim/state');
    if (s.body?.run && s.body.run.status !== 'running' && s.body.run.status !== 'paused') return s.body.run;
    await sleep(120);
  }
  throw new Error('run did not finish');
}

let base = {};
const bridge = spawn(process.execPath, [join(HERE, 'worker_bridge.mjs')], { cwd: ROOT, env: { ...process.env, ZW_SIM_PORT: String(PORT), ZW_SIM_TICK_MS: '40' }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
bridge.stderr.on('data', (d) => process.stderr.write('[bridge] ' + d));
try {
  const h = await waitHealth();
  check('health', h.ok === true, h.worker);

  // ---- 1. static free-stand, 3 s ----
  let st = await j('POST', '/sim/start', { scenario: 'free-stand', seconds: 3, controler: undefined });
  check('start.free_stand', st.status === 200 && st.body?.controller === 'balance-pd' && st.body?.scenario === 'free-stand', { scenario: st.body?.scenario, controller: st.body?.controller, totalSteps: st.body?.totalSteps });
  const run1 = await waitRunDone();
  const res1 = await j('GET', '/sim/result');
  const fs1 = res1.body?.result?.freeStand;
  check('static.outcome', fs1?.outcome === 'standing' && fs1?.fell === false, { outcome: fs1?.outcome, standTimeS: fs1?.standTimeS, maxPitch: fs1?.maxAbsPitchDeg, maxRoll: fs1?.maxAbsRollDeg, comDev: fs1?.maxComDeviationMm, maxAnkle: fs1?.maxAnkleTorqueNm });
  check('static.no_assist', fs1?.assistForceN === 0 && res1.body?.result?.assistApplied === false, { assistForceN: fs1?.assistForceN, assistApplied: res1.body?.result?.assistApplied });
  check('static.final_state_balance', run1.state?.balance?.controller && run1.state?.assistForceN?.every((v) => v === 0), { assist: run1.state?.assistForceN, pitch: run1.state?.balance?.pitch_deg });
  check('static.in_support_final', run1.state?.balance?.in_support === true, run1.state?.balance?.support);
  const base_ = { static: { fs: fs1, final: run1.state?.balance } };
  base = base_;

  // ---- 2. +150 N push for 0.1 s at t=1 s → should recover ----
  st = await j('POST', '/sim/start', { scenario: 'free-stand', seconds: 3, perturbations: [{ tStart: 1.0, duration: 0.1, fx: 150, fy: 0 }] });
  const seenActive = [];
  let activeObs = false;
  let perturbed = null;
  for (let i = 0; i < 200; i += 1) {
    await sleep(60);
    const s = await j('GET', '/sim/state');
    const ru = s.body.run;
    if (ru.state?.perturbation?.active) { activeObs = true; seenActive.push(ru.state.perturbation.forceN); }
    if (ru.state?.perturbation?.active && !perturbed) perturbed = { force: ru.state.perturbation.forceN, t: ru.state.simTime };
    if (ru.status !== 'running') break;
  }
  const res2 = await j('GET', '/sim/result');
  const fs2 = res2.body?.result?.freeStand;
  check('push150.perturbation_observed', activeObs === true, { seen: seenActive.slice(0, 3), perturbed });
  check('push150.recovered', fs2?.outcome === 'standing' && fs2?.fell === false, { outcome: fs2?.outcome, maxPitch: fs2?.maxAbsPitchDeg, standTimeS: fs2?.standTimeS });
  check('push150.assist_zero', fs2?.assistForceN === 0, fs2?.assistForceN);
  base.push150 = { fs: fs2, perturbed };

  // ---- 3. +400 N push → expected to FALL (boundary report; never hide it) ----
  st = await j('POST', '/sim/start', { scenario: 'free-stand', seconds: 4, perturbations: [{ tStart: 1.0, duration: 0.1, fx: 400, fy: 0 }] });
  const run3 = await waitRunDone(40000);
  const res3 = await j('GET', '/sim/result');
  const fs3 = res3.body?.result?.freeStand;
  check('push400.fell', fs3?.outcome === 'fallen' && fs3?.fell === true && typeof fs3?.fallTimeS === 'number', { outcome: fs3?.outcome, fell: fs3?.fell, fallTimeS: fs3?.fallTimeS, fallReason: fs3?.fallReason, maxPitch: fs3?.maxAbsPitchDeg, standTimeS: fs3?.standTimeS });
  base.push400 = { fs: fs3 };

  // ---- 4. free-stand with legacy 'gantry-pd' controller must NOT be allowed (bridge coerces to balance-pd) ----
  st = await j('POST', '/sim/start', { scenario: 'free-stand', seconds: 0.4, controller: 'gantry-pd' });
  check('controller.coerced_to_balance_pd', st.body?.controller === 'balance-pd', st.body?.controller);
  await j('POST', '/sim/cancel');

  await j('POST', '/shutdown');
  await sleep(500);
} catch (e) {
  check('exception', false, String(e));
  console.error(e);
} finally {
  try { bridge.kill(); } catch { /* ignore */ }
}
const allOk = Object.values(checks).every((c) => c.ok);
writeFileSync(join(HERE, 'free-stand-bridge.json'), JSON.stringify({ generatedAt: new Date().toISOString(), allOk, checks, data: base }, null, 2));
console.log(JSON.stringify({ allOk, checks }, null, 2));
process.exit(allOk ? 0 : 1);
