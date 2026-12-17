import { describe, expect, it } from 'vitest';
import { ROBOT_JOINTS, ROBOTS, getRobot } from '../lib/data';
import { HUMANOID_MODEL_LABEL, HUMANOID_MODEL_URL } from '../components/robot/ProfessionalHumanoidViewport';

/**
 * Single source of truth checks for the 19-DoF H1 robot definition shared by
 * every 3D viewport (Dashboard, Simulation Lab, Environment Studio, Detail).
 */
describe('Unitree H1 19-DoF joint model', () => {
  it('defines exactly 19 joints matching the H1 MJCF names', () => {
    expect(ROBOT_JOINTS).toHaveLength(19);
    const names = ROBOT_JOINTS.map((j) => j.name).sort();
    expect(new Set(names).size).toBe(19);
    expect(names).toEqual(
      [
        'left_hip_yaw', 'left_hip_roll', 'left_hip_pitch', 'left_knee', 'left_ankle',
        'right_hip_yaw', 'right_hip_roll', 'right_hip_pitch', 'right_knee', 'right_ankle',
        'torso',
        'left_shoulder_pitch', 'left_shoulder_roll', 'left_shoulder_yaw', 'left_elbow',
        'right_shoulder_pitch', 'right_shoulder_roll', 'right_shoulder_yaw', 'right_elbow',
      ].sort(),
    );
  });

  it('uses the H1 home keyframe (hip_pitch -22.9°, knee 45.8°, ankle -22.9°, others 0)', () => {
    const home = Object.fromEntries(ROBOT_JOINTS.map((j) => [j.name, j.home]));
    expect(home.left_hip_pitch).toBe(-22.9);
    expect(home.left_knee).toBe(45.8);
    expect(home.left_ankle).toBe(-22.9);
    expect(home.right_hip_pitch).toBe(-22.9);
    expect(home.right_knee).toBe(45.8);
    expect(home.right_ankle).toBe(-22.9);
    for (const name of ['left_hip_yaw', 'left_hip_roll', 'right_hip_yaw', 'right_hip_roll', 'torso', 'left_shoulder_pitch', 'left_shoulder_roll', 'left_shoulder_yaw', 'left_elbow', 'right_shoulder_pitch', 'right_shoulder_roll', 'right_shoulder_yaw', 'right_elbow']) {
      expect(home[name]).toBe(0);
    }
  });

  it('keeps all home values inside their MJCF ranges and converts radians to degrees', () => {
    for (const j of ROBOT_JOINTS) {
      expect(j.home).toBeGreaterThanOrEqual(j.range[0]);
      expect(j.home).toBeLessThanOrEqual(j.range[1]);
      expect(j.range[0]).toBeLessThan(j.range[1]);
    }
    const get = (n: string) => ROBOT_JOINTS.find((j) => j.name === n)!;
    expect(get('left_hip_yaw').range).toEqual([-24.6, 24.6]);
    expect(get('left_hip_pitch').range).toEqual([-90, 90]);
    expect(get('left_knee').range).toEqual([-14.9, 117.5]);
    expect(get('left_ankle').range).toEqual([-49.8, 29.8]);
    expect(get('torso').range).toEqual([-134.6, 134.6]);
    expect(get('left_shoulder_yaw').range).toEqual([-74.5, 255]);
    expect(get('right_shoulder_roll').range).toEqual([-178.2, 19.5]);
  });

  it('binds every registry robot to the same shared H1 3D model asset', () => {
    expect(HUMANOID_MODEL_URL).toBe('/models/h1/unitree-h1-meshopt.glb');
    expect(HUMANOID_MODEL_LABEL).toContain('19 DoF');
    for (const robot of ROBOTS) {
      expect(robot.modelAsset?.file).toBe('public/models/h1/unitree-h1-meshopt.glb');
      expect(robot.modelAsset?.license).toBe('BSD-3-Clause');
      expect(robot.dof).toBe(19);
    }
    // getRobot falls back to the default rig for unknown ids.
    expect(getRobot('zw-h1').modelAsset?.triangles).toBe(286408);
    expect(getRobot('nope').id).toBe('zw-h1');
  });
});
