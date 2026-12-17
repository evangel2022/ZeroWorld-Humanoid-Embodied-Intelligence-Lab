import { test, expect, type Page } from '@playwright/test';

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

/** Wait until the shared 3D H1 model is loaded (or WebGL unavailable) in a viewport. */
async function waitModel3D(page: Page, testId = 'sim-viewport') {
  await page.waitForSelector(`[data-testid="${testId}"]`, { timeout: 30000 });
  await page.waitForFunction(
    (id) => {
      const el = document.querySelector(`[data-testid="${id}"]`);
      return el && ['ready', 'error', 'unavailable'].includes(el.getAttribute('data-model-state') || '');
    },
    testId,
    { timeout: 90000 },
  );
}

test.describe('Simulation Lab 3D interactions', () => {
  test('3D model loads, camera presets orbit in real 3D, zoom and 19-DoF joint selection work', async ({ page }) => {
    test.setTimeout(150_000);
    const errors = trackErrors(page);
    await fresh(page, '/simulation');
    const viewport = page.getByTestId('sim-viewport');
    await expect(viewport).toHaveAttribute('data-camera', 'iso');
    await waitModel3D(page);
    await expect(viewport).toHaveAttribute('data-model-state', 'ready');
    // Real WebGL canvas is present (no SVG skeleton in the Simulation Lab viewport).
    await expect(page.getByTestId('robot-3d-canvas')).toBeVisible();
    await expect(viewport.locator('svg.zw-humanoid')).toHaveCount(0);
    await expect(page.getByTestId('viewport-view-tag')).toContainText('UNITREE H1 · 19 DoF · ISO 3/4');

    // Camera presets: distinct 3D projections (real three.js camera positions).
    await page.getByRole('button', { name: 'Side', exact: true }).click();
    await expect(viewport).toHaveAttribute('data-camera', 'side');
    await expect(page.getByTestId('viewport-view-tag')).toContainText('SIDE');
    await page.getByRole('button', { name: 'Top', exact: true }).click();
    await expect(viewport).toHaveAttribute('data-camera', 'top');
    await page.getByRole('button', { name: 'Front' }).click();
    await expect(viewport).toHaveAttribute('data-camera', 'front');
    await expect(page.getByTestId('viewport-view-tag')).toContainText('FRONT');

    // Reset camera restores iso + 100% in one click.
    await page.getByRole('button', { name: 'Side', exact: true }).click();
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await expect(viewport).toHaveAttribute('data-zoom', '1.10');
    await page.getByRole('button', { name: 'Reset camera' }).click();
    await expect(viewport).toHaveAttribute('data-camera', 'iso');
    await expect(viewport).toHaveAttribute('data-zoom', '1.00');

    // Zoom buttons
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await expect(viewport).toHaveAttribute('data-zoom', '1.10');
    await page.getByRole('button', { name: 'Zoom out' }).click();
    await expect(viewport).toHaveAttribute('data-zoom', '1.00');

    // Joint selection via the inspector list and the angle slider (H1 home = 45.8°).
    await page.getByTestId('joint-row-left_knee').click();
    await expect(page.getByTestId('selected-joint-angle')).toHaveText('+45.8°');
    const slider = page.getByTestId('joint-angle-slider');
    await slider.focus();
    await page.keyboard.press('End');
    await expect(page.getByTestId('selected-joint-angle')).toHaveText('+117.5°');
    await page.keyboard.press('Home');
    await expect(page.getByTestId('selected-joint-angle')).toHaveText('-14.9°');
    // Return to home restores the H1 home angle.
    await page.getByRole('button', { name: /return to home/i }).click();
    await expect(page.getByTestId('selected-joint-angle')).toHaveText('+45.8°');

    // Selecting a different joint through the 3D canvas (raycast pick) is exercised
    // by the dedicated 3D test below; here select via the inspector list.
    await page.getByTestId('joint-row-right_shoulder_yaw').click();
    await expect(page.getByTestId('joint-row-right_shoulder_yaw')).toHaveClass(/is-selected/);
    await expect(page.getByTestId('selected-joint-angle')).toHaveText('+0.0°');

    // Play/pause the preview runtime.
    await page.getByTestId('sim-play').click();
    await expect(page.getByTestId('sim-pause')).toBeVisible();
    await expect(page.getByTestId('sim-readout')).toContainText(/step\s+[1-9]/);
    await page.getByTestId('sim-pause').click();
    await expect(page.getByTestId('sim-play')).toBeVisible();

    // Reset pose + joint group tabs (19 DoF: legs 10 / torso 1 / arms 8).
    await page.getByTestId('reset-pose').click();
    await page.getByRole('tab', { name: 'Legs' }).click();
    await expect(page.locator('[data-testid^="joint-row-"]')).toHaveCount(10);
    await page.getByRole('tab', { name: 'Torso' }).click();
    await expect(page.locator('[data-testid^="joint-row-"]')).toHaveCount(1);
    await page.getByRole('tab', { name: 'All' }).click();
    await expect(page.locator('[data-testid^="joint-row-"]')).toHaveCount(19);

    // Manual step writes to the runtime log.
    await page.getByTestId('sim-step').click();
    await expect(page.getByTestId('runtime-log')).toContainText(/manual step executed/i);

    expect(errors).toEqual([]);
  });

  test('viewport tools: grid, labels (3D label overlay)', async ({ page }) => {
    await fresh(page, '/simulation');
    await waitModel3D(page);
    const gridBtn = page.getByRole('button', { name: 'Toggle grid' });
    await expect(gridBtn).toHaveAttribute('aria-pressed', 'true');
    await gridBtn.click();
    await expect(gridBtn).toHaveAttribute('aria-pressed', 'false');
    await gridBtn.click();

    const labelsBtn = page.getByRole('button', { name: 'Toggle joint labels' });
    await expect(labelsBtn).toHaveAttribute('aria-pressed', 'false');
    await labelsBtn.click();
    await expect(labelsBtn).toHaveAttribute('aria-pressed', 'true');
    // 3D scene exposes projected joint labels (one per MJCF joint).
    await expect(page.locator('[data-testid="sim-viewport"] .zw-j3d-label').first()).toBeVisible();
    await expect(page.locator('[data-testid="sim-viewport"] .zw-j3d-label')).toHaveCount(19);
  });

  test('3D joint picking: clicking a joint surface selects it; joint rotation updates the model', async ({ page }) => {
    test.setTimeout(150_000);
    await fresh(page, '/simulation');
    await waitModel3D(page);
    await expect(page.getByTestId('sim-viewport')).toHaveAttribute('data-model-state', 'ready');

    // Put the whole viewport on screen and click the robot torso in the 3D canvas
    // (iso view: torso is around the upper-centre of the viewport). Raycast picking
    // selects `torso` — the initial selection is left_knee.
    await page.evaluate(() => {
      const c = document.querySelector('.zw-content') as HTMLElement;
      c.style.scrollBehavior = 'auto';
      const vp = document.querySelector('[data-testid="sim-viewport"]') as HTMLElement;
      c.scrollTop = vp.getBoundingClientRect().top + c.scrollTop - 12;
    });
    await page.waitForTimeout(400);
    await expect(page.getByTestId('joint-row-left_knee')).toHaveClass(/is-selected/);
    const canvas = await page.getByTestId('robot-3d-canvas').boundingBox();
    await page.mouse.click(canvas!.x + canvas!.width * 0.5, canvas!.y + canvas!.height * 0.25);
    await expect(page.getByTestId('joint-row-torso')).toHaveClass(/is-selected/);
    await expect(page.getByTestId('selected-joint-angle')).toHaveText('+0.0°');

    // Drive the picked joint from the inspector: the same joint state feeds the 3D model.
    await page.getByTestId('joint-row-left_shoulder_pitch').click();
    const slider = page.getByTestId('joint-angle-slider');
    await slider.focus();
    await page.keyboard.press('End');
    await expect(page.getByTestId('selected-joint-angle')).toHaveText('+164.4°');
    await page.getByRole('button', { name: 'Reset camera' }).click();
    await expect(page.getByTestId('selected-joint-angle')).toHaveText('+164.4°'); // camera change keeps joint state
  });

  test('wheel inside the 3D viewport zooms the camera and does NOT scroll the page; outside it the page scrolls normally', async ({ page }) => {
    await fresh(page, '/simulation');
    await waitModel3D(page);
    const viewport = page.getByTestId('sim-viewport');
    const canvas = page.getByTestId('robot-3d-canvas');
    await expect(canvas).toBeVisible();

    // Scroll position before any wheel (content). Page is scrollable (long Simulation Lab page).
    const contentScrollable = await page.evaluate(() => {
      const c = document.querySelector('.zw-content') as HTMLElement | null;
      return c ? c.scrollHeight - c.clientHeight : 0;
    });
    expect(contentScrollable).toBeGreaterThan(100);

    // Disable smooth scrolling for deterministic scrollTop assertions, then scroll the
    // page so the 3D viewport is comfortably in view.
    await page.evaluate(() => {
      const c = document.querySelector('.zw-content') as HTMLElement;
      c.style.scrollBehavior = 'auto';
      const vp = document.querySelector('[data-testid="sim-viewport"]') as HTMLElement;
      c.scrollTop = vp.getBoundingClientRect().top + c.scrollTop - 40;
    });
    await page.waitForTimeout(200);
    const before = await page.evaluate(() => (document.querySelector('.zw-content') as HTMLElement).scrollTop);
    expect(before).toBeGreaterThan(100);

    // Scroll wheel over the 3D canvas: zoom changes, page stays put (both directions).
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -240);
    await page.waitForTimeout(250);
    const zoomAfterWheel = await viewport.getAttribute('data-zoom');
    expect(Number(zoomAfterWheel)).toBeGreaterThan(1.0);
    expect(await page.evaluate(() => (document.querySelector('.zw-content') as HTMLElement).scrollTop)).toBe(before);
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(250);
    expect(Number(await viewport.getAttribute('data-zoom'))).toBeLessThan(Number(zoomAfterWheel));
    expect(await page.evaluate(() => (document.querySelector('.zw-content') as HTMLElement).scrollTop)).toBe(before);
    // Discrete wheel steps clamp at the zoom bounds (continuous/fast wheel).
    for (let i = 0; i < 12; i += 1) await page.mouse.wheel(0, -400);
    await page.waitForTimeout(300);
    expect(Number(await viewport.getAttribute('data-zoom'))).toBeLessThanOrEqual(2.4);
    expect(await page.evaluate(() => (document.querySelector('.zw-content') as HTMLElement).scrollTop)).toBe(before);
    for (let i = 0; i < 16; i += 1) await page.mouse.wheel(0, 400);
    await page.waitForTimeout(300);
    expect(Number(await viewport.getAttribute('data-zoom'))).toBeGreaterThanOrEqual(0.65);
    expect(await page.evaluate(() => (document.querySelector('.zw-content') as HTMLElement).scrollTop)).toBe(before);

    // Wheel outside the viewport (over the page header area) scrolls the page normally.
    await page.evaluate(() => {
      const c = document.querySelector('.zw-content') as HTMLElement;
      c.scrollTop = 0;
    });
    const header = await page.getByTestId('sim-context-strip').boundingBox();
    await page.mouse.move(header!.x + 40, header!.y + 20);
    await page.mouse.wheel(0, 320);
    await page.waitForTimeout(300);
    const afterOutside = await page.evaluate(() => (document.querySelector('.zw-content') as HTMLElement).scrollTop);
    expect(afterOutside).toBeGreaterThan(0);
    await page.evaluate(() => {
      const c = document.querySelector('.zw-content') as HTMLElement;
      c.style.scrollBehavior = '';
    });
  });

  test('keyboard: viewport-focused 1-4 switch camera presets without triggering global page navigation; body-focused 1-6 still navigates', async ({ page }) => {
    const errors = trackErrors(page);
    await fresh(page, '/simulation');
    await waitModel3D(page);
    const viewport = page.getByTestId('sim-viewport');
    // Focus the 3D viewport, then press 3: camera preset "Top" (NOT navigation to Training Center).
    await viewport.focus();
    await page.keyboard.press('3');
    await page.waitForTimeout(500);
    await expect(viewport).toHaveAttribute('data-camera', 'top');
    await expect(page.getByTestId('page-simulation')).toBeVisible();
    await page.keyboard.press('2');
    await page.waitForTimeout(400);
    await expect(viewport).toHaveAttribute('data-camera', 'side');
    await page.keyboard.press('1');
    await page.waitForTimeout(400);
    await expect(viewport).toHaveAttribute('data-camera', 'front');
    await page.keyboard.press('4');
    await page.waitForTimeout(400);
    await expect(viewport).toHaveAttribute('data-camera', 'iso');
    await page.keyboard.press('r');
    await page.waitForTimeout(500);
    await expect(viewport).toHaveAttribute('data-camera', 'iso');
    await expect(viewport).toHaveAttribute('data-zoom', '1.00');
    // Blur the viewport (click page heading), then number keys navigate as before.
    await page.getByRole('heading', { level: 1, name: 'Simulation Lab' }).click();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
    await page.keyboard.press('3');
    await expect(page.getByTestId('page-training')).toBeVisible();
    expect(errors).toEqual([]);
  });
});

