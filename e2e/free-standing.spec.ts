import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * DSH-ZW-FREE-STANDING-001 · E2E: Simulation Lab — Free standing (no gantry).
 *
 * Real bridge (node simulation/worker_bridge.mjs → Python venv → MuJoCo) on 8787.
 * Covers: free-standing scenario selectable; live controller/telemetry readouts;
 * standing outcome; a configured disturbance push that is recovered; a push that
 * causes a FALL, reported honestly (outcome badge FALLEN + fall time).
 * Skipped when the project venv is missing.
 */

const ROOT = process.cwd();
const PY = join(ROOT, '.venv-mujoco', 'Scripts', 'python.exe');
const hasVenv = existsSync(PY);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function bridgeHealthy(): Promise<boolean> {
  try {
    const r = await fetch('http://127.0.0.1:8787/health');
    if (!r.ok) return false;
    const j = (await r.json()) as { ok?: boolean; worker?: { alive?: boolean } };
    return j.ok === true && j.worker?.alive === true;
  } catch {
    return false;
  }
}
let bridge: ChildProcess | null = null;
async function stopBridge() {
  try { await fetch('http://127.0.0.1:8787/shutdown', { method: 'POST' }); } catch { /* ignore */ }
  await sleep(700);
  try { bridge?.kill(); } catch { /* ignore */ }
  bridge = null;
}
async function startBridge() {
  if (bridge) return;
  bridge = spawn(process.execPath, [join(ROOT, 'simulation', 'worker_bridge.mjs')], {
    cwd: ROOT, env: { ...process.env, ZW_SIM_PORT: '8787', ZW_SIM_TICK_MS: '50' }, stdio: 'ignore', windowsHide: true,
  });
  for (let i = 0; i < 60; i += 1) {
    if (await bridgeHealthy()) return;
    await sleep(250);
  }
  throw new Error('bridge did not become healthy on 127.0.0.1:8787');
}

async function openRealPhysics(page: Page) {
  await page.goto('/simulation');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForSelector('[data-testid="sim-viewport"]', { timeout: 30000 });
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="sim-viewport"]');
    return el && ['ready', 'error', 'unavailable'].includes(el.getAttribute('data-model-state') || '');
  }, undefined, { timeout: 90000 });
  await page.getByTestId('sim-engine-mode-real').click();
  await page.getByTestId('sim-physics-check').click();
  await expect(page.getByTestId('sim-physics-status')).toContainText('Worker connected', { timeout: 15000 });
}

