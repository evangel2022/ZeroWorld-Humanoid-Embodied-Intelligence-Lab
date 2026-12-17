// DSH-ZW-RELEASE-SPRINT-001 · bridge loopback / CORS hardening test.
// Starts the bridge on 8798 (default origin policy: 127.0.0.1:4173 / localhost:4173) and checks:
//   - allowed preview origin gets CORS headers + can call /health and (OPTIONS) /sim/start;
//   - a foreign Origin gets no CORS header, and its POST /sim/start + OPTIONS are rejected (403);
//   - a non-loopback Host header is rejected (403 FORBIDDEN_HOST) — DNS-rebinding protection;
//   - a non-browser client (no Origin, node fetch) still works (bridge tests / CLI);
//   - ZW_SIM_ORIGIN='*' opt-in still allows any origin (explicit override).
// No MuJoCo worker is required for these HTTP-level checks (worker will fail to start if the
// venv is absent; /health still answers ok:false — the guard checks run before the worker).
// Writes _audit/ZW-RELEASE-SPRINT-001/evidence/bridge-security.json
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(HERE);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = {};
function check(name, ok, detail) { checks[name] = { ok: Boolean(ok), detail: detail ?? null }; }
const BASE = (port) => `http://127.0.0.1:${port}`;

async function waitHealthy(port, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { const r = await fetch(`${BASE(port)}/health`); if (r.ok) return true; } catch { /* retry */ }
    await sleep(200);
  }
  return false;
}
async function raw(port, path, opts = {}) {
  // `fetch` sets Host automatically; for the Host test we need a raw socket request.
  const http = await import('node:http');
  return await new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: opts.method ?? 'GET', headers: opts.headers ?? {} }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', (e) => resolve({ status: 0, headers: {}, body: String(e) }));
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

const results = {};
try {
  // ---- default policy bridge (port 8798) ----
  const port = 8798;
  const b = spawn(process.execPath, [join(HERE, 'worker_bridge.mjs')], { cwd: ROOT, env: { ...process.env, ZW_SIM_PORT: String(port), ZW_SIM_TICK_MS: '50' }, stdio: 'ignore', windowsHide: true });
  results.default = {};
  const up = await waitHealthy(port);
  check('bridge.up', up);
  if (up) {
    // allowed preview origin
    let r = await raw(port, '/health', { headers: { origin: 'http://127.0.0.1:4173' } });
    results.default.allowed = { status: r.status, acao: r.headers['access-control-allow-origin'] ?? null };
    check('allowed_origin.health', r.status === 200 && r.headers['access-control-allow-origin'] === 'http://127.0.0.1:4173', results.default.allowed);
    r = await raw(port, '/sim/start', { method: 'OPTIONS', headers: { origin: 'http://127.0.0.1:4173', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } });
    results.default.preflight = { status: r.status, acao: r.headers['access-control-allow-origin'] ?? null };
    check('allowed_origin.preflight', r.status === 204 && r.headers['access-control-allow-origin'] === 'http://127.0.0.1:4173', results.default.preflight);
    // foreign origin → no ACAO on GET, 403 on POST and OPTIONS
    r = await raw(port, '/health', { headers: { origin: 'http://evil.example' } });
    results.default.foreignGet = { status: r.status, acao: r.headers['access-control-allow-origin'] ?? null };
    check('foreign_origin.get_no_cors', r.status === 200 && !r.headers['access-control-allow-origin'], results.default.foreignGet);
    r = await raw(port, '/sim/start', { method: 'POST', headers: { origin: 'http://evil.example', 'content-type': 'application/json' }, body: JSON.stringify({ scenario: 'stand', seconds: 1 }) });
    results.default.foreignPost = { status: r.status, body: r.body.slice(0, 160), acao: r.headers['access-control-allow-origin'] ?? null };
    check('foreign_origin.post_rejected', r.status === 403 && r.body.includes('FORBIDDEN_ORIGIN'), results.default.foreignPost);
    r = await raw(port, '/sim/start', { method: 'OPTIONS', headers: { origin: 'http://evil.example', 'access-control-request-method': 'POST' } });
    results.default.foreignOptions = { status: r.status };
    check('foreign_origin.options_rejected', r.status === 403, results.default.foreignOptions);
    // non-loopback Host header → 403 FORBIDDEN_HOST (DNS rebinding)
    r = await raw(port, '/health', { headers: { host: 'evil.example' } });
    results.default.foreignHost = { status: r.status, body: r.body.slice(0, 160) };
    check('foreign_host.rejected', r.status === 403 && r.body.includes('FORBIDDEN_HOST'), results.default.foreignHost);
    // no Origin (node/CLI) → allowed, no CORS headers needed
    r = await raw(port, '/health');
    results.default.noOrigin = { status: r.status, acao: r.headers['access-control-allow-origin'] ?? null };
    check('no_origin.health_ok', r.status === 200 && !r.headers['access-control-allow-origin'], results.default.noOrigin);
    // worker may be absent in the venv-less case: /sim/start without Origin should not be a 403 (503 or 200)
    r = await raw(port, '/sim/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scenario: 'stand', seconds: 0.3 }) });
    results.default.noOriginPost = { status: r.status, body: r.body.slice(0, 120) };
    check('no_origin.post_not_forbidden', r.status !== 403, results.default.noOriginPost);
    if (r.status === 200) { try { await fetch(`${BASE(port)}/shutdown`, { method: 'POST' }); } catch { /* ignore */ } }
  }
  try { await fetch(`${BASE(port)}/shutdown`, { method: 'POST' }); } catch { /* ignore */ }
  await sleep(500);
  try { b.kill(); } catch { /* ignore */ }

  // ---- explicit '*' override (port 8799) ----
  const port2 = 8799;
  const b2 = spawn(process.execPath, [join(HERE, 'worker_bridge.mjs')], { cwd: ROOT, env: { ...process.env, ZW_SIM_PORT: String(port2), ZW_SIM_TICK_MS: '50', ZW_SIM_ORIGIN: '*' }, stdio: 'ignore', windowsHide: true });
  const up2 = await waitHealthy(port2);
  check('override.bridge.up', up2);
  if (up2) {
    const r = await raw(port2, '/health', { headers: { origin: 'http://evil.example' } });
    results.override = { status: r.status, acao: r.headers['access-control-allow-origin'] ?? null };
    check('override_star.allows_any_origin', r.status === 200 && r.headers['access-control-allow-origin'] === '*', results.override);
  }
  try { await fetch(`${BASE(port2)}/shutdown`, { method: 'POST' }); } catch { /* ignore */ }
  await sleep(300);
  try { b2.kill(); } catch { /* ignore */ }
} catch (e) {
  check('exception', false, String(e?.stack || e));
}

const passed = Object.values(checks).filter((c) => c.ok).length;
const total = Object.keys(checks).length;
const out = { generatedAt: new Date().toISOString(), passed, total, checks, results };
mkdirSync(join(ROOT, '_audit', 'ZW-RELEASE-SPRINT-001', 'evidence'), { recursive: true });
writeFileSync(join(ROOT, '_audit', 'ZW-RELEASE-SPRINT-001', 'evidence', 'bridge-security.json'), JSON.stringify(out, null, 1), 'utf-8');
for (const [k, v] of Object.entries(checks)) console.log((v.ok ? 'PASS ' : 'FAIL ') + k + (v.ok ? '' : ' ' + JSON.stringify(v.detail)));
console.log(`${passed}/${total} passed`);
process.exit(passed === total ? 0 : 1);
