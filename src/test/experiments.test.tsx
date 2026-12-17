import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderApp } from './utils';

describe('Experiments', () => {
  it('lists all preview experiments in the table with derived status and latest run', async () => {
    renderApp('/experiments');
    expect(await screen.findByTestId('page-experiments')).toBeInTheDocument();
    const table = screen.getByTestId('experiments-table');
    expect(within(table).getAllByRole('row')).toHaveLength(9); // header + 8 fixtures
    expect(within(table).getByText('Flat-ground gait baseline')).toBeInTheDocument();
    expect(within(table).getByText('EXP-0142')).toBeInTheDocument();
    // Sidebar badge is dynamic and matches the experiment count.
    expect(screen.getByTestId('nav-experiments-count')).toHaveTextContent('8');
  });

  it('filters by search text and status tabs including failed', async () => {
    const user = userEvent.setup();
    renderApp('/experiments');
    await screen.findByTestId('page-experiments');
    await user.type(screen.getByTestId('experiment-search'), 'slope');
    expect(screen.getByText('Slope traversal — 8° ramp')).toBeInTheDocument();
    expect(screen.queryByText('Flat-ground gait baseline')).not.toBeInTheDocument();
    await user.clear(screen.getByTestId('experiment-search'));
    await user.click(screen.getByRole('tab', { name: /Archived/ }));
    expect(screen.getByText('PPO hyperparameter sweep A')).toBeInTheDocument();
    expect(screen.queryByText('Rough terrain stress test')).not.toBeInTheDocument();
    // Failed filter exists (empty initially).
    await user.click(screen.getByRole('tab', { name: /Failed/ }));
    expect(screen.getByText('No experiments match these filters')).toBeInTheDocument();
  });

  it('shows an empty state when filters match nothing', async () => {
    const user = userEvent.setup();
    renderApp('/experiments');
    await screen.findByTestId('page-experiments');
    await user.type(screen.getByTestId('experiment-search'), 'zzzz-no-match');
    expect(await screen.findByText('No experiments match these filters')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Clear filters/i }));
    expect(screen.getByText('Flat-ground gait baseline')).toBeInTheDocument();
  });

  it('creates a new draft copying the current config and opens its detail page', async () => {
    const user = userEvent.setup();
    renderApp('/experiments');
    await screen.findByTestId('page-experiments');
    await user.click(screen.getByTestId('new-experiment'));
    const modal = await screen.findByTestId('new-experiment-modal');
    await user.click(within(modal).getByTestId('create-experiment'));
    expect(await within(modal).findByText(/at least 3 characters/i)).toBeInTheDocument();
    await user.type(within(modal).getByTestId('experiment-name-input'), 'Knee sweep probe');
    await user.click(within(modal).getByTestId('create-experiment'));
    expect(await screen.findByTestId('page-experiment-detail')).toBeInTheDocument();
    expect(screen.getAllByText('Knee sweep probe').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Draft', { selector: '.zw-badge' }).length).toBeGreaterThan(0);
    // The sidebar badge updated automatically.
    expect(screen.getByTestId('nav-experiments-count')).toHaveTextContent('9');
  });

  it('deletes an experiment through the confirmation dialog and updates the badge', async () => {
    const user = userEvent.setup();
    renderApp('/experiments');
    await screen.findByTestId('page-experiments');
    const table = screen.getByTestId('experiments-table');
    await user.click(within(table).getByRole('checkbox', { name: 'Select EXP-0142' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByTestId('confirm-delete-experiment');
    await user.click(within(dialog).getByTestId('confirm-action'));
    await waitFor(() => {
      expect(screen.queryByText('Flat-ground gait baseline')).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('nav-experiments-count')).toHaveTextContent('7');
  });

  it('archives and unarchives an experiment (archive is the only manual status)', async () => {
    const user = userEvent.setup();
    renderApp('/experiments');
    await screen.findByTestId('page-experiments');
    const table = screen.getByTestId('experiments-table');
    await user.click(within(table).getByRole('checkbox', { name: 'Select EXP-0142' }));
    await user.click(screen.getByRole('button', { name: 'Archive' }));
    await waitFor(() => {
      expect(screen.getByTestId('exp-status-exp-0142')).toHaveTextContent('Archived');
    });
    await user.click(screen.getByRole('button', { name: 'Unarchive' }));
    await waitFor(() => {
      expect(screen.getByTestId('exp-status-exp-0142')).toHaveTextContent('Completed');
    });
  });

  it('sorts by experiment name', async () => {
    const user = userEvent.setup();
    renderApp('/experiments');
    await screen.findByTestId('page-experiments');
    const table = screen.getByTestId('experiments-table');
    const nameLinks = () =>
      Array.from(table.querySelectorAll('tbody a.zw-table__strong')).map((a) => a.textContent ?? '');
    await user.click(within(table).getByRole('button', { name: /Experiment/ }));
    const desc = nameLinks();
    expect(desc).toEqual([...desc].sort((a, b) => b.localeCompare(a)));
    await user.click(within(table).getByRole('button', { name: /Experiment/ }));
    const asc = nameLinks();
    expect(asc).toEqual([...asc].sort((a, b) => a.localeCompare(b)));
  });
});

describe('Experiment detail', () => {
  it('renders metadata, tabs, runs and logs navigation', async () => {
    const user = userEvent.setup();
    renderApp('/experiments/exp-0142');
    expect(await screen.findByTestId('page-experiment-detail')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Flat-ground gait baseline');
    // Runs tab shows the seed run for the completed fixture.
    await user.click(screen.getByRole('tab', { name: /Runs/ }));
    expect((await screen.findAllByText(/run-seed-exp-0142/)).length).toBeGreaterThan(0);
    // Logs tab
    await user.click(screen.getByRole('tab', { name: /Logs/ }));
    expect(await screen.findByTestId('detail-logs')).toBeInTheDocument();
    // Configuration tab
    await user.click(screen.getByRole('tab', { name: /Configuration/ }));
    expect(await screen.findByText('Training configuration summary')).toBeInTheDocument();
    expect(screen.getByText('Environment configuration summary')).toBeInTheDocument();
    // Checkpoints tab shows the run-linked checkpoint table.
    await user.click(screen.getByRole('tab', { name: /Checkpoints/ }));
    expect(await screen.findByTestId('detail-checkpoint-table')).toBeInTheDocument();
    // Evaluation report tab
    await user.click(screen.getByRole('tab', { name: /Evaluation report/ }));
    expect(await screen.findByText('Locomotion')).toBeInTheDocument();
    expect(screen.getByText('Stability & termination')).toBeInTheDocument();
  });

  it('renders a helpful not-found state for an unknown experiment id', async () => {
    renderApp('/experiments/does-not-exist');
    expect(await screen.findByTestId('page-experiment-missing')).toBeInTheDocument();
    expect(screen.getByText('Experiment not found')).toBeInTheDocument();
  });

  it('does not allow manual running status; status is derived and archive is manual', async () => {
    const user = userEvent.setup();
    renderApp('/experiments/exp-0142');
    await screen.findByTestId('page-experiment-detail');
    // No manual "Draft/Running/Completed" quick-set buttons exist anymore.
    expect(screen.queryByRole('button', { name: 'Draft' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Running' })).not.toBeInTheDocument();
    expect(screen.getByText(/Status is derived from training runs/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Archive experiment/i }));
    await waitFor(() => {
      expect(screen.getByTestId('detail-status-exp-0142')).toHaveTextContent('Archived');
    });
  });

  it('marks the detail page archive/unarchive consistently with the Experiments list', async () => {
    const user = userEvent.setup();
    renderApp('/experiments/exp-0139');
    await screen.findByTestId('page-experiment-detail');
    await user.click(screen.getByRole('button', { name: 'Archive' }));
    await waitFor(() => {
      expect(screen.getByTestId('detail-status-exp-0139')).toHaveTextContent('Archived');
    });
    await user.click(screen.getByRole('button', { name: 'Unarchive' }));
    await waitFor(() => {
      expect(screen.getByTestId('detail-status-exp-0139')).toHaveTextContent('Completed');
    });
  });
});
