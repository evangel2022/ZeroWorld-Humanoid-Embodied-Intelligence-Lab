import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * DSH-ZW-DYNAMIC-BALANCE-001 · E2E: Simulation Lab — Dynamic balance.
 *
 * Real bridge (node simulation/worker_bridge.mjs → Python venv → MuJoCo) on 8787.
 * Covers: dynamic-balance scenario selectable; the four layers are shown separately
 * (Ground Truth / SYNTHETIC_SENSOR / ESTIMATE / CONTROLLER) + step records; standing
 * outcome with no steps; a 150 N push with stepping ON triggers a recovery step that
 * lands (landing record shown); a 300 N push with stepping OFF falls and is reported
 * honestly (FALLEN + fall time), and the 3D root pose follows the fallen pelvis
 * (no "base pose not rendered" limitation anymore).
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
  await page.getByTestId('sim-physics-scenario').selectOption('dynamic-balance');
  await expect(page.getByTestId('sim-dyn-balance-panel')).toBeVisible();
}

const text = async (page: Page, id: string) => (await page.getByTestId(id).innerText()).replace(/\s+/g, ' ').trim();
async function waitCompleted(page: Page, timeout = 90000) {
  await page.waitForFunction(() => (document.querySelector('[data-testid="sim-physics-run-state"]')?.textContent ?? '').includes('completed'), undefined, { timeout });
  await page.waitForTimeout(400);
}

