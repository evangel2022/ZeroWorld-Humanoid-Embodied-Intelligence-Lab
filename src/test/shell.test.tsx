import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderApp } from './utils';

describe('Application shell', () => {
  it('navigates between all six pages from the sidebar', async () => {
    const user = userEvent.setup();
    renderApp('/');
    await screen.findByTestId('page-dashboard');
    const routes = [
      ['Simulation Lab', 'page-simulation'],
      ['Training Center', 'page-training'],
      ['Environment Studio', 'page-environment'],
      ['Evaluation Center', 'page-evaluation'],
      ['Experiments', 'page-experiments'],
      ['Dashboard', 'page-dashboard'],
    ] as const;
    for (const [label, testId] of routes) {
      await user.click(screen.getByRole('link', { name: new RegExp(`^${label}`) }));
      expect(await screen.findByTestId(testId)).toBeInTheDocument();
    }
  });

  it('collapses and expands the sidebar', async () => {
    const user = userEvent.setup();
    const { container } = renderApp('/');
    await screen.findByTestId('page-dashboard');
    const collapse = screen.getByTestId('sidebar-collapse');
    expect(container.querySelector('.zw-app')).not.toHaveClass('is-collapsed');
    await user.click(collapse);
    expect(container.querySelector('.zw-app')).toHaveClass('is-collapsed');
    await user.click(collapse);
    expect(container.querySelector('.zw-app')).not.toHaveClass('is-collapsed');
  });

  it('opens the command palette with Ctrl+K and closes it with Escape', async () => {
    const user = userEvent.setup();
    renderApp('/');
    await screen.findByTestId('page-dashboard');
    await user.keyboard('{Control>}k{/Control}');
    expect(await screen.findByTestId('command-palette')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('command-palette')).not.toBeInTheDocument();
  });

  it('jumps between pages with number shortcuts', async () => {
    const user = userEvent.setup();
    renderApp('/');
    await screen.findByTestId('page-dashboard');
    await user.keyboard('3');
    expect(await screen.findByTestId('page-training')).toBeInTheDocument();
    await user.keyboard('5');
    expect(await screen.findByTestId('page-evaluation')).toBeInTheDocument();
  });

  it('dismisses a toast notification', async () => {
    const user = userEvent.setup();
    renderApp('/environment');
    await screen.findByTestId('page-environment');
    // Trigger a toast through the preset apply action (shows "Preset applied").
    await user.click(screen.getByRole('button', { name: /Ice Floor/ }));
    await screen.findByTestId('toasts');
    await user.click(screen.getAllByRole('button', { name: 'Dismiss notification' })[0]!);
    expect(screen.queryByTestId('toasts')).not.toBeInTheDocument();
  });
});
