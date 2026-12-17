/* ==========================================================================
   ZeroWorld preview data fixtures.

   Everything in this file is DETERMINISTIC PRESENTATION FIXTURE DATA used to
   demonstrate the UI. It is not produced by any simulation, training run,
   MuJoCo environment or backend. Every experiment carries `preview: true`,
   and the UI labels preview surfaces explicitly.
   ========================================================================== */
import { fnv1a, seeded } from './format';
import type {
  Checkpoint,
  EnvPreset,
  EnvironmentConfig,
  EvaluationTask,
  Experiment,
  JointSpec,
  MetricDef,
  MultiSeedSummary,
  RewardWeights,
  RobotSpec,
  TaskSpec,
  TerrainSpec,
  TrainingConfig,
} from './types';

export const PREVIEW_FLAG = true;

/* ----------------------------------------------------------------- Robot --- */
/**
 * Robot registry.
 *
 * `zw-h1` is backed by a real 3D reference mesh built from the Unitree H1
 * description published in MuJoCo Menagerie (BSD-3-Clause, see
 * _audit/ZW-UI-ROBOT-002-ASSET-LICENSES.md). DoF, mass, height and joint
 * ranges below are derived from that MJCF/STL asset, not invented.
 */
const H1_MODEL_ASSET = {
  // P1 optimized build (welded + smooth normals + EXT_meshopt_compression): 1.78 MB.
  // Original 20.64 MB GLB retained at public/models/h1/unitree-h1.glb for rollback.
  file: 'public/models/h1/unitree-h1-meshopt.glb',
  glbBytes: 1779628,
  triangles: 286408,
  meshes: 21,
  materials: 2,
  textures: 0,
  source: 'MuJoCo Menagerie · unitree_h1 (google-deepmind/mujoco_menagerie)',
  license: 'BSD-3-Clause',
  attribution: 'Unitree H1 description © 2016-2023 HangZhou YuShu TECHNOLOGY CO.,LTD. (Unitree Robotics), BSD-3-Clause',
};

export const ROBOTS: RobotSpec[] = [
  {
    id: 'zw-h1',
    name: 'ZW-H1',
    designation: 'Humanoid Platform · Unitree H1 Reference (3D)',
    dof: 19,
    baseDof: 6,
    heightM: 1.81,
    massKg: 51.44,
    actuators: 19,
    note: '3D reference rig from the Unitree H1 description (MuJoCo Menagerie, BSD-3-Clause). 19 revolute joints + 6-DoF floating base; display only — no physics.',
    modelAsset: H1_MODEL_ASSET,
  },
  {
    id: 'zw-h1-lite',
    name: 'ZW-H1 Lite',
    designation: 'Humanoid Platform · Light Reference (preview registry only)',
    dof: 19,
    baseDof: 6,
    heightM: 1.81,
    massKg: 51.44,
    actuators: 19,
    note: 'Preview registry alias sharing the H1 reference rig metadata. No separate 3D mesh exists for this variant.',
    modelAsset: H1_MODEL_ASSET,
  },
];

export const DEFAULT_ROBOT_ID = 'zw-h1';

export function getRobot(robotId: string): RobotSpec {
  return ROBOTS.find((r) => r.id === robotId) ?? (ROBOTS[0] as RobotSpec);
}

/** Legacy alias kept for the default reference rig. */
export const ROBOT_SPEC = ROBOTS[0] as RobotSpec;

/**
 * 19-DoF joint model, matching the Unitree H1 MJCF joint names exactly.
 *   Legs: hip_yaw, hip_roll, hip_pitch, knee, ankle (×2 = 10)
 *   Torso: torso (1)
 *   Arms: shoulder_pitch, shoulder_roll, shoulder_yaw, elbow (×2 = 8)
 * Ranges are the MJCF joint limits converted from radians to degrees.
 * Home values reproduce the official H1 `home` keyframe (radians → degrees):
 * hip_pitch = -0.4, knee = 0.8, ankle = -0.4; all other joints 0.
 */
