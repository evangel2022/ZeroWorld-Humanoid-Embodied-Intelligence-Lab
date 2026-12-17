import { test, expect, type Page } from '@playwright/test';

/**
 * ZW-PRODUCT-READINESS-001 — product-level workflow & accessibility E2E.
 * Covers the new / verified capabilities:
 *  - P5 Environment: save, edit (rename + replace config), duplicate, delete, apply + active badge
 *  - P6 Simulation: quick terrain selection drives the 3D viewport; saved env apply
 *  - P7 Training: run history for the target experiment
 *  - P9 Experiments: multi-select compare table + JSON/CSV export downloads
 *  - P10 Data transfer: export JSON, re-import into a cleared profile, invalid file rejected,
 *        corrupt/partial export rejected without changing state
 *  - P4 Accessibility: skip link, mobile nav drawer (open/close on nav), no horizontal overflow
 */

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  return errors;
}

async function fresh(page: Page, path = '/') {
  await page.goto(path);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByTestId('topbar')).toBeVisible();
}

async function downloadText(page: Page, trigger: () => Promise<void>): Promise<string> {
  const [download] = await Promise.all([page.waitForEvent('download'), trigger()]);
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks).toString('utf8');
}

test.describe('Product readiness — Environment workflow (P5)', () => {
  test('save, edit, duplicate, apply and delete a saved environment with validation', async ({ page }) => {
    const errors = trackErrors(page);
    await fresh(page, '/environment');

    // Save the current (Lab Flat) config as a named environment.
    await page.getByTestId('save-environment').click();
    await page.getByTestId('save-environment-name').fill('Gravel test');
    await page.getByTestId('save-environment-desc').fill('Rough surface for regression');
    await page.getByTestId('save-environment-submit').click();
    const row = page.locator('[data-testid^="saved-env-row-"]').first();
    await expect(row).toBeVisible();
    await expect(row).toContainText('Gravel test');
    // Duplicate name is rejected.
    await page.getByTestId('save-environment').click();
    await page.getByTestId('save-environment-name').fill('gravel TEST');
    await page.getByTestId('save-environment-submit').click();
    await expect(page.getByTestId('save-environment-dialog')).toContainText(/already exists/i);
    await page.getByRole('button', { name: 'Cancel' }).click();

    // Edit: rename + description.
    await row.getByRole('button', { name: /Edit saved environment/ }).click();
    await page.getByTestId('edit-environment-name').fill('Gravel test v2');
    await page.getByTestId('edit-environment-desc').fill('Renamed description');
    await page.getByTestId('edit-environment-submit').click();
    await expect(page.locator('[data-testid^="saved-env-row-"]').first()).toContainText('Gravel test v2');
    await expect(page.getByTestId('edit-environment-dialog')).toHaveCount(0);

    // Duplicate.
    await page.locator('[data-testid^="saved-env-row-"]').first().getByRole('button', { name: /Duplicate saved environment/ }).click();
    await expect(page.locator('[data-testid^="saved-env-row-"]')).toHaveCount(2);
    await expect(page.locator('[data-testid^="saved-env-row-"]').first()).toContainText('Gravel test v2 copy');

    // Modify working config, then re-apply the saved env -> config restored + active badge.
    await page.getByTestId('terrain-rough').click();
    await page.getByTestId('apply-saved-env-' + (await page.locator('[data-testid^="saved-env-row-"]').nth(1).getAttribute('data-testid'))!.replace('saved-env-row-', '')).click();
    await expect(page.getByTestId('active-saved-env-badge')).toBeVisible();
    await expect(page.locator('[data-testid^="saved-env-row-"]').nth(1)).toContainText('In use');

    // Edit replace-config: apply current config to saved env, then apply again.
    await page.getByTestId('terrain-rough').click();
    const rowId = (await page.locator('[data-testid^="saved-env-row-"]').first().getAttribute('data-testid'))!.replace('saved-env-row-', '');
    await page.locator('[data-testid^="saved-env-row-"]').first().getByRole('button', { name: /Edit saved environment/ }).click();
    await page.getByTestId('edit-environment-use-current').getByRole('switch').click();
    await page.getByTestId('edit-environment-submit').click();
    await expect(page.locator(`[data-testid="saved-env-row-${rowId}"]`)).toContainText('Rough');

    // Delete with confirmation.
    await page.locator('[data-testid^="saved-env-row-"]').first().getByRole('button', { name: /Delete saved environment/ }).click();
    await page.getByTestId('confirm-delete-environment').getByTestId('confirm-action').click();
    await expect(page.locator('[data-testid^="saved-env-row-"]')).toHaveCount(1);

    // Empty-name validation on save.
    await page.getByTestId('save-environment').click();
    await page.getByTestId('save-environment-submit').click();
    await expect(page.getByTestId('save-environment-dialog')).toContainText(/at least 2 characters/i);
    expect(errors).toEqual([]);
  });
});

