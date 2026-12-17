import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * DSH-ZW-REAL-SIMULATION-001 · E2E: Simulation Lab — Mock vs Real physics (MuJoCo).
 *
 * Uses the real local worker bridge (node simulation/worker_bridge.mjs → Python
 * venv → MuJoCo). If the project venv is missing the real-run cases are skipped
 * (the unavailable-state case still runs against a closed port).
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
  try {
    await fetch('http://127.0.0.1:8787/shutdown', { method: 'POST' });
  } catch {
    /* not running */
  }
  await sleep(700);
  try {
    bridge?.kill();
  } catch {
    /* ignore */
  }
  bridge = null;
}

async function startBridge() {
  if (bridge) return;
  bridge = spawn(process.execPath, [join(ROOT, 'simulation', 'worker_bridge.mjs')], {
    cwd: ROOT,
    env: { ...process.env, ZW_SIM_PORT: '8787', ZW_SIM_TICK_MS: '50' },
    stdio: 'ignore',
    windowsHide: true,
  });
  for (let i = 0; i < 60; i += 1) {
    if (await bridgeHealthy()) return;
    await sleep(250);
  }
  throw new Error('bridge did not become healthy on 127.0.0.1:8787');
}

async function fresh(page: Page, path: string) {
  await page.goto(path);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
}

async function waitViewport(page: Page) {
  await page.waitForSelector('[data-testid="sim-viewport"]', { timeout: 30000 });
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-testid="sim-viewport"]');
      return el && ['ready', 'error', 'unavailable'].includes(el.getAttribute('data-model-state') || '');
    },
    undefined,
    { timeout: 90000 },
  );
}

const errorsOf = (page: Page) => {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));
  return errors;
};

