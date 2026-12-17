/* ==========================================================================
   ZW-CORE-ARCHITECTURE-001 · Unified domain model (P2)

   Framework-agnostic domain objects shared by the Runtime, Engine Adapters,
   Mock Engines and the UI adapter layer. No React, no three.js imports here.

   SOURCE MARKERS
   ---------------
   Every runtime record carries `source`:
     - 'runtime'     : created by the ZeroWorld Core Runtime (mock engines)
     - 'preview-v1'  : migrated from the legacy browser-local Preview state
                       (`zeroworld:preview:v1`) — never rewritten as runtime data
   Nothing in this layer claims real physics simulation, real training or
   real robot control. Engines are labelled MOCK/PREVIEW at every boundary.
   ========================================================================== */

/* ------------------------------------------------------------------ IDs ---- */
/**
 * Namespaced identifiers. Collision-free across sources:
 *   sim_..., trn_..., eva_..., exp_..., env_..., art_..., run_...
 * Legacy preview ids (`exp-0142`, `run-seed-exp-0142`, `env-...`) are kept
 * verbatim when migrated (see `DATA-MIGRATION.md`).
 */
export type EntityId = string;

/* --------------------------------------------------------------- Robot ---- */
export interface RobotDomain {
  id: EntityId;
  name: string;
  designation: string;
  dof: number;
  baseDof: number;
  heightM: number;
  massKg: number;
  actuators: number;
  note: string;
  /** 3D reference asset metadata (present when a GLB is bound). */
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

/* --------------------------------------------------------- Configuration -- */
export type TerrainId = 'flat' | 'slopes' | 'steps' | 'rough' | 'tilted';

export type TaskId = 'flat-locomotion' | 'slope-traversal' | 'step-climbing' | 'rough-terrain';

export interface EnvironmentDomain {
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
  randomization: {
    friction: [number, number];
    massOffset: [number, number];
  };
}

/** A named, reusable environment (built-in fixture, migrated saved env or runtime). */
export interface EnvironmentRecord {
  id: EntityId;
  name: string;
  description: string;
  config: EnvironmentDomain;
  createdAt: string;
  source: DataSource;
  readonly?: boolean;
}

export interface SimulationConfigDomain {
  robotId: EntityId;
  envId: EntityId | null;
  env: EnvironmentDomain;
  taskId: TaskId;
  camera: 'front' | 'side' | 'top' | 'iso';
  zoom: number;
  showGrid: boolean;
  showLabels: boolean;
  seed: number;
  steps: number;
  stepIntervalMs: number;
  initialJointTargets?: Record<string, number>;
  /**
   * DSH-ZW-REAL-SIMULATION-001: optional real-physics options. When
   * `mode === 'real-physics'` the runtime dispatches the simulation run to the
   * MuJoCo physics adapter (`mujoco-physics`) instead of the deterministic mock
   * engine. Its result is labelled REAL_PHYSICS_SIMULATION (not MOCK).
   */
  physics?: SimulationPhysicsOptions;
}

export type SimulationPhysicsScenario = 'stand' | 'drop' | 'free-stand' | 'dynamic-balance';
export type SimulationPhysicsController = 'gantry-pd' | 'none' | 'balance-pd' | 'dynamic-balance';
export type DynamicBalanceSensorFault = 'accel_bias_step' | 'accel_spike' | 'gyro_spike' | 'nan' | 'contact_dropout';

/**
 * Synthetic sensor options for the dynamic-balance scenario (DSH-ZW-DYNAMIC-BALANCE-001).
 * The sensor frames are SYNTHETIC_SENSOR observations of the MuJoCo state (noise, bias,
 * latency, optional fault injection) — they are NOT ground truth.
 */
export interface DynamicBalanceSensorOptions {
  /** Multiplier on the nominal sensor noise (0 .. 6; default 1). */
  noiseScale?: number;
  /** IMU/contact latency in ms (0 .. 250; default 20). */
  latencyMs?: number;
  /** Random seed for the sensor noise / fault (default 0). */
  seed?: number;
  /** Optional injected sensor fault window (for robustness / safe-degradation tests). */
  fault?: { type: DynamicBalanceSensorFault; tStart: number; tEnd: number } | null;
}

/** One recovery-step record (controller internal result; landing position is the ESTIMATED foot position). */
export interface DynamicBalanceStepRecord {
  index: number;
  direction: 'forward' | 'backward' | 'left' | 'right';
  swingFoot: 'left' | 'right';
  tStart: number;
  tEnd: number | null;
  durationS: number | null;
  plannedXY: [number, number];
  actualXY: [number, number] | null;
  landingErrorM: number | null;
  swingHeightM: number | null;
  landedContact: boolean;
  success: boolean | null;
  reason: string | null;
}

/** An external push (disturbance input) — NOT a support. Applied to the pelvis for `duration` s from `tStart`. */
export interface SimulationPhysicsPerturbation {
  tStart: number;
  duration: number;
  fx: number;
  fy: number;
  fz?: number;
}

export interface SimulationPhysicsOptions {
  mode: 'real-physics';
  /**
   * free-stand = FREE STANDING (DSH-ZW-FREE-STANDING-001): no external support, no gantry,
   * the `balance-pd` controller keeps the robot standing;
   * stand = legacy ASSISTED stand (virtual gantry);
   * drop = free fall + impact.
   */
  scenario: SimulationPhysicsScenario;
  /** Simulated seconds (physics steps = seconds / 0.002). */
  seconds: number;
  controller?: SimulationPhysicsController;
  /** Optional joint targets in degrees (keys = the 19 H1 joint names). For free-stand these also set the initial pose. */
  targetJointsDeg?: Record<string, number>;
  /** Real-time speed factor for the bridge loop (0.25 .. 8). */
  speed?: number;
  /** External disturbance pushes for the free-stand scenario (max 20). */
  perturbations?: SimulationPhysicsPerturbation[];
  /** Dynamic-balance only: synthetic sensor options (noise / latency / seed / fault). */
  sensor?: DynamicBalanceSensorOptions;
  /** Dynamic-balance only: enable the recovery-stepping module (default true). */
  stepping?: boolean;
}

/** Dynamic-balance outcome summary (DSH-ZW-DYNAMIC-BALANCE-001) — controller + estimator + step records. */
export interface DynamicBalanceSummary {
  mode: 'dynamic-balance';
  outcome: 'standing' | 'unstable' | 'fallen';
  fell: boolean;
  fallTimeS: number | null;
  fallReason: string | null;
  standTimeS: number;
  simulatedTimeS: number;
  steps: number;
  stepsPlanned: number;
  stepsLanded: number;
  stepsSuccess: number;
  stepSuccessRate: number | null;
  maxAbsPitchDeg: number;
  maxAbsRollDeg: number;
  maxComSpeedMs: number;
  maxCapturePointExcursionM: number;
  minCapturePointMarginMm: number | null;
  maxTorqueRatio: number;
  saturatedSteps: number;
  saturatedFraction: number;
  ikFailures: number;
  controllerSteps: number;
  maxStepLandingErrorM: number;
  stepTriggers: { t: number; foot: string; direction: string; cp: [number, number]; planned: [number, number] }[];
  stepRecords: DynamicBalanceStepRecord[];
  assistForceN: number;
  params?: Record<string, unknown>;
}

/** Free-standing balance outcome summary (DSH-ZW-FREE-STANDING-001). */
export interface FreeStandPhysicsSummary {
  outcome: 'standing' | 'unstable' | 'fallen';
  fell: boolean;
  fallTimeS: number | null;
  fallReason: string | null;
  unstableWarn: boolean;
  warnTimeS: number | null;
  standTimeS: number;
  simulatedTimeS: number;
  steps: number;
  maxAbsPitchDeg: number;
  maxAbsRollDeg: number;
  maxComDeviationMm: number;
  minSupportMarginMm: number | null;
  maxAnkleTorqueNm: number;
  maxTorqueRatio: number;
  saturatedSteps: number;
  velLimitedSteps: number;
  assistForceN: number;
}

export interface TrainingConfigDomain {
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

export interface RewardWeightsDomain {
  [key: string]: number;
}

export interface EvaluationConfigDomain {
  checkpointId: EntityId | null;
  environmentId: EntityId | null;
  episodeCount: number;
  seeds: number[];
  episodeLengthSeconds: number;
}

/* -------------------------------------------------------------- Source ---- */
export type DataSource = 'runtime' | 'preview-v1';

/**
 * Runtime mode tag attached to every event/result/artifact.
 *  - MOCK                  : deterministic mock engines (presentation fixtures)
 *  - PREVIEW               : legacy preview fixtures
 *  - REAL_PHYSICS_SIMULATION: MuJoCo CPU rigid-body physics (real simulation)
 *  REAL_TRAINING is NOT implemented in this milestone.
 */
export type RuntimeLabel = 'MOCK' | 'PREVIEW' | 'REAL_PHYSICS_SIMULATION';

/* ---------------------------------------------------------- Run status ---- */
export type RunStatus = 'queued' | 'running' | 'paused' | 'cancelling' | 'cancelled' | 'completed' | 'failed';

export const TERMINAL_RUN_STATUSES: ReadonlyArray<RunStatus> = ['cancelled', 'completed', 'failed'];
export const ACTIVE_RUN_STATUSES: ReadonlyArray<RunStatus> = ['queued', 'running', 'paused', 'cancelling'];

/** Allowed transitions — single source of truth for the state machine (P6). */
export const RUN_TRANSITIONS: Readonly<Record<RunStatus, ReadonlyArray<RunStatus>>> = {
  queued: ['running', 'cancelled', 'failed'],
  running: ['paused', 'cancelling', 'completed', 'failed'],
  paused: ['running', 'cancelling', 'cancelled', 'failed'],
  cancelling: ['cancelled', 'failed'],
  cancelled: [],
  completed: [],
  failed: [],
};

/* ------------------------------------------------------------ Run kinds --- */
export type RunKind = 'simulation' | 'training' | 'evaluation';

export interface RunError {
  code: RunErrorCode;
  message: string;
  /** Whether the run may be retried by resubmitting. */
  retryable: boolean;
  at: string;
  detail?: string;
}

export type RunErrorCode =
  | 'INVALID_CONFIG'
  | 'ENGINE_NOT_REGISTERED'
  | 'ENGINE_FAILED'
  | 'CANCELLED'
  | 'CONCURRENCY_LIMIT'
  | 'PERSISTENCE_FAILED'
  | 'RECOVERY_INTERRUPTED'
  | 'STATE_TRANSITION_INVALID'
  | 'DUPLICATE_TASK'
  | 'NOT_LEADER'
  | 'INTERNAL';

/* --------------------------------------------------------- Run records ---- */
export interface RunProgress {
  step: number;
  totalSteps: number;
  /** 0..1 */
  ratio: number;
  message?: string;
}

export interface RunRecordBase {
  runId: EntityId;
  kind: RunKind;
  status: RunStatus;
  label: RuntimeLabel;
  source: DataSource;
  /** Logical task key used for idempotent submission (see Runtime.submit). */
  idempotencyKey?: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
  progress: RunProgress;
  /** Last error (terminal failures and cancelled runs carry a CANCELLED error). */
  error: RunError | null;
  /** Artifact metadata ids produced by this run (no weights exist). */
  artifacts: EntityId[];
  /** Experiment link (training runs) or null. */
  experimentId?: EntityId | null;
  /** Engine id + version that executed the run. */
  engine?: { id: string; version: string; label: RuntimeLabel } | null;
  /** Opaque caller metadata (UI snapshots etc.) persisted with the run; never interpreted by the runtime. */
  meta?: Record<string, unknown>;
}

export interface SimulationRunConfig {
  simulation: SimulationConfigDomain;
}

export interface TrainingRunConfig {
  experimentId: EntityId;
  robotId: EntityId;
  taskId: TaskId;
  training: TrainingConfigDomain;
  environment: EnvironmentDomain;
  rewards: RewardWeightsDomain;
}

export interface EvaluationRunConfig {
  evaluation: EvaluationConfigDomain;
  baselineExperimentId?: EntityId | null;
}

export type RunConfig = SimulationRunConfig | TrainingRunConfig | EvaluationRunConfig;

/* --------------------------------------------------------- Results -------- */
export interface SimulationResult {
  kind: 'simulation';
  label: RuntimeLabel;
  summary: {
    steps: number;
    robotId: EntityId;
    terrain: TerrainId;
    /** Deterministic final joint pose (degrees) — display fixture. */
    finalJointAnglesDeg: Record<string, number>;
    /** Deterministic trajectory digest for reproducibility checks. */
    digest: string;
    /** Real physics (MuJoCo) summary fields — present only for REAL_PHYSICS_SIMULATION runs. */
    physics?: {
      engine: 'mujoco';
      mujocoVersion: string;
      scenario: SimulationPhysicsScenario;
      controller: SimulationPhysicsController;
      simulatedSeconds: number;
      timestepSeconds: number;
      steps: number;
      finalPelvisPos: [number, number, number];
      finalPelvisEulerDeg: [number, number, number];
      floorContacts: number;
      floorNormalForceSumN: number;
      maxContactNormalForceN: number;
      maxAssistForceN: number;
      minPelvisZ: number;
      maxPelvisZ: number;
      finite: boolean;
      assistNote: string;
      /** True only for the legacy assisted `stand` scenario (virtual gantry). False for free-stand/drop. */
      assistApplied?: boolean;
      /** Present for the free-stand scenario (controller balance-pd). */
      freeStand?: FreeStandPhysicsSummary;
      /** Present for the dynamic-balance scenario (synthetic sensors + estimator + controller). */
      dynamicBalance?: DynamicBalanceSummary;
      /** Dynamic-balance sensor echo (noise / latency / seed / fault) — SYNTHETIC_SENSOR options. */
      sensor?: DynamicBalanceSensorOptions & { source?: string };
      /** External disturbance pushes used in the scenario (disturbance input, not a support). */
      perturbations?: SimulationPhysicsPerturbation[];
    };
  };
  notes: string;
}

export interface TrainingResult {
  kind: 'training';
  label: RuntimeLabel;
  summary: {
    updates: number;
    meanReturn: number;
    finalPolicyLoss: number;
    finalValueLoss: number;
    entropy: number;
    seed: number;
    /** Best deterministic checkpoint (metadata only — no weights). */
    bestCheckpoint: { id: EntityId; update: number; meanReturn: number } | null;
    checkpoints: { id: EntityId; update: number; meanReturn: number }[];
    digest: string;
  };
  notes: string;
}

export interface EvaluationResult {
  kind: 'evaluation';
  label: RuntimeLabel;
  summary: {
    episodeCount: number;
    seeds: number[];
    perSeed: {
      seed: number;
      meanReturn: number | null;
      fallRate: number | null;
      survivalTime: number | null;
      status: 'completed' | 'mock';
    }[];
    summaries: { metric: string; mean: number | null; std: number | null; validSamples: number; totalSeeds: number }[];
    digest: string;
  };
  notes: string;
}

export type RunResult = SimulationResult | TrainingResult | EvaluationResult;

/* --------------------------------------------------------- Artifacts ------ */
/** Metadata only. NO model weights, no binaries, no external files. */
export interface ArtifactMeta {
  artifactId: EntityId;
  runId: EntityId;
  kind: 'checkpoint-manifest' | 'metrics-report' | 'simulation-trace' | 'evaluation-report';
  name: string;
  mime: 'application/json';
  /** Size of the JSON manifest payload in bytes (metadata serialisation only). */
  bytes: number;
  label: RuntimeLabel;
  hasWeights: false;
  createdAt: string;
  digest: string;
  description: string;
}

/* ----------------------------------------------------------- Events ------- */
export type EventType =
  | 'run.created'
  | 'run.queued'
  | 'run.started'
  | 'run.progress'
  | 'run.paused'
  | 'run.resumed'
  | 'run.cancelling'
  | 'run.cancelled'
  | 'run.completed'
  | 'run.failed'
  | 'run.log'
  | 'run.checkpoint'
  | 'run.recovered'
  | 'run.artifact'
  | 'runtime.recovered'
  /** Persistence write failed (quota / unavailable storage) — state is memory-only. */
  | 'runtime.persistence-error'
  /** Persistence recovered after an earlier failure. */
  | 'runtime.persistence-ok'
  /** This tab's role in the cross-tab runtime coordination changed. */
  | 'runtime.tab-role'
  /** Another tab's state was reloaded into this (follower) tab. */
  | 'runtime.tab-sync'
  /** Background-tab timer throttling was detected while a run was active. */
  | 'runtime.throttled'
  /** Capacity limit trimmed old records (runs/events/logs). */
  | 'runtime.capacity-trimmed';

export interface RunEvent {
  /** Stable event id (evt_<runId>_<seq>). */
  eventId: EntityId;
  /** Run this event belongs to ('' for runtime-level events). */
  runId: EntityId;
  /** Monotonic per-run sequence (runtime-level events use the runtime counter). */
  seq: number;
  type: EventType;
  at: string;
  /** Run status AFTER the event (for state events). */
  status?: RunStatus;
  progress?: RunProgress;
  message?: string;
  log?: LogEntryDomain;
  error?: RunError;
  artifactId?: EntityId;
  checkpoint?: { id: EntityId; update: number; meanReturn: number };
  data?: Record<string, unknown>;
}

export interface LogEntryDomain {
  id: EntityId;
  runId: EntityId;
  seq: number;
  at: string;
  level: 'info' | 'warn' | 'error';
  message: string;
  source: 'runtime' | 'engine' | 'migrated-preview' | 'ui';
}

/* ------------------------------------------------------ Persisted shape --- */
export const RUNTIME_SCHEMA_VERSION = 1;

export interface PersistedRuntimeState {
  schemaVersion: number;
  runtimeId: string;
  savedAt: string;
  runs: RunRecordBase[];
  events: RunEvent[];
  logs: LogEntryDomain[];
  results: Record<EntityId, RunResult>;
  artifacts: Record<EntityId, ArtifactMeta>;
  /** Counters for stable id generation across restarts. */
  counters: { event: number; run: number };
}