export const ROBOT_JOINTS: JointSpec[] = [
  { name: 'left_hip_yaw', short: 'LHY', segment: 'Leg', group: 'left-leg', range: [-24.6, 24.6], home: 0 },
  { name: 'left_hip_roll', short: 'LHR', segment: 'Leg', group: 'left-leg', range: [-24.6, 24.6], home: 0 },
  { name: 'left_hip_pitch', short: 'LHP', segment: 'Leg', group: 'left-leg', range: [-90, 90], home: -22.9 },
  { name: 'left_knee', short: 'LKN', segment: 'Leg', group: 'left-leg', range: [-14.9, 117.5], home: 45.8 },
  { name: 'left_ankle', short: 'LAN', segment: 'Leg', group: 'left-leg', range: [-49.8, 29.8], home: -22.9 },
  { name: 'right_hip_yaw', short: 'RHY', segment: 'Leg', group: 'right-leg', range: [-24.6, 24.6], home: 0 },
  { name: 'right_hip_roll', short: 'RHR', segment: 'Leg', group: 'right-leg', range: [-24.6, 24.6], home: 0 },
  { name: 'right_hip_pitch', short: 'RHP', segment: 'Leg', group: 'right-leg', range: [-90, 90], home: -22.9 },
  { name: 'right_knee', short: 'RKN', segment: 'Leg', group: 'right-leg', range: [-14.9, 117.5], home: 45.8 },
  { name: 'right_ankle', short: 'RAN', segment: 'Leg', group: 'right-leg', range: [-49.8, 29.8], home: -22.9 },
  { name: 'torso', short: 'TRS', segment: 'Torso', group: 'torso', range: [-134.6, 134.6], home: 0 },
  { name: 'left_shoulder_pitch', short: 'LSP', segment: 'Arm', group: 'left-arm', range: [-164.4, 164.4], home: 0 },
  { name: 'left_shoulder_roll', short: 'LSR', segment: 'Arm', group: 'left-arm', range: [-19.5, 178.2], home: 0 },
  { name: 'left_shoulder_yaw', short: 'LSY', segment: 'Arm', group: 'left-arm', range: [-74.5, 255], home: 0 },
  { name: 'left_elbow', short: 'LEL', segment: 'Arm', group: 'left-arm', range: [-71.6, 149.5], home: 0 },
  { name: 'right_shoulder_pitch', short: 'RSP', segment: 'Arm', group: 'right-arm', range: [-164.4, 164.4], home: 0 },
  { name: 'right_shoulder_roll', short: 'RSR', segment: 'Arm', group: 'right-arm', range: [-178.2, 19.5], home: 0 },
  { name: 'right_shoulder_yaw', short: 'RSY', segment: 'Arm', group: 'right-arm', range: [-255, 74.5], home: 0 },
  { name: 'right_elbow', short: 'REL', segment: 'Arm', group: 'right-arm', range: [-71.6, 149.5], home: 0 },
];

export const JOINT_GROUPS: { id: JointSpec['group']; label: string }[] = [
  { id: 'torso', label: 'Torso' },
  { id: 'left-leg', label: 'Left leg' },
  { id: 'right-leg', label: 'Right leg' },
  { id: 'left-arm', label: 'Left arm' },
  { id: 'right-arm', label: 'Right arm' },
];

/* ---------------------------------------------------------------- Tasks ---- */
export const TASKS: TaskSpec[] = [
  {
    id: 'flat-locomotion',
    name: 'Flat-ground locomotion',
    description: 'Forward velocity tracking on level terrain.',
    recommendedTerrain: 'flat',
  },
  {
    id: 'slope-traversal',
    name: 'Slope traversal',
    description: 'Sustained gait on an inclined surface.',
    recommendedTerrain: 'slopes',
  },
  {
    id: 'step-climbing',
    name: 'Step climbing',
    description: 'Discrete step negotiation with foot clearance.',
    recommendedTerrain: 'steps',
  },
  {
    id: 'rough-terrain',
    name: 'Rough terrain',
    description: 'Uneven ground contact across randomised tiles.',
    recommendedTerrain: 'rough',
  },
];

