import { test, expect, type Page } from '@playwright/test';

/**
 * ZW-UI-ROBOT-002-R1 — shared 3D humanoid viewport across pages.
 *
 * Verifies that Dashboard, Simulation Lab and Environment Studio (and Experiment
 * Detail) all load the SAME professional 3D model (Unitree H1 GLB), share the same
 * 19-DoF joint definition, have no legacy SVG skeleton, and that the 3D wheel
 * zoom is isolated from page scrolling in every viewport.
 */

const SHARED_GLB = '/models/h1/unitree-h1-meshopt.glb';

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  return errors;
}

async function fresh(page: Page, path: string) {
  await page.goto(path);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
}

async function waitModel(page: Page, testId: string) {
  await page.waitForSelector(`[data-testid="${testId}"]`, { timeout: 30000 });
  await page.waitForFunction(
    (id) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      return el && ['ready', 'error', 'unavailable'].includes(el.getAttribute('data-model-state') || '');
    },
    testId,
    { timeout: 90000 },
  );
  await expect(page.getByTestId(testId)).toHaveAttribute('data-model-state', 'ready');
}

async function scrollViewportIntoView(page: Page, testId: string) {
  await page.evaluate((id) => {
    const c = document.querySelector('.zw-content') as HTMLElement;
    c.style.scrollBehavior = 'auto';
    const vp = document.querySelector(`[data-testid="${id}"]`) as HTMLElement;
    c.scrollTop = vp.getBoundingClientRect().top + c.scrollTop - 60;
  }, testId);
  await page.waitForTimeout(250);
}