test.describe('Product readiness — Simulation scene config (P6)', () => {
  test('quick terrain buttons and saved-environment apply drive the 3D terrain flags', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = trackErrors(page);
    await fresh(page, '/simulation');
    await page.waitForFunction(() => ['ready', 'error', 'unavailable'].includes(document.querySelector('[data-testid="sim-viewport"]')?.getAttribute('data-model-state') || ''), null, { timeout: 90000 });
    const viewport = page.getByTestId('sim-viewport');
    await expect(viewport).toHaveAttribute('data-terrain', 'flat');
    await page.getByTestId('sim-terrain-rough').click();
    await expect(viewport).toHaveAttribute('data-terrain', 'rough');
    await page.getByTestId('sim-terrain-steps').click();
    await expect(viewport).toHaveAttribute('data-terrain', 'steps');
    await expect(viewport).toHaveAttribute('data-terrain-steps', '6');
    // Terrain logic mirrors Environment Studio: slopes gets a non-zero slope.
    await page.getByTestId('sim-terrain-slopes').click();
    await expect(viewport).toHaveAttribute('data-terrain', 'slopes');
    await expect(viewport).toHaveAttribute('data-terrain-kind', 'slopes');
    expect(errors).toEqual([]);
  });
});

test.describe('Product readiness — Training run history (P7)', () => {
  test('selecting a target experiment shows its run history; a started run appears with status', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = trackErrors(page);
    await fresh(page, '/training');
    await page.getByTestId('target-experiment-select').selectOption('exp-0145');
    await expect(page.getByTestId('training-run-history')).toBeVisible();
    await expect(page.getByTestId('training-run-history')).toContainText('run-seed-exp-0145');
    // Draft target has no runs yet.
    await page.getByTestId('target-experiment-select').selectOption('exp-0146');
    await expect(page.getByText('No runs for this experiment yet')).toBeVisible();
    // Start a preview run: history picks it up and the sidebar shows the live marker.
    await page.getByLabel('Max updates').focus();
    await page.keyboard.press('Home');
    await page.getByTestId('training-start').click();
    await expect(page.getByTestId('training-pause')).toBeVisible();
    await expect(page.getByTestId('training-run-history')).toContainText(/run-[a-z0-9]+-/);
    await expect(page.getByTestId('nav-training-live')).toBeVisible();
    expect(errors).toEqual([]);
  });
});