/* --------------------------------------------------------------- Terrain --- */
export const TERRAINS: TerrainSpec[] = [
  {
    id: 'flat',
    name: 'Flat',
    description: 'Level contact surface used as the baseline condition.',
    difficulty: 'Stable',
    roughness: 0,
    tiltDeg: 0,
  },
  {
    id: 'slopes',
    name: 'Slopes',
    description: 'Continuous incline with a controlled grade.',
    difficulty: 'Moderate',
    roughness: 0,
    tiltDeg: 8,
  },
  {
    id: 'steps',
    name: 'Steps',
    description: 'Repeated risers to test foot clearance and balance.',
    difficulty: 'Challenging',
    roughness: 0.35,
    tiltDeg: 0,
  },
  {
    id: 'rough',
    name: 'Rough',
    description: 'Randomised height field across the contact surface.',
    difficulty: 'Challenging',
    roughness: 0.7,
    tiltDeg: 0,
  },
  {
    id: 'tilted',
    name: 'Tilted plate',
    description: 'Rigid plate rotated on both axes for balance testing.',
    difficulty: 'Severe',
    roughness: 0,
    tiltDeg: 12,
  },
];

export const ENV_PRESETS: EnvPreset[] = [
  {
    id: 'lab-flat',
    name: 'Lab Flat',
    description: 'Level matte floor, nominal friction.',
    terrain: 'flat',
    friction: 0.9,
    slope: 0,
    restitution: 0.01,
  },
  {
    id: 'gravel',
    name: 'Outdoor Gravel',
    description: 'Rough contact surface with reduced traction.',
    terrain: 'rough',
    friction: 0.65,
    slope: 0,
    restitution: 0.04,
  },
  {
    id: 'ice',
    name: 'Ice Floor',
    description: 'Very low friction stress condition.',
    terrain: 'flat',
    friction: 0.12,
    slope: 0,
    restitution: 0.01,
  },
  {
    id: 'tilted-ramp',
    name: 'Tilted Ramp',
    description: 'Inclined plate for balance and recovery testing.',
    terrain: 'tilted',
    friction: 0.8,
    slope: 10,
    restitution: 0.02,
  },
];

export function presetToConfig(preset: EnvPreset): EnvironmentConfig {
  const base = defaultEnvironmentConfig();
  return {
    ...base,
    terrain: preset.terrain,
    friction: preset.friction,
    frictionStatic: Math.max(0.1, preset.friction * 1.15),
    slopeDeg: preset.slope,
    restitution: preset.restitution,
    gridResolution: preset.terrain === 'rough' ? 0.14 : 0.1,
  };
}

/* -------------------------------------------------------- Training config --- */
export const DEFAULT_REWARD_WEIGHTS = {
  forwardVelocity: 1.4,
  uprightPosture: 0.9,
  gaitSymmetry: 0.6,
  footClearance: 0.45,
  torquePenalty: 0.3,
  actionSmoothness: 0.25,
} as const;

export type RewardWeightKey = keyof typeof DEFAULT_REWARD_WEIGHTS;

export const REWARD_WEIGHT_META: { key: RewardWeightKey; label: string; description: string }[] = [
  { key: 'forwardVelocity', label: 'Forward velocity', description: 'Reward for tracking the target speed.' },
  { key: 'uprightPosture', label: 'Upright posture', description: 'Penalty when the torso deviates from vertical.' },
  { key: 'gaitSymmetry', label: 'Gait symmetry', description: 'Balance between left and right stance phases.' },
  { key: 'footClearance', label: 'Foot clearance', description: 'Minimum swing-foot height during stepping.' },
  { key: 'torquePenalty', label: 'Torque penalty', description: 'Penalty on joint actuator effort.' },
  { key: 'actionSmoothness', label: 'Action smoothness', description: 'Penalty on high-frequency action changes.' },
];