test.describe('Training Center interactions', () => {
  test('target experiment, presets, preview run, checkpoints, logs, dialogs and research panels', async ({ page }) => {
    const errors = trackErrors(page);
    await fresh(page, '/training');

    // Target experiment selector gates the start button.
    await expect(page.getByTestId('training-start')).toBeDisabled();
    await page.getByTestId('target-experiment-select').selectOption('exp-0146');
    await expect(page.getByTestId('training-start')).toBeEnabled();
    await expect(page.getByTestId('training-context-strip')).toContainText('EXP-0146');

    // Preset applies new learning rate.
    await expect(page.getByTestId('lr-select')).toHaveValue('0.0003');
    await page.getByRole('button', { name: /Gait stability/ }).click();
    await expect(page.getByTestId('lr-select')).toHaveValue('0.00015');

    // Seed input accepts a numeric value.
    const seed = page.getByTestId('seed-input');
    await seed.fill('42');
    await expect(seed).toHaveValue('42');

    // Make the run as short as the form allows (10 updates).
    const maxUpdates = page.getByLabel('Max updates');
    await maxUpdates.focus();
    await page.keyboard.press('Home');

    // Research panels: obs/action and resource monitoring (not connected).
    await expect(page.getByText('Observation space')).toBeVisible();
    await expect(page.getByTestId('action-joint-map')).toBeVisible();
    await expect(page.getByTestId('resource-not-connected')).toContainText('Resource monitor not connected');

    // Start preview run — reward placeholder is replaced by a chart.
    await expect(page.getByTestId('reward-empty')).toBeVisible();
    await page.getByTestId('training-start').click();
    await expect(page.getByTestId('training-pause')).toBeVisible();
    await expect(page.getByTestId('reward-empty')).toHaveCount(0, { timeout: 10_000 });

    // Pause / resume controls.
    await page.getByTestId('training-pause').click();
    await expect(page.getByTestId('training-resume')).toBeVisible();
    await page.getByTestId('training-resume').click();
    await expect(page.getByTestId('training-pause')).toBeVisible();

    // Wait for preview completion and generated checkpoint fixtures.
    await expect(page.getByRole('button', { name: /Run preview again/i })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('training-update')).toContainText('10 / 10');
    await expect(page.getByTestId('checkpoint-table')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('training-logs')).toContainText(/Preview run completed/i);

    // Select a checkpoint.
    const selectBtn = page.locator('[data-testid="checkpoint-table"] button', { hasText: 'Select' }).first();
    await selectBtn.click();

    // Reset confirmation dialog: opens, cancels.
    await page.getByRole('button', { name: /Reset configuration/i }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // Reward weight slider and restore.
    const fwSlider = page.getByTestId('reward-slider-forwardVelocity').locator('input');
    await fwSlider.focus();
    await page.keyboard.press('End');
    await expect(page.getByTestId('reward-slider-forwardVelocity')).toContainText('2.00');
    await page.getByRole('button', { name: /Restore preview defaults/i }).click();
    await expect(page.getByTestId('reward-slider-forwardVelocity')).toContainText('1.40');

    expect(errors).toEqual([]);
  });
});

test.describe('Environment Studio interactions', () => {
  test('presets, terrain, friction, perturbations, saved environments and reset', async ({ page }) => {
    const errors = trackErrors(page);
    await fresh(page, '/environment');
    const readout = page.getByTestId('env-readout');
    await expect(readout).toContainText('μ 0.90');

    // Preset
    await page.getByRole('button', { name: /Ice Floor/ }).click();
    await expect(readout).toContainText('μ 0.12');

    // Terrain selection — drives the real 3D terrain geometry in the WebGL viewport.
    const envViewport = page.getByTestId('env-viewport');
    await waitModel3D(page, 'env-viewport');
    await expect(envViewport).toHaveAttribute('data-model-state', 'ready');
    await expect(envViewport).toHaveAttribute('data-terrain', 'flat');
    await page.getByTestId('terrain-slopes').click();
    await expect(page.getByTestId('terrain-slopes')).toHaveAttribute('aria-checked', 'true');
    await expect(envViewport).toHaveAttribute('data-terrain', 'slopes');
    await expect(envViewport).toHaveAttribute('data-terrain-kind', 'slopes');
    await expect(envViewport).toHaveAttribute('data-terrain-tiltz', '0.1396');
    // Legacy 2D terrain SVG is gone.
    await expect(page.getByTestId('terrain-backdrop')).toHaveCount(0);

    // Friction slider
    const friction = page.getByTestId('friction-slider').locator('input');
    await friction.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('friction-slider')).toContainText('0.13');

    // Push perturbation toggle reveals settings
    await expect(page.getByText('Push magnitude (N)')).toHaveCount(0);
    await page.getByTestId('push-toggle').locator('button').click();
    await expect(page.getByText('Push magnitude (N)')).toBeVisible();
    await page.getByTestId('push-toggle').locator('button').click();
    await expect(page.getByText('Push magnitude (N)')).toHaveCount(0);

    // Domain randomisation reveals range controls.
    await page.getByTestId('domain-rand-toggle').locator('button').click();
    await expect(page.getByTestId('randomization-ranges')).toBeVisible();

    // Save a named environment, apply and delete it.
    await page.getByTestId('save-environment').click();
    const saveDialog = page.getByTestId('save-environment-dialog');
    await expect(saveDialog).toBeVisible();
    await saveDialog.getByTestId('save-environment-submit').click();
    await expect(saveDialog).toContainText(/at least 2 characters/i);
    await saveDialog.getByTestId('save-environment-name').fill('Lab slopes');
    await saveDialog.getByTestId('save-environment-submit').click();
    await expect(page.getByTestId('saved-environments-list')).toContainText('Lab slopes');

    // Reset, then apply saved environment to restore.
    await page.getByRole('button', { name: /Reset environment/i }).click();
    await expect(readout).toContainText('μ 0.90');
    await page.getByTestId('saved-environments-list').getByRole('button', { name: 'Apply' }).click();
    await expect(readout).toContainText('μ 0.13');

    // Delete through the confirmation dialog.
    await page.getByRole('button', { name: /Delete saved environment Lab slopes/i }).click();
    const confirm = page.getByTestId('confirm-delete-environment');
    await confirm.getByTestId('confirm-action').click();
    await expect(page.getByText('No saved environments yet')).toBeVisible();

    expect(errors).toEqual([]);
  });
});

