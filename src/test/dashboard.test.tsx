import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderApp } from './utils';

describe('Dashboard page', () => {
  it('renders the overview, robot preview and preview disclosures', async () => {
    renderApp('/');
    expect(await screen.findByTestId('page-dashboard')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument();
    expect(screen.getByTestId('preview-banner')).toHaveTextContent(/preview data/i);
    const viewport = screen.getByTestId('dashboard-viewport');
    expect(viewport).toBeInTheDocument();
    // R1: Dashboard uses the shared 3D WebGL viewport (same H1 GLB + 19 DoF), not the old SVG rig.
    expect(viewport).toHaveAttribute('data-mode', 'compact');
    expect(viewport).toHaveAttribute('data-model-url', '/models/h1/unitree-h1-meshopt.glb');
    expect(viewport).toHaveAttribute('data-joint-count', '19');
    // P2: the WebGL surface is lazily imported — wait for the surface to mount.
    await waitFor(() => expect(screen.getByTestId('robot-3d-canvas')).toBeInTheDocument(), { timeout: 8000 });
    await waitFor(() => expect(screen.getByTestId('dashboard-viewport')).toHaveAttribute('data-model-state', 'unavailable')); // jsdom has no WebGL → explicit fallback
    expect(screen.queryByTestId('humanoid-robot')).not.toBeInTheDocument();
    expect(screen.getByTestId('dashboard-stats')).toBeInTheDocument();
    // Simulation status explicitly states the engine is not attached.
    expect(screen.getByText('Not attached')).toBeInTheDocument();
    // The active-status strip was added in UI-FIX/UI-WORKFLOW work.
    expect(screen.getByTestId('dashboard-status-strip')).toBeInTheDocument();
  });

  it('toggles preview playback from the simulation status card', async () => {
    const user = userEvent.setup();
    renderApp('/');
    await screen.findByTestId('page-dashboard');
    const statusCard = screen.getByText('Simulation status').closest('.zw-card') as HTMLElement;
    expect(within(statusCard).getByText('Paused')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /play preview/i }));
    expect(await within(statusCard).findByText('Playing')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /pause preview/i })).toBeInTheDocument();
  });

  it('navigates to an experiment from the experiment overview', async () => {
    const user = userEvent.setup();
    renderApp('/');
    await screen.findByTestId('page-dashboard');
    const overview = screen.getByText('Experiment overview').closest('.zw-card') as HTMLElement;
    await user.click(within(overview).getByText('Flat-ground gait baseline'));
    expect(await screen.findByTestId('page-experiment-detail')).toBeInTheDocument();
  });

  it('opens the command palette with the search button and filters commands', async () => {
    const user = userEvent.setup();
    renderApp('/');
    await screen.findByTestId('page-dashboard');
    await user.click(screen.getByTestId('command-trigger'));
    expect(await screen.findByTestId('command-palette')).toBeInTheDocument();
    const input = screen.getByTestId('command-input');
    await user.type(input, 'evaluation');
    await user.click(screen.getByRole('option', { name: /Evaluation Center/ }));
    expect(await screen.findByTestId('page-evaluation')).toBeInTheDocument();
    expect(screen.queryByTestId('command-palette')).not.toBeInTheDocument();
  });

  it('reads a single preview baseline for its headline stats', async () => {
    renderApp('/');
    await screen.findByTestId('page-dashboard');
    // Baseline EXPL-0142 is used for headline stats, consistent with Evaluation Center.
    const stats = screen.getByTestId('dashboard-stats');
    expect(stats).toHaveTextContent(/Baseline EXP-0142/);
  });
});
