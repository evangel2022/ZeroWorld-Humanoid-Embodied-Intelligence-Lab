// DSH-ZW-REAL-SIMULATION-001 · P3: model-load failure path through the bridge.
// Starts a bridge with ZW_SIM_MODEL_ERROR=1 (worker refuses to load the model) →
// /health.ok=false, modelError set, /sim/start → 503, no run created.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(HERE);
const PORT = 8793;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const proc = spawn(process.execPath, [join(HERE, 'worker_bridge.mjs')], { cwd: ROOT, env: { ...process.env, ZW_SIM_PORT: String(PORT), ZW_SIM_MODEL_ERROR: '1' }, stdio: 'ignore', windowsHide: true });
let health = null;
for (let i = 0; i < 50; i += 1) {
  try { const r = await fetch(`${BASE}/health`); if (r.ok) { health = await r.json(); break; } } catch { /* retry */ }
  await sleep(200);
}
let startStatus = null; let startBody = null;
if (health) {
  const r = await fetch(`${BASE}/sim/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scenario: 'stand', seconds: 1 }) });
  startStatus = r.status; startBody = await r.json().catch(() => null);
}
const out = { healthOk: health?.ok, workerAlive: health?.worker?.alive, modelError: health?.modelError, startStatus, startBody };
const ok = health && health.ok === false && health.worker.alive === false && Boolean(health.modelError) && startStatus === 503;
writeFileSync(join(HERE, 'bridge-model-error.json'), JSON.stringify({ ...out, ok }, null, 2));
console.log(JSON.stringify({ ...out, ok }, null, 2));
try { proc.kill(); } catch { /* ignore */ }
process.exit(ok ? 0 : 1);