test.describe('Evaluation Center interactions', () => {
  test('baseline switching, chart/table switch, comparisons, task config, seed plan and export', async ({ page }) => {
    const errors = trackErrors(page);
    await fresh(page, '/evaluation');

    // Default baseline is EXP-0142 and the headline reflects it.
    await expect(page.getByTestId('baseline-select')).toHaveValue('exp-0142');
    await expect(page.getByTestId('evaluation-headline')).toContainText('Baseline EXP-0142');
    const head142 = await page.getByTestId('evaluation-headline').textContent();
    await page.getByTestId('baseline-select').selectOption('exp-0139');
    await expect(page.getByTestId('evaluation-headline')).toContainText('Baseline EXP-0139');
    expect(await page.getByTestId('evaluation-headline').textContent()).not.toBe(head142);

    // Empty baseline state
    await page.getByTestId('baseline-select').selectOption('');
    await expect(page.getByText('No baseline metrics available')).toBeVisible();
    await page.getByTestId('baseline-select').selectOption('exp-0142');

    // Chart/table toggle
    await expect(page.getByTestId('metric-table')).toHaveCount(0);
    await page.getByRole('button', { name: 'Table view' }).click();
    await expect(page.getByTestId('metric-table')).toBeVisible();
    await page.getByRole('button', { name: 'Chart view' }).click();
    await expect(page.getByTestId('metric-table')).toHaveCount(0);

    // Preview modeling demo is isolated and recalculates from its own slider.
    const demo = page.getByTestId('preview-modeling-demo');
    await expect(demo).toContainText(/not connected to the evaluation task/i);
    const before = await page.getByTestId('preview-demo-value').textContent();
    const demoSlider = demo.getByRole('slider');
    await demoSlider.focus();
    await page.keyboard.press('End');
    const after = await page.getByTestId('preview-demo-value').textContent();
    expect(after).not.toBe(before);

    // Evaluation task creation: validation then structure.
    await page.getByTestId('eval-seeds').fill('0, 1, 2, 3, 4');
    await page.getByTestId('eval-create').click();
    await expect(page.getByTestId('eval-results')).toBeVisible();
    await expect(page.getByTestId('seed-plan-table').locator('tbody tr')).toHaveCount(5);
    await expect(page.getByTestId('seed-plan-table').locator('tbody')).toContainText('Not connected');
    await expect(page.getByTestId('seed-summary-table')).toContainText('0 / 5');

    // Invalid seeds → explicit validation error.
    await page.getByTestId('eval-seeds').fill('abc');
    await page.getByTestId('eval-create').click();
    await expect(page.getByTestId('eval-error')).toContainText(/integer seed/i);

    // failed state then reset to not connected.
    await page.getByTestId('eval-seeds').fill('0, 1');
    await page.getByTestId('eval-create').click();
    await page.getByTestId('eval-fail').click();
    await expect(page.getByText('Task failed (preview state)')).toBeVisible();
    await page.getByTestId('eval-reset').click();
    await expect(page.getByText('Not connected.', { exact: false }).first()).toBeVisible();

    // JSON and CSV exports actually download files with preview metadata.
    const [jsonDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('export-json').click(),
    ]);
    expect(jsonDownload.suggestedFilename()).toMatch(/\.json$/);
    expect(jsonDownload.suggestedFilename()).toContain('preview');

    const [csvDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('export-csv').click(),
    ]);
    expect(csvDownload.suggestedFilename()).toMatch(/\.csv$/);
    expect(csvDownload.suggestedFilename()).toContain('preview');

    // Comparison selection
    const rough = page.getByRole('checkbox', { name: /EXP-0145/ });
    await expect(rough).not.toBeChecked();
    await rough.click();
    await expect(rough).toBeChecked();
    await expect(page.getByTestId('comparison-bars')).toBeVisible();
    await page.getByRole('button', { name: /Clear selection/i }).click();
    await expect(page.getByText('Select experiments to compare')).toBeVisible();

    expect(errors).toEqual([]);
  });
});