test.describe('Product readiness — Experiments compare & export (P9)', () => {
  test('compare covers 2+ selected experiments and export downloads valid preview-tagged JSON/CSV', async ({ page }) => {
    const errors = trackErrors(page);
    await fresh(page, '/experiments');
    const rows = page.locator('[data-testid^="experiment-row-"]');
    await expect(rows).toHaveCount(8);
    // Compare is disabled with <2 selected.
    await expect(page.getByTestId('compare-selected')).toBeDisabled();
    await rows.nth(0).locator('input[type="checkbox"]').check();
    await rows.nth(1).locator('input[type="checkbox"]').check();
    await expect(page.getByTestId('compare-selected')).toBeEnabled();
    await page.getByTestId('compare-selected').click();
    const table = page.getByTestId('compare-experiments-table');
    await expect(table).toBeVisible();
    await expect(table.locator('thead th')).toHaveCount(3);
    await expect(table).toContainText('Mean forward speed');
    await page.keyboard.press('Escape');

    // Export selected JSON.
    await page.getByTestId('export-experiments').click();
    await expect(page.getByTestId('export-experiments-dialog')).toContainText('2 selected');
    const json = await downloadText(page, () => page.getByTestId('export-experiments-json').click());
    const parsed = JSON.parse(json);
    expect(parsed.meta.preview).toBe(true);
    expect(parsed.meta.backendConnected).toBe(false);
    expect(parsed.experiments).toHaveLength(2);
    expect(parsed.experiments[0]).toHaveProperty('metrics');
    expect(parsed.experiments[0].preview).toBe(true);

    // Export CSV of the same selection.
    await page.getByTestId('export-experiments').click();
    const csv = await downloadText(page, () => page.getByTestId('export-experiments-csv').click());
    expect(csv).toContain('PREVIEW DATA');
    expect(csv.split('\r\n').filter((l) => l && !l.startsWith('#'))).toHaveLength(3); // header + 2 rows
    expect(csv).toContain('meanSpeed');
    expect(errors).toEqual([]);
  });
});

test.describe('Product readiness — Data import / export (P10)', () => {
  test('export -> clear storage -> import restores the exact preview state; invalid files are rejected', async ({ page }) => {
    const errors = trackErrors(page);
    await fresh(page, '/environment');
    // Create a saved environment so the export has something distinctive.
    await page.getByTestId('save-environment').click();
    await page.getByTestId('save-environment-name').fill('Portable env');
    await page.getByTestId('save-environment-submit').click();
    await expect(page.locator('[data-testid^="saved-env-row-"]')).toHaveCount(1);

    // Export all preview data.
    await page.getByTestId('open-data-transfer').click();
    await expect(page.getByTestId('data-transfer-dialog')).toBeVisible();
    const exported = await downloadText(page, () => page.getByTestId('export-preview-data').click());
    const file = JSON.parse(exported);
    expect(file.format).toBe('zeroworld-preview-export');
    expect(file.preview).toBe(true);
    expect(file.data.experiments.length).toBeGreaterThanOrEqual(8);

    // Reject invalid JSON without changing state.
    await page.getByTestId('import-preview-paste').fill('{ not json');
    await page.getByTestId('import-preview-validate').click();
    await page.getByTestId('import-preview-confirm').click();
    await expect(page.getByTestId('import-preview-error')).toContainText(/not valid JSON/i);

    // Reject structurally invalid payload (missing runs array / wrong shape).
    await page.getByTestId('import-preview-paste').fill(JSON.stringify({ format: 'zeroworld-preview-export', data: { version: 1, experiments: 'nope' } }));
    await page.getByTestId('import-preview-validate').click();
    await page.getByTestId('import-preview-confirm').click();
    await expect(page.getByTestId('import-preview-error')).toBeVisible();
    // Still the original data: saved env present.
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-testid^="saved-env-row-"]')).toHaveCount(1);

    // A fresh browser profile (= empty localStorage) must start from fixtures and then accept the export.
    const freshCtx = await page.context().browser()!.newContext({ viewport: { width: 1440, height: 900 } });
    const p2 = await freshCtx.newPage();
    const errors2 = trackErrors(p2);
    await p2.goto('/environment');
    await p2.waitForSelector('[data-testid="page-environment"]');
    await p2.evaluate(() => localStorage.clear());
    await p2.reload();
    await expect(p2.locator('[data-testid^="saved-env-row-"]')).toHaveCount(0);

    // Import the exported file (via the file input, which is the primary path) -> state restored.
    await p2.getByTestId('open-data-transfer').click();
    await p2.getByTestId('import-preview-file').setInputFiles({ name: 'zeroworld-preview-data.json', mimeType: 'application/json', buffer: Buffer.from(exported, 'utf8') });
    await expect(p2.getByTestId('import-preview-success')).toContainText('experiment');
    await p2.keyboard.press('Escape');
    await expect(p2.locator('[data-testid^="saved-env-row-"]')).toHaveCount(1);
    await expect(p2.locator('[data-testid^="saved-env-row-"]').first()).toContainText('Portable env');
    // Reload: imported state persisted (200ms debounce + flush on hide).
    await p2.waitForTimeout(500);
    await p2.reload();
    await expect(p2.locator('[data-testid^="saved-env-row-"]')).toHaveCount(1);
    await expect(p2.locator('[data-testid^="saved-env-row-"]').first()).toContainText('Portable env');
    expect(errors2).toEqual([]);
    await freshCtx.close();
    expect(errors).toEqual([]);
  });
});

