import { test, expect, type Page } from '@playwright/test';

/**
 * ZW-CORE-ARCHITECTURE-001 — Core Runtime integration E2E.
 *
 * Verifies that the six pages use the unified Core Runtime:
 *  - training run executes via the MOCK training engine (queued→running→completed), logs & checkpoints
 *  - pause/resume through the runtime state machine
 *  - interrupted (running) runs are recovered as FAILED on relaunch — never fake-completed
 *  - simulation preview is submitted to the runtime engine and drives step progress
 *  - mock evaluation run through the evaluation adapter (multi-seed fixtures, MOCK label)
 *  - legacy preview data (zeroworld:preview:v1) still loads; runtime data lives under a separate key
 *  - dashboard discloses MOCK runtime + no real physics engine attached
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

test.describe('Core Runtime — training lifecycle (P14)', () => {
  test('training run runs through the MOCK runtime engine: progress, checkpoints, logs, completion', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = trackErrors(page);
    await fresh(page, '/training');
    await page.getByTestId('target-experiment-select').selectOption('exp-0146');
    await page.getByLabel('Max updates').focus();
    await page.keyboard.press('Home'); // 10 updates
    await page.getByTestId('training-start').click();
    await expect(page.getByTestId('training-pause')).toBeVisible();

    // Runtime finished: history shows the run with MOCK runtime source, completed status.
    await expect(page.getByRole('button', { name: /Run preview again/i })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('training-run-history')).toContainText(/run-[a-z0-9]+-/);
    await expect(page.getByTestId('training-run-history')).toContainText('MOCK runtime');
    await expect(page.getByTestId('training-run-history')).toContainText('Completed');
    await expect(page.getByTestId('training-logs')).toContainText(/Preview run started/i);
    await expect(page.getByTestId('training-logs')).toContainText(/Preview run completed/i);
    await expect(page.getByTestId('training-logs')).toContainText(/Mock training finished/i);

    // Runtime persistence: run + events + result are stored under the runtime key (not the legacy preview key).
    const stored = await page.evaluate(() => {
      const runtimeRaw = localStorage.getItem('zeroworld:runtime:v1');
      const parsed = runtimeRaw ? (JSON.parse(runtimeRaw) as { schemaVersion: number; runs: { runId: string; kind: string; status: string; source: string; label: string; artifacts: string[] }[]; events: { eventId: string; type: string }[]; results: Record<string, { kind: string; label: string }>; artifacts: Record<string, { hasWeights: boolean; label: string }> }) : null;
      return { parsed, hasLegacy: Boolean(localStorage.getItem('zeroworld:preview:v1')) };
    });
    expect(stored.parsed).not.toBeNull();
    const trainingRun = stored.parsed!.runs.find((r) => r.kind === 'training' && r.status === 'completed');
    expect(trainingRun).toBeTruthy();
    expect(trainingRun!.source).toBe('runtime');
    expect(trainingRun!.label).toBe('MOCK');
    expect(trainingRun!.runId).toMatch(/^run-[a-z0-9]+-[a-z0-9]+$/);
    expect(stored.parsed!.results[trainingRun!.runId]?.kind).toBe('training');
    expect(trainingRun!.artifacts.length).toBeGreaterThan(0);
    for (const id of trainingRun!.artifacts) {
      expect(stored.parsed!.artifacts[id]?.hasWeights).toBe(false);
      expect(stored.parsed!.artifacts[id]?.label).toBe('MOCK');
    }
    const evTypes = new Set(stored.parsed!.events.filter((e) => e.eventId.includes(trainingRun!.runId)).map((e) => e.type));
    expect(evTypes.has('run.created')).toBe(true);
    expect(evTypes.has('run.started')).toBe(true);
    expect(evTypes.has('run.checkpoint')).toBe(true);
    expect(evTypes.has('run.completed')).toBe(true);
    expect(errors).toEqual([]);
  });

  test('pause and resume go through the runtime state machine', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = trackErrors(page);
    await fresh(page, '/training');
    await page.getByTestId('target-experiment-select').selectOption('exp-0146');
    await page.getByLabel('Max updates').focus();
    await page.keyboard.press('End'); // 400 updates → long enough to pause
    await page.getByTestId('training-start').click();
    await expect(page.getByTestId('training-pause')).toBeVisible();
    await page.waitForTimeout(400);
    await page.getByTestId('training-pause').click();
    await expect(page.getByTestId('training-resume')).toBeVisible();
    const pausedUpdate = await page.getByTestId('training-update').textContent();
    await page.waitForTimeout(500);
    await expect(page.getByTestId('training-update')).toHaveText(pausedUpdate ?? ''); // no progress while paused
    await page.getByTestId('training-resume').click();
    await expect(page.getByTestId('training-pause')).toBeVisible();
    await page.waitForTimeout(500);
    await expect(page.getByTestId('training-update')).not.toHaveText(pausedUpdate ?? '');
    // Stop through the confirmation dialog → run cancelled by the runtime.
    await page.getByTestId('training-stop').click();
    await page.getByTestId('confirm-stop').getByTestId('confirm-action').click();
    await expect(page.getByTestId('training-start')).toBeVisible();
    // Runtime recorded a cancelled run, not a completed one.
    const statuses = await page.evaluate(() => {
      const raw = localStorage.getItem('zeroworld:runtime:v1');
      if (!raw) return [];
      return (JSON.parse(raw) as { runs: { kind: string; status: string }[] }).runs.filter((r) => r.kind === 'training').map((r) => r.status);
    });
    expect(statuses).toContain('cancelled');
    expect(statuses).not.toContain('completed');
    expect(errors).toEqual([]);
  });
});

test.describe('Core Runtime — crash recovery (P9/P14)', () => {
  test('a run still running at reload is recovered as FAILED (RECOVERY_INTERRUPTED), never fake-completed', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = trackErrors(page);
    await fresh(page, '/training');
    await page.getByTestId('target-experiment-select').selectOption('exp-0146');
    await page.getByLabel('Max updates').focus();
    await page.keyboard.press('End'); // 400 updates → still running when we reload
    await page.getByTestId('training-start').click();
    await expect(page.getByTestId('training-pause')).toBeVisible();
    await page.waitForTimeout(500); // some progress persisted while running
    const beforeReload = await page.evaluate(() => {
      const raw = localStorage.getItem('zeroworld:runtime:v1');
      const parsed = raw ? (JSON.parse(raw) as { runs: { runId: string; kind: string; status: string }[] }) : null;
      return parsed?.runs.find((r) => r.kind === 'training' && r.status === 'running')?.runId ?? null;
    });
    expect(beforeReload).toBeTruthy();

    // Simulated crash: reload without a clean runtime shutdown.
    await page.reload();
    await expect(page.getByTestId('page-training')).toBeVisible();
    // Recovery note is shown.
    await expect(page.getByTestId('runtime-recovery-note')).toBeVisible();
    await expect(page.getByTestId('runtime-recovery-note')).toContainText(/marked FAILED/i);
    await expect(page.getByTestId('runtime-recovery-note')).toContainText(/never fake-completed/i);
    // The run is now failed in the runtime store and in the UI history, with no result.
    const after = await page.evaluate((runId) => {
      const raw = localStorage.getItem('zeroworld:runtime:v1');
      const parsed = raw ? (JSON.parse(raw) as { runs: { runId: string; status: string; error: { code: string } | null }[]; results: Record<string, unknown>; events: { runId: string; type: string }[] }) : null;
      const r = parsed?.runs.find((x) => x.runId === runId);
      return { status: r?.status, code: r?.error?.code, hasResult: Boolean(parsed?.results[runId]), recoveredEvent: parsed?.events.some((e) => e.runId === runId && e.type === 'run.recovered') };
    }, beforeReload);
    expect(after.status).toBe('failed');
    expect(after.code).toBe('RECOVERY_INTERRUPTED');
    expect(after.hasResult).toBe(false);
    expect(after.recoveredEvent).toBe(true);
    // Dismiss the note.
    await page.getByTestId('runtime-recovery-note').getByRole('button', { name: 'Dismiss' }).click();
    await expect(page.getByTestId('runtime-recovery-note')).toHaveCount(0);
    // No completed run for this experiment was fabricated.
    const expStatus = await page.evaluate(() => {
      const raw = localStorage.getItem('zeroworld:preview:v1');
      if (!raw) return null;
      return (JSON.parse(raw) as { experiments: { id: string; status: string }[] }).experiments.find((e) => e.id === 'exp-0146')?.status;
    });
    expect(expStatus).toBe('failed');
    expect(errors).toEqual([]);
  });
});

test.describe('Core Runtime — simulation preview (P14)', () => {
  test('Play preview submits a runtime simulation task whose progress drives the step counter', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = trackErrors(page);
    await fresh(page, '/simulation');
    await expect(page.getByTestId('sim-viewport')).toBeVisible();
    await page.getByTestId('sim-play').click();
    await expect(page.getByTestId('sim-pause')).toBeVisible();
    // Step counter advances via runtime progress events.
    await expect(page.getByTestId('sim-readout')).toContainText(/step\s+[1-9]/, { timeout: 15_000 });
    await page.getByTestId('sim-pause').click();
    await expect(page.getByTestId('sim-play')).toBeVisible();
    const state = await page.evaluate(() => {
      const raw = localStorage.getItem('zeroworld:runtime:v1');
      const parsed = raw ? (JSON.parse(raw) as { runs: { runId: string; kind: string; status: string; label: string }[] }) : null;
      return parsed?.runs.filter((r) => r.kind === 'simulation').map((r) => ({ status: r.status, label: r.label })) ?? [];
    });
    expect(state.length).toBeGreaterThan(0);
    expect(state[0]!.label).toBe('MOCK');
    expect(['running', 'paused']).toContain(state[0]!.status);
    expect(errors).toEqual([]);
  });
});

test.describe('Core Runtime — mock evaluation (P12/P14)', () => {
  test('Run mock evaluation executes the evaluation adapter and shows per-seed MOCK fixtures', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = trackErrors(page);
    await fresh(page, '/evaluation');
    await expect(page.getByTestId('page-evaluation')).toBeVisible();
    // Keep the fixture small for a quick run: 3 seeds × 2 episodes.
    await page.getByTestId('eval-seeds').fill('0, 1, 2');
    await page.getByTestId('eval-episodes').fill('2');
    await expect(page.getByTestId('eval-mock-run')).toBeEnabled();
    await page.getByTestId('eval-mock-run').click();
    await expect(page.getByTestId('eval-mock-result')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('eval-mock-status')).toHaveText('completed');
    const result = page.getByTestId('eval-mock-result');
    await expect(result).toContainText('MOCK');
    await expect(result).toContainText('mock');
    await expect(result).toContainText('digest');
    const rows = result.locator('tbody tr');
    await expect(rows).toHaveCount(3);
    await expect(result).toContainText('Mean return');
    // Runtime persisted a completed evaluation result + artifact metadata (no weights).
    const stored = await page.evaluate(() => {
      const raw = localStorage.getItem('zeroworld:runtime:v1');
      const parsed = raw ? (JSON.parse(raw) as { runs: { runId: string; kind: string; status: string; label: string }[]; results: Record<string, { kind: string; summary: { seeds: number[]; perSeed: unknown[] } }>; artifacts: Record<string, { hasWeights: boolean; kind: string }> }) : null;
      const run = parsed?.runs.find((r) => r.kind === 'evaluation');
      return { run, res: run ? parsed?.results[run.runId] : null, artifacts: parsed ? Object.values(parsed.artifacts).filter((a) => a.kind === 'evaluation-report') : [] };
    });
    expect(stored.run?.status).toBe('completed');
    expect(stored.run?.label).toBe('MOCK');
    expect(stored.res?.kind).toBe('evaluation');
    expect(stored.res?.summary.seeds).toEqual([0, 1, 2]);
    expect(stored.res?.summary.perSeed).toHaveLength(3);
    expect(stored.artifacts.length).toBeGreaterThan(0);
    expect(stored.artifacts.every((a) => a.hasWeights === false)).toBe(true);
    // The legacy "not connected" evaluation task structure is still available and unchanged.
    await page.getByTestId('eval-create').click();
    await expect(page.getByTestId('eval-error')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('mock evaluation can be cancelled and shows a cancelled state', async ({ page }) => {
    test.setTimeout(120_000);
    await fresh(page, '/evaluation');
    await page.getByTestId('eval-episodes').fill('100');
    await page.getByTestId('eval-mock-run').click();
    await expect(page.getByTestId('eval-mock-cancel')).toBeVisible();
    await expect(page.getByTestId('eval-mock-progress')).toBeVisible();
    await page.getByTestId('eval-mock-cancel').click();
    await expect(page.getByTestId('eval-mock-status')).toHaveText('cancelled', { timeout: 15_000 });
    await expect(page.getByTestId('eval-mock-result')).toHaveCount(0);
  });
});

test.describe('Core Runtime — source separation & disclosures (P14)', () => {
  test('legacy preview data still loads; runtime state lives under a separate key; dashboard discloses MOCK runtime', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = trackErrors(page);
    await fresh(page, '/training');
    // Legacy preview fixture runs are present (read-only preview-v1 source).
    await page.getByTestId('target-experiment-select').selectOption('exp-0145');
    await expect(page.getByTestId('training-run-history')).toContainText('run-seed-exp-0145');
    await expect(page.getByTestId('training-run-history')).toContainText('Legacy preview');
    // Run a new training run through the runtime → both sources coexist with clear markers.
    await page.getByTestId('target-experiment-select').selectOption('exp-0146');
    await page.getByLabel('Max updates').focus();
    await page.keyboard.press('Home');
    await page.getByTestId('training-start').click();
    await expect(page.getByRole('button', { name: /Run preview again/i })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('training-run-history')).toContainText('MOCK runtime');
    // Legacy key untouched by the runtime (its contents still only reference preview-era runs).
    const keys = await page.evaluate(() => ({ legacy: Boolean(localStorage.getItem('zeroworld:preview:v1')), runtime: Boolean(localStorage.getItem('zeroworld:runtime:v1')) }));
    expect(keys.legacy).toBe(true);
    expect(keys.runtime).toBe(true);
    // Dashboard discloses MOCK runtime + physics engine not attached.
    await page.goto('/');
    await expect(page.getByTestId('dashboard-engine-status')).toContainText('MOCK runtime');
    await expect(page.getByTestId('dashboard-engine-status')).toContainText('Not attached');
    expect(errors).toEqual([]);
  });
});