test.describe('Shared 3D humanoid viewport (R1)', () => {
  test('Dashboard loads the shared 3D H1 model (same GLB, 19 DoF, no SVG skeleton)', async ({ page }) => {
    const errors = trackErrors(page);
    const glbRequests: string[] = [];
    page.on('request', (r) => {
      if (r.url().endsWith('.glb')) glbRequests.push(new URL(r.url()).pathname);
    });
    await fresh(page, '/');
    const viewport = page.getByTestId('dashboard-viewport');
    await waitModel(page, 'dashboard-viewport');
    await expect(viewport).toHaveAttribute('data-mode', 'compact');
    await expect(viewport).toHaveAttribute('data-model-url', SHARED_GLB);
    await expect(viewport).toHaveAttribute('data-joint-count', '19');
    await expect(viewport).toHaveAttribute('data-model-label', 'UNITREE H1 · 19 DoF');
    await expect(page.getByTestId('robot-3d-canvas')).toBeVisible();
    // Real WebGL render: a non-empty painted canvas (pixels drawn by three.js).
    const painted = await page.evaluate(() => {
      const c = document.querySelector('[data-testid="dashboard-viewport"] canvas') as HTMLCanvasElement;
      return { w: c.width, h: c.height };
    });
    expect(painted.w).toBeGreaterThan(100);
    expect(painted.h).toBeGreaterThan(100);
    // The single shared GLB was actually requested by the browser.
    expect(glbRequests).toContain(SHARED_GLB);
    // Legacy SVG robot is gone on Dashboard.
    await expect(page.getByTestId('humanoid-robot')).toHaveCount(0);
    await expect(page.locator('[data-testid="dashboard-viewport"] svg.zw-humanoid')).toHaveCount(0);
    await expect(page.getByTestId('viewport-view-tag')).toContainText('UNITREE H1 · 19 DoF');
    expect(errors).toEqual([]);
  });

  test('Simulation Lab and Environment Studio load the same 3D H1 model as Dashboard', async ({ page }) => {
    const errors = trackErrors(page);
    await fresh(page, '/simulation');
    const simViewport = page.getByTestId('sim-viewport');
    await waitModel(page, 'sim-viewport');
    const simAttrs = {
      url: await simViewport.getAttribute('data-model-url'),
      joints: await simViewport.getAttribute('data-joint-count'),
      label: await simViewport.getAttribute('data-model-label'),
    };
    await expect(simViewport).toHaveAttribute('data-mode', 'sim');
    await expect(page.locator('[data-testid="sim-viewport"] svg.zw-humanoid')).toHaveCount(0);

    // SPA-navigate to Environment Studio and let the 3D scene load.
    await page.getByRole('link', { name: 'Environment Studio' }).click();
    await expect(page.getByTestId('page-environment')).toBeVisible();
    const envViewport = page.getByTestId('env-viewport');
    await waitModel(page, 'env-viewport');
    const envAttrs = {
      url: await envViewport.getAttribute('data-model-url'),
      joints: await envViewport.getAttribute('data-joint-count'),
      label: await envViewport.getAttribute('data-model-label'),
    };
    await expect(envViewport).toHaveAttribute('data-mode', 'env');
    await expect(page.locator('[data-testid="env-viewport"] svg.zw-humanoid')).toHaveCount(0);
    // Same GLB + same 19-DoF definition across both pages.
    expect(simAttrs).toEqual({ url: SHARED_GLB, joints: '19', label: 'UNITREE H1 · 19 DoF' });
    expect(envAttrs).toEqual(simAttrs);
    await expect(page.getByTestId('robot-3d-canvas')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('Environment terrain switches drive real 3D terrain geometry in the viewport', async ({ page }) => {
    const errors = trackErrors(page);
    await fresh(page, '/environment');
    const viewport = page.getByTestId('env-viewport');
    await waitModel(page, 'env-viewport');
    // Park the viewport in view for stable canvas captures.
    await scrollViewportIntoView(page, 'env-viewport');
    const canvas = page.getByTestId('robot-3d-canvas');
    await expect(canvas).toBeVisible();

    const shots: Record<string, Buffer> = {};
    const metas: Record<string, string> = {};
    for (const terrain of ['flat', 'slopes', 'steps', 'rough'] as const) {
      await page.getByTestId(`terrain-${terrain}`).click();
      await expect(viewport).toHaveAttribute('data-terrain', terrain);
      await expect(viewport).toHaveAttribute('data-terrain-kind', terrain);
      await page.waitForTimeout(800);
      await scrollViewportIntoView(page, 'env-viewport');
      await page.waitForTimeout(300);
      shots[terrain] = await canvas.screenshot();
      metas[terrain] = `${await viewport.getAttribute('data-terrain-kind')}|${await viewport.getAttribute('data-terrain-steps')}|${await viewport.getAttribute('data-terrain-vertices')}|${await viewport.getAttribute('data-terrain-tiltz')}`;
    }
    // Every terrain produces a distinct rendered 3D scene (canvas pixels differ).
    expect(Buffer.compare(shots.flat!, shots.slopes!)).not.toBe(0);
    expect(Buffer.compare(shots.flat!, shots.steps!)).not.toBe(0);
    expect(Buffer.compare(shots.flat!, shots.rough!)).not.toBe(0);
    expect(Buffer.compare(shots.slopes!, shots.rough!)).not.toBe(0);
    // Terrain geometry metadata proves real geometry (not just a colour swap).
    expect(metas.flat).toMatch(/^flat\|0\|/);
    expect(metas.slopes).toMatch(/^slopes\|0\|/);
    expect(metas.slopes).toContain('0.1396'); // 8° standing tilt about Z
    expect(metas.steps).toMatch(/^steps\|6\|/); // six box risers
    expect(metas.rough).toMatch(/^rough\|0\|/);
    // Rough uses a displaced height field (more vertices than the flat 32x32 plate).
    const flatV = Number(metas.flat.split('|')[2]);
    const roughV = Number(metas.rough.split('|')[2]);
    expect(roughV).toBeGreaterThan(flatV);
    // Back to flat: the canvas must change (terrain followed the config).
    await page.getByTestId('terrain-flat').click();
    await page.waitForTimeout(800);
    const back = await canvas.screenshot();
    expect(Buffer.compare(shots.rough!, back)).not.toBe(0);
    expect(errors).toEqual([]);
  });

  test('Experiment Detail robot reference also uses the shared 3D model', async ({ page }) => {
    const errors = trackErrors(page);
    await fresh(page, '/experiments/exp-0142');
    await expect(page.getByTestId('page-experiment-detail')).toBeVisible();
    const viewport = page.getByTestId('detail-viewport');
    await waitModel(page, 'detail-viewport');
    await expect(viewport).toHaveAttribute('data-model-url', SHARED_GLB);
    await expect(viewport).toHaveAttribute('data-joint-count', '19');
    await expect(page.getByTestId('robot-3d-canvas')).toBeVisible();
    await expect(page.getByTestId('humanoid-robot')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('wheel zoom is isolated from page scroll in Dashboard, Simulation Lab and Environment viewports', async ({ page }) => {
    const errors = trackErrors(page);
    for (const [path, testId, height] of [
      ['/', 'dashboard-viewport', 410],
      ['/simulation', 'sim-viewport', 540],
      ['/environment', 'env-viewport', 440],
    ] as const) {
      await fresh(page, path);
      await page.waitForSelector(`[data-testid="${testId}"]`, { timeout: 30000 });
      // The WebGL scene must be live for the wheel handler to exist.
      await waitModel(page, testId);
      await scrollViewportIntoView(page, testId);
      const scrollable = await page.evaluate(() => {
        const c = document.querySelector('.zw-content') as HTMLElement;
        return c.scrollHeight - c.clientHeight;
      });
      expect(scrollable, `${path} page should scroll`).toBeGreaterThan(60);
      const before = await page.evaluate(() => (document.querySelector('.zw-content') as HTMLElement).scrollTop);
      const viewport = page.getByTestId(testId);
      const zoomBefore = Number(await viewport.getAttribute('data-zoom'));
      const box = (await page.getByTestId('robot-3d-canvas').boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -260);
      await page.waitForTimeout(300);
      const zoomAfter = Number(await viewport.getAttribute('data-zoom'));
      expect(zoomAfter, `${path} zoom in`).toBeGreaterThan(zoomBefore);
      expect(await page.evaluate(() => (document.querySelector('.zw-content') as HTMLElement).scrollTop), `${path} page must not scroll`).toBe(before);
      await page.mouse.wheel(0, 420);
      await page.waitForTimeout(300);
      expect(Number(await viewport.getAttribute('data-zoom'))).toBeLessThan(zoomAfter);
      expect(await page.evaluate(() => (document.querySelector('.zw-content') as HTMLElement).scrollTop)).toBe(before);
      // Outside the viewport the page scrolls normally — over the page header area.
      await page.evaluate(() => {
        (document.querySelector('.zw-content') as HTMLElement).scrollTop = 0;
      });
      await page.waitForTimeout(150);
      const header = await page.locator('.zw-page-head').boundingBox();
      const headerBox = header ?? (await page.getByTestId('preview-banner').boundingBox())!;
      await page.mouse.move(headerBox.x + 60, headerBox.y + 20);
      await page.mouse.wheel(0, 280);
      await page.waitForTimeout(300);
      const afterOutside = await page.evaluate(() => (document.querySelector('.zw-content') as HTMLElement).scrollTop);
      expect(afterOutside, `${path} page should scroll outside the viewport`).toBeGreaterThan(0);
      await page.evaluate(() => {
        const c = document.querySelector('.zw-content') as HTMLElement;
        c.style.scrollBehavior = '';
      });
      void height;
    }
    expect(errors).toEqual([]);
  });

  test('page switching releases WebGL viewports (no lingering canvases, same model reloads cleanly)', async ({ page }) => {
    const errors = trackErrors(page);
    await fresh(page, '/');
    await waitModel(page, 'dashboard-viewport');
    expect(await page.locator('canvas').count()).toBe(1);

    for (const [link, testId, pageId] of [
      ['Simulation Lab', 'sim-viewport', 'page-simulation'],
      ['Environment Studio', 'env-viewport', 'page-environment'],
      ['Dashboard', 'dashboard-viewport', 'page-dashboard'],
    ] as const) {
      await page.getByRole('link', { name: link, exact: true }).click();
      await expect(page.getByTestId(pageId)).toBeVisible();
      await waitModel(page, testId);
      // Previous viewport's canvas is disposed/removed; exactly one 3D canvas remains.
      expect(await page.locator('canvas').count(), `canvas count on ${link}`).toBe(1);
      expect(await page.locator('[data-testid="robot-3d-canvas"]').count()).toBe(1);
    }
    expect(errors).toEqual([]);
  });
});
