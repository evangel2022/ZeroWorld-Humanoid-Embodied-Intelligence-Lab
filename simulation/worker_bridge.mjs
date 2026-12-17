// ============================================================================
// DSH-ZW-REAL-SIMULATION-001 · P3: MuJoCo physics worker bridge (local only).
//
// A small Node HTTP server (127.0.0.1) that owns ONE Python MuJoCo worker
// process and exposes a fixed REST API for the browser/TypeScript Runtime
// adapter. It never accepts arbitrary commands, shell strings, file paths or
// URLs from callers — only a fixed set of simulation endpoints.
//
//   GET  /health                  → { ok, worker:{alive,pid,version,mujoco}, modelLoaded }
//   POST /sim/start               → { scenario:'stand'|'drop', seconds, controller, targetJointsDeg?, speed? }
//        → { ok, runId, totalSteps, state }
//   GET  /sim/state?since=<seq>   → { ok, run:{runId,status,seq,state,error?}, events:[{seq,type,state?}] }
//   POST /sim/pause | /sim/resume | /sim/cancel
//   GET  /sim/result              → final structured result of the last completed run
//   POST /worker/restart          → (re)spawns the worker (fixed action)
//   POST /shutdown                → stop worker + server (used by scripts)
//
// Run:  node simulation/worker_bridge.mjs
// Env:  ZW_SIM_PORT (default 8787), ZW_PYTHON (default project venv python),
//       ZW_SIM_MODEL_ERROR=1 (for the model-load-failure test: points the worker
//       at a missing model file to exercise the error path)
// ============================================================================
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(HERE);
const PORT = Number(process.env.ZW_SIM_PORT || 8787);
const PYTHON = process.env.ZW_PYTHON || join(ROOT, '.venv-mujoco', 'Scripts', 'python.exe');
const WORKER = join(HERE, 'mujoco_worker.py');
// Loopback-only bridge (DSH-ZW-RELEASE-SPRINT-001 · P2 hardening):
//  - browser CORS is granted only to the local preview origins by default
//    (http://127.0.0.1:4173, http://localhost:4173); set ZW_SIM_ORIGIN (comma separated, or
//    '*') to allow another origin explicitly;
//  - requests with a non-loopback Host header are rejected (DNS-rebinding protection);
//  - state-changing POSTs from a foreign Origin are rejected even without a preflight.
const DEFAULT_ORIGINS = ['http://127.0.0.1:4173', 'http://localhost:4173'];
const ALLOWED_ORIGINS = (process.env.ZW_SIM_ORIGIN || DEFAULT_ORIGINS.join(','))
  .split(',').map((s) => s.trim()).filter(Boolean);
const ALLOW_ANY_ORIGIN = ALLOWED_ORIGINS.includes('*');
function corsFor(req) {
  const origin = req.headers.origin;
  if (!origin) return null; // non-browser client (curl / node fetch / tests)
  if (ALLOW_ANY_ORIGIN) return '*';
  return ALLOWED_ORIGINS.includes(String(origin)) ? String(origin) : null;
}
function hostAllowed(req) {
  const host = String(req.headers.host || '').toLowerCase();
  const h = host.replace(/:\d+$/, '');
  return h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h === '::1';
}
const STEP_CALL_MAX = 50;        // max physics steps per worker `step` call
const TICK_MS = Number(process.env.ZW_SIM_TICK_MS || 50);
const DEFAULT_SPEED = 1.0;       // 1.0 = real time (dt wall = dt sim)
const MAX_LOG = 200;

/* ------------------------------------------------------------ worker proc -- */
let worker = null;
let workerInfo = { alive: false, pid: null, version: null, mujoco: null, startedAt: null };
let pending = new Map();
let nextId = 1;
let stdoutBuf = '';
let workerStderr = '';
let workerRestarts = 0;

