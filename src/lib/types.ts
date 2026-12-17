/* ==========================================================================
   Shared UI domain types. Presentation-layer only; no simulation logic.

   Data model (frontend preview, see _audit/UI-COMPLETION-REPORT.md):
     Experiment 1 ── * Run (TrainingRun)
     Run belongs to one experiment, pins its config/env/robot/task snapshots
     and owns checkpoints + logs. Experiment.status is DERIVED from its runs.
     Evaluation tasks live in the Evaluation Center (preview structure only).
   ========================================================================== */

export type LogLevel = 'info' | 'warn' | 'error';

export interface LogEntry {
  id: string;
  time: string;
  level: LogLevel;
  message: string;
  /** Source of the log line: preview runtime, training preview, evaluation preview. */
  source?: string;
}

/* ---------------------------------------------------------------- Robot ---- */
export interface RobotSpec {
  id: string;
  name: string;
  designation: string;
  /** Degrees of freedom shown in the UI (display parameter). */
  dof: number;
  /** Number of hidden joints / base DoF not represented as revolute joints. */
  baseDof: number;
  heightM: number;
  massKg: number;
  actuators: number;
  note: string;
  /** 3D asset metadata (present when a GLB reference model is bound to this rig). */
  modelAsset?: {
    file: string;
    glbBytes: number;
    triangles: number;
    meshes: number;
    materials: number;
    textures: number;
    source: string;
    license: string;
    attribution: string;
  };
}

/* ---------------------------------------------------------------- Tasks ---- */
export type TaskId = 'flat-locomotion' | 'slope-traversal' | 'step-climbing' | 'rough-terrain';

export interface TaskSpec {
  id: TaskId;
  name: string;
  description: string;
  /** Recommended terrain for this task (UI guidance only). */
  recommendedTerrain?: TerrainId;
}

/* -------------------------------------------------------------- Terrain ---- */
export type TerrainId = 'flat' | 'slopes' | 'steps' | 'rough' | 'tilted';

export interface TerrainSpec {
  id: TerrainId;
  name: string;
  description: string;
  difficulty: 'Stable' | 'Moderate' | 'Challenging' | 'Severe';
  roughness: number;
  tiltDeg: number;
}

export type EnvPresetId = 'lab-flat' | 'gravel' | 'ice' | 'tilted-ramp';

export interface EnvPreset {
  id: EnvPresetId;
  name: string;
  description: string;
  terrain: TerrainId;
  friction: number;
  slope: number;
  restitution: number;
}

/* -------------------------------------------------------- Training config --- */
export interface TrainingConfig {
  algorithm: 'PPO';
  learningRate: number;
  gamma: number;
  gaeLambda: number;
  clipRange: number;
  entropyCoeff: number;
  rolloutSteps: number;
  minibatchSize: number;
  epochsPerUpdate: number;
  hiddenUnits: string;
  activation: 'tanh' | 'relu' | 'elu';
  seed: number;
  maxUpdates: number;
  obsNorm: boolean;
  rewardNorm: boolean;
}

export interface RewardWeights {
  [key: string]: number;
}

/* --------------------------------------------------------- Environment --- */
export type RandomizationRanges = {
  friction: [number, number];
  massOffset: [number, number];
};

export interface EnvironmentConfig {
  terrain: TerrainId;
  groundSize: number;
  gridResolution: number;
  restitution: number;
  slopeDeg: number;
  friction: number;
  frictionStatic: number;
  drag: number;
  massOffset: number;
  gravity: number;
  initialHeight: number;
  initialYaw: number;
  pushEnabled: boolean;
  pushMagnitude: number;
  pushInterval: number;
  domainRand: boolean;
  randomization: RandomizationRanges;
}

/** A named, user-saved environment (preview storage, localStorage). */
export interface SavedEnvironment {
  id: string;
  name: string;
  description: string;
  config: EnvironmentConfig;
  createdAt: string;
  /** true for built-in presets mirrored into the store. */
  builtin?: boolean;
}