export function defaultRewardWeights(): RewardWeights {
  return { ...DEFAULT_REWARD_WEIGHTS };
}

export function defaultTrainingConfig(): TrainingConfig {
  return {
    algorithm: 'PPO',
    learningRate: 3e-4,
    gamma: 0.99,
    gaeLambda: 0.95,
    clipRange: 0.2,
    entropyCoeff: 0.01,
    rolloutSteps: 4096,
    minibatchSize: 64,
    epochsPerUpdate: 10,
    hiddenUnits: '256, 256',
    activation: 'tanh',
    seed: 7,
    maxUpdates: 200,
    obsNorm: true,
    rewardNorm: true,
  };
}

export const TRAINING_PRESETS: {
  id: string;
  name: string;
  description: string;
  patch: Partial<TrainingConfig>;
}[] = [
  {
    id: 'balanced',
    name: 'Balanced',
    description: 'Default research preset.',
    patch: { learningRate: 3e-4, clipRange: 0.2, entropyCoeff: 0.01, epochsPerUpdate: 10 },
  },
  {
    id: 'gait-stability',
    name: 'Gait stability',
    description: 'Smaller steps, more updates per batch.',
    patch: { learningRate: 1.5e-4, clipRange: 0.15, entropyCoeff: 0.02, epochsPerUpdate: 12 },
  },
  {
    id: 'exploration',
    name: 'Exploration',
    description: 'Higher entropy and wider clipping.',
    patch: { learningRate: 4e-4, clipRange: 0.25, entropyCoeff: 0.03, epochsPerUpdate: 8 },
  },
];

export const HIDDEN_UNIT_OPTIONS = ['64, 64', '128, 128', '256, 256', '256, 128, 64', '512, 256'] as const;

/* --------------------------------------------------------------- Env cfg --- */
export function defaultEnvironmentConfig(): EnvironmentConfig {
  return {
    terrain: 'flat',
    groundSize: 12,
    gridResolution: 0.1,
    restitution: 0.01,
    slopeDeg: 0,
    friction: 0.9,
    frictionStatic: 1.0,
    drag: 0.05,
    massOffset: 0,
    gravity: 9.81,
    initialHeight: 1.68,
    initialYaw: 0,
    pushEnabled: false,
    pushMagnitude: 40,
    pushInterval: 2.5,
    domainRand: false,
    randomization: { friction: [0.5, 1.1], massOffset: [-1, 1] },
  };
}

/* --------------------------------------------------------------- Metrics --- */
export const METRIC_DEFS: MetricDef[] = [
  {
    key: 'meanSpeed',
    label: 'Mean forward speed',
    unit: 'm/s',
    description: 'Average linear velocity along the forward axis over an episode.',
    higherIsBetter: true,
    decimals: 2,
  },
  {
    key: 'distance',
    label: 'Travel distance',
    unit: 'm',
    description: 'Total ground distance covered per episode.',
    higherIsBetter: true,
    decimals: 1,
  },
  {
    key: 'stepSymmetry',
    label: 'Step symmetry',
    unit: '%',
    description: 'Balance between left and right stance phase duration.',
    higherIsBetter: true,
    decimals: 1,
  },
  {
    key: 'uprightAngle',
    label: 'Upright deviation',
    unit: '°',
    description: 'Mean angular deviation of the torso from vertical.',
    higherIsBetter: false,
    decimals: 1,
  },
  {
    key: 'angularRate',
    label: 'Peak angular rate',
    unit: 'rad/s',
    description: 'Highest torso angular velocity observed.',
    higherIsBetter: false,
    decimals: 2,
  },
  {
    key: 'fallRate',
    label: 'Fall rate',
    unit: '%',
    description: 'Share of episodes terminated by a fall.',
    higherIsBetter: false,
    decimals: 1,
  },
  {
    key: 'survivalTime',
    label: 'Episode survival time',
    unit: 's',
    description: 'Median episode duration before termination or timeout.',
    higherIsBetter: true,
    decimals: 1,
  },
];

