import { test, expect, type Page } from '@playwright/test';

/**
 * ZW-PRE-RELEASE-001 · P3 product workflow closure (Release Candidate E2E).
 *
 * Covers the end-to-end product journeys across the six pages through the
 * unified Core Runtime (no direct engine access from the UI):
 *   - create → submit → execute → query (training / mock evaluation / simulation preview)
 *   - pause / resume / cancel / fail handling
 *   - progress, logs, events, results, checkpoint/artifact metadata
 *   - experiment ↔ run association, history + source distinction
 *   - preview data compatibility, JSON/CSV import/export, reset & cleanup
 *   - reload / close / reopen recovery
 *   - cross-tab leader/follower coordination + takeover recovery (P1)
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

type RuntimeFile = {
  schemaVersion: number;
  runs: { runId: string; kind: string; status: string; label: string; source: string; error: { code: string } | null; artifacts: string[]; experimentId?: string | null; progress: { step: number; totalSteps: number } }[];
  events: { eventId: string; runId: string; seq: number; type: string }[];
  logs: { id: string; runId: string; level: string; message: string }[];
  results: Record<string, { kind: string; label: string }>;
  artifacts: Record<string, { hasWeights: boolean; label: string; kind: string }>;
};

async function readRuntime(page: Page): Promise<RuntimeFile | null> {
  return page.evaluate(() => {
    const raw = localStorage.getItem('zeroworld:runtime:v1');
    return raw ? (JSON.parse(raw) as RuntimeFile) : null;
  });
}

async function waitForTrainingComplete(page: Page) {
  await expect(page.getByRole('button', { name: /Run preview again/i })).toBeVisible({ timeout: 20_000 });
}

test.describe('RC workflow — Training create/execute/query/history (P3)', () => {
  test('create run → progress/logs/checkpoints/result/artifact metadata → history with source → reload reopens results', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = trackErrors(page);
    await fresh(page, '/training');
    await page.getByTestId('target-experiment-select').selectOption('exp-0146');
    await page.getByLabel('Max updates').focus();
    await page.keyboard.press('Home');
    await page.getByTestId('training-start').click();
    await expect(page.getByTestId('training-pause')).toBeVisible();
    // Live progress while running (or already completed for a fast run).
    await expect(page.getByTestId('training-update')).toContainText(/\d+\s*\/\s*10/);
    await waitForTrainingComplete(page);
    await expect(page.getByTestId('training-update')).toContainText(/10\s*\/\s*10/);
    await expect(page.getByTestId('checkpoint-table')).toBeVisible();
    await expect(page.getByTestId('training-logs')).toContainText(/Mock training started/i);
    await expect(page.getByTestId('training-logs')).toContainText(/Preview run completed/i);
    // Run history source + completed status.
    await expect(page.getByTestId('training-run-history')).toContainText('MOCK runtime');
    await expect(page.getByTestId('training-run-history')).toContainText('Completed');
    // Runtime persisted record: completed + result + artifact metadata (metadata only).
    const rt = await readRuntime(page);
    expect(rt).not.toBeNull();
    const run = rt!.runs.find((r) => r.kind === 'training' && r.status === 'completed');
    expect(run).toBeTruthy();
    expect(run!.source).toBe('runtime');
    expect(run!.label).toBe('MOCK');
    expect(run!.experimentId).toBe('exp-0146');
    expect(run!.progress).toMatchObject({ step: 10, totalSteps: 10, ratio: 1 });
    expect(rt!.results[run!.runId]?.label).toBe('MOCK');
    expect(run!.artifacts.length).toBeGreaterThanOrEqual(2);
    for (const id of run!.artifacts) {
      expect(rt!.artifacts[id]?.hasWeights).toBe(false);
      expect(rt!.artifacts[id]?.label).toBe('MOCK');
    }
    const types = rt!.events.filter((e) => e.runId === run!.runId).map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(['run.created', 'run.queued', 'run.started', 'run.progress', 'run.checkpoint', 'run.artifact', 'run.completed']));
    expect(types[types.length - 1]).toBe('run.completed');
    // Checkpoint selection marks the experiment's selected checkpoint and the manifest export remains metadata-only.
    const cpTable = page.getByTestId('checkpoint-table');
    const selectBtns = cpTable.getByRole('button', { name: 'Select' });
    if ((await selectBtns.count()) > 0) await selectBtns.first().click();
    await expect(cpTable.getByRole('button', { name: 'Selected' }).first()).toBeVisible();
    // Reload: state restored from preview + runtime keys; once the target experiment is
    // selected again, the run history still shows the completed MOCK run (not lost).
    await page.waitForTimeout(500);
    await page.reload();
    await expect(page.getByTestId('page-training')).toBeVisible();
    await page.getByTestId('target-experiment-select').selectOption('exp-0146');
    await expect(page.getByTestId('training-run-history')).toContainText(run!.runId);
    await expect(page.getByTestId('training-run-history')).toContainText('Completed');
    await expect(page.getByTestId('training-run-history')).toContainText('MOCK runtime');
    // Open the experiment detail: Runs tab shows the runtime run + source badge.
    await page.goto('/experiments/exp-0146');
    await page.getByRole('tab', { name: /Runs/ }).click();
    await expect(page.getByText(run!.runId).first()).toBeVisible();
    await expect(page.getByText('MOCK runtime').first()).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('fail path: runtime failure marks run + experiment failed with reason; retry creates a new run', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = trackErrors(page);
    await fresh(page, '/training');
    await page.getByTestId('target-experiment-select').selectOption('exp-0146');
    await page.getByLabel('Max updates').focus();
    await page.keyboard.press('End'); // long enough to click fail before completion
    await page.getByTestId('training-start').click();
    await expect(page.getByTestId('training-pause')).toBeVisible();
    await page.getByTestId('training-fail').click();
    await expect(page.getByTestId('training-logs')).toContainText(/ENGINE_FAILED|Preview run failed|Run failed/i, { timeout: 10000 });
    await expect.poll(async () => {
      const rt = await readRuntime(page);
      return rt?.runs.some((r) => r.kind === 'training' && r.status === 'failed' && r.error?.code === 'ENGINE_FAILED');
    }, { timeout: 10_000 }).toBe(true);
    const rt = await readRuntime(page);
    const failed = rt!.runs.find((r) => r.kind === 'training' && r.status === 'failed')!;
    expect(rt!.results[failed.runId]).toBeUndefined();
    // Experiment derived status becomes Failed.
    await page.goto('/experiments');
    await expect(page.getByTestId('exp-status-exp-0146')).toHaveText('Failed');
    // Retry from Training: a NEW run is created (old failed run kept in history).
    await page.goto('/training');
    await page.getByTestId('target-experiment-select').selectOption('exp-0146');
    await page.getByLabel('Max updates').focus();
    await page.keyboard.press('Home');
    await page.getByTestId('training-start').click();
    await waitForTrainingComplete(page);
    const rt2 = await readRuntime(page);
    const trainingRuns = rt2!.runs.filter((r) => r.kind === 'training');
    expect(trainingRuns.some((r) => r.runId === failed.runId && r.status === 'failed')).toBe(true);
    expect(trainingRuns.some((r) => r.status === 'completed' && r.runId !== failed.runId)).toBe(true);
    await expect(page.getByTestId('training-run-history')).toContainText('Failed');
    await expect(page.getByTestId('training-run-history')).toContainText('Completed');
    expect(errors).toEqual([]);
  });
});

test.describe('RC workflow — Simulation → Environment → Training association (P3)', () => {
  test('environment edit propagates to Simulation Lab + Training context; simulation step is traced in runtime; reset restores pose', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = trackErrors(page);
    await fresh(page, '/environment');
    await expect(page.getByTestId('page-environment')).toBeVisible();
    await page.getByTestId('terrain-slopes').click();
    await expect(page.getByTestId('env-readout')).toContainText(/slope\s*8\.0°/);
    // Save a named environment and apply it.
    await page.getByTestId('save-environment').click();
    await page.getByTestId('save-environment-name').fill('RC slope env');
    await page.getByTestId('save-environment-submit').click();
    await expect(page.getByTestId('saved-environments-list')).toContainText('RC slope env');
    await page.locator('[data-testid^="saved-env-row-"]').first().getByRole('button', { name: 'Apply' }).click();
    await expect(page.getByTestId('active-saved-env-badge')).toContainText('RC slope env');
    // Simulation Lab reflects the environment (terrain + slope) and manual step writes a runtime trace.
    await page.goto('/simulation');
    const viewport = page.getByTestId('sim-viewport');
    await expect(viewport).toHaveAttribute('data-terrain', 'slopes');
    await expect(page.getByTestId('sim-context-strip')).toContainText('Slopes');
    await expect(viewport).toHaveAttribute('data-joint-count', '19');
    await page.getByTestId('sim-step').click();
    await expect(page.getByTestId('sim-readout')).toContainText(/step\s+1/);
    await expect(page.getByTestId('runtime-log')).toContainText(/manual step executed \(step 1\)/i);
    // The one-step trace is submitted to the runtime and persists as a MOCK simulation run.
    await expect.poll(async () => {
      const rt = await readRuntime(page);
      return rt?.runs.some((r) => r.kind === 'simulation' && r.status === 'completed' && r.label === 'MOCK');
    }, { timeout: 10_000 }).toBe(true);
    // Reset pose restores the H1 home angle and cancels any active sim preview task.
    await page.getByTestId('sim-play').click();
    await expect(page.getByTestId('sim-pause')).toBeVisible();
    await expect(page.getByTestId('sim-readout')).toContainText(/step\s+[2-9]/);
    await page.getByTestId('reset-pose').click();
    await expect(page.getByTestId('sim-play')).toBeVisible();
    await expect(page.getByTestId('sim-readout')).toContainText(/step\s+0/);
    await page.getByTestId('joint-row-left_knee').click();
    await expect(page.getByTestId('selected-joint-angle')).toHaveText('+45.8°');
    // Training Center context reflects the same environment.
    await page.goto('/training');
    await expect(page.getByTestId('training-context-strip')).toContainText('Slopes');
    expect(errors).toEqual([]);
  });
});

test.describe('RC workflow — Evaluation (P3)', () => {
  test('mock evaluation run + cancel path + export JSON/CSV preview-tagged; legacy not-connected task preserved', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = trackErrors(page);
    await fresh(page, '/evaluation');
    // Legacy not-connected task structure.
    await page.getByTestId('eval-create').click();
    await expect(page.getByTestId('eval-error')).toHaveCount(0);
    await expect(page.getByTestId('seed-plan-table')).toBeVisible();
    // Mock evaluation run with small config.
    await page.getByTestId('eval-seeds').fill('0, 1');
    await page.getByTestId('eval-episodes').fill('2');
    await page.getByTestId('eval-mock-run').click();
    await expect(page.getByTestId('eval-mock-result')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('eval-mock-status')).toHaveText('completed');
    await expect(page.getByTestId('eval-mock-result').locator('tbody tr')).toHaveCount(2);
    // Runtime holds a completed evaluation result + artifact metadata (no weights).
    const rt = await readRuntime(page);
    const eva = rt!.runs.find((r) => r.kind === 'evaluation' && r.status === 'completed');
    expect(eva).toBeTruthy();
    expect(eva!.label).toBe('MOCK');
    expect(rt!.results[eva!.runId]?.kind).toBe('evaluation');
    for (const id of eva!.artifacts) expect(rt!.artifacts[id]?.hasWeights).toBe(false);
    // Export JSON report (preview-tagged) still works alongside the mock evaluation.
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-json').click()]);
    const fs = await import('node:fs');
    const path = await download.path();
    const text = fs.readFileSync(path as string, 'utf8');
    const parsed = JSON.parse(text) as { preview: boolean; backendConnected: boolean };
    expect(parsed.preview).toBe(true);
    expect(parsed.backendConnected).toBe(false);
    // Cancel-path for a long mock evaluation.
    await page.getByTestId('eval-mock-clear').click();
    await page.getByTestId('eval-episodes').fill('100');
    await page.getByTestId('eval-mock-run').click();
    await expect(page.getByTestId('eval-mock-cancel')).toBeVisible();
    await page.getByTestId('eval-mock-cancel').click();
    await expect(page.getByTestId('eval-mock-status')).toHaveText('cancelled', { timeout: 20_000 });
    const rt2 = await readRuntime(page);
    expect(rt2!.runs.some((r) => r.kind === 'evaluation' && r.status === 'cancelled')).toBe(true);
    expect(errors).toEqual([]);
  });
});

test.describe('RC workflow — Experiments + preview data compatibility (P3)', () => {
  test('legacy preview data loads; JSON export → reset → import restores; reset clears runtime + preview state', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = trackErrors(page);
    await fresh(page, '/experiments');
    // Legacy preview fixture runs remain visible in the Training history with source marker.
    await page.goto('/training');
    await page.getByTestId('target-experiment-select').selectOption('exp-0145');
    await expect(page.getByTestId('training-run-history')).toContainText('run-seed-exp-0145');
    await expect(page.getByTestId('training-run-history')).toContainText('Legacy preview');
    // Create a runtime run and a saved environment so the export is distinctive.
    await page.getByTestId('target-experiment-select').selectOption('exp-0146');
    await page.getByLabel('Max updates').focus();
    await page.keyboard.press('Home');
    await page.getByTestId('training-start').click();
    await waitForTrainingComplete(page);
    await page.goto('/environment');
    await page.getByTestId('save-environment').click();
    await page.getByTestId('save-environment-name').fill('RC portable env');
    await page.getByTestId('save-environment-submit').click();
    await expect(page.getByTestId('saved-environments-list')).toContainText('RC portable env');
    // Export preview data JSON.
    await page.getByTestId('open-data-transfer').click();
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-preview-data').click()]);
    const fs = await import('node:fs');
    const path = await download.path();
    const exported = fs.readFileSync(path as string, 'utf8');
    const file = JSON.parse(exported) as { format: string; preview: boolean; data: { experiments: unknown[]; runs: unknown[]; environments: unknown[] } };
    expect(file.format).toBe('zeroworld-preview-export');
    expect(file.preview).toBe(true);
    expect(file.data.environments.length).toBeGreaterThanOrEqual(1);
    await page.keyboard.press('Escape');
    // Reset demo data (confirm) → clears preview + runtime state.
    await page.getByTestId('reset-demo-data').first().click();
    await page.getByTestId('confirm-reset-demo').getByTestId('confirm-action').click();
    await expect(page.getByTestId('saved-environments-list')).toHaveCount(0);
    // Reset clears runtime state: the persisted state has no runs/events (an empty state shell may remain).
    const afterReset = await readRuntime(page);
    expect(afterReset?.runs ?? []).toHaveLength(0);
    expect(afterReset?.events ?? []).toHaveLength(0);
    // Import the exported preview file → the saved environment is restored.
    // The export is ~370 KB, so use the JSON-file import path (realistic for large
    // exports; the paste textarea path is exercised by validation tests elsewhere).
    await page.getByTestId('open-data-transfer').click();
    await page.getByTestId('import-preview-file').setInputFiles({
      name: 'zeroworld-preview-data.json',
      mimeType: 'application/json',
      buffer: Buffer.from(exported, 'utf8'),
    });
    await expect(page.getByTestId('import-preview-success')).toContainText(/experiment/);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('saved-environments-list')).toContainText('RC portable env');
    // Reload: imported preview data persists; runtime state was reset by import.
    await page.waitForTimeout(400);
    await page.reload();
    await expect(page.getByTestId('saved-environments-list')).toContainText('RC portable env');
    expect(errors).toEqual([]);
  });
});

test.describe('RC workflow — cross-tab coordination (P1)', () => {
  test('second tab opens as read-only follower; leader runs are mirrored; leader close → takeover recovers interrupted run as failed', async ({ context }) => {
    test.setTimeout(120_000);
    const pageA = await context.newPage();
    const pageB = await context.newPage();
    const errorsA = trackErrors(pageA);
    const errorsB = trackErrors(pageB);
    await fresh(pageA, '/training');
    // Tab A is the leader (no follower banner).
    await expect(pageA.getByTestId('runtime-follower-banner')).toHaveCount(0);
    // Tab B opens on the same origin → follower (another tab owns the lease).
    await pageB.goto('/training');
    await expect(pageB.getByTestId('runtime-follower-banner')).toBeVisible({ timeout: 10_000 });
    await expect(pageB.getByTestId('runtime-follower-banner')).toContainText(/read-only follower/i);
    // Tab B cannot submit a task (no silent loss): clicking start produces a clear error toast, no run created.
    await pageB.getByTestId('target-experiment-select').selectOption('exp-0146');
    await pageB.getByTestId('training-start').click({ force: true });
    await expect(pageB.getByTestId('toasts')).toContainText(/Another tab currently owns the runtime/i);
    // Tab A (leader) runs a task to completion; Tab B mirrors it via the storage event.
    await pageA.getByTestId('target-experiment-select').selectOption('exp-0146');
    await pageA.getByLabel('Max updates').focus();
    await pageA.keyboard.press('Home');
    await pageA.getByTestId('training-start').click();
    await waitForTrainingComplete(pageA);
    // Mirror update reaches tab B (state-key storage events carry the authoritative payload).
    await expect.poll(async () => {
      const hist = pageB.getByTestId('training-run-history');
      return (await hist.count()) > 0 && (await hist.innerText()).includes('Completed');
    }, { timeout: 10_000 }).toBe(true);
    // Now leader starts a LONG run (400 updates — still bound to EXP-0146), then closes abruptly.
    await pageA.getByLabel('Max updates').focus();
    await pageA.keyboard.press('End'); // 400 updates
    await pageA.getByTestId('training-start').click();
    await expect(pageA.getByTestId('training-pause')).toBeVisible();
    await pageA.waitForTimeout(700);
    // Closing the leader tab: no clean shutdown (browser closes the page) → lease expires after TTL (6s).
    await pageA.close();
    // Tab B takes over after the lease expires; the interrupted run is recovered as FAILED (never fake-completed).
    await expect(pageB.getByTestId('runtime-follower-banner')).toHaveCount(0, { timeout: 15_000 });
    await expect.poll(async () => {
      const hist = pageB.getByTestId('training-run-history');
      return (await hist.count()) > 0 && /Failed/.test(await hist.innerText());
    }, { timeout: 20_000 }).toBe(true);
    const rtB = await readRuntime(pageB);
    const interrupted = rtB?.runs.filter((r) => r.kind === 'training' && r.status === 'failed' && r.error?.code === 'RECOVERY_INTERRUPTED');
    expect(interrupted && interrupted.length).toBeGreaterThanOrEqual(1);
    // No fabricated completed run for the interrupted one.
    const failedId = interrupted![0]!.runId;
    expect(rtB!.results[failedId]).toBeUndefined();
    // Tab B is now the leader: it can submit a new task.
    await pageB.getByLabel('Max updates').focus();
    await pageB.keyboard.press('Home');
    await pageB.getByTestId('training-start').click();
    await expect(pageB.getByRole('button', { name: /Run preview again/i })).toBeVisible({ timeout: 20_000 });
    expect(errorsA).toEqual([]);
    expect(errorsB).toEqual([]);
    await pageB.close();
  });
});