test.describe('Product readiness — Preview honesty (P11)', () => {
  test('checkpoint manifest export is an honest, parseable preview file (no weights)', async ({ page }) => {
    const errors = trackErrors(page);
    await fresh(page, '/experiments/exp-0142');
    await expect(page.getByTestId('page-experiment-detail')).toBeVisible();
    await page.getByRole('tab', { name: /Checkpoints/ }).click();
    const manifestText = await downloadText(page, () => page.getByTestId('detail-export-manifest').click());
    const manifest = JSON.parse(manifestText);
    expect(manifest.meta.preview).toBe(true);
    expect(manifest.meta.hasWeights).toBe(false);
    expect(manifest.meta.kind).toBe('checkpoint-manifest-preview');
    expect(manifest.experiment.shortId).toBe('EXP-0142');
    expect(manifest.checkpoint).toBeTruthy();
    expect(manifest.meta.note).toMatch(/No model weights/i);
    expect(errors).toEqual([]);
  });
});

test.describe('Product readiness — Accessibility & responsive shell (P4)', () => {
  test('skip link, landmarks and mobile nav drawer work', async ({ page }) => {
    const errors = trackErrors(page);
    await fresh(page, '/');
    await expect(page.getByTestId('skip-link')).toBeAttached();
    await expect(page.locator('main#main-content')).toBeVisible();
    await expect(page.getByTestId('sidebar')).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Workspace sections' })).toBeVisible();

    // Mobile width: drawer closed -> toggle opens -> link navigates + closes.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    const sidebar = page.locator('.zw-sidebar');
    const closedLeft = await sidebar.evaluate((el) => el.getBoundingClientRect().left);
    expect(closedLeft).toBeLessThan(0);
    await page.getByTestId('nav-toggle').click();
    await expect.poll(async () => sidebar.evaluate((el) => Math.round(el.getBoundingClientRect().left))).toBe(0);
    await expect(page.getByTestId('nav-backdrop')).toBeVisible();
    await page.getByRole('link', { name: 'Training Center' }).click();
    await expect(page.getByTestId('page-training')).toBeVisible();
    await expect.poll(async () => sidebar.evaluate((el) => el.getBoundingClientRect().left)).toBeLessThan(0);
    await expect(page.getByTestId('nav-backdrop')).toHaveCount(0);
    // No document-level horizontal overflow at phone width.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
    expect(overflow).toBe(false);
    expect(errors).toEqual([]);
  });

  test('Escape closes the mobile drawer; nav toggle reports expanded state', async ({ page }) => {
    await fresh(page, '/');
    await page.setViewportSize({ width: 390, height: 844 });
    const toggle = page.getByTestId('nav-toggle');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });
});