export const METRIC_BY_KEY: Record<string, MetricDef> = Object.fromEntries(METRIC_DEFS.map((m) => [m.key, m]));

/** Format a raw metric value (fallRate / stepSymmetry stored as 0..1 ratios). */
export function formatMetricValue(key: string, value: number): string {
  const def = METRIC_BY_KEY[key];
  if (key === 'fallRate' || key === 'stepSymmetry') return `${(value * 100).toFixed(def?.decimals ?? 1)}%`;
  if (!def) return value.toFixed(2);
  if (def.unit === '°') return `${value.toFixed(def.decimals)}°`;
  return `${value.toFixed(def.decimals)} ${def.unit}`;
}

/* ----------------------------------------------------- Deterministic curves */
function gaussianNoise(rng: () => number, sigma: number): number {
  const u = Math.max(rng(), 1e-9);
  const v = Math.max(rng(), 1e-9);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v) * sigma;
}

export interface CurveSeries {
  update: number;
  reward: number;
  policyLoss: number;
  valueLoss: number;
  entropy: number;
}

/** Learning-curve preview generated deterministically from a seed. */
export function buildTrainingCurve(seed: number, updates: number, targetReturn = 720): CurveSeries[] {
  const rng = seeded(seed);
  const out: CurveSeries[] = [];
  for (let u = 0; u <= updates; u += 1) {
    const t = updates === 0 ? 1 : u / updates;
    const progress = 1 - Math.exp(-3.4 * t);
    const reward = targetReturn * progress + gaussianNoise(rng, 14 + 30 * (1 - progress)) + 18;
    const policyLoss = 0.06 * Math.exp(-2.6 * t) + 0.004 + Math.abs(gaussianNoise(rng, 0.003));
    const valueLoss = 0.9 * Math.exp(-2.2 * t) + 0.06 + Math.abs(gaussianNoise(rng, 0.03));
    const entropy = 0.02 + 0.3 * Math.exp(-1.9 * t) + Math.abs(gaussianNoise(rng, 0.008));
    out.push({
      update: u,
      reward: Math.max(0, reward),
      policyLoss,
      valueLoss,
      entropy,
    });
  }
  return out;
}

/* ------------------------------------------------------------ Checkpoints --- */
function makeCheckpoints(seed: number, updates: number, targetReturn: number): Checkpoint[] {
  const rng = seeded(seed ^ 0x9e3779b9);
  const points = [0.15, 0.3, 0.45, 0.6, 0.75, 0.9, 1].map((f) => Math.max(1, Math.round(f * updates)));
  const cp: Checkpoint[] = points.map((u) => {
    const meanReturn = targetReturn * (1 - Math.exp(-3.4 * (u / updates))) * (1 + gaussianNoise(rng, 0.015)) + 10;
    return {
      id: `ckpt-${seed.toString(36)}-${u}`,
      label: `Update ${u}`,
      update: u,
      meanReturn,
      preview: true,
      status: 'eligible' as const,
    };
  });
  const best = cp.reduce((a, b) => (b.meanReturn > a.meanReturn ? b : a), cp[0] as Checkpoint);
  best.status = 'selected';
  return cp.map((c) => (c.id === best.id ? best : c));
}

/* ------------------------------------------------------------ Experiments --- */
interface ExperimentSeed {
  id: string;
  shortId: string;
  name: string;
  status: Experiment['status'];
  task: Experiment['task'];
  terrain: Experiment['terrain'];
  daysAgo: number;
  durationMinutes: number;
  targetReturn: number;
  curveUpdates: number;
  notes: string;
  metricBias: number;
  envPatch?: Partial<EnvironmentConfig>;
  configPatch?: Partial<TrainingConfig>;
  robotId?: string;
  preview: true;
}

export const BASELINE_EXPERIMENT_ID = 'exp-0142';