test.describe('Experiments interactions', () => {
  test('search, filter, sort, create, duplicate, archive, delete and detail tabs', async ({ page }) => {
    const errors = trackErrors(page);
    await fresh(page, '/experiments');
    const table = page.getByTestId('experiments-table');
    await expect(table.locator('tbody tr')).toHaveCount(8);
    await expect(page.getByTestId('nav-experiments-count')).toHaveText('8');

    // Search
    await page.getByTestId('experiment-search').fill('slope');
    await expect(table.locator('tbody tr')).toHaveCount(1);
    await expect(table).toContainText('Slope traversal');
    await page.getByTestId('experiment-search').fill('');

    // Status tab
    await page.getByRole('tab', { name: /Archived/ }).click();
    await expect(table.locator('tbody tr')).toHaveCount(2);
    await page.getByRole('tab', { name: /^All/ }).click();
    await expect(table.locator('tbody tr')).toHaveCount(8);

    // Sort by name
    await table.getByRole('button', { name: /Experiment/ }).click();
    await table.getByRole('button', { name: /Experiment/ }).click();
    const firstAsc = await table.locator('tbody a.zw-table__strong').first().textContent();
    expect(firstAsc).toBe('Flat-ground gait — low friction');

    // Create a new experiment
    await page.getByTestId('new-experiment').click();
    const modal = page.getByTestId('new-experiment-modal');
    await expect(modal).toBeVisible();
    await modal.getByTestId('create-experiment').click();
    await expect(modal).toContainText(/at least 3 characters/i);
    await modal.getByTestId('experiment-name-input').fill('Knee sweep probe');
    // Escape closes and reopens cleanly
    await page.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);
    await page.getByTestId('new-experiment').click();
    await page.getByTestId('new-experiment-modal').getByTestId('experiment-name-input').fill('Knee sweep probe');
    await page.getByTestId('create-experiment').click();
    await expect(page.getByTestId('page-experiment-detail')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Knee sweep probe');
    await expect(page.getByTestId('nav-experiments-count')).toHaveText('9');

    // Duplicate, then delete the copy through the confirmation dialog.
    await page.getByRole('button', { name: 'Duplicate' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Knee sweep probe (copy)');
    await page.getByTestId('detail-delete').click();
    const confirm = page.getByTestId('confirm-detail-delete');
    await expect(confirm).toBeVisible();
    await confirm.getByTestId('confirm-action').click();
    await expect(page.getByTestId('page-experiments')).toBeVisible();
    await expect(table).not.toContainText('Knee sweep probe (copy)');

    // Archive/unarchive from the list (archive is the only manual status).
    await table.getByRole('checkbox', { name: 'Select EXP-0142' }).click();
    await page.getByRole('button', { name: 'Archive', exact: true }).click();
    await expect(page.getByTestId('exp-status-exp-0142')).toHaveText('Archived');
    await page.getByRole('button', { name: 'Unarchive' }).click();
    await expect(page.getByTestId('exp-status-exp-0142')).toHaveText('Completed');

    // Detail tabs
    await page.getByRole('link', { name: 'Flat-ground gait baseline' }).click();
    await expect(page.getByTestId('page-experiment-detail')).toBeVisible();
    await page.getByRole('tab', { name: /Runs/ }).click();
    await expect(page.getByText(/run-seed-exp-0142/).first()).toBeVisible();
    await page.getByRole('tab', { name: /Logs/ }).click();
    await expect(page.getByTestId('detail-logs')).toBeVisible();
    await page.getByRole('tab', { name: /Configuration/ }).click();
    await expect(page.getByText('Training configuration summary')).toBeVisible();
    await page.getByRole('tab', { name: /Checkpoints/ }).click();
    await expect(page.getByTestId('detail-checkpoint-table')).toBeVisible();
    await page.getByRole('tab', { name: /Evaluation report/ }).click();
    await expect(page.getByText('Locomotion', { exact: true })).toBeVisible();
    await expect(page.getByText('Stability & termination')).toBeVisible();

    expect(errors).toEqual([]);
  });
});

test.describe('Dashboard interactions', () => {
  test('playback toggle, status strip, overview navigation', async ({ page }) => {
    const errors = trackErrors(page);
    await fresh(page, '/');
    await expect(page.getByTestId('page-dashboard')).toBeVisible();
    const dashViewport = page.getByTestId('dashboard-viewport');
    await expect(dashViewport).toBeVisible();
    await waitModel3D(page, 'dashboard-viewport');
    await expect(dashViewport).toHaveAttribute('data-model-state', 'ready');
    await expect(dashViewport).toHaveAttribute('data-model-url', '/models/h1/unitree-h1-meshopt.glb');
    await expect(dashViewport).toHaveAttribute('data-joint-count', '19');
    await expect(page.getByTestId('robot-3d-canvas')).toBeVisible();
    // The old SVG robot skeleton must be gone.
    await expect(page.getByTestId('humanoid-robot')).toHaveCount(0);
    await expect(page.getByTestId('dashboard-status-strip')).toBeVisible();

    await page.getByRole('button', { name: /Play preview/i }).click();
    await expect(page.getByText('Playing', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: /Pause preview/i }).click();
    await expect(page.getByText('Paused', { exact: true }).first()).toBeVisible();

    await page.getByText('Flat-ground gait baseline').first().click();
    await expect(page.getByTestId('page-experiment-detail')).toBeVisible();
    expect(errors).toEqual([]);
  });
});
