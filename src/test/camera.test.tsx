import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderApp } from './utils';
import { CAMERA_PRESETS, BASE_DISTANCE } from '../components/robot/three/h1Scene';

/**
 * 3D camera system. In jsdom WebGL is unavailable, so these tests validate the
 * camera preset state machine exposed on the viewport chrome (data-camera,
 * data-zoom, view tag) plus the 3D camera preset definitions. Real WebGL
 * rendering (distinct projections) is verified by Playwright E2E + screenshots.
 */
describe('Simulation Lab 3D camera system', () => {
  it('defines four distinct real-3D camera presets (front / side / top / iso)', () => {
    const presets = Object.entries(CAMERA_PRESETS);
    expect(presets.map(([k]) => k).sort()).toEqual(['front', 'iso', 'side', 'top']);
    // Each preset has a unique viewing direction in 3D space.
    const dirs = presets.map(([, p]) => p.dir.join(','));
    expect(new Set(dirs).size).toBe(4);
    expect(CAMERA_PRESETS.front.dir[0]).toBeGreaterThan(0.9); // front looks along -X (robot faces +X)
    expect(CAMERA_PRESETS.side.dir[2]).toBeGreaterThan(0.9);
    expect(CAMERA_PRESETS.top.dir[1]).toBeGreaterThan(0.9);
    expect(CAMERA_PRESETS.iso.dir[0]).toBeGreaterThan(0.3);
    expect(CAMERA_PRESETS.iso.dir[1]).toBeGreaterThan(0.2);
    expect(CAMERA_PRESETS.iso.dir[2]).toBeGreaterThan(0.3);
    expect(BASE_DISTANCE).toBeGreaterThan(2);
  });

  it('switches between Front/Side/Top/Iso and updates the view tag + data attributes', async () => {
    const user = userEvent.setup();
    renderApp('/simulation');
    await screen.findByTestId('page-simulation');
    await waitFor(() => expect(screen.getByTestId('robot-3d-canvas')).toBeInTheDocument(), { timeout: 8000 });
    const viewport = screen.getByTestId('sim-viewport');
    expect(viewport).toHaveAttribute('data-camera', 'iso');
    expect(screen.getByTestId('viewport-view-tag')).toHaveTextContent(/UNITREE H1 · 19 DoF · ISO 3\/4/);

    await user.click(screen.getByRole('button', { name: 'Front' }));
    expect(viewport).toHaveAttribute('data-camera', 'front');
    expect(screen.getByTestId('viewport-view-tag')).toHaveTextContent(/FRONT/);
    await user.click(screen.getByRole('button', { name: 'Side' }));
    expect(viewport).toHaveAttribute('data-camera', 'side');
    expect(screen.getByTestId('viewport-view-tag')).toHaveTextContent(/SIDE/);
    await user.click(screen.getByRole('button', { name: 'Top' }));
    expect(viewport).toHaveAttribute('data-camera', 'top');
    expect(screen.getByTestId('viewport-view-tag')).toHaveTextContent(/TOP/);
    await user.click(screen.getByRole('button', { name: 'Iso' }));
    expect(viewport).toHaveAttribute('data-camera', 'iso');
  });

  it('Reset camera restores iso + 100% zoom in one click', async () => {
    const user = userEvent.setup();
    renderApp('/simulation');
    await screen.findByTestId('page-simulation');
    await waitFor(() => expect(screen.getByTestId('robot-3d-canvas')).toBeInTheDocument(), { timeout: 8000 });
    const viewport = screen.getByTestId('sim-viewport');
    await user.click(screen.getByRole('button', { name: 'Side' }));
    await user.click(screen.getByRole('button', { name: 'Zoom in' }));
    await user.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(viewport).toHaveAttribute('data-camera', 'side');
    expect(viewport).toHaveAttribute('data-zoom', '1.20');
    await user.click(screen.getByRole('button', { name: 'Reset camera' }));
    expect(viewport).toHaveAttribute('data-camera', 'iso');
    expect(viewport).toHaveAttribute('data-zoom', '1.00');
  });

  it('camera switching does not change joint state', async () => {
    const user = userEvent.setup();
    renderApp('/simulation');
    await screen.findByTestId('page-simulation');
    await user.click(screen.getByTestId('joint-row-left_knee'));
    expect(screen.getByTestId('selected-joint-angle')).toHaveTextContent('+45.8°');
    await user.click(screen.getByRole('button', { name: 'Side' }));
    await user.click(screen.getByRole('button', { name: 'Top' }));
    await user.click(screen.getByRole('button', { name: 'Front' }));
    expect(screen.getByTestId('selected-joint-angle')).toHaveTextContent('+45.8°');
    expect(screen.getByTestId('joint-row-left_knee')).toHaveClass(/is-selected/);
  });
});