function spawnWorker() {
  if (worker && worker.exitCode === null) return;
  const onlyTestError = process.env.ZW_SIM_MODEL_ERROR === '1';
  workerStderr = '';
  workerInfo = { alive: false, pid: null, version: null, mujoco: null, startedAt: new Date().toISOString() };
  worker = spawn(PYTHON, ['-u', WORKER], {
    cwd: ROOT,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, ...(onlyTestError ? { ZW_SIM_FORCE_MODEL_ERROR: '1' } : {}) },
    windowsHide: true,
  });
  workerInfo.pid = worker.pid;
  workerInfo.alive = true;
  stdoutBuf = '';
  worker.stdout.setEncoding('utf8');
  worker.stdout.on('data', (chunk) => {
    stdoutBuf += chunk;
    let idx;
    while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
      const line = stdoutBuf.slice(0, idx).trim();
      stdoutBuf = stdoutBuf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.event === 'ready') {
        workerInfo.version = '1';
        workerInfo.mujoco = msg.mujoco;
        modelLoaded = true;
      } else if (msg.event === 'model_error') {
        modelLoadError = msg.message;
      }
      if (typeof msg.id === 'number' && pending.has(msg.id)) {
        const res = pending.get(msg.id);
        pending.delete(msg.id);
        res(msg);
      }
    }
  });
  worker.stderr.setEncoding('utf8');
  worker.stderr.on('data', (c) => { workerStderr = (workerStderr + c).slice(-4000); });
  worker.on('exit', (code, signal) => {
    workerInfo.alive = false;
    const err = `MuJoCo worker exited (code=${code}, signal=${signal ?? 'none'})${workerStderr ? ': ' + workerStderr.trim().split('\n').slice(-1)[0] : ''}`;
    // fail all pending requests + the active run — an unexpected exit is NEVER success.
    for (const [, res] of pending) res({ ok: false, error: 'WORKER_EXITED', message: err });
    pending.clear();
    onWorkerExit(err);
  });
  worker.on('error', (e) => {
    workerInfo.alive = false;
    onWorkerExit(`MuJoCo worker spawn error: ${e.message}`);
  });
}

let modelLoaded = false;
let modelLoadError = null;

function ask(cmd, timeoutMs = 20000) {
  return new Promise((resolve) => {
    if (!worker || workerInfo.alive === false) {
      resolve({ ok: false, error: 'WORKER_NOT_RUNNING', message: 'MuJoCo worker is not running.' });
      return;
    }
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); resolve({ ok: false, error: 'WORKER_TIMEOUT', message: 'Worker did not respond in time.' }); }, timeoutMs);
    pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    try { worker.stdin.write(JSON.stringify({ id, ...cmd }) + '\n'); } catch (e) { clearTimeout(timer); pending.delete(id); resolve({ ok: false, error: 'WRITE_FAILED', message: String(e) }); }
  });
}

/* ------------------------------------------------------------------ run --- */
let run = {
  runId: null, scenario: null, controller: null, seconds: 0, totalSteps: 0, speed: DEFAULT_SPEED,
  status: 'idle', seq: 0, state: null, error: null, result: null, startedAt: null, finishedAt: null,
  logs: [], timer: null, wallStart: 0, wallSimBase: 0, lastProgressAt: 0,
};
let runCounter = 0;
let lastCompletedResult = null;

function stopTimer() {
  if (run.timer) { clearInterval(run.timer); run.timer = null; }
}

function logRun(message, level = 'info') {
  run.logs.push({ ts: new Date().toISOString(), level, message });
  if (run.logs.length > MAX_LOG) run.logs.splice(0, run.logs.length - MAX_LOG);
}

function onWorkerExit(err) {
  const active = run.status === 'running' || run.status === 'paused' || run.status === 'queued' || run.status === 'cancelling';
  if (active) {
    stopTimer();
    run.status = 'failed';
    run.error = { code: 'WORKER_EXITED', message: err };
    run.finishedAt = new Date().toISOString();
    logRun(err, 'error');
  }
}