test.describe('Simulation Lab — Free standing (no gantry)', () => {
  test.beforeAll(async () => {
    test.skip(!hasVenv, 'project-local .venv-mujoco (MuJoCo) is not installed');
    if (!(await bridgeHealthy())) await startBridge();
  });
  test.afterAll(async () => {
    await stopBridge();
  });

  test('free-stand scenario: controller/telemetry panel, no-assist label, standing outcome', async ({ page }) => {
    test.setTimeout(120_000);
    await openRealPhysics(page);
    await page.getByTestId('sim-physics-scenario').selectOption('free-stand');
    // free-standing panel appears; the legacy gantry is not used
    await expect(page.getByTestId('sim-free-stand-panel')).toBeVisible();
    await expect(page.getByTestId('sim-free-stand-mode')).toContainText('FREE STANDING');
    await expect(page.getByTestId('sim-free-stand-mode')).toContainText('no gantry');
    await expect(page.getByTestId('sim-free-stand-controller')).toContainText('balance-pd');
    await expect(page.getByTestId('sim-free-stand-controller')).toContainText('assist force = 0 N');
    // viewport badge says free standing + real physics, not preview
    await expect(page.getByTestId('sim-viewport')).toContainText('FREE STANDING · REAL PHYSICS');
    // default push is none
    await expect(page.getByTestId('sim-free-stand-perturbation')).toContainText('no push configured');

    await page.getByTestId('sim-physics-start').click(); // "Run free standing", 10 s sim
    // live controller state appears while running
    await expect(page.getByTestId('sim-physics-run-state')).toContainText('running', { timeout: 15000 });
    await expect(page.getByTestId('sim-free-stand-attitude')).toContainText('pitch', { timeout: 15000 });
    await expect(page.getByTestId('sim-free-stand-com')).toContainText('m', { timeout: 15000 });
    await expect(page.getByTestId('sim-free-stand-support')).toContainText('contact', { timeout: 15000 });
    await expect(page.getByTestId('sim-free-stand-ctrl-state')).toContainText('balance-pd');
    await expect(page.getByTestId('sim-free-stand-live-outcome')).toContainText('STANDING', { timeout: 15000 });
    // completes (10 s sim at ~0.74x real-time)
    await expect(page.getByTestId('sim-physics-run-state')).toContainText('completed', { timeout: 60000 });
    await expect(page.getByTestId('sim-free-stand-outcome-badge')).toContainText('STANDING — free-standing success');
    const outcomeText = await page.getByTestId('sim-free-stand-outcome').innerText();
    expect(outcomeText).toContain('assist 0.0 N');
    expect(outcomeText).toContain('stood 10.00 s of 10.00 s');
    // result panel is REAL_PHYSICS_SIMULATION and mentions free standing outcome
    const resultText = await page.getByTestId('sim-physics-result').innerText();
    expect(resultText).toContain('REAL_PHYSICS_SIMULATION result');
    expect(resultText).toContain('scenario free-stand');
    expect(resultText).toContain('controller balance-pd');
    expect(resultText).toContain('Outcome: standing');
    await expect(page.getByTestId('sim-physics-assist')).toContainText('none');
  });

  test('small disturbance (50 N push) is recovered; large push (200 N) causes a reported FALL', async ({ page }) => {
    test.setTimeout(180_000);
    await openRealPhysics(page);
    await page.getByTestId('sim-physics-scenario').selectOption('free-stand');
    // 50 N +x at t=1 s → recovered
    await page.getByTestId('sim-free-stand-push-mag').selectOption('50');
    await page.getByTestId('sim-free-stand-push-dir').selectOption('+x');
    await expect(page.getByTestId('sim-free-stand-perturbation')).toContainText('next push: 50 N +x');
    await page.getByTestId('sim-physics-start').click();
    await expect(page.getByTestId('sim-physics-run-state')).toContainText('completed', { timeout: 60000 });
    await expect(page.getByTestId('sim-free-stand-outcome-badge')).toContainText('STANDING');
    const pushResult = await page.getByTestId('sim-physics-result').innerText();
    expect(pushResult).toContain('perturbation: 50 N');
    expect(pushResult).toContain('Outcome: standing');

    // 200 N +x at t=1 s → falls; outcome must say FALLEN with a fall time
    await page.getByTestId('sim-free-stand-push-mag').selectOption('200');
    await page.getByTestId('sim-free-stand-push-dir').selectOption('+x');
    await page.getByTestId('sim-physics-start').click();
    await expect(page.getByTestId('sim-free-stand-live-outcome')).toContainText('FALLEN', { timeout: 40000 });
    await expect(page.getByTestId('sim-physics-run-state')).toContainText('completed', { timeout: 60000 });
    await expect(page.getByTestId('sim-free-stand-outcome-badge')).toContainText('FALLEN — free-standing failed');
    const fallText = await page.getByTestId('sim-free-stand-outcome').innerText();
    expect(fallText).toMatch(/fell at \d+\.\d+ s/);
    const fallResult = await page.getByTestId('sim-physics-result').innerText();
    expect(fallResult).toContain('Outcome: fallen');
    expect(fallResult).toMatch(/fell at \d+\.\d+ s/);
    expect(fallResult).toContain('assist 0.0 N');
    // the run still has the real-physics label (not mock), and the fall is visible in the log
    const log = await page.getByTestId('sim-physics-log').innerText();
    expect(log).toMatch(/FALLEN|fell at/);
  });
});
