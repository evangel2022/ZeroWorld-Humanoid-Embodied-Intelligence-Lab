import { describe, expect, it } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderApp } from './utils';

describe('Evaluation Center', () => {
  it('renders headline metrics from the default EXP-0142 baseline', async () => {
    renderApp('/evaluation');
    expect(await screen.findByTestId('page-evaluation')).toBeInTheDocument();
    // Default baseline is EXP-0142, a single source of truth for the headline stats.
    const baselineSelect = screen.getByTestId('baseline-select') as HTMLSelectElement;
    expect(baselineSelect.value).toBe('exp-0142');
    const headline = screen.getByTestId('evaluation-headline');
    expect(headline).toHaveTextContent(/Baseline EXP-0142/);
    const statHeads = Array.from(document.querySelectorAll('.zw-stat__head span')).map((n) => n.textContent);
    expect(statHeads).toEqual(expect.arrayContaining(['Mean forward speed', 'Fall rate', 'Episode survival time', 'Step symmetry']));
    expect(screen.getByText('Stability')).toBeInTheDocument();
    expect(screen.getByText('Baseline metric reference')).toBeInTheDocument();
  });

  it('shows an explicit empty state when no baseline is selected', async () => {
    const user = userEvent.setup();
    renderApp('/evaluation');
    await screen.findByTestId('page-evaluation');
    await user.selectOptions(screen.getByTestId('baseline-select'), '');
    expect(await screen.findByText('No baseline metrics available')).toBeInTheDocument();
    expect(screen.queryByTestId('evaluation-headline')).not.toBeInTheDocument();
  });

  it('switches between chart and table views', async () => {
    const user = userEvent.setup();
    renderApp('/evaluation');
    await screen.findByTestId('page-evaluation');
    expect(screen.queryByTestId('metric-table')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Table view' }));
    expect(await screen.findByTestId('metric-table')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Chart view' }));
    expect(screen.queryByTestId('metric-table')).not.toBeInTheDocument();
  });

  it('adds and removes experiments in the comparison', async () => {
    const user = userEvent.setup();
    renderApp('/evaluation');
    await screen.findByTestId('page-evaluation');
    expect(screen.getByTestId('comparison-bars')).toBeInTheDocument();
    const rough = screen.getByRole('checkbox', { name: /EXP-0145/ });
    expect(rough).not.toBeChecked();
    await user.click(rough);
    expect(screen.getByRole('checkbox', { name: /EXP-0145/ })).toBeChecked();
    await user.click(screen.getByRole('button', { name: /Clear selection/i }));
    expect(await screen.findByText('Select experiments to compare')).toBeInTheDocument();
    expect(screen.queryByTestId('comparison-bars')).not.toBeInTheDocument();
  });

  it('isolates the preview modeling demo and recomputes it from its own slider', async () => {
    renderApp('/evaluation');
    await screen.findByTestId('page-evaluation');
    const demo = screen.getByTestId('preview-modeling-demo');
    // The card title and body both mark this as a demo, not an evaluation result.
    expect(screen.getByText(/Illustrative math only — NOT an evaluation result/i)).toBeInTheDocument();
    expect(demo).toHaveTextContent(/not connected to the evaluation task/i);
    const initial = screen.getByTestId('preview-demo-value').textContent;
    const slider = within(demo).getByRole('slider');
    fireEvent.change(slider, { target: { value: '45' } });
    const updated = screen.getByTestId('preview-demo-value').textContent;
    expect(updated).not.toBe(initial);
    expect(updated).toMatch(/\d+\.\d%/);
  });

  it('opens an experiment detail from the selected experiments list', async () => {
    const user = userEvent.setup();
    renderApp('/evaluation');
    await screen.findByTestId('page-evaluation');
    const card = screen.getByText('Selected experiments').closest('.zw-card') as HTMLElement;
    await user.click(within(card).getByText('Flat-ground gait baseline'));
    expect(await screen.findByTestId('page-experiment-detail')).toBeInTheDocument();
  });

  it('creates an evaluation task structure with a per-seed plan and empty metrics', async () => {
    const user = userEvent.setup();
    renderApp('/evaluation');
    await screen.findByTestId('page-evaluation');
    await user.click(screen.getByTestId('eval-create'));
    expect(await screen.findByTestId('eval-results')).toBeInTheDocument();
    const plan = screen.getByTestId('seed-plan-table');
    // default seeds: 0,1,2,3,4 = 5 seeds
    expect(within(plan).getAllByRole('row')).toHaveLength(6);
    // No fabricated values: cells show em-dash and "Not connected"
    expect(within(plan).getAllByText('Not connected').length).toBe(5);
    expect(within(plan).getAllByText('—').length).toBe(15);
    const summary = screen.getByTestId('seed-summary-table');
    expect(summary).toHaveTextContent('0 / 5');
  });

  it('validates the seed list before creating a task', async () => {
    const user = userEvent.setup();
    renderApp('/evaluation');
    await screen.findByTestId('page-evaluation');
    const seeds = screen.getByTestId('eval-seeds');
    await user.clear(seeds);
    await user.type(seeds, 'abc');
    await user.click(screen.getByTestId('eval-create'));
    expect(await screen.findByTestId('eval-error')).toHaveTextContent(/enter at least one valid integer seed/i);
    expect(screen.queryByTestId('eval-results')).not.toBeInTheDocument();
  });

  it('supports failed state and reset to not connected', async () => {
    const user = userEvent.setup();
    renderApp('/evaluation');
    await screen.findByTestId('page-evaluation');
    await user.click(screen.getByTestId('eval-create'));
    await screen.findByTestId('eval-results');
    await user.click(screen.getByTestId('eval-fail'));
    expect(await screen.findByText(/Task failed \(preview state\)/)).toBeInTheDocument();
    await user.click(screen.getByTestId('eval-reset'));
    expect(await screen.findByText(/Not connected\./)).toBeInTheDocument();
  });
});
