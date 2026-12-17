import { test, expect, type Page } from '@playwright/test';

const PAGES = [
  { name: 'Dashboard', path: '/', testId: 'page-dashboard' },
  { name: 'Simulation Lab', path: '/simulation', testId: 'page-simulation' },
  { name: 'Training Center', path: '/training', testId: 'page-training' },
  { name: 'Environment Studio', path: '/environment', testId: 'page-environment' },
  { name: 'Evaluation Center', path: '/evaluation', testId: 'page-evaluation' },
  { name: 'Experiments', path: '/experiments', testId: 'page-experiments' },
] as const;

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  return errors;
}

test.describe('Six-page navigation', () => {
  test('all six pages are reachable from the sidebar with no console errors', async ({ page }) => {
    const errors = trackErrors(page);
    await page.goto('/');
    await expect(page.getByTestId('page-dashboard')).toBeVisible();

    for (const p of PAGES) {
      await page.getByRole('link', { name: new RegExp(`^${p.name}`) }).click();
      await expect(page.getByTestId(p.testId)).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`${p.path === '/' ? '/$' : p.path}$`));
      await expect(page.getByRole('heading', { level: 1 })).toContainText(p.name);
    }
    expect(errors).toEqual([]);
  });

  test('direct deep links to every page load without console errors', async ({ page }) => {
    const errors = trackErrors(page);
    for (const p of PAGES) {
      await page.goto(p.path);
      await expect(page.getByTestId(p.testId)).toBeVisible();
    }
    expect(errors).toEqual([]);
  });

  test('unknown routes redirect to the dashboard', async ({ page }) => {
    await page.goto('/this-route-does-not-exist');
    await expect(page.getByTestId('page-dashboard')).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
  });

  test('preview banner is present on every page', async ({ page }) => {
    for (const p of PAGES) {
      await page.goto(p.path);
      await expect(page.getByTestId('preview-banner')).toBeVisible();
      await expect(page.getByTestId('preview-banner')).toContainText(/preview data/i);
    }
  });

  test('sidebar collapse changes the layout and persists across navigation', async ({ page }) => {
    await page.goto('/');
    const app = page.locator('.zw-app');
    await page.getByTestId('sidebar-collapse').click();
    await expect(app).toHaveClass(/is-collapsed/);
    await page.getByRole('link', { name: /Experiments/ }).click();
    await expect(page.getByTestId('page-experiments')).toBeVisible();
    await expect(app).toHaveClass(/is-collapsed/);
  });

  test('command palette navigates with keyboard', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('link', { name: /Simulation Lab/ }).click();
    await expect(page.getByTestId('page-simulation')).toBeVisible();
    await page.keyboard.press('Control+k');
    await expect(page.getByTestId('command-palette')).toBeVisible();
    await page.getByTestId('command-input').fill('evaluation');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('page-evaluation')).toBeVisible();
    await expect(page.getByTestId('command-palette')).toHaveCount(0);
  });

  test('number-key shortcuts jump between pages', async ({ page }) => {
    await page.goto('/');
    await page.keyboard.press('3');
    await expect(page.getByTestId('page-training')).toBeVisible();
    await page.keyboard.press('4');
    await expect(page.getByTestId('page-environment')).toBeVisible();
    await page.keyboard.press('1');
    await expect(page.getByTestId('page-dashboard')).toBeVisible();
  });
});

test.describe('Desktop resolution support', () => {
  for (const size of [
    { width: 1920, height: 1080 },
    { width: 1440, height: 900 },
    { width: 1366, height: 768 },
    { width: 1280, height: 800 },
  ]) {
    test(`all pages fit without document-level horizontal overflow at ${size.width}x${size.height}`, async ({ page }) => {
      await page.setViewportSize(size);
      for (const p of PAGES) {
        await page.goto(p.path);
        await expect(page.getByTestId(p.testId)).toBeVisible();
        const overflow = await page.evaluate(() => {
          const el = document.documentElement;
          return { scrollW: el.scrollWidth, clientW: el.clientWidth };
        });
        expect(overflow.scrollW, `${p.name} @ ${size.width}x${size.height}`).toBeLessThanOrEqual(overflow.clientW + 1);
      }
    });
  }

  test('viewport and 3D robot render at desktop size', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/simulation');
    const viewport = page.getByTestId('sim-viewport');
    await expect(viewport).toBeVisible();
    const box = await viewport.boundingBox();
    expect(box?.width).toBeGreaterThan(400);
    expect(box?.height).toBeGreaterThan(400);
    // 3D WebGL canvas + loaded H1 GLB model.
    await expect(page.getByTestId('robot-3d-canvas')).toBeVisible();
    await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="sim-viewport"]');
        return el && ['ready', 'error', 'unavailable'].includes(el.getAttribute('data-model-state') || '');
      },
      null,
      { timeout: 60000 },
    );
    await expect(viewport).toHaveAttribute('data-model-state', 'ready');
  });
});