const EXPERIMENT_SEEDS: ExperimentSeed[] = [
  {
    id: 'exp-0142',
    shortId: 'EXP-0142',
    name: 'Flat-ground gait baseline',
    status: 'completed',
    task: 'flat-locomotion',
    terrain: 'flat',
    daysAgo: 2,
    durationMinutes: 182,
    targetReturn: 720,
    curveUpdates: 200,
    notes: 'Baseline forward-velocity tracking run on the flat reference surface.',
    metricBias: 0,
    preview: true,
  },
  {
    id: 'exp-0139',
    shortId: 'EXP-0139',
    name: 'Slope traversal — 8° ramp',
    status: 'completed',
    task: 'slope-traversal',
    terrain: 'slopes',
    daysAgo: 5,
    durationMinutes: 214,
    targetReturn: 648,
    curveUpdates: 200,
    notes: 'Incline traversal with a reduced target speed.',
    metricBias: -0.08,
    envPatch: { terrain: 'slopes', slopeDeg: 8, friction: 0.85 },
    configPatch: { seed: 11, learningRate: 2.5e-4 },
    preview: true,
  },
  {
    id: 'exp-0145',
    shortId: 'EXP-0145',
    name: 'Rough terrain stress test',
    status: 'running',
    task: 'rough-terrain',
    terrain: 'rough',
    daysAgo: 0,
    durationMinutes: 46,
    targetReturn: 690,
    curveUpdates: 200,
    notes: 'Randomised height field with domain randomisation disabled.',
    metricBias: -0.14,
    envPatch: { terrain: 'rough', friction: 0.65, gridResolution: 0.14 },
    configPatch: { seed: 23, entropyCoeff: 0.02 },
    preview: true,
  },
  {
    id: 'exp-0136',
    shortId: 'EXP-0136',
    name: 'Step climbing — 3 cm risers',
    status: 'completed',
    task: 'step-climbing',
    terrain: 'steps',
    daysAgo: 9,
    durationMinutes: 238,
    targetReturn: 602,
    curveUpdates: 200,
    notes: 'Discrete risers; foot clearance weighting increased.',
    metricBias: -0.19,
    envPatch: { terrain: 'steps', friction: 0.8 },
    configPatch: { seed: 5, learningRate: 2e-4, epochsPerUpdate: 12 },
    preview: true,
  },
  {
    id: 'exp-0131',
    shortId: 'EXP-0131',
    name: 'Flat-ground gait — low friction',
    status: 'completed',
    task: 'flat-locomotion',
    terrain: 'flat',
    daysAgo: 14,
    durationMinutes: 166,
    targetReturn: 545,
    curveUpdates: 200,
    notes: 'Low-friction mat; reduced forward speed target.',
    metricBias: -0.26,
    envPatch: { terrain: 'flat', friction: 0.35 },
    configPatch: { seed: 3, learningRate: 3e-4 },
    preview: true,
  },
  {
    id: 'exp-0146',
    shortId: 'EXP-0146',
    name: 'Tilted plate — balance probe',
    status: 'draft',
    task: 'flat-locomotion',
    terrain: 'tilted',
    daysAgo: 0,
    durationMinutes: 0,
    targetReturn: 300,
    curveUpdates: 40,
    notes: 'Draft configuration; not yet started.',
    metricBias: -0.32,
    envPatch: { terrain: 'tilted', slopeDeg: 12 },
    configPatch: { seed: 29 },
    preview: true,
  },
  {
    id: 'exp-0127',
    shortId: 'EXP-0127',
    name: 'PPO hyperparameter sweep A',
    status: 'archived',
    task: 'flat-locomotion',
    terrain: 'flat',
    daysAgo: 28,
    durationMinutes: 310,
    targetReturn: 610,
    curveUpdates: 200,
    notes: 'Superseded by EXP-0142. Archived for reference.',
    metricBias: -0.1,
    configPatch: { seed: 2, clipRange: 0.25, entropyCoeff: 0.03 },
    robotId: 'zw-h1-lite',
    preview: true,
  },
  {
    id: 'exp-0124',
    shortId: 'EXP-0124',
    name: 'Rough terrain — coarse grid',
    status: 'archived',
    task: 'rough-terrain',
    terrain: 'rough',
    daysAgo: 35,
    durationMinutes: 201,
    targetReturn: 470,
    curveUpdates: 200,
    notes: 'Coarse terrain grid; replaced by EXP-0145.',
    metricBias: -0.34,
    envPatch: { terrain: 'rough', friction: 0.7 },
    configPatch: { seed: 17, learningRate: 1.5e-4 },
    preview: true,
  },
];

