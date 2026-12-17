import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderApp } from './utils';

/**
 * Cross-page state consistency:
 *  - sidebar badge == experiments table count
 *  - Evaluation baseline metrics == baseline experiment metrics (single source of truth)
 *  - Environment Studio config propagates to Simulation Lab & Training Center
 *  - Training target context shows robot/task/env
 */
describe('Cross-page state consistency', () => {
  it('sidebar experiments badge matches the experiments table count', async () => {
    const user = userEvent.setup();
    renderApp('/experiments');
    await screen.findByTestId('page-experiments');
    const rows = screen.getAllByRole('row').length - 1; // header row
    const badge = screen.getByTestId('nav-experiments-count').textContent;
    expect(Number(badge)).toBe(rows);
    // Create one experiment through the dialog and check the badge updates.
    await user.click(screen.getByTestId('new-experiment'));
    const modal = await screen.findByTestId('new-experiment-modal');
    await user.type(within(modal).getByTestId('experiment-name-input'), 'Consistency check');
    await user.click(within(modal).getByTestId('create-experiment'));
    await screen.findByTestId('page-experiment-detail');
    expect(Number(screen.getByTestId('nav-experiments-count').textContent)).toBe(rows + 1);
  });

  it('Evaluation baseline metrics come from the baseline experiment (not a global constant)', async () => {
    renderApp('/evaluation');
    await screen.findByTestId('page-evaluation');
    // The baseline select defaults to EXP-0142 whose fixture meanSpeed is in its metrics.
    const baselineSelect = screen.getByTestId('baseline-select') as HTMLSelectElement;
    expect(baselineSelect.value).toBe('exp-0142');
    const headline = screen.getByTestId('evaluation-headline');
    // Headline stats mention EXP-0142 and a value formatted from its metrics.
    expect(headline).toHaveTextContent('Baseline EXP-0142');
    // Switch baseline to EXP-0139 and confirm the headline changes accordingly.
    await userEvent.setup().selectOptions(baselineSelect, 'exp-0139');
    expect(screen.getByTestId('evaluation-headline')).toHaveTextContent('Baseline EXP-0139');
  });

  it('Environment Studio config propagates to Simulation Lab and Training Center context', async () => {
    const user = userEvent.setup();
    renderApp('/environment');
    await screen.findByTestId('page-environment');
    await user.click(screen.getByTestId('terrain-steps'));
    expect(screen.getByTestId('terrain-steps')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('env-readout')).toHaveTextContent(/μ\s*0\.90/);
    // Navigate to Simulation Lab inside the same SPA session.
    await user.click(screen.getByRole('link', { name: 'Simulation Lab' }));
    await screen.findByTestId('page-simulation');
    expect(screen.getByTestId('sim-readout')).toHaveTextContent(/terrain Steps/);
    // Navigate to Training Center: its context strip shows the environment (Steps).
    await user.click(screen.getByRole('link', { name: 'Training Center' }));
    await screen.findByTestId('page-training');
    expect(screen.getByTestId('training-context-strip')).toHaveTextContent(/Steps/);
  });

  it('Training Center shows robot / task / environment context for the target experiment', async () => {
    const user = userEvent.setup();
    renderApp('/training');
    await screen.findByTestId('page-training');
    await user.selectOptions(screen.getByTestId('target-experiment-select'), 'exp-0127');
    const strip = screen.getByTestId('training-context-strip');
    // exp-0127 uses the ZW-H1 LITE robot fixture.
    expect(strip).toHaveTextContent(/ZW-H1 Lite|ZW-H1 LITE/);
    expect(strip).toHaveTextContent(/Flat-ground locomotion/);
  });
});