test.describe('Simulation Lab — Dynamic balance (synthetic sensors + estimator + controller)', () => {
  test.beforeAll(async () => {
    test.skip(!hasVenv, 'project-local .venv-mujoco (MuJoCo) is not installed');
    if (!(await bridgeHealthy())) await startBridge();
  });
  test.afterAll(async () => {
    await stopBridge();
  });

  test('dynamic-balance scenario: separates GT / SYNTHETIC_SENSOR / ESTIMATE / CONTROLLER; stands with no steps; root pose synced', async ({ page }) => {
    test.setTimeout(150_000);
    await openRealPhysics(page);
    await expect(page.getByTestId('sim-dyn-mode')).toContainText('DYNAMIC BALANCE');
    await expect(page.getByTestId('sim-dyn-mode')).toContainText('no gantry');
    await expect(page.getByTestId('sim-dyn-mode')).toContainText('no assist');
    await expect(page.getByTestId('sim-viewport')).toContainText('DYNAMIC BALANCE · SYNTHETIC_SENSOR');
    await expect(page.getByTestId('sim-viewport')).toContainText('root pose synced');
    await expect(page.getByTestId('sim-dyn-controller')).toContainText('capture-point ankle feedback');
    await expect(page.getByTestId('sim-dyn-stepping')).not.toBeChecked();
    await expect(page.getByTestId('sim-dyn-stepping-wrap')).toContainText('default off');

    await page.getByTestId('sim-physics-start').click(); // "Run dynamic balance", 10 s
    await expect(page.getByTestId('sim-physics-run-state')).toContainText('running', { timeout: 15000 });
    // live layers: GT, synthetic sensor, estimate, controller
    await expect(page.getByTestId('sim-dyn-gt-attitude')).toContainText('Ground Truth', { timeout: 20000 });
    await expect(page.getByTestId('sim-dyn-sensor')).toContainText('gyro', { timeout: 20000 });
    await expect(page.getByTestId('sim-dyn-sensor')).toContainText('synthetic — never Ground Truth');
    await expect(page.getByTestId('sim-dyn-balance-panel')).toContainText('SYNTHETIC_SENSOR');
    await expect(page.getByTestId('sim-dyn-est-attitude')).toContainText('quality', { timeout: 20000 });
    await expect(page.getByTestId('sim-dyn-est-com')).toContainText('CP');
    await expect(page.getByTestId('sim-dyn-est-support')).toContainText('support');
    await expect(page.getByTestId('sim-dyn-ctl')).toContainText('ankle', { timeout: 20000 });
    await expect(page.getByTestId('sim-viewport-dyn-readout')).toContainText('est pitch', { timeout: 20000 });
    await waitCompleted(page);
    await expect(page.getByTestId('sim-dyn-outcome-badge')).toContainText('STANDING — dynamic balance success');
    const outcome = await text(page, 'sim-dyn-outcome');
    expect(outcome).toContain('steps 0 planned / 0 landed / 0 successful');
    expect(outcome).toContain('assist 0.0 N');
    expect(outcome).toContain('stood 10.00 s of 10.00 s');
    expect(await text(page, 'sim-dyn-steps')).toContain('no steps yet');
    const result = await text(page, 'sim-physics-result');
    expect(result).toContain('REAL_PHYSICS_SIMULATION result');
    expect(result).toContain('scenario dynamic-balance');
    expect(result).toContain('controller dynamic-balance');
    expect(result).toContain('no virtual gantry');
    expect(result).toContain('never ground truth');
    await expect(page.getByTestId('sim-physics-assist')).toContainText('none');
  });

  test('150 N push with stepping ON: a recovery step is triggered and lands (planned vs actual landing record)', async ({ page }) => {
    test.setTimeout(150_000);
    await openRealPhysics(page);
    // recovery stepping is experimental and OFF by default; enable it explicitly for this test
    await expect(page.getByTestId('sim-dyn-stepping')).not.toBeChecked();
    await page.getByTestId('sim-dyn-stepping').check();
    await page.getByTestId('sim-dyn-push-mag').selectOption('150');
    await page.getByTestId('sim-dyn-push-dir').selectOption('+x');
    await page.getByTestId('sim-physics-start').click();
    // a step record appears while running (forward step of the swing foot)
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="sim-dyn-steps"]');
      return (el?.textContent ?? '').includes('forward');
    }, undefined, { timeout: 40000 });
    const stepsText = await text(page, 'sim-dyn-steps');
    expect(stepsText).toContain('#1 forward');
    expect(stepsText).toMatch(/plan \[.*\] actual \[.*\]/);
    expect(stepsText).toMatch(/err .* cm/);
    expect(stepsText).toMatch(/lift .* cm/);
    expect(stepsText).toContain('contact true');
    await waitCompleted(page);
    // outcome is reported honestly (FALLEN or STANDING); the step was recorded either way
    const badge = await text(page, 'sim-dyn-outcome-badge');
    expect(badge).toMatch(/STANDING — dynamic balance success|FALLEN — dynamic balance failed|UNSTABLE/);
    const outcome = await text(page, 'sim-dyn-outcome');
    expect(outcome).toMatch(/steps [1-9]\d* planned \/ [1-9]\d* landed/);
    expect(outcome).toContain('assist 0.0 N');
  });

  test('300 N push with stepping OFF: falls and is reported honestly; the 3D root pose follows the fallen pelvis', async ({ page }) => {
    test.setTimeout(150_000);
    await openRealPhysics(page);
    await page.getByTestId('sim-dyn-stepping').uncheck();
    await page.getByTestId('sim-dyn-push-mag').selectOption('300');
    await page.getByTestId('sim-dyn-push-dir').selectOption('+x');
    await page.getByTestId('sim-physics-start').click();
    await expect(page.getByTestId('sim-dyn-live-outcome')).toContainText('FALLEN', { timeout: 45000 });
    // fallen: the 3D root pose is synced (the old "base pose not rendered" note must NOT appear)
    await expect(page.locator('[data-testid="sim-viewport-fallen-note"]')).toHaveCount(0);
    await expect(page.getByTestId('sim-viewport-dyn-readout')).toContainText('GT pitch', { timeout: 20000 });
    await waitCompleted(page);
    await expect(page.getByTestId('sim-dyn-outcome-badge')).toContainText('FALLEN — dynamic balance failed');
    const outcome = await text(page, 'sim-dyn-outcome');
    expect(outcome).toMatch(/fell at \d+\.\d+ s/);
    expect(outcome).toContain('steps 0 planned');
    const result = await text(page, 'sim-physics-result');
    expect(result).toContain('Outcome: fallen');
    expect(result).toContain('no fixed root');
    expect(await text(page, 'sim-physics-assist')).toContain('none');
  });
});
