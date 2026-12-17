import { describe, expect, it } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderApp } from './utils';

describe('Environment Studio', () => {
  it('renders presets, terrain selector and live preview', async () => {
    renderApp('/environment');
    expect(await screen.findByTestId('page-environment')).toBeInTheDocument();
    expect(screen.getByTestId('terrain-grid')).toBeInTheDocument();
    expect(screen.getByTestId('env-viewport')).toBeInTheDocument();
    expect(screen.getByTestId('env-readout')).toHaveTextContent(/μ\s*0\.90/);
    expect(screen.getByTestId('terrain-flat')).toHaveAttribute('aria-checked', 'true');
  });

  it('applies an environment preset and updates the readout and summary', async () => {
    const user = userEvent.setup();
    renderApp('/environment');
    await screen.findByTestId('page-environment');
    await user.click(screen.getByRole('button', { name: /Ice Floor/ }));
    expect(screen.getByTestId('env-readout')).toHaveTextContent(/μ\s*0\.12/);
    expect(screen.getByTestId('terrain-flat')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('button', { name: /Ice Floor/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('switches terrain type from the terrain grid', async () => {
    const user = userEvent.setup();
    renderApp('/environment');
    await screen.findByTestId('page-environment');
    await user.click(screen.getByTestId('terrain-slopes'));
    expect(screen.getByTestId('terrain-slopes')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('terrain-flat')).toHaveAttribute('aria-checked', 'false');
    // Slopes terrain applies a non-zero grade to the preview.
    expect(screen.getByTestId('env-readout')).toHaveTextContent(/slope\s*8\.0°/);
  });

  it('drives friction and slope from sliders', async () => {
    renderApp('/environment');
    await screen.findByTestId('page-environment');
    const friction = screen.getByTestId('friction-slider').querySelector('input') as HTMLInputElement;
    fireEvent.change(friction, { target: { value: '0.25' } });
    expect(screen.getByTestId('env-readout')).toHaveTextContent(/μ\s*0\.25/);
    // Static friction is kept at or above the dynamic coefficient.
    const summary = screen.getByText('Configuration summary').closest('.zw-card') as HTMLElement;
    expect(summary.textContent).toMatch(/Static μ/);
  });

  it('reveals push perturbation settings when enabled', async () => {
    const user = userEvent.setup();
    renderApp('/environment');
    await screen.findByTestId('page-environment');
    expect(screen.queryByText('Push magnitude (N)')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('push-toggle').querySelector('button') as HTMLElement);
    expect(await screen.findByText('Push magnitude (N)')).toBeInTheDocument();
    expect(screen.getByText('Push interval (s)')).toBeInTheDocument();
  });

  it('resets the environment to defaults', async () => {
    const user = userEvent.setup();
    renderApp('/environment');
    await screen.findByTestId('page-environment');
    await user.click(screen.getByRole('button', { name: /Ice Floor/ }));
    expect(screen.getByTestId('env-readout')).toHaveTextContent(/μ\s*0\.12/);
    await user.click(screen.getByRole('button', { name: /Reset environment/i }));
    expect(screen.getByTestId('env-readout')).toHaveTextContent(/μ\s*0\.90/);
  });

  it('saves, lists, applies and deletes a named environment', async () => {
    const user = userEvent.setup();
    renderApp('/environment');
    await screen.findByTestId('page-environment');
    // Empty state before any saved environment exists.
    expect(screen.getByText('No saved environments yet')).toBeInTheDocument();
    // Start from the Ice preset, then save it under a name.
    await user.click(screen.getByRole('button', { name: /Ice Floor/ }));
    await user.click(screen.getByTestId('save-environment'));
    const dialog = await screen.findByTestId('save-environment-dialog');
    await user.click(within(dialog).getByTestId('save-environment-submit'));
    expect(await within(dialog).findByText(/at least 2 characters/i)).toBeInTheDocument();
    await user.type(within(dialog).getByTestId('save-environment-name'), 'Ice lab');
    await user.click(within(dialog).getByTestId('save-environment-submit'));
    const list = await screen.findByTestId('saved-environments-list');
    expect(list).toHaveTextContent('Ice lab');
    // Change the live config, then apply the saved environment → restores μ 0.12.
    await user.click(screen.getByRole('button', { name: /Lab Flat/ }));
    expect(screen.getByTestId('env-readout')).toHaveTextContent(/μ\s*0\.90/);
    await user.click(within(list).getByRole('button', { name: 'Apply' }));
    expect(screen.getByTestId('env-readout')).toHaveTextContent(/μ\s*0\.12/);
    // Delete through the confirmation dialog.
    await user.click(within(list).getByRole('button', { name: /Delete saved environment Ice lab/i }));
    const confirm = await screen.findByTestId('confirm-delete-environment');
    await user.click(within(confirm).getByTestId('confirm-action'));
    expect(await screen.findByText('No saved environments yet')).toBeInTheDocument();
  });

  it('reveals randomization range controls when domain randomisation is enabled', async () => {
    const user = userEvent.setup();
    renderApp('/environment');
    await screen.findByTestId('page-environment');
    expect(screen.queryByTestId('randomization-ranges')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('domain-rand-toggle').querySelector('button') as HTMLElement);
    expect(await screen.findByTestId('randomization-ranges')).toBeInTheDocument();
  });
});