function scheduleTimer() {
  stopTimer();
  if (run.status !== 'running') return;
  run.timer = setInterval(() => { void tick(); }, TICK_MS);
}

async function tick() {
  if (run.status !== 'running') return;
  // advance simulation by (TICK_MS * speed) ms of sim time per tick * speed
  const dtReal = TICK_MS;
  const wantSimMs = dtReal * run.speed;
  const stepsPerTick = Math.max(1, Math.min(STEP_CALL_MAX, Math.round((wantSimMs / 1000) / 0.002)));
  const resp = await ask({ cmd: 'step', steps: stepsPerTick });
  if (run.status !== 'running') return; // cancelled / paused while waiting
  if (!resp.ok) {
    stopTimer();
    run.status = 'failed';
    run.error = { code: resp.error || 'STEP_FAILED', message: resp.message || 'Physics step failed.' };
    run.finishedAt = new Date().toISOString();
    logRun(`Simulation error: ${run.error.message}`, 'error');
    return;
  }
  run.state = resp.state;
  run.seq += 1;
  if (resp.done) {
    stopTimer();
    const res = await ask({ cmd: 'result' });
    if (res.ok && res.result) {
      // The bridge is the source of truth for the public run id: stamp it onto the
      // worker's result so the adapter's runId check matches the state stream.
      run.result = { ...res.result, runId: run.runId, workerRunId: res.result.runId };
      lastCompletedResult = run.result;
    } else {
      stopTimer();
      run.status = 'failed';
      run.error = { code: 'RESULT_FAILED', message: res.message || 'Could not read the simulation result.' };
      run.finishedAt = new Date().toISOString();
      logRun(run.error.message, 'error');
      return;
    }
    run.status = 'completed';
    run.finishedAt = new Date().toISOString();
    if (run.result && run.result.final) run.state = run.result.final;
    logRun(`Simulation complete: ${run.steps} physics steps, sim time ${run.state?.simTime ?? '?'} s.`, 'info');
  }
}

/* ------------------------------------------------------------------ HTTP -- */
function json(res, status, body) {
  const data = JSON.stringify(body);
  const cors = res.__cors ?? null;
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    ...(cors ? {
      'access-control-allow-origin': cors,
      'access-control-allow-headers': 'content-type',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
      vary: 'Origin',
    } : {}),
    'cache-control': 'no-store',
  });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1_000_000) { req.destroy(); } });
    req.on('end', () => {
      if (!data) { resolve({}); return; }
      try { resolve(JSON.parse(data)); } catch { resolve({ __parseError: true }); }
    });
  });
}

