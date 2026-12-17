import { test, expect, type Page } from '@playwright/test';

/**
 * ZW-3D-COMPATIBILITY-001 — resilience / failure-mode E2E (runs in the default
 * Playwright Chromium/SwiftShader project; failure states are browser-agnostic).
 *
 * Covers:
 *  - GLB HTTP failure -> explicit error state -> Retry (fresh canvas) -> ready
 *  - 3D lazy chunk failure -> chunk error boundary + Retry -> ready, page stays intact
 *  - WebGL context lost -> restoring state -> restored -> ready
 *  - keyboard focus scope: viewport 1-4 = camera presets, body 1-6 = page navigation
 */

const GLB = '**/models/h1/unitree-h1-meshopt.glb';
const CHUNK = '**/assets/RobotViewportSurface-*.js';

async function stateOf(page: Page, testId: string) {
  return page.getByTestId(testId).getAttribute('data-model-state');
}

async function waitState(page: Page, testId: string, states: string[], timeout = 90000) {
  await page.waitForFunction(
    ({ id, st }) => st.includes(document.querySelector(`[data-testid="${id}"]`)?.getAttribute('data-model-state') || ''),
    { id: testId, st: states },
    { timeout },
  );
}

test.describe('3D compatibility resilience', () => {
  test('GLB failure shows an explicit error and Retry recovers with a fresh WebGL canvas', async ({ page }) => {
    let fail = true;
    await page.route(GLB, (r) => (fail ? r.fulfill({ status: 500, body: 'boom' }) : r.continue()));
    await page.goto('/simulation');
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    const viewport = page.getByTestId('sim-viewport');
    await waitState(page, 'sim-viewport', ['error', 'ready', 'unavailable']);
    await expect(viewport).toHaveAttribute('data-model-state', 'error');
    await expect(page.getByTestId('robot-3d-error')).toBeVisible();
    await expect(page.getByTestId('robot-3d-error')).toContainText(/failed to load/i);
    // old 2D SVG must NOT come back as a silent fallback
    await expect(page.locator('[data-testid="sim-viewport"] svg.zw-humanoid')).toHaveCount(0);
    await expect(page.getByTestId('humanoid-robot')).toHaveCount(0);
    // network recovers -> Retry -> ready (fresh canvas; a force-lost canvas cannot host a new renderer)
    fail = false;
    await viewport.getByRole('button', { name: 'Retry' }).click();
    await waitState(page, 'sim-viewport', ['ready', 'error']);
    await expect(viewport).toHaveAttribute('data-model-state', 'ready');
    expect(await page.locator('[data-testid="sim-viewport"] canvas').count()).toBe(1);
    await expect(page.getByTestId('viewport-view-tag')).toContainText('UNITREE H1 · 19 DoF');
  });

  test('3D chunk failure keeps the page alive and shows a retryable error state', async ({ page }) => {
    test.setTimeout(120_000);
    let fail = true;
    await page.route(CHUNK, (r) => (fail ? r.fulfill({ status: 404, body: 'missing' }) : r.continue()));
    await page.goto('/simulation');
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    // The page shell (heading, toolbar, Joint Inspector) must still be rendered.
    await expect(page.getByRole('heading', { level: 1, name: 'Simulation Lab' })).toBeVisible();
    await expect(page.getByTestId('sim-toolbar')).toBeVisible();
    await expect(page.locator('[data-testid^="joint-row-"]')).toHaveCount(19);
    const viewport = page.getByTestId('sim-viewport');
    await expect(page.getByTestId('robot-3d-chunk-error')).toBeVisible({ timeout: 30000 });
    await expect(viewport).toHaveAttribute('data-model-state', 'error');
    // recover network -> Retry -> the lazy chunk loads and the real 3D surface mounts
    fail = false;
    await viewport.getByRole('button', { name: 'Retry' }).click();
    await waitState(page, 'sim-viewport', ['ready', 'error', 'unavailable'], 90000);
    await expect(viewport).toHaveAttribute('data-model-state', 'ready');
    await expect(page.getByTestId('robot-3d-canvas')).toBeVisible();
    await expect(page.getByTestId('viewport-view-tag')).toContainText('UNITREE H1 · 19 DoF');
    expect(await page.locator('[data-testid="sim-viewport"] canvas').count()).toBe(1);
  });

  test('WebGL context lost shows a restoring state and recovery returns to ready', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/simulation');
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await waitState(page, 'sim-viewport', ['ready', 'error', 'unavailable']);
    const viewport = page.getByTestId('sim-viewport');
    await expect(viewport).toHaveAttribute('data-model-state', 'ready');
    await page.waitForTimeout(800);
    await page.evaluate(() => {
      const canvas = document.querySelector('[data-testid="sim-viewport"] canvas') as HTMLCanvasElement;
      const gl = (canvas.getContext('webgl2') || canvas.getContext('webgl')) as WebGLRenderingContext;
      const ext = gl.getExtension('WEBGL_lose_context');
      (window as unknown as { __lose?: WEBGL_lose_context }).__lose = ext ?? undefined;
      ext?.loseContext();
    });
    await page.waitForFunction(
      () => document.querySelector('[data-testid="sim-viewport"]')?.getAttribute('data-model-state') !== 'ready',
      null,
      { timeout: 15000 },
    );
    await expect(viewport).toHaveAttribute('data-model-state', 'loading');
    await page.evaluate(() => (window as unknown as { __lose?: WEBGL_lose_context }).__lose?.restoreContext());
    await waitState(page, 'sim-viewport', ['ready', 'error'], 30000);
    await expect(viewport).toHaveAttribute('data-model-state', 'ready');
    await page.waitForTimeout(600);
    expect(Number(await viewport.getAttribute('data-fps'))).toBeGreaterThan(0);
  });

  test('keyboard focus scope: viewport 1-4 = camera presets; body focus 1-6 still navigates', async ({ page }) => {
    await page.goto('/simulation');
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await waitState(page, 'sim-viewport', ['ready', 'error', 'unavailable']);
    const viewport = page.getByTestId('sim-viewport');
    await viewport.focus();
    await page.keyboard.press('3');
    await expect(viewport).toHaveAttribute('data-camera', 'top');
    await expect(page.getByTestId('page-simulation')).toBeVisible();
    await page.keyboard.press('2');
    await expect(viewport).toHaveAttribute('data-camera', 'side');
    await page.keyboard.press('4');
    await expect(viewport).toHaveAttribute('data-camera', 'iso');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
    await page.keyboard.press('3');
    await expect(page.getByTestId('page-training')).toBeVisible();
  });

  test('synthetic two-finger pinch zooms the 3D camera (touch input; hardware NOT VERIFIED)', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/simulation');
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await waitState(page, 'sim-viewport', ['ready', 'error', 'unavailable']);
    const viewport = page.getByTestId('sim-viewport');
    await expect(viewport).toHaveAttribute('data-model-state', 'ready');
    const cdp = await page.context().newCDPSession(page);
    const box = (await page.getByTestId('robot-3d-canvas').boundingBox())!;
    const tx = box.x + box.width / 2;
    const ty = box.y + box.height / 2;
    const before = Number(await viewport.getAttribute('data-zoom'));
    const touch = (type: string, pts: { x: number; y: number }[]) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p, i) => ({ x: p.x, y: p.y, id: i + 1, radiusX: 4, radiusY: 4, force: 1 })) });
    const d0 = 60;
    await touch('touchStart', [{ x: tx - d0, y: ty }, { x: tx + d0, y: ty }]);
    for (let i = 1; i <= 12; i += 1) await touch('touchMove', [{ x: tx - (d0 + i * 6), y: ty }, { x: tx + (d0 + i * 6), y: ty }]);
    await touch('touchEnd', []);
    await expect.poll(async () => Number(await viewport.getAttribute('data-zoom')), { timeout: 5000 }).toBeGreaterThan(before);
    // mouse wheel still consistent after touch dolly
    const zoomAfterPinch = Number(await viewport.getAttribute('data-zoom'));
    await page.mouse.move(tx, ty);
    await page.mouse.wheel(0, 300);
    await expect.poll(async () => Number(await viewport.getAttribute('data-zoom')), { timeout: 5000 }).toBeLessThan(zoomAfterPinch);
  });
});