/* ----------------------------------------------------- Training runs ------- */
export type TrainingRunStatus = 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'stopped';

export interface TrainingRun {
  runId: string;
  experimentId: string;
  status: TrainingRunStatus;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  trainingConfigSnapshot: TrainingConfig;
  environmentSnapshot: EnvironmentConfig;
  rewardSnapshot: RewardWeights;
  robotId: string;
  taskId: TaskId;
  seed: number;
  currentUpdate: number;
  totalUpdates: number;
  checkpoints: Checkpoint[];
  logs: LogEntry[];
  failureReason: string | null;
  /** Preview mode only: no engine is attached. */
  preview: true;
}

/* --------------------------------------------------------- Experiments ----- */
/**
 * Experiment lifecycle status, DERIVED from runs:
 *  - running   : a run is running or paused
 *  - failed    : latest run failed
 *  - completed : at least one run completed and none running
 *  - draft     : no run has been started yet
 *  - archived  : manually archived (no active run)
 */
export type ExperimentStatus = 'completed' | 'running' | 'draft' | 'archived' | 'failed';

export type CheckpointStatus = 'selected' | 'candidate' | 'eligible' | 'discarded';

export interface Checkpoint {
  id: string;
  label: string;
  update: number;
  meanReturn: number;
  preview: true;
  status: CheckpointStatus;
}

export interface Experiment {
  id: string;
  shortId: string;
  name: string;
  status: ExperimentStatus;
  robotId: string;
  robotVersion: string;
  task: TaskId;
  terrain: TerrainId;
  createdAt: string;
  updatedAt: string;
  config: TrainingConfig;
  env: EnvironmentConfig;
  reward: RewardWeights;
  checkpoint: Checkpoint | null;
  notes: string;
  metrics: Record<string, number>;
  /** Preview-only telemetry series; never real training output. */
  learningCurve: { update: number; reward: number; policyLoss: number; valueLoss: number; entropy: number }[];
  preview: true;
}

/* --------------------------------------------------------- Evaluation ------ */
/** Preview evaluation task structure. No real evaluation is executed. */
export interface EvaluationConfig {
  checkpointId: string | null;
  environmentId: string | null;
  episodeCount: number;
  seeds: string;
  episodeLengthSeconds: number;
}

export type SeedRunStatus = 'not_connected' | 'preview';

export interface SeedRunResult {
  seed: number;
  status: SeedRunStatus;
  /** Only populated when a real backend connected; always null in preview. */
  meanReturn: number | null;
  fallRate: number | null;
  survivalTime: number | null;
}

/** Aggregated per-metric statistics across seeds (null mean/std => no data). */
export interface MultiSeedSummary {
  metric: string;
  mean: number | null;
  std: number | null;
  /** Number of valid seed samples contributing to mean/std. */
  validSamples: number;
  totalSeeds: number;
}

export interface EvaluationTask {
  id: string;
  name: string;
  config: EvaluationConfig;
  status: 'preview' | 'not_connected' | 'failed';
  createdAt: string;
  seedResults: SeedRunResult[];
  summaries: MultiSeedSummary[];
  error: string | null;
}

/* ----------------------------------------------------------- Geometry ----- */
export type CameraPreset = 'front' | 'side' | 'top' | 'iso';
export type RobotMode = 'stand' | 'walking';

export type JointGroup = 'torso' | 'left-leg' | 'right-leg' | 'left-arm' | 'right-arm';

export interface JointSpec {
  name: string;
  short: string;
  segment: string;
  group: JointGroup;
  range: [number, number];
  home: number;
}

export interface RobotJoint extends JointSpec {
  angle: number;
}

export interface MetricDef {
  key: string;
  label: string;
  unit: string;
  description: string;
  higherIsBetter: boolean;
  decimals: number;
}