test.describe('Simulation Lab — Mock vs Real physics (MuJoCo)', () => {
  test.beforeAll(async () => {
    // Start with NO bridge so the unavailable-state test is deterministic.
    if (await bridgeHealthy()) await stopBridge();
  });

  test.afterAll(async () => {
    await stopBridge();
  });

  test('real physics is explicitly unavailable when the worker bridge is not running (no fake simulation)', async ({ page }) => {
    await fresh(page, '/simulation');
    await waitViewport(page);
    await expect(page.getByTestId('sim-engine-mode-mock')).toHaveAttribute('aria-pressed', 'true');
    // default mode is mock: preview badge + mock controls only
    await expect(page.getByTestId('sim-physics-panel')).toHaveCount(0);
    await expect(page.getByTestId('sim-play')).toBeVisible();

    await page.getByTestId('sim-engine-mode-real').click();
    await expect(page.getByTestId('sim-physics-panel')).toBeVisible();
    await expect(page.getByTestId('sim-physics-status')).toContainText('Worker unavailable');
    await expect(page.getByTestId('sim-physics-unavailable')).toBeVisible();
    await expect(page.getByTestId('sim-physics-unavailable')).toContainText('Real physics unavailable');
    await expect(page.getByTestId('sim-physics-start')).toBeDisabled();
    // mock play/step controls are not shown in real mode (no mock run can masquerade as physics)
    await expect(page.getByTestId('sim-play')).toHaveCount(0);
    // viewport is labelled real physics, not preview
    await expect(page.getByTestId('sim-viewport')).toContainText('REAL PHYSICS');
  });

  test('real physics stand run: worker connected, steps/sim time/contact/pelvis readouts, completed result + REAL_PHYSICS_SIMULATION label', async ({ page }) => {
    test.skip(!hasVenv, 'project-local .venv-mujoco (MuJoCo) is not installed');
    await startBridge();
    await fresh(page, '/simulation');
    await waitViewport(page);
    const errors = errorsOf(page);

    await page.getByTestId('sim-engine-mode-real').click();
    // poll picks up the worker (4 s interval) — click "Check worker" for immediate refresh
    await page.getByTestId('sim-physics-check').click();
    await expect(page.getByTestId('sim-physics-status')).toContainText('Worker connected', { timeout: 15000 });
    await expect(page.getByTestId('sim-physics-status')).toContainText('MuJoCo');

    await page.getByTestId('sim-physics-start').click();
    // live readouts while running
    await expect(page.getByTestId('sim-physics-run-state')).toContainText('running', { timeout: 15000 });
    await expect(page.getByTestId('sim-physics-steps')).not.toHaveText('0', { timeout: 15000 });
    await expect(page.getByTestId('sim-physics-pelvis')).toContainText('m');
    await expect(page.getByTestId('sim-physics-contacts')).not.toContainText('0 contact', { timeout: 15000 });
    // completes (~5 s sim at 1x)
    await expect(page.getByTestId('sim-physics-run-state')).toContainText('completed', { timeout: 40000 });
    await expect(page.getByTestId('sim-physics-simtime')).toContainText('5.00');
    await expect(page.getByTestId('sim-physics-steps')).toContainText('2500');
    const resultText = await page.getByTestId('sim-physics-result').innerText();
    expect(resultText).toContain('REAL_PHYSICS_SIMULATION result');
    expect(resultText).toContain('mujoco');
    expect(resultText).toContain('floor contacts');
    expect(resultText).toContain('virtual gantry');
    const stateText = await page.getByTestId('sim-physics-progress').innerText();
    expect(stateText).toContain('Physics steps');
    // floor normal force is real (> 0 N, roughly the robot weight)
    const forceText = await page.getByTestId('sim-physics-floor-force').innerText();
    const force = Number.parseFloat(forceText);
    expect(force).toBeGreaterThan(100);
    // the viewport readout shows sim time (not the mock dt)
    const readout = await page.getByTestId('sim-readout').innerText();
    expect(readout).toContain('sim t');
    expect(readout).toContain('floor force');
    // no runtime errors
    expect(errors.filter((e) => !/favicon|WebGL|GPU stall/i.test(e))).toEqual([]);
  });

  test('real physics pause / resume / cancel through the UI', async ({ page }) => {
    test.skip(!hasVenv, 'project-local .venv-mujoco (MuJoCo) is not installed');
    await startBridge();
    await fresh(page, '/simulation');
    await waitViewport(page);
    await page.getByTestId('sim-engine-mode-real').click();
    await page.getByTestId('sim-physics-check').click();
    await expect(page.getByTestId('sim-physics-status')).toContainText('Worker connected', { timeout: 15000 });
    await page.getByTestId('sim-physics-start').click();
    await expect(page.getByTestId('sim-physics-run-state')).toContainText('running', { timeout: 15000 });
    // pause
    await expect(page.getByTestId('sim-physics-pause')).toBeVisible();
    await page.getByTestId('sim-physics-pause').click();
    await expect(page.getByTestId('sim-physics-run-state')).toContainText('paused', { timeout: 10000 });
    const step1 = Number((await page.getByTestId('sim-physics-steps').innerText()).trim());
    await sleep(700);
    const step2 = Number((await page.getByTestId('sim-physics-steps').innerText()).trim());
    expect(step2).toBe(step1); // frozen while paused
    // resume then cancel
    await page.getByTestId('sim-physics-resume').click();
    await expect(page.getByTestId('sim-physics-run-state')).toContainText('running', { timeout: 10000 });
    await expect(page.getByTestId('sim-physics-cancel')).toBeVisible();
    await page.getByTestId('sim-physics-cancel').click();
    await expect(page.getByTestId('sim-physics-run-state')).toContainText('cancelled', { timeout: 15000 });
    await expect(page.getByTestId('sim-physics-result')).toHaveCount(0);
  });

  test('drop scenario: no controller, robot falls to the floor (physics-computed, not animation)', async ({ page }) => {
    test.skip(!hasVenv, 'project-local .venv-mujoco (MuJoCo) is not installed');
    await startBridge();
    await fresh(page, '/simulation');
    await waitViewport(page);
    await page.getByTestId('sim-engine-mode-real').click();
    await page.getByTestId('sim-physics-check').click();
    await expect(page.getByTestId('sim-physics-status')).toContainText('Worker connected', { timeout: 15000 });
    await page.getByTestId('sim-physics-scenario').selectOption('drop');
    await page.getByTestId('sim-physics-start').click();
    await expect(page.getByTestId('sim-physics-run-state')).toContainText('completed', { timeout: 40000 });
    const resultText = await page.getByTestId('sim-physics-result').innerText();
    expect(resultText).toContain('scenario drop');
    expect(resultText).toContain('controller none');
    // read the pelvis z from the readout: it fell far below the standing height (1.0 m)
    const pelvis = await page.getByTestId('sim-physics-pelvis').innerText();
    const z = Number.parseFloat(pelvis.trim().split(',')[2] ?? 'NaN');
    expect(z).toBeLessThan(0.6);
  });

  test('switching back to Mock restores the preview controls and hides the real physics panel', async ({ page }) => {
    await fresh(page, '/simulation');
    await waitViewport(page);
    await page.getByTestId('sim-engine-mode-real').click();
    await expect(page.getByTestId('sim-physics-panel')).toBeVisible();
    await page.getByTestId('sim-engine-mode-mock').click();
    await expect(page.getByTestId('sim-physics-panel')).toHaveCount(0);
    await expect(page.getByTestId('sim-play')).toBeVisible();
    await expect(page.getByTestId('sim-readout')).toContainText('dt');
    await expect(page.getByTestId('sim-viewport')).toContainText('Preview state · not simulated');
  });
});
