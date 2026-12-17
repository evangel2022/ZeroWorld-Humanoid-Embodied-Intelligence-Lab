import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderApp } from './utils';

/** H1 19-DoF joint model + 3D viewport shell. In jsdom WebGL is unavailable, so the
 *  viewport falls back to the explicit "WebGL unavailable" state while the chrome
 *  (camera/zoom attributes, toolbar, inspector) still works. */
describe('Simulation Lab', () => {
  it('renders the 3D viewport shell, toolbar and 19-joint inspector', async () => {
    renderApp('/simulation');
    expect(await screen.findByTestId('page-simulation')).toBeInTheDocument();
    expect(screen.getByTestId('sim-toolbar')).toBeInTheDocument();
    const viewport = screen.getByTestId('sim-viewport');
    expect(viewport).toBeInTheDocument();
    // P2: the WebGL surface is lazily imported; wait for it to mount.
    await waitFor(() => expect(screen.getByTestId('robot-3d-canvas')).toBeInTheDocument(), { timeout: 8000 });
    // jsdom has no WebGL → explicit unavailable state.
    await waitFor(() => expect(screen.getByTestId('sim-viewport')).toHaveAttribute('data-model-state', 'unavailable'));
    expect(screen.getByTestId('robot-3d-unavailable')).toHaveTextContent(/WebGL is not available/i);

    expect(screen.getByTestId('joint-list')).toBeInTheDocument();
    expect(screen.getByTestId('runtime-log')).toBeInTheDocument();
    expect(screen.getAllByTestId(/^joint-row-/).length).toBe(19);
  });

  it('exposes the 19 H1 DoF joint names including shoulder_yaw and torso', async () => {
    renderApp('/simulation');
    await screen.findByTestId('page-simulation');
    const expected = [
      'left_hip_yaw', 'left_hip_roll', 'left_hip_pitch', 'left_knee', 'left_ankle',
      'right_hip_yaw', 'right_hip_roll', 'right_hip_pitch', 'right_knee', 'right_ankle',
      'torso',
      'left_shoulder_pitch', 'left_shoulder_roll', 'left_shoulder_yaw', 'left_elbow',
      'right_shoulder_pitch', 'right_shoulder_roll', 'right_shoulder_yaw', 'right_elbow',
    ];
    for (const name of expected) {
      expect(screen.getByTestId(`joint-row-${name}`)).toBeInTheDocument();
    }
    // The old 18-DoF-only names must no longer exist.
    expect(screen.queryByTestId('joint-row-waist_yaw')).not.toBeInTheDocument();
    expect(screen.queryByTestId('joint-row-left_ankle_pitch')).not.toBeInTheDocument();
  });

  it('changes camera preset and zoom from viewport controls (3D preset labels)', async () => {
    const user = userEvent.setup();
    renderApp('/simulation');
    await screen.findByTestId('page-simulation');
    await waitFor(() => expect(screen.getByTestId('robot-3d-canvas')).toBeInTheDocument(), { timeout: 8000 });
    const viewport = screen.getByTestId('sim-viewport');
    expect(viewport).toHaveAttribute('data-camera', 'iso');
    expect(screen.getByTestId('viewport-view-tag')).toHaveTextContent(/ISO 3\/4/);
    await user.click(screen.getByRole('button', { name: 'Side' }));
    expect(viewport).toHaveAttribute('data-camera', 'side');
    expect(screen.getByTestId('viewport-view-tag')).toHaveTextContent(/SIDE/);
    await user.click(screen.getByRole('button', { name: 'Front' }));
    expect(viewport).toHaveAttribute('data-camera', 'front');
    await user.click(screen.getByRole('button', { name: 'Top' }));
    expect(viewport).toHaveAttribute('data-camera', 'top');
    await user.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(viewport).toHaveAttribute('data-zoom', '1.10');
    await user.click(screen.getByRole('button', { name: 'Zoom out' }));
    expect(viewport).toHaveAttribute('data-zoom', '1.00');
  });

  it('selects a joint from the list and drives it with the angle slider using H1 home/range', async () => {
    const user = userEvent.setup();
    renderApp('/simulation');
    await screen.findByTestId('page-simulation');
    // H1 home keyframe: right_knee = 0.8 rad = 45.8°.
    await user.click(screen.getByTestId('joint-row-right_knee'));
    expect(screen.getByTestId('selected-joint-angle')).toHaveTextContent('+45.8°');
    const slider = screen.getByTestId('joint-angle-slider');
    fireEvent.change(slider, { target: { value: '70' } });
    expect(screen.getByTestId('selected-joint-angle')).toHaveTextContent('+70.0°');
    // "Return to home" restores the H1 home angle.
    await user.click(screen.getByRole('button', { name: /return to home/i }));
    expect(screen.getByTestId('selected-joint-angle')).toHaveTextContent('+45.8°');
    // Upper limit / lower limit buttons respect the MJCF range (-14.9…117.5°).
    await user.click(screen.getByRole('button', { name: /upper limit/i }));
    expect(screen.getByTestId('selected-joint-angle')).toHaveTextContent('+117.5°');
  });

  it('filters joints by group via tabs (Legs 10 / Torso 1 / Arms 8)', async () => {
    const user = userEvent.setup();
    renderApp('/simulation');
    await screen.findByTestId('page-simulation');
    await user.click(screen.getByRole('tab', { name: 'Legs' }));
    expect(screen.getAllByTestId(/^joint-row-/).length).toBe(10);
    await user.click(screen.getByRole('tab', { name: 'Torso' }));
    expect(screen.getAllByTestId(/^joint-row-/).length).toBe(1);
    expect(screen.getByTestId('joint-row-torso')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Arms' }));
    expect(screen.getAllByTestId(/^joint-row-/).length).toBe(8);
  });

  it('steps the preview runtime and logs the action', async () => {
    const user = userEvent.setup();
    renderApp('/simulation');
    await screen.findByTestId('page-simulation');
    const log = screen.getByTestId('runtime-log');
    await user.click(screen.getByTestId('sim-step'));
    expect(log).toHaveTextContent(/manual step executed \(step 1\)/i);
    expect(screen.getByTestId('sim-readout')).toHaveTextContent(/step\s*1/);
  });

  it('plays the preview timer and pauses again', async () => {
    const user = userEvent.setup();
    renderApp('/simulation');
    await screen.findByTestId('page-simulation');
    await user.click(screen.getByTestId('sim-play'));
    expect(await screen.findByTestId('sim-pause')).toBeInTheDocument();
    await user.click(screen.getByTestId('sim-pause'));
    expect(await screen.findByTestId('sim-play')).toBeInTheDocument();
  });

  it('resets the pose to the reference configuration', async () => {
    const user = userEvent.setup();
    renderApp('/simulation');
    await screen.findByTestId('page-simulation');
    await user.click(screen.getByTestId('joint-row-left_knee'));
    fireEvent.change(screen.getByTestId('joint-angle-slider'), { target: { value: '70' } });
    expect(screen.getByTestId('selected-joint-angle')).toHaveTextContent('+70.0°');
    await user.click(screen.getByTestId('reset-pose'));
    expect(screen.getByTestId('selected-joint-angle')).toHaveTextContent('+45.8°');
  });
});