function sanitizeScenario(v) {
  // free-stand: DSH-ZW-FREE-STANDING-001 (no gantry / no assist); drop; stand (legacy assisted)
  if (v === 'drop') return 'drop';
  if (v === 'free-stand') return 'free-stand';
  // dynamic-balance: DSH-ZW-DYNAMIC-BALANCE-001 (synthetic sensors + estimator + dynamic balance)
  if (v === 'dynamic-balance') return 'dynamic-balance';
  return 'stand';
}
function sanitizeController(v, scenario) {
  if (scenario === 'dynamic-balance') return 'dynamic-balance';
  if (scenario === 'free-stand') return 'balance-pd';
  if (scenario === 'drop') return 'none';
  return v === 'balance-pd' ? 'balance-pd' : v === 'none' ? 'none' : 'gantry-pd';
}
/** Dynamic-balance sensor options: { noiseScale, latencyMs, seed, fault? } — clamped. */
function sanitizeSensor(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const num = (x, lo, hi, dflt) => { const n = Number(x); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt; };
  const out = {
    noiseScale: num(v.noiseScale, 0, 6, 1),
    latencyMs: num(v.latencyMs, 0, 250, 20),
    seed: Math.round(num(v.seed, 0, 1e6, 0)),
  };
  const f = v.fault;
  if (f && typeof f === 'object' && ['accel_bias_step', 'accel_spike', 'gyro_spike', 'nan', 'contact_dropout'].includes(f.type)) {
    out.fault = {
      type: f.type,
      tStart: num(f.tStart, 0, 115, 3),
      tEnd: num(f.tEnd, 0.1, 119, 5),
    };
  }
  return out;
}
function sanitizeSeconds(v) { const n = Number(v); if (!Number.isFinite(n)) return 6; return Math.max(0.2, Math.min(120, n)); }
function sanitizeSpeed(v) { const n = Number(v); if (!Number.isFinite(n)) return DEFAULT_SPEED; return Math.max(0.25, Math.min(8, n)); }
/** External disturbance list: [{tStart, duration, fx, fy, fz}] (max 20, |F| <= 2000 N, t 0..120, dur 0.01..5). */
function sanitizePerturbations(v) {
  if (!Array.isArray(v)) return null;
  const out = [];
  for (const item of v.slice(0, 20)) {
    if (!item || typeof item !== 'object') continue;
    const t0 = Number(item.tStart ?? 0);
    const dur = Number(item.duration ?? 0.1);
    let fx = Number(item.fx ?? 0);
    let fy = Number(item.fy ?? 0);
    let fz = Number(item.fz ?? 0);
    if (![t0, dur, fx, fy, fz].every(Number.isFinite)) continue;
    const mag = Math.hypot(fx, fy, fz);
    if (mag > 2000) { const s = 2000 / mag; fx *= s; fy *= s; fz *= s; }
    out.push({ tStart: Math.max(0, Math.min(120, t0)), duration: Math.max(0.01, Math.min(5, dur)), fx: Math.round(fx * 100) / 100, fy: Math.round(fy * 100) / 100, fz: Math.round(fz * 100) / 100 });
  }
  return out.length ? out : null;
}
function sanitizeTargets(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {};
  let n = 0;
  for (const [k, val] of Object.entries(v)) {
    if (typeof k !== 'string' || k.length > 40) continue;
    const num = Number(val);
    if (!Number.isFinite(num)) continue;
    out[k] = Math.max(-170, Math.min(170, num));
    n += 1;
    if (n > 40) break;
  }
  return Object.keys(out).length ? out : null;
}

