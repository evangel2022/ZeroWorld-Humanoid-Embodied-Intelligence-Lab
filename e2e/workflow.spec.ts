import { test, expect, type Page } from '@playwright/test';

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
  await expect(page.locator('[data-testid="topbar"]')).toBeVisible();
}

test.describe('Experiment ↔ training run workflow', () => {
  test('training run is bound to target experiment, drives status, and appears in Runs/Logs', async ({ page }) => {
    const errors = trackErrors(page);
    await fresh(page, '/training');

    await page.getByTestId('target-experiment-select').selectOption('exp-0146');
    await page.getByLabel('Max updates').focus();
    await page.keyboard.press('Home');
    await page.getByTestId('training-start').click();
    await expect(page.getByTestId('training-pause')).toBeVisible();

    // Experiment is now derived Running in the list.
    await page.getByRole('link', { name: 'Experiments' }).click();
    await expect(page.getByTestId('page-experiments')).toBeVisible();
    await expect(page.getByTestId('exp-status-exp-0146')).toHaveText('Running');

    // Open detail: Runs + Logs tabs show the new run.
    await page.getByTestId('experiment-row-exp-0146').getByRole('link', { name: /Tilted plate/ }).click();
    await expect(page.getByTestId('page-experiment-detail')).toBeVisible();
    await page.getByRole('tab', { name: /Runs/ }).click();
    await expect(page.getByText(/run-[a-z0-9]+-/).first()).toBeVisible();
    await page.getByRole('tab', { name: /Logs/ }).click();
    await expect(page.getByTestId('detail-logs')).toContainText(/Preview run started/i);

    // Wait for run completion then verify derived Completed + checkpoint table.
    await expect
      .poll(async () => {
        await page.getByRole('tab', { name: /Runs/ }).click();
        return page.locator('.zw-badge', { hasText: 'Completed' }).count();
      }, { timeout: 15_000 })
      .toBeGreaterThan(0);
    await page.getByRole('tab', { name: /Checkpoints/ }).click();
    await expect(page.getByTestId('detail-checkpoint-table')).toBeVisible();

    expect(errors).toEqual([]);
  });

  test('failed run marks experiment Failed with failure reason visible', async ({ page }) => {
    await fresh(page, '/training');
    await page.getByTestId('target-experiment-select').selectOption('exp-0146');
    await page.getByLabel('Max updates').focus();
    await page.keyboard.press('Home');
    await page.getByTestId('training-start').click();
    await expect(page.getByTestId('training-pause')).toBeVisible();
    await page.getByTestId('training-fail').click();
    await page.getByRole('link', { name: 'Experiments' }).click();
    await expect(page.getByTestId('exp-status-exp-0146')).toHaveText('Failed');
    await page.getByTestId('experiment-row-exp-0146').getByRole('link', { name: /Tilted plate/ }).click();
    await page.getByRole('tab', { name: /Runs/ }).click();
    await expect(page.getByText('Failure reason.').first()).toBeVisible();
  });

  test('creating an experiment from Training binds the current config and becomes target', async ({ page }) => {
    await fresh(page, '/training');
    await page.getByTestId('training-new-experiment').click();
    const dialog = page.getByTestId('training-new-experiment-dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByTestId('training-new-experiment-name').fill('Preview probe 001');
    await dialog.getByTestId('training-new-experiment-submit').click();
    await expect(dialog).toHaveCount(0);
    const selectedText = await page.getByTestId('target-experiment-select').evaluate((el: HTMLSelectElement) => el.options[el.selectedIndex]?.textContent ?? '');
    expect(selectedText).toContain('Preview probe 001');
    await expect(page.getByTestId('training-start')).toBeEnabled();
  });
});

test.describe('Persistence (local preview data)', () => {
  test('saved environment, experiment and training config survive a page refresh', async ({ page }) => {
    const errors = trackErrors(page);
    await fresh(page, '/environment');

    // Save a named environment.
    await page.getByTestId('terrain-slopes').click();
    await page.getByTestId('save-environment').click();
    const dialog = page.getByTestId('save-environment-dialog');
    await dialog.getByTestId('save-environment-name').fill('Persisted slope env');
    await dialog.getByTestId('save-environment-submit').click();
    await expect(page.getByTestId('saved-environments-list')).toContainText('Persisted slope env');

    // Modify training config.
    await page.goto('/training');
    await page.getByTestId('lr-select').selectOption('0.0004');
    await page.getByTestId('target-experiment-select').selectOption('exp-0146');

    // Refresh: Local Preview Data notice, saved environment and configs restored.
    await page.reload();
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('persistence-banner')).toContainText(/Local Preview Data restored/i);
    await expect(page.getByTestId('persistence-banner')).toContainText(/not backend training data/i);
    await expect(page.getByTestId('lr-select')).toHaveValue('0.0004');
    await page.goto('/environment');
    await expect(page.getByTestId('saved-environments-list')).toContainText('Persisted slope env');
    await expect(page.getByTestId('terrain-slopes')).toHaveAttribute('aria-checked', 'true');

    // Reset demo data clears localStorage preview state.
    await page.getByTestId('reset-demo-data').click();
    const confirm = page.getByTestId('confirm-reset-demo');
    await confirm.getByTestId('confirm-action').click();
    await expect(page.getByText('No saved environments yet')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('corrupt stored preview data falls back to fresh demo data without crashing', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => {
      localStorage.setItem('zeroworld:preview:v1', '{ broken json');
    });
    await page.reload();
    await expect(page.getByTestId('page-dashboard')).toBeVisible();
    // Still works after recovery — the banner may explain the fallback.
    await page.goto('/experiments');
    await expect(page.getByTestId('experiments-table').locator('tbody tr')).toHaveCount(8);
  });
});

test.describe('Evaluation baseline + export', () => {
  test('baseline consistency between Evaluation and Dashboard and JSON/CSV download content', async ({ page }) => {
    const errors = trackErrors(page);
    await fresh(page, '/evaluation');

    await expect(page.getByTestId('baseline-select')).toHaveValue('exp-0142');
    // Capture the baseline mean speed shown in Evaluation, then compare Dashboard.
    const evalHeadline = (await page.getByTestId('evaluation-headline').textContent()) ?? '';
    const match = evalHeadline.match(/(\d+\.\d+)\s*m\/s/);
    expect(match).not.toBeNull();
    const evalSpeed = match?.[1];

    await page.goto('/');
    const dashStats = (await page.getByTestId('dashboard-stats').textContent()) ?? '';
    expect(dashStats).toContain('Baseline EXP-0142');
    // Same numeric value from the same baseline experiment (unit is a separate span).
    expect(dashStats).toContain(evalSpeed as string);
    const dashMatch = dashStats.match(/Baseline mean forward speed(\d+\.\d+)m\/s/);
    expect(dashMatch?.[1]).toBe(evalSpeed);

    // Create a task, export JSON and inspect its content.
    await page.goto('/evaluation');
    await page.getByTestId('eval-create').click();
    await expect(page.getByTestId('eval-results')).toBeVisible();

    const [json] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-json').click()]);
    const jsonPath = await json.path();
    const fs = await import('node:fs/promises');
    const jsonText = await fs.readFile(jsonPath, 'utf8');
    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    expect(parsed.preview).toBe(true);
    expect(parsed.backendConnected).toBe(false);
    expect(String(parsed.note)).toMatch(/PREVIEW/i);
    expect(parsed.evaluationTask).toBeTruthy();

    const [csv] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-csv').click()]);
    const csvPath = await csv.path();
    const csvText = await fs.readFile(csvPath, 'utf8');
    expect(csvText).toContain('PREVIEW DATA ONLY');
    expect(csvText).toContain('backendConnected,false');
    expect(csvText).toContain('section,baselineExperiment');

    expect(errors).toEqual([]);
  });
});
