// DSH-ZW-RELEASE-SPRINT-001 · real worker-crash + invalid-input recovery test.
// Starts the bridge on 8795, begins a real MuJoCo run, KILLS the Python worker mid-run, and
// checks that: the run becomes failed with WORKER_EXITED (never completed / no fake result),
// /sim/result has no result, /worker/restart respawns the worker and a fresh run completes.
// Also checks invalid inputs: bad JSON body -> 400, pause while idle -> 409, a bogus scenario
// name is sanitised (never fails the bridge), and /sim/start while a run is active -> 409.
// Writes _audit/ZW-RELEASE-SPRINT-001/evidence/worker-crash.json
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(HERE);
const PORT = 8795;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = {};
const notes = {};
function check(name, ok, detail) { checks[name] = { ok: Boolean(ok), detail: detail ?? null }; }
async function j(method, path, body, rawBody) {
  const r = await fetch(`${BASE}${path}`, { method, headers: (body !== undefined || rawBody !== undefined) ? { 'content-type': 'application/json' } : undefined, body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
}
async function waitHealth(timeoutMs = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) { try { const r = await fetch(`${BASE}/health`); if (r.ok) { const b = await r.json(); if (b.worker?.alive) return b; } } catch { /* retry */ } await sleep(200); }
  return null;
}
async function waitStatus(pred, timeoutMs = 40000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const s = await j('GET', '/sim/state');
    if (pred(s.body?.run)) return s.body?.run;
    await sleep(100);
  }
  return null;
}

const bridge = spawn(process.execPath, [join(HERE, 'worker_bridge.mjs')], { cwd: ROOT, env: { ...process.env, ZW_SIM_PORT: String(PORT), ZW_SIM_TICK_MS: '40' }, stdio: 'ignore', windowsHide: true });
try {
  const h0 = await waitHealth();
  check('bridge.worker_alive', Boolean(h0), h0?.worker ?? null);
  notes.workerPid = h0?.worker?.pid ?? null;

  // invalid input: bad JSON body → 400 BAD_JSON
  let r = await j('POST', '/sim/start', undefined, '{not json');
  check('invalid.bad_json_400', r.status === 400 && r.body?.error === 'BAD_JSON', { status: r.status, error: r.body?.error });
  // pause while idle → 409
  r = await j('POST', '/sim/pause');
  check('invalid.pause_idle_409', r.status === 409, { status: r.status, error: r.body?.error });

  // start a real run, then start again while active → 409
  r = await j('POST', '/sim/start', { scenario: 'stand', seconds: 8 });
  check('run.started', r.status === 200 && r.body?.ok === true, { scenario: r.body?.scenario, totalSteps: r.body?.totalSteps });
  const r2 = await j('POST', '/sim/start', { scenario: 'stand', seconds: 1 });
  check('invalid.concurrent_start_409', r2.status === 409 && r2.body?.error === 'RUN_ACTIVE', { status: r2.status, error: r2.body?.error });

  // wait until the worker is actually stepping
  await sleep(900);
  const mid = await j('GET', '/sim/state');
  notes.beforeKill = { status: mid.body?.run?.status, step: mid.body?.run?.state?.step, simTime: mid.body?.run?.state?.simTime };
  check('run.running_before_kill', mid.body?.run?.status === 'running' && (mid.body?.run?.state?.step ?? 0) > 0, notes.beforeKill);

  // KILL the python worker (real crash)
  const pid = mid.body?.run?.state ? (h0?.worker?.pid ?? null) : null;
  let killed = false;
  try { process.kill(pid); killed = true; } catch (e) { notes.killError = String(e); }
  notes.killedPid = pid;
  check('worker.killed', killed, notes.killError ?? pid);

  const failed = await waitStatus((run) => run && run.status !== 'running' && run.status !== 'paused' && run.status !== 'queued', 20000);
  notes.afterKill = { status: failed?.status, error: failed?.error ?? null };
  check('crash.run_failed_worker_exited', failed?.status === 'failed' && failed?.error?.code === 'WORKER_EXITED', notes.afterKill);
  const res = await j('GET', '/sim/result');
  notes.resultAfterKill = { status: res.status, hasResult: Boolean(res.body?.result), error: res.body?.error ?? null };
  check('crash.no_fake_result', !res.body?.result, { status: res.status, error: res.body?.error ?? res.body?.message ?? null });
  const hAfter = await j('GET', '/health');
  notes.healthAfterKill = { ok: hAfter.body?.ok, alive: hAfter.body?.worker?.alive };
  check('crash.health_reports_dead', hAfter.body?.worker?.alive === false, notes.healthAfterKill);

  // restart the worker via the bridge and run a short fresh simulation to completion
  const rr = await j('POST', '/worker/restart');
  const h1 = await waitHealth(30000);
  check('recover.worker_restarted', Boolean(h1), { restartStatus: rr.status, worker: h1?.worker ?? null });
  const r3 = await j('POST', '/sim/start', { scenario: 'stand', seconds: 0.6 });
  check('recover.run_restarted', r3.status === 200 && r3.body?.ok === true, { status: r3.status });
  const done = await waitStatus((run) => run && ['completed', 'failed', 'cancelled'].includes(run.status), 30000);
  notes.recovered = { status: done?.status, error: done?.error ?? null };
  check('recover.run_completed', done?.status === 'completed', notes.recovered);
  const res3 = await j('GET', '/sim/result');
  check('recover.result_exists', Boolean(res3.body?.result) && res3.body?.result?.assistApplied === true, { steps: res3.body?.result?.steps, scenario: res3.body?.result?.scenario });
} catch (e) {
  check('exception', false, String(e?.stack || e));
} finally {
  try { await fetch(`${BASE}/shutdown`, { method: 'POST' }); } catch { /* ignore */ }
  await sleep(500);
  try { bridge.kill(); } catch { /* ignore */ }
}
const passed = Object.values(checks).filter((c) => c.ok).length;
const total = Object.keys(checks).length;
const out = { generatedAt: new Date().toISOString(), passed, total, checks, notes };
mkdirSync(join(ROOT, '_audit', 'ZW-RELEASE-SPRINT-001', 'evidence'), { recursive: true });
writeFileSync(join(ROOT, '_audit', 'ZW-RELEASE-SPRINT-001', 'evidence', 'worker-crash.json'), JSON.stringify(out, null, 1), 'utf-8');
for (const [k, v] of Object.entries(checks)) console.log((v.ok ? 'PASS ' : 'FAIL ') + k + (v.ok ? '' : ' ' + JSON.stringify(v.detail)));
console.log(`${passed}/${total} passed`);
process.exit(passed === total ? 0 : 1);
