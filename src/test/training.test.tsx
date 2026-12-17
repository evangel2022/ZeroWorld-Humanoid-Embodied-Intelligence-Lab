import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderApp } from './utils';

async function selectDraftTarget(user: ReturnType<typeof userEvent.setup>) {
  const select = screen.getByTestId('target-experiment-select') as HTMLSelectElement;
  await user.selectOptions(select, 'exp-0146');
  return select;
}

describe('Training Center', () => {
  it('renders the PPO form, target experiment selector, preview disclosures and research panels', async () => {
    renderApp('/training');
    expect(await screen.findByTestId('page-training')).toBeInTheDocument();
    expect(screen.getByText('PPO configuration')).toBeInTheDocument();
    expect(screen.getByTestId('target-experiment-select')).toBeInTheDocument();
    // Start is disabled until a target experiment is selected.
    expect(screen.getByTestId('training-start')).toBeDisabled();
    expect(screen.getByTestId('reward-empty')).toBeInTheDocument();
    // No checkpoint for the target yet (no runs).
    expect(screen.getByText('No checkpoints yet')).toBeInTheDocument();
    // Research panels exist and are honest about not being connected.
    expect(screen.getByText('Observation space')).toBeInTheDocument();
    expect(screen.getByText('Action space')).toBeInTheDocument();
    expect(screen.getByTestId('action-joint-map')).toBeInTheDocument();
    expect(screen.getByTestId('resource-not-connected')).toBeInTheDocument();
    expect(screen.getByText('Resource monitor not connected')).toBeInTheDocument();
    expect(screen.getByText('Training logs')).toBeInTheDocument();
  });

  it('applies a training preset and updates the learning rate field', async () => {
    const user = userEvent.setup();
    renderApp('/training');
    await screen.findByTestId('page-training');
    const lr = screen.getByTestId('lr-select') as HTMLSelectElement;
    expect(lr.value).toBe('0.0003');
    await user.click(screen.getByRole('button', { name: /Gait stability/ }));
    expect(lr.value).toBe('0.00015');
  });

  it('creates a target experiment from the current configuration', async () => {
    const user = userEvent.setup();
    renderApp('/training');
    await screen.findByTestId('page-training');
    await user.click(screen.getByTestId('training-new-experiment'));
    const dialog = await screen.findByTestId('training-new-experiment-dialog');
    const nameInput = within(dialog).getByTestId('training-new-experiment-name');
    await user.clear(nameInput);
    await user.type(nameInput, 'Workflow probe');
    await user.click(within(dialog).getByTestId('training-new-experiment-submit'));
    await waitFor(() => {
      expect((screen.getByTestId('target-experiment-select') as HTMLSelectElement).value).not.toBe('');
    });
    expect(screen.queryByTestId('training-new-experiment-dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('training-start')).not.toBeDisabled();
  });

  it('runs the preview timer, reveals the chart, logs and checkpoints', async () => {
    const user = userEvent.setup();
    renderApp('/training');
    await screen.findByTestId('page-training');
    await selectDraftTarget(user);
    // Short run: 10 updates (the minimum).
    const maxUpdates = screen.getByLabelText(/Max updates/i) as HTMLInputElement;
    fireEvent.change(maxUpdates, { target: { value: '10' } });
    await user.click(screen.getByTestId('training-start'));
    expect(await screen.findByTestId('training-pause')).toBeInTheDocument();
    // Wait for the run to finish (button switches to 'Run preview again').
    await screen.findByRole('button', { name: /Run preview again/i }, { timeout: 12000 });
    await waitFor(() => {
      expect(screen.getByTestId('training-update').textContent).toMatch(/^10\s*\/\s*10$/);
    });
    expect(await screen.findByTestId('checkpoint-table')).toBeInTheDocument();
    expect(screen.getByTestId('training-checkpoint-count').textContent).not.toBe('0');
    expect(screen.queryByTestId('reward-empty')).not.toBeInTheDocument();
    // Logs were written for the preview run.
    expect(await screen.findByTestId('training-logs')).toBeInTheDocument();
    expect(screen.getByTestId('training-logs')).toHaveTextContent(/preview run started/i);
  }, 25000);

  it('pauses and resumes a preview run', async () => {
    const user = userEvent.setup();
    renderApp('/training');
    await screen.findByTestId('page-training');
    await selectDraftTarget(user);
    fireEvent.change(screen.getByLabelText(/Max updates/i), { target: { value: '10' } });
    await user.click(screen.getByTestId('training-start'));
    await screen.findByTestId('training-pause');
    await user.click(screen.getByTestId('training-pause'));
    expect(await screen.findByTestId('training-resume')).toBeInTheDocument();
    await user.click(screen.getByTestId('training-resume'));
    expect(await screen.findByTestId('training-pause')).toBeInTheDocument();
    // cleanup: stop the run so timers don't leak into assertions
    await user.click(screen.getByTestId('training-stop'));
    const dialog = await screen.findByTestId('confirm-stop');
    await user.click(within(dialog).getByTestId('confirm-action'));
  });

  it('selects a generated checkpoint', async () => {
    const user = userEvent.setup();
    renderApp('/training');
    await screen.findByTestId('page-training');
    await selectDraftTarget(user);
    fireEvent.change(screen.getByLabelText(/Max updates/i), { target: { value: '10' } });
    await user.click(screen.getByTestId('training-start'));
    const table = await screen.findByTestId('checkpoint-table', undefined, { timeout: 12000 });
    const selectButtons = within(table).getAllByRole('button', { name: 'Select' });
    expect(selectButtons.length).toBeGreaterThan(0);
    await user.click(selectButtons[0]!);
    expect(within(table).getAllByRole('button', { name: 'Selected' }).length).toBeGreaterThan(0);
  }, 25000);

  it('opens and cancels the reset-configuration dialog', async () => {
    const user = userEvent.setup();
    renderApp('/training');
    await screen.findByTestId('page-training');
    await user.click(screen.getByRole('button', { name: /Reset configuration/i }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(/Reset PPO configuration/i);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('edits a reward shaping weight and restores defaults', async () => {
    const user = userEvent.setup();
    renderApp('/training');
    await screen.findByTestId('page-training');
    const slider = screen.getByTestId('reward-slider-forwardVelocity').querySelector('input') as HTMLInputElement;
    fireEvent.change(slider, { target: { value: '1.8' } });
    expect(screen.getByTestId('reward-slider-forwardVelocity').textContent).toContain('1.80');
    await user.click(screen.getByRole('button', { name: /Restore preview defaults/i }));
    expect(screen.getByTestId('reward-slider-forwardVelocity').textContent).toContain('1.40');
  });

  it('marks an active preview run as failed and surfaces the failed state', async () => {
    const user = userEvent.setup();
    renderApp('/training');
    await screen.findByTestId('page-training');
    await selectDraftTarget(user);
    fireEvent.change(screen.getByLabelText(/Max updates/i), { target: { value: '10' } });
    await user.click(screen.getByTestId('training-start'));
    await screen.findByTestId('training-pause');
    await user.click(screen.getByTestId('training-fail'));
    // toast confirms the run failure demonstration state
    await waitFor(() => {
      expect(screen.getByTestId('toasts')).toHaveTextContent(/Run marked as failed/i);
    });
    // The target experiment's context strip now reflects the derived failed status.
    const context = screen.getByTestId('training-context-strip');
    await waitFor(() => {
      expect(context).toHaveTextContent('Failed');
    });
    // Timer went back to idle after failure.
    expect(await screen.findByTestId('training-start')).toBeInTheDocument();
  });
});