export function makeMetrics(bias: number, seed: number): Record<string, number> {
  const rng = seeded(seed);
  const jitter = (amp: number) => 1 + (rng() - 0.5) * 2 * amp;
  return {
    meanSpeed: 0.62 * (1 + bias) * jitter(0.06),
    distance: 9.4 * (1 + bias * 0.9) * jitter(0.06),
    stepSymmetry: 0.91 * (1 + bias * 0.35) * jitter(0.03),
    uprightAngle: 4.2 * (1 - bias * 0.7) * jitter(0.1),
    angularRate: 1.06 * (1 - bias * 0.6) * jitter(0.1),
    fallRate: 0.03 * (1 - bias * 1.6) * jitter(0.18),
    survivalTime: 12.8 * (1 + bias * 0.8) * jitter(0.06),
  };
}

function daysAgoIso(daysAgo: number, hour: number, minute: number): string {
  const d = new Date(2026, 11, 15, 10, 0, 0, 0);
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hour, minute, 0, 0);
  return d.toISOString();
}

export function buildExperiments(): Experiment[] {
  return EXPERIMENT_SEEDS.map((seed, index) => {
    const hash = fnv1a(seed.id);
    const robotId = seed.robotId ?? DEFAULT_ROBOT_ID;
    const robot = getRobot(robotId);
    const config: TrainingConfig = { ...defaultTrainingConfig(), seed: 7 + index, ...seed.configPatch };
    const env: EnvironmentConfig = { ...defaultEnvironmentConfig(), terrain: seed.terrain, ...seed.envPatch };
    const metrics = makeMetrics(seed.metricBias, hash);
    const checkpoint =
      seed.status === 'completed' || seed.status === 'running'
        ? makeCheckpoints(hash, seed.curveUpdates, seed.targetReturn).find((c) => c.status === 'selected') ?? null
        : null;
    return {
      id: seed.id,
      shortId: seed.shortId,
      name: seed.name,
      status: seed.status,
      robotId,
      robotVersion: robot.name,
      task: seed.task,
      terrain: seed.terrain,
      createdAt: daysAgoIso(seed.daysAgo, 9, 12 + index * 7),
      updatedAt: daysAgoIso(Math.max(0, seed.daysAgo - 0), 14, 30 + index * 5),
      config,
      env,
      reward: defaultRewardWeights(),
      checkpoint,
      notes: seed.notes,
      metrics,
      learningCurve: buildTrainingCurve(hash, seed.curveUpdates, seed.targetReturn),
      preview: true,
    };
  });
}

/* ------------------------------------------------------ Reward breakdown --- */
/** Preview-only scalar reward composition (used by the training reward chart). */
export const REWARD_BREAKDOWN: { key: string; label: string; value: number; color: string }[] = [
  { key: 'forwardVelocity', label: 'Forward velocity', value: 0.56, color: 'var(--zw-chart-1)' },
  { key: 'uprightPosture', label: 'Upright posture', value: 0.32, color: 'var(--zw-chart-2)' },
  { key: 'gaitSymmetry', label: 'Gait symmetry', value: 0.24, color: 'var(--zw-chart-3)' },
  { key: 'footClearance', label: 'Foot clearance', value: 0.08, color: 'var(--zw-chart-4)' },
  { key: 'torquePenalty', label: 'Torque penalty', value: -0.12, color: 'var(--zw-chart-5)' },
  { key: 'actionSmoothness', label: 'Action smoothness', value: -0.04, color: '#7d8698' },
];

