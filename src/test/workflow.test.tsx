import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderApp } from './utils';

/**
 * Cross-page workflow tests: training run ↔ experiment lifecycle,
 * persistence to localStorage and consistency of status model.
 */
describe('Training run lifecycle ↔ experiment', () => {
  it('creates a run, binds it to the target experiment and drives derived experiment status', async () => {
    const user = userEvent.setup();
    renderApp('/training');
    await screen.findByTestId('page-training');

    // exp-0146 is the draft fixture. Select it as target.
    await user.selectOptions(screen.getByTestId('target-experiment-select'), 'exp-0146');
    fireEvent.change(screen.getByLabelText(/Max updates/i), { target: { value: '10' } });

    // Start preview run: a unique runId is created.
    await user.click(screen.getByTestId('training-start'));
    await screen.findByTestId('training-pause');

    // Navigate to Experiments: the draft is now derived as running and shows the latest run.
    await user.click(screen.getByRole('link', { name: 'Experiments' }));
    await screen.findByTestId('page-experiments');
    const row = await screen.findByTestId('experiment-row-exp-0146');
    await waitFor(() => {
      // Experiment status is derived as Running; the latest-run pill also shows Running.
      expect(screen.getByTestId('exp-status-exp-0146')).toHaveTextContent('Running');
    });

    // Go back to the run's detail page via the experiment name.
    await user.click(within(row).getByRole('link', { name: /Tilted plate — balance probe/ }));
    await screen.findByTestId('page-experiment-detail');
    // Runs tab has at least one run, and logs exist.
    await user.click(screen.getByRole('tab', { name: /Runs/ }));
    const runIds = await screen.findAllByText(/run-[a-z0-9]+-/, { exact: false });
    expect(runIds.length).toBeGreaterThan(0);
    await user.click(screen.getByRole('tab', { name: /Logs/ }));
    const logs = await screen.findByTestId('detail-logs');
    expect(logs).toHaveTextContent(/Preview run started/i);
  }, 25000);

  it('completes a run: experiment becomes completed, checkpoint and curve attach', async () => {
    const user = userEvent.setup();
    renderApp('/training');
    await screen.findByTestId('page-training');
    await user.selectOptions(screen.getByTestId('target-experiment-select'), 'exp-0146');
    fireEvent.change(screen.getByLabelText(/Max updates/i), { target: { value: '10' } });
    await user.click(screen.getByTestId('training-start'));
    // Wait for completion: the Start button reappears as 'Run preview again' when finished.
    await screen.findByRole('button', { name: /Run preview again/i }, { timeout: 12000 });
    await waitFor(() => {
      expect(screen.getByTestId('training-update').textContent).toMatch(/^10\s*\/\s*10$/);
    });
    await user.click(screen.getByRole('link', { name: 'Experiments' }));
    await screen.findByTestId('page-experiments');
    await waitFor(() => {
      expect(screen.getByTestId('exp-status-exp-0146')).toHaveTextContent('Completed');
    });
    const row = screen.getByTestId('experiment-row-exp-0146');
    await user.click(within(row).getByRole('link', { name: /Tilted plate — balance probe/ }));
    await screen.findByTestId('page-experiment-detail');
    // Checkpoint tab has a run-linked table.
    await user.click(screen.getByRole('tab', { name: /Checkpoints/ }));
    expect(await screen.findByTestId('detail-checkpoint-table')).toBeInTheDocument();
    // Report tab now shows metrics (no longer empty for this experiment).
    await user.click(screen.getByRole('tab', { name: /Evaluation report/ }));
    expect(await screen.findByText('Locomotion')).toBeInTheDocument();
  }, 25000);

  it('marks the target experiment failed when a run fails', async () => {
    const user = userEvent.setup();
    renderApp('/training');
    await screen.findByTestId('page-training');
    await user.selectOptions(screen.getByTestId('target-experiment-select'), 'exp-0146');
    fireEvent.change(screen.getByLabelText(/Max updates/i), { target: { value: '10' } });
    await user.click(screen.getByTestId('training-start'));
    await screen.findByTestId('training-pause');
    await user.click(screen.getByTestId('training-fail'));
    await user.click(screen.getByRole('link', { name: 'Experiments' }));
    await screen.findByTestId('page-experiments');
    await waitFor(() => {
      expect(screen.getByTestId('exp-status-exp-0146')).toHaveTextContent('Failed');
    });
    // Failed filter tab includes it.
    await user.click(screen.getByRole('tab', { name: /Failed/ }));
    expect(screen.getAllByText('Tilted plate — balance probe').length).toBeGreaterThan(0);
  }, 25000);

  it('persists runs and experiments to localStorage across a remount (refresh simulation)', async () => {
    const user = userEvent.setup();
    const first = renderApp('/training');
    await screen.findByTestId('page-training');
    await user.selectOptions(screen.getByTestId('target-experiment-select'), 'exp-0146');
    fireEvent.change(screen.getByLabelText(/Max updates/i), { target: { value: '10' } });
    await user.click(screen.getByTestId('training-start'));
    await screen.findByTestId('training-pause');
    // Wait for debounced persistence (200ms).
    await waitFor(() => {
      const raw = window.localStorage.getItem('zeroworld:preview:v1');
      expect(raw).toBeTruthy();
      const parsed = JSON.parse(raw as string) as { runs?: unknown[] };
      expect(Array.isArray(parsed.runs)).toBe(true);
    });
    first.unmount();
    // Re-mount: state should be restored from localStorage with a notice.
    renderApp('/training');
    await screen.findByTestId('page-training');
    const banner = await screen.findByTestId('persistence-banner');
    expect(banner).toHaveTextContent(/Local Preview Data restored/i);
    // Restored experiments still exist (8 seed fixtures present in storage).
    expect(screen.getByTestId('target-experiment-select').querySelectorAll('option').length).toBe(9);
  }, 25000);
});