const server = createServer(async (req, res) => {
  try {
    if (!hostAllowed(req)) {
      res.writeHead(403, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ ok: false, error: 'FORBIDDEN_HOST', message: 'This bridge only accepts loopback Host headers (127.0.0.1 / localhost).' }));
      return;
    }
    const cors = corsFor(req);
    res.__cors = cors;
    if (req.method === 'OPTIONS') {
      if (req.headers.origin && !cors) {
        res.writeHead(403, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ ok: false, error: 'FORBIDDEN_ORIGIN', message: 'Origin not allowed. Start the bridge with ZW_SIM_ORIGIN set to this origin to allow it.' }));
        return;
      }
      res.writeHead(204, { ...(cors ? { 'access-control-allow-origin': cors, 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'GET,POST,OPTIONS', vary: 'Origin' } : {}), 'cache-control': 'no-store' });
      res.end();
      return;
    }
    if (req.method === 'POST' && req.headers.origin && !cors) {
      res.writeHead(403, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ ok: false, error: 'FORBIDDEN_ORIGIN', message: 'Origin not allowed. Start the bridge with ZW_SIM_ORIGIN set to this origin to allow it.' }));
      return;
    }
    const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
    const path = url.pathname;

    if (req.method === 'GET' && path === '/health') {
      const ping = workerInfo.alive ? await ask({ cmd: 'ping' }, 3000) : { ok: false };
      return json(res, 200, {
        ok: workerInfo.alive && ping.ok,
        worker: { alive: workerInfo.alive && ping.ok, pid: workerInfo.pid, python: ping.python ?? null, mujoco: ping.mujoco ?? null, modelLoaded },
        modelError: modelLoadError,
        run: { runId: run.runId, status: run.status, scenario: run.scenario, seq: run.seq, error: run.error },
        endpoints: ['GET /health', 'POST /sim/start', 'GET /sim/state', 'POST /sim/pause', 'POST /sim/resume', 'POST /sim/cancel', 'GET /sim/result', 'POST /worker/restart'],
      });
    }

    if (req.method === 'POST' && path === '/sim/start') {
      const body = await readBody(req);
      if (body.__parseError) return json(res, 400, { ok: false, error: 'BAD_JSON', message: 'Request body is not valid JSON.' });
      if (!workerInfo.alive) return json(res, 503, { ok: false, error: 'WORKER_NOT_RUNNING', message: 'MuJoCo worker is not running. Start the bridge (node simulation/worker_bridge.mjs) with the project venv installed.' });
      if (run.status === 'running' || run.status === 'paused' || run.status === 'queued') return json(res, 409, { ok: false, error: 'RUN_ACTIVE', message: `A simulation run is already active (${run.runId}, ${run.status}).` });
      const scenario = sanitizeScenario(body.scenario);
      const controller = sanitizeController(body.controller, scenario);
      const seconds = sanitizeSeconds(body.seconds);
      const speed = sanitizeSpeed(body.speed);
      const targetJointsDeg = sanitizeTargets(body.targetJointsDeg);
      const perturbations = sanitizePerturbations(body.perturbations);
      const sensor = scenario === 'dynamic-balance' ? sanitizeSensor(body.sensor) : null;
      const stepping = scenario === 'dynamic-balance' ? body.stepping !== false : null;
      const resp = await ask({ cmd: 'reset', scenario, seconds, controller, targetJointsDeg, perturbations, ...(sensor ? { sensor } : {}), ...(stepping !== null ? { stepping } : {}) });
      if (!resp.ok) return json(res, 500, { ok: false, error: resp.error || 'RESET_FAILED', message: resp.message || 'Worker reset failed.' });
      runCounter += 1;
      run = {
        runId: `mujoco-${Date.now().toString(36)}-${runCounter}`, scenario, controller, seconds, speed,
        totalSteps: resp.totalSteps, status: 'running', seq: 0, state: resp.state, error: null, result: null,
        startedAt: new Date().toISOString(), finishedAt: null, logs: [], timer: null,
      };
      const assistLabel = controller === 'dynamic-balance' ? 'DYNAMIC BALANCE (SYNTHETIC_SENSOR -> independent estimator -> controller; no gantry / no assist)' : controller === 'balance-pd' ? 'FREE STANDING (no gantry / no external assist)' : controller === 'gantry-pd' ? 'ASSISTED stand (legacy virtual gantry)' : 'no controller / no assist';
      logRun(`MuJoCo run started: scenario=${scenario}, controller=${controller} — ${assistLabel}; ${seconds}s (${resp.totalSteps} steps @ ${resp.timestep}s)${perturbations ? `, ${perturbations.length} perturbation(s)` : ''}${sensor ? `; sensor latency ${sensor.latencyMs} ms, noise x${sensor.noiseScale}, seed ${sensor.seed}${sensor.fault ? `, fault ${sensor.fault.type}` : ''}` : ''}${stepping !== null ? `; stepping ${stepping ? 'ON' : 'OFF'}` : ''}.`, 'info');
      scheduleTimer();
      return json(res, 200, { ok: true, runId: run.runId, scenario, controller, seconds, totalSteps: resp.totalSteps, perturbations, sensor: resp.sensor ?? null, stepping, state: resp.state });
    }

    if (req.method === 'GET' && path === '/sim/state') {
      return json(res, 200, { ok: true, run: { runId: run.runId, status: run.status, seq: run.seq, scenario: run.scenario, controller: run.controller, speed: run.speed, totalSteps: run.totalSteps, state: run.state, error: run.error, startedAt: run.startedAt, finishedAt: run.finishedAt }, logs: run.logs.slice(-50) });
    }
    if (req.method === 'POST' && path === '/sim/pause') {
      if (run.status !== 'running') return json(res, 409, { ok: false, error: 'NOT_RUNNING', message: `Run is ${run.status}.` });
      stopTimer();
      run.status = 'paused';
      logRun('Run paused.', 'info');
      return json(res, 200, { ok: true, status: run.status });
    }
    if (req.method === 'POST' && path === '/sim/resume') {
      if (run.status !== 'paused') return json(res, 409, { ok: false, error: 'NOT_PAUSED', message: `Run is ${run.status}.` });
      run.status = 'running';
      scheduleTimer();
      logRun('Run resumed.', 'info');
      return json(res, 200, { ok: true, status: run.status });
    }
    if (req.method === 'POST' && path === '/sim/cancel') {
      if (['completed', 'failed', 'cancelled', 'idle'].includes(run.status)) return json(res, 200, { ok: true, status: run.status, note: 'nothing active' });
      stopTimer();
      await ask({ cmd: 'cancel' });
      run.status = 'cancelled';
      run.finishedAt = new Date().toISOString();
      run.error = { code: 'CANCELLED', message: 'Cancelled by user.' };
      logRun('Run cancelled by user.', 'warn');
      return json(res, 200, { ok: true, status: run.status });
    }
    if (req.method === 'GET' && path === '/sim/result') {
      const result = run.result ?? lastCompletedResult;
      if (!result) return json(res, 404, { ok: false, error: 'NO_RESULT', message: 'No completed simulation result yet.' });
      return json(res, 200, { ok: true, result, runStatus: run.status, error: run.error });
    }
    if (req.method === 'POST' && path === '/worker/restart') {
      stopTimer();
      if (run.status === 'running' || run.status === 'paused') { run.status = 'failed'; run.error = { code: 'WORKER_RESTARTED', message: 'Worker restarted while the run was active.' }; run.finishedAt = new Date().toISOString(); }
      pending.clear();
      if (worker && worker.exitCode === null) { try { worker.kill(); } catch { /* ignore */ } }
      workerRestarts += 1;
      modelLoaded = false;
      modelLoadError = null;
      await new Promise((r) => setTimeout(r, 300));
      spawnWorker();
      return json(res, 200, { ok: true, restarted: true, restarts: workerRestarts });
    }
    if (req.method === 'POST' && path === '/shutdown') {
      stopTimer();
      if (worker && worker.exitCode === null) { try { worker.stdin.write(JSON.stringify({ id: 0, cmd: 'shutdown' }) + '\n'); } catch { /* ignore */ } setTimeout(() => { try { worker.kill(); } catch { /* ignore */ } }, 300); }
      json(res, 200, { ok: true, bye: true });
      setTimeout(() => process.exit(0), 500);
      return;
    }
    return json(res, 404, { ok: false, error: 'NOT_FOUND', message: `No such endpoint: ${req.method} ${path}` });
  } catch (e) {
    try { json(res, 500, { ok: false, error: 'BRIDGE_ERROR', message: String(e) }); } catch { /* ignore */ }
  }
});

/* ----------------------------------------------------------------- start ------------------------------------------- */
const venvExists = existsSync(PYTHON);
if (!venvExists) {
  console.error(`[bridge] Python venv not found at ${PYTHON}. Run: python -m venv .venv-mujoco && .venv-mujoco/Scripts/python -m pip install mujoco numpy`);
  process.exit(2);
}
spawnWorker();
server.listen(PORT, '127.0.0.1', () => {
  console.log(`[bridge] ZeroWorld MuJoCo bridge on http://127.0.0.1:${PORT} (worker pid ${worker?.pid ?? '?'})`);
});

function cleanup() {
  stopTimer();
  if (worker && worker.exitCode === null) { try { worker.kill(); } catch { /* ignore */ } }
}
process.on('SIGINT', () => { cleanup(); server.close(() => process.exit(0)); });
process.on('SIGTERM', () => { cleanup(); server.close(() => process.exit(0)); });
process.on('exit', cleanup);