/* --------------------------------------------------------------- Charts ----- */
/** Preview-only series on the dashboard. */
export function buildDashboardTrend(): { day: string; evaluations: number; meanSpeed: number; fallRate: number }[] {
  const rng = seeded(4217);
  const out = [];
  for (let i = 0; i < 28; i += 1) {
    const d = new Date(2026, 10, 18 + i);
    const t = i / 27;
    out.push({
      day: d.toLocaleDateString('en-US', { month: 'short', day: '2-digit' }),
      evaluations: Math.round(4 + 9 * t + (rng() - 0.5) * 2.4),
      meanSpeed: 0.42 + 0.22 * t + (rng() - 0.5) * 0.03,
      fallRate: 0.09 - 0.06 * t + (rng() - 0.5) * 0.012,
    });
  }
  return out;
}

/* ------------------------------------------------- Seed statistics helpers --- */
/** Parse a comma/space/newline separated list of integer seeds. */
export function parseSeeds(input: string): number[] {
  return Array.from(
    new Set(
      input
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => Number(s))
        .filter((n) => Number.isFinite(n) && Number.isInteger(n) && n >= 0 && n <= 999999),
    ),
  ).sort((a, b) => a - b);
}

export function mean(values: number[]): number | null {
  const valid = values.filter((v) => Number.isFinite(v));
  if (valid.length === 0) return null;
  return valid.reduce((a, b) => a + b, 0) / valid.length;
}

/** Sample standard deviation (n-1). Returns null for fewer than 2 valid samples. */
export function sampleStd(values: number[]): number | null {
  const valid = values.filter((v) => Number.isFinite(v));
  if (valid.length < 2) return null;
  const m = valid.reduce((a, b) => a + b, 0) / valid.length;
  const variance = valid.reduce((a, b) => a + (b - m) * (b - m), 0) / (valid.length - 1);
  return Math.sqrt(variance);
}

/** Summarise metric values across seed results. Null-valued seeds are ignored. */
export function summarizeSeeds(values: (number | null)[], metric: string): MultiSeedSummary {
  const valid = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  return {
    metric,
    mean: mean(valid),
    std: sampleStd(valid),
    validSamples: valid.length,
    totalSeeds: values.length,
  };
}

/** Create an Evaluation task structure (status always preview / not connected). */
export function buildEvaluationTask(
  id: string,
  name: string,
  config: EvaluationTask['config'],
  status: EvaluationTask['status'] = 'not_connected',
  error: string | null = null,
): EvaluationTask {
  const seeds = parseSeeds(config.seeds);
  const seedResults = seeds.map((seed) => ({
    seed,
    status: 'not_connected' as const,
    meanReturn: null,
    fallRate: null,
    survivalTime: null,
  }));
  const keys = ['meanReturn', 'fallRate', 'survivalTime'];
  const summaries = keys.map((k) =>
    summarizeSeeds(
      seedResults.map((r) => (r as Record<string, unknown>)[k] as number | null),
      k,
    ),
  );
  return {
    id,
    name,
    config,
    status,
    createdAt: new Date().toISOString(),
    seedResults,
    summaries,
    error,
  };
}

/* ------------------------------------------------------ Metadata helpers --- */
export const ACTION_SPACE = {
  type: 'continuous (position targets)',
  /** Actuator count comes from RobotSpec.actuators; joints map 1:1 in preview. */
  note: 'UI display parameters only — no validated actuator model or controller exists.',
} as const;

export function getTask(taskId: string): TaskSpec | undefined {
  return TASKS.find((t) => t.id === taskId);
}

export function getTerrain(terrainId: string): TerrainSpec | undefined {
  return TERRAINS.find((t) => t.id === terrainId);
}
