import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderApp } from './utils';
import { RUNTIME_STORAGE_KEY } from '../core/persistence';

/** Read the persisted runtime state (schema v1) from localStorage. */
function readRuntimeState() {
  const raw = window.localStorage.getItem(RUNTIME_STORAGE_KEY);
  if (!raw) return null;
  return JSON.parse(raw) as {
    schemaVersion: number;
    runs: { runId: string; kind: string; status: string; label: string; source: string; error: { code: string } | null; artifacts: string[] }[];
    events: { eventId: string; runId: string; seq: number; type: string }[];
    logs: { id: string; runId: string }[];
    results: Record<string, { kind: string; label: string }>;
    artifacts: Record<string, { hasWeights: boolean; label: string; kind: string }>;
  };
}

async function startRun(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByTestId('page-training');
  await user.selectOptions(screen.getByTestId('target-experiment-select'), 'exp-0146');
  fireEvent.change(screen.getByLabelText(/Max updates/i), { target: { value: '10' } });
  await user.click(screen.getByTestId('training-start'));
  await screen.findByTestId('training-pause');
}

describe('Core Runtime ↔ UI integration (P14)', () => {
  it('training run is executed and persisted by the Core Runtime; UI state mirrors runtime events', async () => {
    const user = userEvent.setup();
    renderApp('/training');
    await startRun(user);

    // Wait for completion in the UI.
    await screen.findByRole('button', { name: /Run preview again/i }, { timeout: 12000 });

    const state = readRuntimeState();
    expect(state).not.toBeNull();
    expect(state!.schemaVersion).toBe(1);
    const run = state!.runs.find((r) => r.kind === 'training' && r.status === 'completed');
    expect(run).toBeTruthy();
    expect(run!.label).toBe('MOCK');
    expect(run!.source).toBe('runtime');
    expect(run!.runId).toMatch(/^run-/);
    expect(state!.results[run!.runId]?.kind).toBe('training');
    expect(state!.results[run!.runId]?.label).toBe('MOCK');
    expect(run!.artifacts.length).toBeGreaterThan(0);
    for (const id of run!.artifacts) {
      expect(state!.artifacts[id]?.hasWeights).toBe(false);
      expect(state!.artifacts[id]?.label).toBe('MOCK');
    }
    const runEvents = state!.events.filter((e) => e.runId === run!.runId).map((e) => e.type);
    for (const t of ['run.created', 'run.queued', 'run.started', 'run.progress', 'run.checkpoint', 'run.completed']) {
      expect(runEvents, `missing ${t}`).toContain(t);
    }
    // Event ids are unique & seq monotonic per run.
    const seqs = state!.events.filter((e) => e.runId === run!.runId).map((e) => e.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    // Run history shows the runtime run with the MOCK source.
    await screen.getByTestId('target-experiment-select');
    // After completion, the history table contains the runtime run id (target remains exp-0146).
    expect(screen.getByTestId('training-run-history')).toHaveTextContent(run!.runId);
    expect(screen.getByTestId('training-run-history')).toHaveTextContent('MOCK runtime');
  }, 25000);

  it('legacy preview fixture runs remain visible next to runtime runs (source markers)', async () => {
    const user = userEvent.setup();
    renderApp('/training');
    await screen.findByTestId('page-training');
    await user.selectOptions(screen.getByTestId('target-experiment-select'), 'exp-0145');
    expect(await screen.findByTestId('training-run-history')).toHaveTextContent('run-seed-exp-0145');
    expect(screen.getByTestId('training-run-history')).toHaveTextContent('Legacy preview');
  });

  it('interrupted runtime runs are recovered as FAILED on remount (never fake-completed) and disclosed', async () => {
    // 1) Start a run and capture the runtime state while it is still "running".
    const user = userEvent.setup();
    const first = renderApp('/training');
    await screen.findByTestId('page-training');
    await user.selectOptions(screen.getByTestId('target-experiment-select'), 'exp-0146');
    fireEvent.change(screen.getByLabelText(/Max updates/i), { target: { value: '400' } });
    await user.click(screen.getByTestId('training-start'));
    await screen.findByTestId('training-pause');
    await waitFor(() => {
      const st = readRuntimeState();
      expect(st?.runs.some((r) => r.kind === 'training' && r.status === 'running')).toBe(true);
    }, { timeout: 4000 });
    const runId = readRuntimeState()!.runs.find((r) => r.kind === 'training' && r.status === 'running')!.runId;
    first.unmount();

    // 2) Remount: the runtime loads the persisted state and recovers the interrupted run as FAILED.
    renderApp('/training');
    await screen.findByTestId('page-training');
    const note = await screen.findByTestId('runtime-recovery-note');
    expect(note).toHaveTextContent(/marked FAILED/i);
    expect(note).toHaveTextContent(/RECOVERY_INTERRUPTED/);
    const recovered = readRuntimeState()!.runs.find((r) => r.runId === runId)!;
    expect(recovered.status).toBe('failed');
    expect(recovered.error?.code).toBe('RECOVERY_INTERRUPTED');
    // No result was fabricated for the interrupted run.
    expect(readRuntimeState()!.results[runId]).toBeUndefined();
    expect(readRuntimeState()!.events.some((e) => e.runId === runId && e.type === 'run.recovered')).toBe(true);
    expect(readRuntimeState()!.events.some((e) => e.runId === runId && e.type === 'run.completed')).toBe(false);
    // The recovered run appears in the run history as Failed.
    await user.selectOptions(screen.getByTestId('target-experiment-select'), 'exp-0146');
    await waitFor(() => {
      expect(screen.getByTestId(`training-history-row-${runId}`)).toHaveTextContent('Failed');
    });
    // Dismiss the recovery note.
    await user.click(note);
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(screen.queryByTestId('runtime-recovery-note')).not.toBeInTheDocument());
  }, 30000);

  it('simulation preview is executed by the runtime; step progress updates the UI', async () => {
    const user = userEvent.setup();
    renderApp('/simulation');
    await screen.findByTestId('page-simulation');
    await user.click(screen.getByTestId('sim-play'));
    expect(await screen.findByTestId('sim-pause')).toBeInTheDocument();
    await waitFor(() => {
      const st = readRuntimeState();
      expect(st?.runs.some((r) => r.kind === 'simulation' && (r.status === 'running' || r.status === 'paused'))).toBe(true);
    }, { timeout: 5000 });
    await waitFor(() => expect(screen.getByTestId('sim-readout')).toHaveTextContent(/step\s+[1-9]/), { timeout: 5000 });
    await user.click(screen.getByTestId('sim-pause'));
    expect(await screen.findByTestId('sim-play')).toBeInTheDocument();
  }, 20000);

  it('mock evaluation runs through the runtime evaluation adapter and shows per-seed fixtures', async () => {
    const user = userEvent.setup();
    renderApp('/evaluation');
    await screen.findByTestId('page-evaluation');
    fireEvent.change(screen.getByTestId('eval-seeds'), { target: { value: '0, 1' } });
    fireEvent.change(screen.getByTestId('eval-episodes'), { target: { value: '2' } });
    await user.click(screen.getByTestId('eval-mock-run'));
    const result = await screen.findByTestId('eval-mock-result', undefined, { timeout: 8000 });
    expect(result).toHaveTextContent('MOCK');
    expect(result.querySelectorAll('tbody tr')).toHaveLength(2);
    const st = readRuntimeState()!;
    const run = st.runs.find((r) => r.kind === 'evaluation' && r.status === 'completed');
    expect(run).toBeTruthy();
    expect(run!.label).toBe('MOCK');
    const res = st.results[run!.runId] as unknown as { kind: string; summary: { seeds: number[]; perSeed: unknown[] } };
    expect(res.kind).toBe('evaluation');
    expect(res.summary.seeds).toEqual([0, 1]);
    expect(res.summary.perSeed).toHaveLength(2);
    expect(run!.artifacts.length).toBeGreaterThan(0);
    // The legacy not-connected task structure still works alongside the mock run.
    await user.click(screen.getByTestId('eval-create'));
    expect(screen.queryByTestId('eval-error')).not.toBeInTheDocument();
  }, 20000);
});
