import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { renderApp } from './utils';

/**
 * R1: the three primary pages (Dashboard, Simulation Lab, Environment Studio) and
 * Experiment Detail all mount the same shared ProfessionalHumanoidViewport:
 *  - same GLB model URL
 *  - same 19-DoF joint count
 *  - no legacy SVG robot
 *  - shared model state / camera / zoom attributes
 */
describe('Shared 3D humanoid viewport across pages', () => {
  const pages: { route: string; testId: string; mode: string; page: string }[] = [
    { route: '/', testId: 'dashboard-viewport', mode: 'compact', page: 'page-dashboard' },
    { route: '/simulation', testId: 'sim-viewport', mode: 'sim', page: 'page-simulation' },
    { route: '/environment', testId: 'env-viewport', mode: 'env', page: 'page-environment' },
    { route: '/experiments/exp-0142', testId: 'detail-viewport', mode: 'compact', page: 'page-experiment-detail' },
  ];

  for (const p of pages) {
    it(`${p.route} mounts the shared 3D viewport with the same GLB + 19 DoF`, async () => {
      renderApp(p.route);
      await screen.findByTestId(p.page);
      const viewport = screen.getByTestId(p.testId);
      // The placeholder already exposes the shared contract while the 3D chunk loads.
      expect(viewport).toHaveAttribute('data-mode', p.mode);
      expect(viewport).toHaveAttribute('data-model-url', '/models/h1/unitree-h1-meshopt.glb');
      expect(viewport).toHaveAttribute('data-joint-count', '19');
      expect(viewport).toHaveAttribute('data-model-label', 'UNITREE H1 · 19 DoF');
      // P2: the WebGL surface is code-split and lazily imported; wait for it to mount.
      await waitFor(() => expect(screen.getByTestId('robot-3d-canvas')).toBeInTheDocument(), { timeout: 8000 });
      // Old 2D SVG skeleton markers must be gone everywhere.
      expect(screen.queryByTestId('humanoid-robot')).not.toBeInTheDocument();
      expect(screen.queryByTestId('humanoid-side')).not.toBeInTheDocument();
      expect(screen.queryByTestId('humanoid-topdown')).not.toBeInTheDocument();
      // jsdom has no WebGL: the shared viewport shows the explicit unavailable state.
      await waitFor(() => expect(screen.getByTestId(p.testId)).toHaveAttribute('data-model-state', 'unavailable'));
      expect(screen.getByTestId('robot-3d-unavailable')).toHaveTextContent(/WebGL is not available/i);
    });
  }

  it('Environment Studio viewport exposes the active terrain so the 3D scene can follow it', async () => {
    renderApp('/environment');
    await screen.findByTestId('page-environment');
    const viewport = screen.getByTestId('env-viewport');
    expect(viewport).toHaveAttribute('data-terrain', 'flat');
  });
});
