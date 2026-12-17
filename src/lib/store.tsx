/* ==========================================================================
   ZeroWorld UI state store.

   ZW-CORE-ARCHITECTURE-001 (P14): task lifecycle (simulation preview,
   training runs, evaluation runs) is owned by the Core Runtime
   (`src/core/`), which executes MOCK engines, persists runs/events/results
   and recovers interrupted runs as FAILED. This store is the UI adapter:
   it submits tasks to the runtime, mirrors runtime events into React state,
   and maps runtime records onto the existing view shapes (TrainingRun,
   LogEntry, Checkpoint, evaluation results).

   Nothing here talks to a real backend, simulator or training process.
   All results are MOCK/PREVIEW deterministic fixtures and are labelled as
   such; they are never presented as real training or simulation results.

   Lifecycle model:
     Experiment 1 ── * TrainingRun
     Experiment.status is DERIVED from its runs (see deriveExperimentStatus).
     A run pins config/env/reward/robot/task snapshots and owns checkpoints/logs.
   ========================================================================== */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  DEFAULT_ROBOT_ID,
  DEFAULT_REWARD_WEIGHTS,
  ENV_PRESETS,
  ROBOT_JOINTS,
  buildDashboardTrend,
  buildEvaluationTask,
  buildTrainingCurve,
  defaultEnvironmentConfig,
  defaultRewardWeights,
  defaultTrainingConfig,
  parseSeeds,
  presetToConfig,
  type RewardWeightKey,
} from './data';
import { clamp, seeded } from './format';
import {
  STORAGE_VERSION,
  buildExportFile,
  clearPreviewState,
  freshPreviewState,
  loadPreviewState,
  parseImportFile,
  savePreviewState,
  type LoadResult,
  type PersistedPreviewState,
} from './persistence';
import { REFERENCE_STEP_MS } from './store-constants';
import { createAppRuntime, isRuntimeRunId, isRuntimeTrainingRun, runtimeLogToUi, runtimeRunToUiTrainingRun } from './runtimeBridge';
import type { CoreRuntime, RunEvent, RunRecordBase } from '../core';
import type { EvaluationResult } from '../core';
import type { SimulationResult } from '../core';
import type { DynamicBalanceSensorFault, DynamicBalanceSummary, FreeStandPhysicsSummary } from '../core/types';
import type { BridgeDynamicBalance } from '../core/engines/mujocoPhysicsEngine';
import { MUJOCO_ENGINE_ID, mujocoBridgeHealth } from '../core';
import type {
  CameraPreset,
  Checkpoint,
  EnvironmentConfig,
  EvaluationConfig,
  EvaluationTask,
  Experiment,
  ExperimentStatus,
  LogEntry,
  LogLevel,
  RobotJoint,
  RobotMode,
  SavedEnvironment,
  TaskId,
  TrainingConfig,
  TrainingRun,
} from './types';

export interface Toast {
  id: number;
  title: string;
  description?: string;
  tone: 'info' | 'success' | 'warn' | 'error';
}

export interface CreateRunInput {
  experimentId: string;
  robotId: string;
  taskId: TaskId;
  trainingConfig: TrainingConfig;
  environmentConfig: EnvironmentConfig;
  reward: Record<string, number>;
}

export interface CreateExperimentInput {
  name: string;
  task: TaskId;
  terrain: Experiment['terrain'];
  notes?: string;
  robotId?: string;
  config?: TrainingConfig;
  env?: EnvironmentConfig;
  reward?: Record<string, number>;
}

/** UI-only training timer state. Run records use TrainingRunStatus instead. */
export type TrainingStatus = 'idle' | 'running' | 'paused' | 'finished';

export interface PersistenceStatus {
  loadedFrom: 'fresh' | 'storage' | 'corrupt' | 'version_mismatch' | 'unavailable';
  message: string | null;
  storageAvailable: boolean;
  restoredAt: string | null;
}

/** UI view of the runtime evaluation run (MOCK engine; not a real evaluator). */
export interface MockEvaluationState {
  runId: string | null;
  status: 'idle' | 'queued' | 'running' | 'paused' | 'cancelling' | 'cancelled' | 'completed' | 'failed';
  step: number;
  totalSteps: number;
  logs: LogEntry[];
  result: EvaluationResult | null;
  error: string | null;
}

/** DSH-ZW-REAL-SIMULATION-001 · MuJoCo physics worker availability (from bridge /health). */
export interface SimPhysicsWorkerInfo {
  reachable: boolean;
  alive: boolean;
  mujocoVersion: string | null;
  modelLoaded: boolean;
  error: string | null;
}

/** DSH-ZW-FREE-STANDING-001 · UI view of the free-standing controller observation. */
export interface SimBalanceView {
  pitchDeg: number;
  rollDeg: number;
  comX: number;
  comY: number;
  comDevXmm: number;
  comDevYmm: number;
  supportContacts: number;
  marginXmm: number;
  marginYmm: number;
  inSupport: boolean;
  ankleTorqueNm: number;
  fallen: boolean;
  fallReason: string | null;
  unstableWarn: boolean;
  saturatedSteps: number;
  maxTorqueRatio: number;
}

export type SimPhysicsPerturbationDir = '+x' | '-x' | '+y' | '-y';

/** DSH-ZW-REAL-SIMULATION-001 + DSH-ZW-FREE-STANDING-001 + DSH-ZW-DYNAMIC-BALANCE-001 · Real physics simulation state. */
export interface SimPhysicsState {
  /** 'mock' = existing deterministic mock preview; 'real' = MuJoCo CPU physics via the local bridge. */
  mode: 'mock' | 'real';
  scenario: 'stand' | 'drop' | 'free-stand' | 'dynamic-balance';
  worker: SimPhysicsWorkerInfo | null;
  runId: string | null;
  status: 'idle' | 'queued' | 'running' | 'paused' | 'cancelling' | 'cancelled' | 'completed' | 'failed';
  step: number;
  totalSteps: number;
  simTime: number;
  pelvisPos: [number, number, number] | null;
  /** MuJoCo pelvis orientation (w,x,y,z) — used for the 3D root-pose sync (DSH-ZW-DYNAMIC-BALANCE-001). */
  pelvisQuat: [number, number, number, number] | null;
  /** MuJoCo Ground-Truth CoM (subtree_com[pelvis]) — for the GT vs estimate comparison. */
  comGT: [number, number, number] | null;
  eulerDeg: [number, number, number] | null;
  floorContacts: number;
  floorNormalForceN: number;
  assistForceN: number;
  finite: boolean;
  result: SimulationResult | null;
  error: string | null;
  logs: LogEntry[];
  /** Free-stand live observation (null for stand/drop). */
  balance: SimBalanceView | null;
  /** Live external push (disturbance input) applied in the free-stand scenario. */
  perturbationActive: boolean;
  perturbationForceN: [number, number, number];
  /** UI selection for the push: magnitude (N), direction, start time (s) and duration (s). */
  perturbationMagN: number;
  perturbationDir: SimPhysicsPerturbationDir;
  perturbationStartS: number;
  perturbationDurationS: number;
  /** Completed free-stand outcome summary (from the simulation result). */
  freeStand: FreeStandPhysicsSummary | null;
  /** DSH-ZW-DYNAMIC-BALANCE-001 · live dynamic-balance payload: SYNTHETIC_SENSOR + ESTIMATED + CONTROLLER_INTERNAL + steps. */
  dynamicBalance: BridgeDynamicBalance | null;
  /** Completed dynamic-balance outcome summary (from the simulation result). */
  dynamicBalanceSummary: DynamicBalanceSummary | null;
  /** Dynamic-balance sensor options (synthetic sensors). */
  sensorNoiseScale: number;
  sensorLatencyMs: number;
  sensorSeed: number;
  sensorFault: DynamicBalanceSensorFault | null;
  /** Recovery stepping module enabled (dynamic-balance scenario). */
  stepping: boolean;
  /** Whether the last result used external assist (true only for the legacy `stand` gantry). */
  assistApplied: boolean;
}

const EMPTY_SIM_PHYSICS: SimPhysicsState = {
  mode: 'mock',
  scenario: 'stand',
  worker: null,
  runId: null,
  status: 'idle',
  step: 0,
  totalSteps: 0,
  simTime: 0,
  pelvisPos: null,
  pelvisQuat: null,
  comGT: null,
  eulerDeg: null,
  floorContacts: 0,
  floorNormalForceN: 0,
  assistForceN: 0,
  finite: true,
  result: null,
  error: null,
  logs: [],
  balance: null,
  perturbationActive: false,
  perturbationForceN: [0, 0, 0],
  perturbationMagN: 0,
  perturbationDir: '+x',
  perturbationStartS: 1.0,
  perturbationDurationS: 0.1,
  freeStand: null,
  dynamicBalance: null,
  dynamicBalanceSummary: null,
  sensorNoiseScale: 1,
  sensorLatencyMs: 20,
  sensorSeed: 0,
  sensorFault: null,
  stepping: false,
  assistApplied: false,
};

/** Recovery disclosure for interrupted runtime runs (crash recovery). */
export interface RuntimeRecoveryInfo {
  /** Run ids that were non-terminal at startup and marked FAILED (RECOVERY_INTERRUPTED). */
  recoveredRunIds: string[];
  /** True when the persisted runtime state was invalid and discarded. */
  discardedPersistedState: boolean;
}

/** Cross-tab runtime role (P1): a follower mirrors another tab's runtime read-only. */
export type RuntimeRole = 'leader' | 'follower';

/** Runtime persistence / cross-tab notice shown in the shell (P1). */
export interface RuntimeNotice {
  tone: 'error' | 'ok' | 'warn';
  title: string;
  message: string;
}

export interface AppState {
  /* shell */
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (v: boolean) => void;
  commandOpen: boolean;
  setCommandOpen: (v: boolean) => void;

  /* core runtime (MOCK/PREVIEW engines) */
  runtimeRecovery: RuntimeRecoveryInfo;
  dismissRuntimeRecovery: () => void;
  /** Registered runtime engine capabilities (for disclosure/debug). */
  runtimeEngines: { kind: string; label: string; engineId: string; version: string; mock: boolean }[];
  /** P1: 'leader' (this tab owns the runtime) or 'follower' (another tab leads; read-only). */
  runtimeRole: RuntimeRole;
  /** P1: persistence failure / recovery disclosure (null when healthy). */
  runtimeNotice: RuntimeNotice | null;
  dismissRuntimeNotice: () => void;

  /* persistence */
  persistence: PersistenceStatus;
  resetDemoData: () => void;
  dismissPersistenceNotice: () => void;
  /** Serialise the full browser-local preview state to a portable export file (JSON string). */
  exportPreviewData: () => string;
  /** Import a previously exported preview file. mode "replace" replaces all local preview state. */
  importPreviewData: (text: string, mode?: 'replace') => { ok: boolean; error?: string; summary?: { experiments: number; runs: number; environments: number } };

  /* experiments */
  experiments: Experiment[];
  selectedExperimentId: string;
  selectExperiment: (id: string) => void;
  createExperiment: (input: CreateExperimentInput) => Experiment;
  duplicateExperiment: (id: string) => Experiment | null;
  deleteExperiment: (id: string) => void;
  archiveExperiment: (id: string, archived: boolean) => void;

  /* runs */
  runs: TrainingRun[];
  getExperimentRuns: (experimentId: string) => TrainingRun[];
  getLatestRun: (experimentId: string) => TrainingRun | null;

  /* training form */
  trainingConfig: TrainingConfig;
  setTrainingConfig: <K extends keyof TrainingConfig>(key: K, value: TrainingConfig[K]) => void;
  resetTrainingConfig: () => void;
  rewardWeights: Record<RewardWeightKey, number>;
  setRewardWeight: (key: RewardWeightKey, value: number) => void;
  resetRewardWeights: () => void;
  targetExperimentId: string | null;
  setTargetExperiment: (id: string | null) => void;

  /* training run control (preview timer) */
  activeRunId: string | null;
  trainingStatus: TrainingStatus;
  trainingUpdate: number;
  trainingTotalUpdates: number;
  checkpoints: Checkpoint[];
  selectedCheckpointId: string | null;
  selectCheckpoint: (id: string) => void;
  startTraining: (targetExperimentId?: string) => TrainingRun | null;
  pauseTraining: () => void;
  resumeTraining: () => void;
  stopTraining: () => void;
  failRun: (runId?: string, reason?: string) => void;
  getRunProgress: (runId: string) => { update: number; total: number } | null;
  getTrainingLogs: (limit?: number) => LogEntry[];

  /* simulation lab (preview) */
  robotJoints: RobotJoint[];
  selectedJointName: string;
  selectJoint: (name: string) => void;
  setJointAngle: (name: string, angle: number) => void;
  resetRobotPose: () => void;
  robotMode: RobotMode;
  camera: CameraPreset;
  setCamera: (preset: CameraPreset) => void;
  cameraZoom: number;
  setCameraZoom: (zoom: number) => void;
  resetViewMode: () => void;
  showLabels: boolean;
  setShowLabels: (v: boolean) => void;
  showGrid: boolean;
  setShowGrid: (v: boolean) => void;
  simRunning: boolean;
  setSimRunning: (v: boolean) => void;
  simStep: number;
  stepSimulation: () => void;
  simSpeed: number;
  setSimSpeed: (v: number) => void;
  /* DSH-ZW-REAL-SIMULATION-001 · real physics simulation (MuJoCo via local bridge) */
  simPhysics: SimPhysicsState;
  setSimPhysicsMode: (mode: 'mock' | 'real') => void;
  setSimPhysicsScenario: (scenario: 'stand' | 'drop' | 'free-stand' | 'dynamic-balance') => void;
  /** Dynamic-balance only: update synthetic sensor options / stepping. */
  setSimDynamicOption: (p: { noiseScale?: number; latencyMs?: number; seed?: number; fault?: DynamicBalanceSensorFault | null; stepping?: boolean }) => void;
  /** DSH-ZW-FREE-STANDING-001 · configure the external push (disturbance input) for free-stand runs. */
  setSimPhysicsPerturbation: (p: { magN?: number; dir?: SimPhysicsPerturbationDir; startS?: number; durationS?: number }) => void;
  /** Query the MuJoCo bridge /health and update `simPhysics.worker`. */
  refreshPhysicsWorker: () => Promise<SimPhysicsWorkerInfo>;
  /** Submit a REAL_PHYSICS_SIMULATION run through the Core Runtime (engineId mujoco-physics). */
  startRealPhysics: (opts?: { scenario?: 'stand' | 'drop' | 'free-stand' | 'dynamic-balance'; seconds?: number }) => { ok: boolean; error?: string; runId?: string };
  pauseRealPhysics: () => void;
  resumeRealPhysics: () => void;
  cancelRealPhysics: () => void;
  /** Clear the real-physics result/error (keeps the worker status). */
  clearRealPhysics: () => void;
  logs: LogEntry[];
  pushLog: (message: string, level?: LogLevel) => void;
  clearLogs: () => void;
  dt: number;

  /* environment studio */
  envConfig: EnvironmentConfig;
  setEnvConfig: <K extends keyof EnvironmentConfig>(key: K, value: EnvironmentConfig[K]) => void;
  envPresetId: string | null;
  applyEnvPreset: (id: string) => void;
  resetEnvironment: () => void;
  savedEnvironments: SavedEnvironment[];
  saveEnvironmentAs: (name: string, description: string) => SavedEnvironment | null;
  updateSavedEnvironment: (id: string, patch: { name?: string; description?: string; config?: EnvironmentConfig }) => { ok: boolean; error?: string };
  duplicateSavedEnvironment: (id: string) => SavedEnvironment | null;
  deleteSavedEnvironment: (id: string) => void;
  applySavedEnvironment: (id: string) => boolean;
  /** Name of the saved env that was last applied to the working config (for association hints). */
  activeSavedEnvId: string | null;

  /* evaluation center (preview structure only) */
  evaluationConfig: EvaluationConfig;
  setEvaluationConfig: <K extends keyof EvaluationConfig>(key: K, value: EvaluationConfig[K]) => void;
  evaluationTask: EvaluationTask | null;
  evaluationTaskError: string | null;
  createEvaluationTask: (name: string) => EvaluationTask | null;
  failEvaluationTask: (reason: string) => void;
  rerunEvaluationPreview: () => void;
  clearEvaluationTask: () => void;
  /** Mock evaluation run executed by the Core Runtime evaluation adapter (MOCK/PREVIEW). */
  mockEvaluation: MockEvaluationState;
  /** Submit the configured seeds/episodes to the runtime mock evaluation engine. */
  startMockEvaluation: () => { ok: boolean; error?: string; runId?: string };
  cancelMockEvaluation: () => void;
  clearMockEvaluation: () => void;
  baselineExperimentId: string;
  setBaselineExperiment: (id: string) => void;

  /* dashboard */
  trend: { day: string; evaluations: number; meanSpeed: number; fallRate: number }[];

  /* feedback */
  toasts: Toast[];
  toast: (title: string, options?: { description?: string; tone?: Toast['tone'] }) => void;
  dismissToast: (id: number) => void;
}

const StoreContext = createContext<AppState | null>(null);

const MAX_LOGS = 120;

function initialJoints(): RobotJoint[] {
  return ROBOT_JOINTS.map((j) => ({ ...j, angle: j.home }));
}

const PREVIEW_LOOP: { message: string; level?: LogLevel }[] = [
  { message: 'Preview runtime: simulation step advanced (no physics backend attached).' },
  { message: 'Preview runtime: joint targets updated from reference pose.' },
  { message: 'Preview runtime: contact estimation skipped — display only.' },
  { message: 'Preview runtime: camera transform recomputed.' },
  { message: 'Preview runtime: telemetry frame rendered.' },
  { message: 'Preview runtime: buffer flushed (preview fixture only).' },
];


/* ---------------------------------------------------------- Status derivation */
/**
 * Derive experiment status from its runs. Manual status is only possible for
 * "archived"; running/completed/failed/draft come from run state.
 */
export function deriveExperimentStatus(
  experiment: Pick<Experiment, 'id' | 'status'>,
  runs: TrainingRun[],
  archivedIds: ReadonlySet<string>,
): ExperimentStatus {
  const own = runs.filter((r) => r.experimentId === experiment.id);
  const active = own.find((r) => r.status === 'running' || r.status === 'paused' || r.status === 'queued');
  // A running run always wins: archive is a manual flag on top of a settled experiment.
  if (active) return 'running';
  if (archivedIds.has(experiment.id)) return 'archived';
  const latest = own.reduce<TrainingRun | null>((acc, r) => (!acc || r.createdAt >= acc.createdAt ? r : acc), null);
  if (latest?.status === 'failed') return 'failed';
  if (latest && (latest.status === 'completed' || latest.status === 'stopped')) return 'completed';
  return 'draft';
}

/** Derive updatedAt/config/keep experiment fields in sync with actual runs. */
function reconcileExperiment(exp: Experiment, runs: TrainingRun[], archivedIds: ReadonlySet<string>): Experiment {
  const own = runs.filter((r) => r.experimentId === exp.id);
  const latest = own.reduce<TrainingRun | null>((acc, r) => (!acc || r.createdAt >= acc.createdAt ? r : acc), null);
  const status = deriveExperimentStatus(exp, runs, archivedIds);
  const updatedAt = latest?.finishedAt ?? latest?.startedAt ?? latest?.createdAt ?? exp.updatedAt;
  const status_ = status;
  void status_;
  return { ...exp, status, updatedAt: exp.updatedAt > updatedAt ? exp.updatedAt : updatedAt };
}

/* ============================================================== Provider ==== */
export function AppStateProvider({ children }: { children: ReactNode }) {
  /** False after unmount: async timers/promises must not setState after teardown. */
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const robotJointsStatic = useRef(initialJoints()).current;
  const simStepRef = useRef(0);
  const simRunIdRef = useRef<string | null>(null);
  const runTargetRef = useRef<number | null>(null);
  const runIdRef = useRef<string | null>(null);
  const runStartRef = useRef<number | null>(null);
  const evalRunIdRef = useRef<string | null>(null);
  /** DSH-ZW-REAL-SIMULATION-001 · active real-physics (MuJoCo) run id. */
  const physicsRunIdRef = useRef<string | null>(null);

  /** Core Runtime: owns run lifecycle, state machine, events, persistence, recovery. */
  const runtimeRef = useRef<CoreRuntime | null>(null);
  if (runtimeRef.current === null) runtimeRef.current = createAppRuntime();
  const runtime = runtimeRef.current;

  /** Startup runtime recovery info (interrupted runs → FAILED; invalid state discarded). */
  const runtimeRecoveryRef = useRef<RuntimeRecoveryInfo | null>(null);
  if (runtimeRecoveryRef.current === null) {
    const snap = runtime.snapshot();
    const discarded = runtime.getEvents('').some((e) => e.type === 'runtime.recovered' && e.data?.discarded === true);
    runtimeRecoveryRef.current = { recoveredRunIds: snap.recoveredRunIds, discardedPersistedState: discarded };
  }
  const [runtimeRecovery, setRuntimeRecovery] = useState<RuntimeRecoveryInfo>(runtimeRecoveryRef.current);
  /** P1: cross-tab role + persistence notice. */
  const [runtimeRole, setRuntimeRole] = useState<RuntimeRole>(() => (runtime.role() === 'leader' ? 'leader' : 'follower'));
  const roleRef = useRef<RuntimeRole>(runtimeRole);
  roleRef.current = runtimeRole;
  const [runtimeNotice, setRuntimeNotice] = useState<RuntimeNotice | null>(() => (
    runtime.persistenceInfo().ok || !runtime.persistenceInfo().writable
      ? null
      : { tone: 'error', title: 'Runtime persistence failed.', message: runtime.persistenceInfo().lastError ?? 'Runtime state is memory-only.' }
  ));

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);

  /* ---- persistence bootstrap (local preview only) ---- */
  const initialLoad = useRef<LoadResult | null>(null);
  if (initialLoad.current === null) initialLoad.current = loadPreviewState();
  const loaded = initialLoad.current;
  const initial: PersistedPreviewState = loaded.state ?? freshPreviewState();

  /**
   * Merge legacy preview runs with runtime-owned training runs (including runs
   * recovered at startup). Legacy runs keep their ids and are never rewritten;
   * runtime runs are mapped through the bridge.
   */
  const initialRunsRef = useRef<TrainingRun[] | null>(null);
  if (initialRunsRef.current === null) {
    const expById = new Map(initial.experiments.map((e) => [e.id, e]));
    // Runtime owns the lifecycle of runs it created: for those run ids the runtime
    // record (including recovery results) is authoritative over the preview snapshot.
    const runtimeRunsUi = runtime.listRuns({ kind: 'training' }).map((rec) =>
      runtimeRunToUiTrainingRun(runtime, rec, expById.get(rec.experimentId ?? '') ?? null),
    );
    const runtimeIds = new Set(runtimeRunsUi.map((r) => r.runId));
    const legacyOnly = initial.runs.filter((r) => !runtimeIds.has(r.runId));
    initialRunsRef.current = [...runtimeRunsUi, ...legacyOnly];
  }
  const initialRuns = initialRunsRef.current;
  const [persistence, setPersistence] = useState<PersistenceStatus>(() => {
    if (loaded.status === 'ok' && loaded.state) {
      return {
        loadedFrom: 'storage',
        message: `Local Preview Data restored (saved ${new Date(loaded.state.savedAt).toLocaleString('en-US')}). This is browser-local preview data, not backend training data.`,
        storageAvailable: true,
        restoredAt: loaded.state.savedAt,
      };
    }
    if (loaded.status === 'unavailable') {
      return {
        loadedFrom: 'unavailable',
        message: 'Browser localStorage is unavailable; preview state will not persist across refreshes.',
        storageAvailable: false,
        restoredAt: null,
      };
    }
    if (loaded.status === 'corrupt' || loaded.status === 'version_mismatch') {
      return {
        loadedFrom: loaded.status,
        message: `${loaded.message ?? 'Stored preview data is invalid.'} Started with fresh demo data.`,
        storageAvailable: true,
        restoredAt: null,
      };
    }
    return { loadedFrom: 'fresh', message: null, storageAvailable: true, restoredAt: null };
  });

  /* ---- persisted slices ---- */
  const [experiments, setExperiments] = useState<Experiment[]>(initial.experiments);
  const [runs, setRuns] = useState<TrainingRun[]>(initialRuns);
  const [savedEnvironments, setSavedEnvironments] = useState<SavedEnvironment[]>(initial.environments);
  const [archivedIds, setArchivedIds] = useState<Set<string>>(
    () => new Set(initial.experiments.filter((e) => e.status === 'archived').map((e) => e.id)),
  );
  const [selectedExperimentId, setSelectedExperimentId] = useState<string>(
    initial.lastExperimentId ?? initial.experiments[0]?.id ?? '',
  );
  const [trainingConfig, setTrainingConfigState] = useState<TrainingConfig>(initial.trainingConfig);
  const [rewardWeights, setRewardWeights] = useState<Record<RewardWeightKey, number>>(() => ({
    ...DEFAULT_REWARD_WEIGHTS,
    ...(initial.rewardWeights as Partial<Record<RewardWeightKey, number>>),
  }));
  const [envConfig, setEnvConfigState] = useState<EnvironmentConfig>(initial.envConfig);
  const [targetExperimentId, setTargetExperimentId] = useState<string | null>(null);
  const [evaluationConfig, setEvaluationConfigState] = useState<EvaluationConfig>({
    checkpointId: null,
    environmentId: null,
    episodeCount: 20,
    seeds: '0, 1, 2, 3, 4',
    episodeLengthSeconds: 20,
  });
  const [evaluationTask, setEvaluationTask] = useState<EvaluationTask | null>(null);
  const [evaluationTaskError, setEvaluationTaskError] = useState<string | null>(null);
  const [baselineExperimentId, setBaselineExperimentId] = useState('exp-0142');
  const [mockEvaluation, setMockEvaluation] = useState<MockEvaluationState>({
    runId: null,
    status: 'idle',
    step: 0,
    totalSteps: 0,
    logs: [],
    result: null,
    error: null,
  });
  const mockEvaluationRef = useRef<MockEvaluationState>(mockEvaluation);
  mockEvaluationRef.current = mockEvaluation;

  /* ---- non-persisted UI state ---- */
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [trainingStatus, setTrainingStatus] = useState<TrainingStatus>('idle');
  const [trainingUpdate, setTrainingUpdate] = useState(0);
  const [trainingTotalUpdates, setTrainingTotalUpdates] = useState(200);

  const [robotJoints, setRobotJoints] = useState<RobotJoint[]>(() => initialJoints());
  const [selectedJointName, setSelectedJointName] = useState('left_knee');
  const [robotMode, setRobotMode] = useState<RobotMode>('stand');
  const [camera, setCamera] = useState<CameraPreset>('iso');
  const [cameraZoom, setCameraZoom] = useState(1);
  const [showLabels, setShowLabels] = useState(false);
  const [showGrid, setShowGrid] = useState(true);
  const [simRunning, setSimRunning] = useState(false);
  const [simStep, setSimStep] = useState(0);
  const [simSpeed, setSimSpeed] = useState(1);
  /** DSH-ZW-REAL-SIMULATION-001 · real physics (MuJoCo) simulation state. */
  const [simPhysics, setSimPhysics] = useState<SimPhysicsState>(EMPTY_SIM_PHYSICS);
  const simPhysicsRef = useRef<SimPhysicsState>(simPhysics);
  simPhysicsRef.current = simPhysics;
  const [logs, setLogs] = useState<LogEntry[]>(() => [
    { id: 'log-0-0', time: '00:00:00', level: 'info', message: 'UI preview session initialised.' },
    { id: 'log-0-1', time: '00:00:00', level: 'info', message: 'Reference rig loaded: ZW-H1 (preview fixture).' },
    { id: 'log-0-2', time: '00:00:00', level: 'warn', message: 'No simulation backend attached — viewport shows preview state.' },
  ]);
  const dt = 0.002;

  const [trend] = useState(() => buildDashboardTrend());
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastCounter = useRef(0);
  const toastTimers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
    const timer = toastTimers.current.get(id);
    if (timer) {
      clearTimeout(timer);
      toastTimers.current.delete(id);
    }
  }, []);

  const toast = useCallback(
    (title: string, options?: { description?: string; tone?: Toast['tone'] }) => {
      toastCounter.current += 1;
      const id = toastCounter.current;
      setToasts((prev) => [...prev.slice(-3), { id, title, description: options?.description, tone: options?.tone ?? 'info' }]);
      const timer = setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
        toastTimers.current.delete(id);
      }, 4200);
      toastTimers.current.set(id, timer);
    },
    [],
  );

  useEffect(() => {
    const timers = toastTimers.current;
    return () => {
      timers.forEach((t) => clearTimeout(t));
      timers.clear();
    };
  }, []);

  /* ---- reconcile experiment statuses from runs ---- */
  const experimentsView = useMemo(
    () => experiments.map((e) => reconcileExperiment(e, runs, archivedIds)),
    [experiments, runs, archivedIds],
  );

  /* ---- persist to localStorage ---- */
  const persistTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const snapshotRef = useRef<PersistedPreviewState | null>(null);
  snapshotRef.current = {
    version: STORAGE_VERSION,
    savedAt: new Date().toISOString(),
    experiments: experimentsView,
    runs,
    environments: savedEnvironments,
    trainingConfig,
    envConfig,
    rewardWeights,
    lastExperimentId: selectedExperimentId,
    useStorage: true,
  };
  const flushPersistence = useCallback(() => {
    if (persistence.loadedFrom === 'unavailable') return;
    const snap = snapshotRef.current;
    if (!snap) return;
    const ok = savePreviewState(snap);
    if (!ok && mountedRef.current) {
      setPersistence((p) => (p.storageAvailable ? { ...p, storageAvailable: false, message: 'localStorage write failed; preview state is not persisting.' } : p));
    }
  }, [persistence.loadedFrom]);

  // Clear pending timers on unmount so no state update happens after teardown.
  useEffect(() => {
    return () => {
      if (persistTimer.current) {
        clearTimeout(persistTimer.current);
        persistTimer.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (persistence.loadedFrom === 'unavailable') return undefined;
    // Leading-edge debounce: schedule a save 200 ms after the first change and let the
    // timer fire even if more changes arrive (frequent runtime progress events must not
    // starve persistence). Any change after that schedules the next save.
    if (persistTimer.current) return undefined;
    persistTimer.current = setTimeout(() => {
      persistTimer.current = null;
      flushPersistence();
    }, 200);
    return undefined;
  }, [experimentsView, runs, savedEnvironments, trainingConfig, envConfig, rewardWeights, selectedExperimentId, persistence.loadedFrom, flushPersistence]);

  // Flush immediately before the page is hidden/unloaded so a quick refresh
  // never loses the most recent edit. On a real unload (not bfcache) also
  // persist + release the runtime cross-tab lease so the next page/tab leads
  // immediately (P1).
  useEffect(() => {
    const onHide = (ev?: Event) => {
      if (persistence.loadedFrom !== 'unavailable') flushPersistence();
      if (ev && ev.type === 'pagehide') {
        const persisted = (ev as PageTransitionEvent).persisted === true;
        if (!persisted) runtime.releaseForUnload();
      }
    };
    window.addEventListener('pagehide', onHide);
    window.addEventListener('beforeunload', onHide);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('beforeunload', onHide);
      document.removeEventListener('visibilitychange', onHide);
    };
  }, [flushPersistence, persistence.loadedFrom, runtime]);

  const resetDemoData = useCallback(() => {
    clearPreviewState();
    // P1: only the leading tab may clear the shared runtime state (a follower tab
    // mirrors another tab's runtime; reset there would desync it).
    try {
      runtime.reset();
    } catch (err) {
      toast('Reset blocked in this tab', {
        description: err instanceof Error ? err.message : 'Another tab owns the runtime; reset from the leading tab.',
        tone: 'warn',
      });
      return;
    }
    simRunIdRef.current = null;
    evalRunIdRef.current = null;
    physicsRunIdRef.current = null;
    setSimPhysics(EMPTY_SIM_PHYSICS);
    const fresh = freshPreviewState();
    setExperiments(fresh.experiments);
    setRuns(fresh.runs);
    setSavedEnvironments([]);
    setArchivedIds(new Set(fresh.experiments.filter((e) => e.status === 'archived').map((e) => e.id)));
    setSelectedExperimentId(fresh.experiments[0]?.id ?? '');
    setTrainingConfigState(fresh.trainingConfig);
    setRewardWeights({ ...DEFAULT_REWARD_WEIGHTS });
    setEnvConfigState(fresh.envConfig);
    setActiveSavedEnvId(null);
    setTargetExperimentId(null);
    setActiveRunId(null);
    runIdRef.current = null;
    setTrainingStatus('idle');
    setTrainingUpdate(0);
    setTrainingTotalUpdates(fresh.trainingConfig.maxUpdates);
    setEvaluationTask(null);
    setEvaluationTaskError(null);
    setMockEvaluation({ runId: null, status: 'idle', step: 0, totalSteps: 0, logs: [], result: null, error: null });
    setBaselineExperimentId('exp-0142');
    setSidebarCollapsed(false);
    setSimRunning(false);
    setSimStep(0);
    simStepRef.current = 0;
    setRobotJoints(initialJoints());
    setRobotMode('stand');
    setRuntimeRecovery({ recoveredRunIds: [], discardedPersistedState: false });
    setPersistence({
      loadedFrom: 'fresh',
      message: null,
      storageAvailable: true,
      restoredAt: null,
    });
    toast('Demo data reset', { description: 'Preview experiments, runs, environments and forms restored to defaults.', tone: 'info' });
  }, [toast, runtime]);

  const dismissPersistenceNotice = useCallback(() => {
    setPersistence((p) => ({ ...p, message: null }));
  }, []);

  const exportPreviewData = useCallback((): string => {
    const snap = snapshotRef.current;
    const state: PersistedPreviewState = snap ?? {
      version: STORAGE_VERSION,
      savedAt: new Date().toISOString(),
      experiments: experimentsView,
      runs,
      environments: savedEnvironments,
      trainingConfig,
      envConfig,
      rewardWeights,
      lastExperimentId: selectedExperimentId,
      useStorage: true,
    };
    return JSON.stringify(buildExportFile(state), null, 2);
  }, [experimentsView, runs, savedEnvironments, trainingConfig, envConfig, rewardWeights, selectedExperimentId]);

  const importPreviewData = useCallback<AppState['importPreviewData']>(
    (text) => {
      const result = parseImportFile(text);
      if (!result.ok || !result.state) return { ok: false, error: result.error ?? 'Import failed validation.' };
      const next = result.state;
      // Replace local preview state atomically (a validated payload is applied in one pass).
      // Runtime-owned runs are cleared too: the imported preview file is the new source of truth.
      try {
        runtime.reset();
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Another tab owns the runtime; import from the leading tab.' };
      }
      simRunIdRef.current = null;
      evalRunIdRef.current = null;
      physicsRunIdRef.current = null;
      setSimPhysics(EMPTY_SIM_PHYSICS);
      setMockEvaluation({ runId: null, status: 'idle', step: 0, totalSteps: 0, logs: [], result: null, error: null });
      setRuntimeRecovery({ recoveredRunIds: [], discardedPersistedState: false });
      setExperiments(next.experiments);
      setRuns(next.runs);
      setSavedEnvironments(next.environments);
      setTrainingConfigState(next.trainingConfig);
      setRewardWeights({ ...DEFAULT_REWARD_WEIGHTS, ...next.rewardWeights });
      setEnvConfigState(next.envConfig);
      setArchivedIds(new Set(next.experiments.filter((e) => e.status === 'archived').map((e) => e.id)));
      setSelectedExperimentId(next.lastExperimentId ?? next.experiments[0]?.id ?? '');
      setTargetExperimentId(null);
      setActiveRunId(null);
      runIdRef.current = null;
      setTrainingStatus('idle');
      setTrainingUpdate(0);
      setTrainingTotalUpdates(next.trainingConfig.maxUpdates);
      setActiveSavedEnvId(null);
      setEvaluationTask(null);
      setEvaluationTaskError(null);
      setPersistence({
        loadedFrom: 'storage',
        message: `Local Preview Data imported (${next.experiments.length} experiment(s), ${next.runs.length} run(s), ${next.environments.length} environment(s)). Browser-local preview data only.`,
        storageAvailable: true,
        restoredAt: new Date().toISOString(),
      });
      toast('Preview data imported', {
        description: `${result.summary?.experiments ?? 0} experiment(s), ${result.summary?.runs ?? 0} run(s), ${result.summary?.environments ?? 0} saved environment(s) replaced local preview state.`,
        tone: 'success',
      });
      return { ok: true, summary: result.summary };
    },
    [toast, runtime],
  );

  /* ------------------------------------------------------------ logs */
  const pushLog = useCallback((message: string, level: LogLevel = 'info') => {
    setLogs((prev) => {
      const now = new Date();
      const time = now.toTimeString().slice(0, 8);
      const next = [...prev, { id: `log-${now.getTime()}-${prev.length}`, time, level, message }];
      return next.length > MAX_LOGS ? next.slice(next.length - MAX_LOGS) : next;
    });
  }, []);
  const clearLogs = useCallback(() => setLogs([]), []);

  /* ------------------------------------------------------ experiments */
  const selectExperiment = useCallback((id: string) => setSelectedExperimentId(id), []);

  const createExperiment = useCallback<AppState['createExperiment']>(
    (input) => {
      const now = new Date().toISOString();
      const id = `exp-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      const exp: Experiment = {
        id,
        shortId: `EXP-${id.slice(-6).toUpperCase()}`,
        name: input.name,
        status: 'draft',
        robotId: input.robotId ?? DEFAULT_ROBOT_ID,
        robotVersion: (input.robotId ? input.robotId : DEFAULT_ROBOT_ID).replace(/^zw-/, 'ZW-').toUpperCase(),
        task: input.task,
        terrain: input.env?.terrain ?? input.terrain,
        createdAt: now,
        updatedAt: now,
        config: { ...(input.config ?? defaultTrainingConfig()) },
        env: { ...(input.env ?? { ...defaultEnvironmentConfig(), terrain: input.terrain }) },
        reward: { ...defaultRewardWeights(), ...(input.reward ?? {}) },
        checkpoint: null,
        notes: input.notes ?? '',
        metrics: {},
        learningCurve: [],
        preview: true,
      };
      // Fix robotVersion using the robot registry name.
      exp.robotVersion = input.robotId === 'zw-h1-lite' ? 'ZW-H1 LITE' : 'ZW-H1';
      setExperiments((prev) => [exp, ...prev]);
      setSelectedExperimentId(exp.id);
      return exp;
    },
    [],
  );

  const duplicateExperiment = useCallback<AppState['duplicateExperiment']>(
    (id) => {
      const source = experimentsView.find((e) => e.id === id);
      if (!source) return null;
      const now = new Date().toISOString();
      const newId = `exp-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      const copy: Experiment = {
        ...source,
        id: newId,
        shortId: `EXP-${newId.slice(-6).toUpperCase()}`,
        name: `${source.name} (copy)`,
        status: 'draft',
        createdAt: now,
        updatedAt: now,
        checkpoint: null,
        metrics: {},
        learningCurve: [],
      };
      setExperiments((prev) => [copy, ...prev]);
      setSelectedExperimentId(copy.id);
      return copy;
    },
    [experimentsView],
  );

  const deleteExperiment = useCallback<AppState['deleteExperiment']>((id) => {
    setExperiments((prev) => {
      const next = prev.filter((e) => e.id !== id);
      setSelectedExperimentId((current) => (current === id ? (next[0]?.id ?? '') : current));
      return next;
    });
    setRuns((prev) => prev.filter((r) => r.experimentId !== id));
    setArchivedIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    setTargetExperimentId((current) => (current === id ? null : current));
  }, []);

  const archiveExperiment = useCallback<AppState['archiveExperiment']>(
    (id, archived) => {
      setArchivedIds((prev) => {
        const next = new Set(prev);
        if (archived) next.add(id);
        else next.delete(id);
        return next;
      });
      setExperiments((prev) => prev.map((e) => (e.id === id ? { ...e, updatedAt: new Date().toISOString() } : e)));
      setExperiments((prev) => prev); // no-op to keep identity stable
    },
    [],
  );

  /* ------------------------------------------------------------- runs */
  const getExperimentRuns = useCallback(
    (experimentId: string) =>
      runs.filter((r) => r.experimentId === experimentId).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)),
    [runs],
  );
  const getLatestRun = useCallback(
    (experimentId: string) => {
      const own = runs.filter((r) => r.experimentId === experimentId);
      return own.reduce<TrainingRun | null>((acc, r) => (!acc || r.createdAt >= acc.createdAt ? r : acc), null);
    },
    [runs],
  );

  const updateRunCheckpoints = useCallback((runId: string, checkpoints: Checkpoint[]) => {
    setRuns((prev) => prev.map((r) => (r.runId === runId ? { ...r, checkpoints } : r)));
  }, []);

  /* --------------------------------------------------------- training */
  const setTrainingConfig = useCallback<AppState['setTrainingConfig']>((key, value) => {
    setTrainingConfigState((prev) => ({ ...prev, [key]: value }));
  }, []);
  const resetTrainingConfig = useCallback(() => setTrainingConfigState(defaultTrainingConfig()), []);
  const setRewardWeight = useCallback<AppState['setRewardWeight']>((key, value) => {
    setRewardWeights((prev) => ({ ...prev, [key]: value }));
  }, []);
  const resetRewardWeights = useCallback(() => setRewardWeights({ ...DEFAULT_REWARD_WEIGHTS }), []);
  const setTargetExperiment = useCallback((id: string | null) => setTargetExperimentId(id), []);

  /* ================================================================ training
     ZW-CORE-ARCHITECTURE-001: every training run is a task in the Core Runtime
     (mock-training engine). The store submits the task, mirrors runtime events
     into the UI `runs` records and keeps the legacy TrainingRun view shape.
     ======================================================================== */
  const runsRef = useRef(runs);
  runsRef.current = runs;
  const experimentsRef = useRef(experimentsView);
  experimentsRef.current = experimentsView;
  /** Runtime run id → UI run id for kind-specific routing of runtime events. */
  const runKindByIdRef = useRef(new Map<string, 'simulation' | 'training' | 'evaluation'>());
  /** True while startTraining is adding its own local run record (sync events are ignored). */
  const addingLocalRunRef = useRef(false);
  /** Extra runtime event handlers (simulation preview animation, mock evaluation progress). */
  const runtimeRunHandlersRef = useRef<Array<(event: RunEvent) => void>>([]);

  /** Map a runtime training-run record into the UI `runs` list (update-in-place by runId). */
  const applyRuntimeTrainingEvent = useCallback(
    (event: RunEvent) => {
      const runId = event.runId;
      if (!runId) return;
      const rec = runtime.getRun(runId);
      if (!rec || rec.kind !== 'training') return;
      // Events emitted synchronously by the store's own submit() call arrive before the
      // local run record is added — skip materialising them here (startTraining adds it).
      const fromLocalSubmit = addingLocalRunRef.current;
      // Training UI-level handlers:
      if (runIdRef.current === runId) {
        if (event.type === 'run.progress' && event.progress) {
          setTrainingUpdate(event.progress.step);
          setTrainingTotalUpdates(event.progress.totalSteps);
        } else if (event.type === 'run.paused') {
          setTrainingStatus('paused');
        } else if (event.type === 'run.resumed') {
          setTrainingStatus('running');
        }
      }
      setRuns((prev) => {
        const idx = prev.findIndex((r) => r.runId === runId);
        const exp = experimentsRef.current.find((e) => e.id === (rec.experimentId ?? '')) ?? null;
        if (idx < 0) {
          if (fromLocalSubmit) return prev;
          // A runtime run created outside this session (e.g. recovered): materialise it.
          return [runtimeRunToUiTrainingRun(runtime, rec, exp), ...prev];
        }
        const cur = prev[idx]!;
        let next: TrainingRun = { ...cur };
        switch (event.type) {
          case 'run.progress': {
            if (event.progress) next = { ...next, currentUpdate: event.progress.step, totalUpdates: event.progress.totalSteps };
            break;
          }
          case 'run.checkpoint': {
            if (event.checkpoint && !cur.checkpoints.some((c) => c.id === event.checkpoint!.id)) {
              const cp: Checkpoint = { id: event.checkpoint.id, label: `Update ${event.checkpoint.update}`, update: event.checkpoint.update, meanReturn: event.checkpoint.meanReturn, preview: true, status: 'candidate' };
              next = { ...next, checkpoints: [...cur.checkpoints, cp].sort((a, b) => a.update - b.update).slice(-12) };
            }
            break;
          }
          case 'run.log': {
            if (event.log) {
              const uiLog = runtimeLogToUi(event.log);
              if (!cur.logs.some((l) => l.id === uiLog.id)) next = { ...next, logs: [...cur.logs, uiLog].slice(-200) };
            }
            break;
          }
          case 'run.paused': {
            next = { ...next, status: 'paused' };
            break;
          }
          case 'run.resumed': {
            next = { ...next, status: 'running' };
            break;
          }
          case 'run.completed': {
            next = { ...next, status: 'completed', finishedAt: event.at, currentUpdate: rec.progress.totalSteps, totalUpdates: rec.progress.totalSteps };
            break;
          }
          case 'run.failed': {
            next = { ...next, status: 'failed', finishedAt: event.at, failureReason: event.error ? `${event.error.code}: ${event.error.message}` : (event.message ?? 'Run failed.') };
            break;
          }
          case 'run.cancelled': {
            next = { ...next, status: 'stopped', finishedAt: event.at };
            break;
          }
          case 'run.cancelling': {
            next = { ...next, status: 'running' }; // UI has no cancelling state; stays running until cancelled
            break;
          }
          default:
            break;
        }
        const copy = [...prev];
        copy[idx] = next;
        return copy;
      });
    },
    [runtime],
  );

  /** Create a run record bound to an experiment and submit it to the Core Runtime. */
  const startTraining = useCallback<AppState['startTraining']>(
    (explicitTarget?: string) => {
      const targetId = explicitTarget ?? targetExperimentId;
      const exp = experimentsView.find((e) => e.id === targetId);
      if (!exp) {
        toast('Select a target experiment first', {
          description: 'Pick an existing draft experiment or create one bound to the current configuration.',
          tone: 'warn',
        });
        return null;
      }
      if (exp.status === 'archived') {
        toast('Target experiment is archived', { description: 'Unarchive it or choose another experiment.', tone: 'warn' });
        return null;
      }
      const total = trainingConfig.maxUpdates;
      const meta: Record<string, unknown> = {
        experimentShortId: exp.shortId,
        trainingConfigSnapshot: { ...trainingConfig },
        environmentSnapshot: { ...envConfig },
        rewardSnapshot: { ...rewardWeights } as TrainingRun['rewardSnapshot'],
        robotId: exp.robotId,
        taskId: exp.task,
        seed: trainingConfig.seed,
        totalUpdates: total,
        origin: 'runtime',
      };
      let rec: RunRecordBase;
      addingLocalRunRef.current = true;
      try {
        rec = runtime.submit(
          {
            kind: 'training',
            experimentId: exp.id,
            robotId: exp.robotId,
            taskId: exp.task,
            training: { ...trainingConfig },
            environment: { ...envConfig },
            rewards: { ...rewardWeights } as Record<string, number>,
          },
          { meta },
        );
      } catch (err) {
        addingLocalRunRef.current = false;
        const msg = err instanceof Error ? err.message : 'Runtime rejected the run.';
        toast('Preview run could not start', { description: msg, tone: 'error' });
        return null;
      }
      addingLocalRunRef.current = false;
      const runId = rec.runId;
      runKindByIdRef.current.set(runId, 'training');
      const now = rec.createdAt;
      const run: TrainingRun = {
        runId,
        experimentId: exp.id,
        status: 'queued',
        createdAt: now,
        startedAt: rec.startedAt,
        finishedAt: null,
        trainingConfigSnapshot: { ...trainingConfig },
        environmentSnapshot: { ...envConfig },
        rewardSnapshot: { ...rewardWeights } as TrainingRun['rewardSnapshot'],
        robotId: exp.robotId,
        taskId: exp.task,
        seed: trainingConfig.seed,
        currentUpdate: 0,
        totalUpdates: total,
        checkpoints: [],
        logs: [
          {
            id: `${runId}-log-0`,
            time: new Date(now).toTimeString().slice(0, 8),
            level: 'info',
            source: 'preview-run',
            message: `Preview run started for ${exp.shortId} (${exp.name}). Mode: MOCK runtime engine (preview only) — no model is trained.`,
          },
        ],
        failureReason: null,
        preview: true,
      };
      runIdRef.current = runId;
      runTargetRef.current = total;
      runStartRef.current = Date.now();
      setRuns((prev) => [run, ...prev]);
      setActiveRunId(runId);
      setTrainingStatus('running');
      setTrainingUpdate(0);
      setTrainingTotalUpdates(total);
      setExperiments((prev) =>
        prev.map((e) =>
          e.id === exp.id
            ? { ...e, updatedAt: now, config: { ...trainingConfig }, env: { ...envConfig }, reward: { ...rewardWeights }, robotId: exp.robotId }
            : e,
        ),
      );
      toast('Preview run started', {
        description: `${runId} bound to ${exp.shortId}. MOCK runtime engine — no model is trained.`,
        tone: 'info',
      });
      return run;
    },
    [targetExperimentId, experimentsView, trainingConfig, envConfig, rewardWeights, toast, runtime],
  );

  const pauseTraining = useCallback(() => {
    const runId = runIdRef.current;
    if (!runId) return;
    try {
      runtime.pause(runId);
    } catch {
      /* illegal transition (e.g. already terminal): ignore */
    }
  }, [runtime]);

  const resumeTraining = useCallback(() => {
    const runId = runIdRef.current;
    if (!runId) return;
    try {
      runtime.resume(runId);
    } catch {
      /* illegal transition: ignore */
    }
  }, [runtime]);

  const stopTraining = useCallback(() => {
    const runId = runIdRef.current;
    runIdRef.current = null;
    runTargetRef.current = null;
    if (runId) {
      void runtime.cancel(runId).catch(() => undefined);
    }
    setActiveRunId(null);
    setTrainingStatus('idle');
    setTrainingUpdate(0);
  }, [runtime]);

  const failRun = useCallback(
    (runId?: string, reason = 'Preview run marked as failed (manual demonstration state).') => {
      const id = runId ?? runIdRef.current;
      if (!id) return;
      try {
        runtime.fail(id, reason);
      } catch {
        /* already terminal: ignore */
      }
      if (runIdRef.current === id) {
        runIdRef.current = null;
        setActiveRunId(null);
        setTrainingStatus('idle');
        setTrainingUpdate(0);
      }
      toast('Run marked as failed (preview)', { description: reason, tone: 'warn' });
    },
    [runtime, toast],
  );

  /* ------------------------------------------------- checkpoint selection */
  const selectCheckpoint = useCallback(
    (id: string) => {
      const runId = activeRunId ?? (runIdRef.current ?? undefined);
      const findRun = runs.find((r) => r.runId === runId) ?? runs.find((r) => r.checkpoints.some((c) => c.id === id));
      if (!findRun) return;
      const next = findRun.checkpoints.map((c) => {
        if (c.id === id) return { ...c, status: 'selected' as const };
        if (c.status === 'selected') return { ...c, status: 'eligible' as const };
        return c;
      });
      updateRunCheckpoints(findRun.runId, next);
      // Keep the experiment's latest checkpoint pointer in sync.
      setExperiments((prev) => {
        const exp = prev.find((e) => e.id === findRun.experimentId);
        if (!exp) return prev;
        const selected = next.find((c) => c.id === id) ?? null;
        return prev.map((e) => (e.id === exp.id ? { ...e, checkpoint: selected } : e));
      });
    },
    [activeRunId, runs, updateRunCheckpoints],
  );

  /** When a preview run finishes: attach generated curve + fixture metrics to the experiment. */
  const updateExperimentFromRun = useCallback(
    (runId: string, exp: Experiment | undefined, total: number) => {
      if (!exp) return;
      const seed = trainingConfig.seed;
      const curve = buildTrainingCurve(seed, total, 720);
      const run = runsRef.current.find((r) => r.runId === runId);
      const cps = run?.checkpoints ?? [];
      const best = cps.reduce<Checkpoint | null>((a, c) => (!a || c.meanReturn > a.meanReturn ? c : a), null);
      setExperiments((prev) =>
        prev.map((e) =>
          e.id === exp.id
            ? {
                ...e,
                updatedAt: new Date().toISOString(),
                checkpoint: best ?? e.checkpoint,
                learningCurve: curve,
                metrics: {
                  ...e.metrics,
                  ...makePreviewMetrics(seed, runId),
                },
              }
            : e,
        ),
      );
    },
    [trainingConfig.seed],
  );

  /* ------------------------------------------------------ P1 runtime role/sync
     Rebuild the UI `runs` list from the runtime mirror (follower sync, takeover):
     runtime-owned runs come from the runtime records; legacy preview fixtures are
     kept as-is. Preserves the `selected` checkpoint status where the checkpoint
     still exists. */
  const rebuildRunsFromRuntime = useCallback(() => {
    setRuns((prev) => {
      const legacy = prev.filter((r) => !isRuntimeTrainingRun(r) && !isRuntimeRunId(r.runId));
      const prevById = new Map(prev.map((r) => [r.runId, r]));
      const expById = new Map(experimentsRef.current.map((e) => [e.id, e]));
      const runtimeUi = runtime
        .listRuns({ kind: 'training' })
        .slice()
        .reverse()
        .map((rec) => {
          const mapped = runtimeRunToUiTrainingRun(runtime, rec, expById.get(rec.experimentId ?? '') ?? null);
          const before = prevById.get(rec.runId);
          if (!before) return mapped;
          const selectedId = before.checkpoints.find((c) => c.status === 'selected')?.id;
          const merged = mapped.checkpoints.map((c) => (c.id === selectedId ? { ...c, status: 'selected' as const } : c));
          return { ...mapped, checkpoints: merged.length > 0 ? merged : mapped.checkpoints, logs: mapped.logs.length >= before.logs.length ? mapped.logs : before.logs };
        });
      return [...legacy, ...runtimeUi];
    });
  }, [runtime]);

  /* --------------------------------------------------------- runtime events
     Single subscription: mirrors runtime events into the UI state for all run
     kinds (training runs update the runs list; simulation/evaluation are wired
     in their own sections below through the same handler). Runtime-level events
     (runId === '') drive the P1 notices/role/sync disclosure. */
  useEffect(() => {
    const unsubscribe = runtime.subscribe((event) => {
      if (!event.runId) {
        if (event.type === 'runtime.persistence-error') {
          setRuntimeNotice({ tone: 'error', title: 'Runtime persistence failed.', message: event.message ?? 'Runtime state is memory-only and may be lost on reload.' });
        } else if (event.type === 'runtime.persistence-ok') {
          setRuntimeNotice({ tone: 'ok', title: 'Runtime persistence recovered.', message: event.message ?? 'Runtime state is saved again.' });
        } else if (event.type === 'runtime.tab-role') {
          const role = (event.data?.role as RuntimeRole | undefined) ?? (runtime.role() === 'leader' ? 'leader' : 'follower');
          setRuntimeRole(role);
          rebuildRunsFromRuntime();
          if (role === 'leader') {
            setRuntimeRecovery({ recoveredRunIds: runtime.snapshot().recoveredRunIds, discardedPersistedState: false });
            setRuntimeNotice({ tone: 'ok', title: 'This tab is now the runtime leader.', message: 'Another tab released the runtime. This tab now owns task execution and persistence.' });
          } else {
            setRuntimeNotice({ tone: 'warn', title: 'Another tab owns the runtime.', message: 'This tab mirrors the runtime read-only. Submit and control runs from the leading tab.' });
            // Active local UI state no longer applies in follower mode.
            runIdRef.current = null;
            simRunIdRef.current = null;
            evalRunIdRef.current = null;
            setTrainingStatus('idle');
            setActiveRunId(null);
            setSimRunning(false);
            setRobotMode('stand');
          }
        } else if (event.type === 'runtime.tab-sync') {
          rebuildRunsFromRuntime();
        } else if (event.type === 'runtime.recovered') {
          // Recovery summary emitted by the runtime during takeover/load.
          const rec = (event.data?.recovered as string[] | undefined) ?? [];
          if (rec.length > 0) setRuntimeRecovery((prev) => ({ ...prev, recoveredRunIds: [...new Set([...prev.recoveredRunIds, ...rec])] }));
        }
        return;
      }
      const kind = runKindByIdRef.current.get(event.runId) ?? runtime.getRun(event.runId)?.kind;
      if (kind === 'training') applyRuntimeTrainingEvent(event);
      // simulation / evaluation handlers are attached via runtimeRunHandlersRef below
      for (const fn of runtimeRunHandlersRef.current) fn(event);
    });
    return () => unsubscribe();
  }, [runtime, applyRuntimeTrainingEvent, rebuildRunsFromRuntime]);

  /* --- training completion side effects (experiment metrics/curve/toast) --- */
  useEffect(() => {
    return runtime.subscribe(
      (event) => {
        if (!event.runId || runtime.getRun(event.runId)?.kind !== 'training') return;
        if (event.type === 'run.completed' && runIdRef.current === event.runId) {
          const runId = event.runId;
          const rec = runtime.getRun(runId);
          const exp = experimentsRef.current.find((e) => e.id === (rec?.experimentId ?? '')) ?? undefined;
          runIdRef.current = null;
          runTargetRef.current = null;
          setTrainingStatus('finished');
          setActiveRunId(null);
          updateExperimentFromRun(runId, exp, rec?.progress.totalSteps ?? trainingConfig.maxUpdates);
          toast('Preview training run complete', {
            description: `${rec?.progress.totalSteps ?? trainingConfig.maxUpdates} updates simulated for ${exp?.shortId ?? 'experiment'} by the MOCK runtime engine. No model was trained.`,
            tone: 'success',
          });
        } else if (event.type === 'run.failed' && runIdRef.current === event.runId) {
          runIdRef.current = null;
          runTargetRef.current = null;
          setActiveRunId(null);
          setTrainingStatus('idle');
          setTrainingUpdate(0);
        } else if (event.type === 'run.cancelled' && runIdRef.current === event.runId) {
          runIdRef.current = null;
          runTargetRef.current = null;
          setActiveRunId(null);
          setTrainingStatus('idle');
          setTrainingUpdate(0);
        }
      },
    );
  }, [runtime, trainingConfig.maxUpdates, updateExperimentFromRun, toast]);

  useEffect(() => {
    if (trainingStatus !== 'finished') return;
    // Auto-select best checkpoint of the most recent completed run if no selection.
    setRuns((prev) => {
      if (prev.length === 0) return prev;
      const latest = prev.reduce<TrainingRun | null>((acc, r) => (!acc || r.createdAt >= acc.createdAt ? r : acc), null);
      if (!latest || latest.checkpoints.length === 0 || latest.checkpoints.some((c) => c.status === 'selected')) return prev;
      const best = latest.checkpoints.reduce((a, b) => (b.meanReturn > a.meanReturn ? b : a), latest.checkpoints[0] as Checkpoint);
      const nextCps = latest.checkpoints.map((c) => (c.id === best.id ? { ...c, status: 'selected' as const } : c));
      return prev.map((r) => (r.runId === latest.runId ? { ...r, checkpoints: nextCps } : r));
    });
  }, [trainingStatus]);
  const checkpoints = useMemo(() => {
    if (activeRunId) {
      return runs.find((r) => r.runId === activeRunId)?.checkpoints ?? [];
    }
    // When idle, show checkpoints of the TARGET experiment's latest run only.
    // With no target selected the checkpoint table is empty (explicit empty state).
    if (!targetExperimentId) return [];
    const latest = runs
      .filter((r) => r.experimentId === targetExperimentId)
      .reduce<TrainingRun | null>((acc, r) => (!acc || r.createdAt >= acc.createdAt ? r : acc), null);
    return latest?.checkpoints ?? [];
  }, [runs, activeRunId, targetExperimentId]);

  const selectedCheckpointId = useMemo(
    () => checkpoints.find((c) => c.status === 'selected')?.id ?? null,
    [checkpoints],
  );

  const getRunProgress = useCallback(
    (runId: string) => {
      const r = runs.find((x) => x.runId === runId);
      if (!r) return null;
      return { update: r.currentUpdate, total: r.totalUpdates };
    },
    [runs],
  );

  const trainingLogs = useMemo(() => {
    const expId = activeRunId ? runs.find((r) => r.runId === activeRunId)?.experimentId : targetExperimentId ?? selectedExperimentId;
    const run = activeRunId
      ? runs.find((r) => r.runId === activeRunId)
      : runs.filter((r) => r.experimentId === expId).reduce<TrainingRun | null>((acc, r) => (!acc || r.createdAt >= acc.createdAt ? r : acc), null);
    return run?.logs ?? [];
  }, [runs, activeRunId, targetExperimentId, selectedExperimentId]);

  const getTrainingLogs = useCallback((limit = 80) => trainingLogs.slice(-limit), [trainingLogs]);

  /* ------------------------------------------------------- simulation */
  const selectJoint = useCallback((name: string) => setSelectedJointName(name), []);

  const setJointAngle = useCallback((name: string, angle: number) => {
    setRobotJoints((prev) =>
      prev.map((j) => (j.name === name ? { ...j, angle: clamp(angle, j.range[0], j.range[1]) } : j)),
    );
  }, []);

  const makeGaitPose = useCallback(
    (step: number, ampScale: number): RobotJoint[] => {
      return robotJointsStatic.map((j, i) => {
        const phase = step * 0.12 + i * 0.55;
        const amp = (j.group === 'left-leg' || j.group === 'right-leg' ? 16 : 4) * ampScale;
        return { ...j, angle: clamp(j.home + Math.sin(phase) * amp, j.range[0], j.range[1]) };
      });
    },
    [robotJointsStatic],
  );

  /** Cancel the active simulation preview run (Play animation) through the runtime. */
  const cancelSimPreviewRun = useCallback(() => {
    const runId = simRunIdRef.current;
    simRunIdRef.current = null;
    if (runId) void runtime.cancel(runId).catch(() => undefined);
  }, [runtime]);

  const resetRobotPose = useCallback(() => {
    cancelSimPreviewRun();
    const physicsRunId = physicsRunIdRef.current;
    if (physicsRunId) {
      physicsRunIdRef.current = null;
      void runtime.cancel(physicsRunId).catch(() => undefined);
    }
    if (simPhysicsRef.current.runId || simPhysicsRef.current.status !== 'idle') {
      setSimPhysics((prev) => ({ ...prev, runId: null, status: 'idle' as const, step: 0, totalSteps: 0, simTime: 0, pelvisPos: null, eulerDeg: null, floorContacts: 0, floorNormalForceN: 0, assistForceN: 0, result: null, error: null, logs: [], balance: null, perturbationActive: false, perturbationForceN: [0, 0, 0] as [number, number, number], freeStand: null, assistApplied: false }));
    }
    simStepRef.current = 0;
    setRobotJoints(initialJoints());
    setRobotMode('stand');
    setSimStep(0);
    setSimRunning(false);
    pushLog('Preview runtime: reference pose restored.');
  }, [cancelSimPreviewRun, pushLog, runtime]);

  const logCounterRef = useRef(0);
  const simSpeedRef = useRef(simSpeed);
  simSpeedRef.current = simSpeed;

  /** Simulation preview events: step progress drives the display pose; completion stops play. */
  useEffect(() => {
    const handler = (event: RunEvent) => {
      if (!event.runId || event.runId !== simRunIdRef.current) return;
      if (event.type === 'run.progress' && event.progress) {
        const step = event.progress.step;
        simStepRef.current = step;
        setSimStep(step);
        setRobotJoints(makeGaitPose(step, 1));
        if (step % 7 === 0) {
          const line = PREVIEW_LOOP[logCounterRef.current % PREVIEW_LOOP.length] ?? PREVIEW_LOOP[0];
          logCounterRef.current += 1;
          if (line) pushLog(line.message, line.level);
        }
      } else if (event.type === 'run.completed' || event.type === 'run.cancelled' || event.type === 'run.failed') {
        if (simRunIdRef.current === event.runId) {
          simRunIdRef.current = null;
          setSimRunning(false);
          setRobotMode('stand');
        }
      }
    };
    runtimeRunHandlersRef.current.push(handler);
    return () => {
      runtimeRunHandlersRef.current = runtimeRunHandlersRef.current.filter((h) => h !== handler);
    };
  }, [makeGaitPose, pushLog, runtime]);

  /* ================= DSH-ZW-REAL-SIMULATION-001 · real physics (MuJoCo) ================= */

  /** Map the runtime simulation result (REAL_PHYSICS_SIMULATION) to the store view. */
  const realPhysicsLogsRef = useRef<LogEntry[]>([]);

  const refreshPhysicsWorker = useCallback<AppState['refreshPhysicsWorker']>(async () => {
    const h = await mujocoBridgeHealth();
    const info: SimPhysicsWorkerInfo = {
      reachable: h.reachable,
      alive: h.workerAlive,
      mujocoVersion: h.mujocoVersion,
      modelLoaded: h.modelLoaded,
      error: h.reachable ? (h.modelError ?? (h.workerAlive ? null : 'MuJoCo worker is not running (bridge reachable, worker down).')) : (h.error ?? 'MuJoCo bridge is not reachable.'),
    };
    if (mountedRef.current) setSimPhysics((prev) => ({ ...prev, worker: info }));
    return info;
  }, []);

  const setSimPhysicsMode = useCallback(
    (mode: 'mock' | 'real') => {
      setSimPhysics((prev) => ({ ...prev, mode, error: mode === 'real' ? prev.error : null }));
      if (mode === 'real') {
        // Stop the mock preview animation when switching to real physics.
        if (simRunIdRef.current) {
          const rid = simRunIdRef.current;
          simRunIdRef.current = null;
          void runtime.cancel(rid).catch(() => undefined);
          setSimRunning(false);
          setRobotMode('stand');
        }
      }
    },
    [runtime],
  );

  const setSimPhysicsScenario = useCallback((scenario: 'stand' | 'drop' | 'free-stand' | 'dynamic-balance') => {
    setSimPhysics((prev) => ({ ...prev, scenario }));
  }, []);

  const setSimDynamicOption = useCallback<AppState['setSimDynamicOption']>((p) => {
    setSimPhysics((prev) => ({
      ...prev,
      sensorNoiseScale: p.noiseScale !== undefined ? Math.max(0, Math.min(6, p.noiseScale)) : prev.sensorNoiseScale,
      sensorLatencyMs: p.latencyMs !== undefined ? Math.max(0, Math.min(250, p.latencyMs)) : prev.sensorLatencyMs,
      sensorSeed: p.seed !== undefined ? Math.max(0, Math.min(1000000, Math.round(p.seed))) : prev.sensorSeed,
      sensorFault: p.fault !== undefined ? p.fault : prev.sensorFault,
      stepping: p.stepping !== undefined ? p.stepping : prev.stepping,
    }));
  }, []);

  const setSimPhysicsPerturbation = useCallback<AppState['setSimPhysicsPerturbation']>((p) => {
    setSimPhysics((prev) => ({
      ...prev,
      perturbationMagN: p.magN !== undefined ? Math.max(0, Math.min(400, p.magN)) : prev.perturbationMagN,
      perturbationDir: p.dir ?? prev.perturbationDir,
      perturbationStartS: p.startS !== undefined ? Math.max(0.2, Math.min(120, p.startS)) : prev.perturbationStartS,
      perturbationDurationS: p.durationS !== undefined ? Math.max(0.01, Math.min(5, p.durationS)) : prev.perturbationDurationS,
    }));
  }, []);

  const startRealPhysics = useCallback<AppState['startRealPhysics']>(
    (opts = {}) => {
      const prevPhysics = simPhysicsRef.current;
      const scenario = opts.scenario ?? prevPhysics.scenario;
      const isFreeStand = scenario === 'free-stand';
      const isDynamic = scenario === 'dynamic-balance';
      const seconds = Math.max(0.5, Math.min(isFreeStand || isDynamic ? 60 : 30, opts.seconds ?? (isFreeStand ? 10 : isDynamic ? 10 : 5)));
      if (physicsRunIdRef.current) {
        const cur = runtime.getRun(physicsRunIdRef.current);
        if (cur && !['completed', 'failed', 'cancelled'].includes(cur.status)) {
          return { ok: false, error: 'A real physics run is already active.' };
        }
      }
      // Stop the mock preview if it happens to be playing.
      if (simRunIdRef.current) {
        const rid = simRunIdRef.current;
        simRunIdRef.current = null;
        void runtime.cancel(rid).catch(() => undefined);
        setSimRunning(false);
      }
      realPhysicsLogsRef.current = [];
      const t0 = Date.now();
      // Free-stand: optional external push (disturbance input) from the UI selection.
      let perturbations: { tStart: number; duration: number; fx: number; fy: number }[] | undefined;
      if ((isFreeStand || isDynamic) && prevPhysics.perturbationMagN > 0) {
        const mag = prevPhysics.perturbationMagN;
        const fx = prevPhysics.perturbationDir === '+x' ? mag : prevPhysics.perturbationDir === '-x' ? -mag : 0;
        const fy = prevPhysics.perturbationDir === '+y' ? mag : prevPhysics.perturbationDir === '-y' ? -mag : 0;
        perturbations = [{ tStart: prevPhysics.perturbationStartS, duration: prevPhysics.perturbationDurationS, fx, fy }];
      }
      try {
        const rec = runtime.submit(
          {
            kind: 'simulation',
            engineId: MUJOCO_ENGINE_ID,
            simulation: {
              robotId: 'zw-h1',
              envId: null,
              env: { ...envConfigRef.current },
              taskId: 'flat-locomotion',
              camera: 'iso',
              zoom: 1,
              showGrid: showGridRef.current,
              showLabels: false,
              seed: 1,
              steps: 10,
              stepIntervalMs: 0,
              physics: {
                mode: 'real-physics',
                scenario,
                seconds,
                controller: scenario === 'drop' ? 'none' : isFreeStand ? 'balance-pd' : isDynamic ? 'dynamic-balance' : 'gantry-pd',
                speed: 1,
                ...(perturbations ? { perturbations } : {}),
                ...(isDynamic
                  ? {
                      stepping: prevPhysics.stepping,
                      sensor: {
                        noiseScale: prevPhysics.sensorNoiseScale,
                        latencyMs: prevPhysics.sensorLatencyMs,
                        seed: prevPhysics.sensorSeed,
                        ...(prevPhysics.sensorFault ? { fault: { type: prevPhysics.sensorFault, tStart: 3, tEnd: 5 } } : {}),
                      },
                    }
                  : {}),
              },
            },
          },
          {
            idempotencyKey: `physics-${scenario}-${t0}-${Math.floor(Math.random() * 1e6)}`,
            meta: { origin: 'real-physics', scenario, seconds, ...(perturbations ? { perturbations } : {}) },
          },
        );
        runKindByIdRef.current.set(rec.runId, 'simulation');
        physicsRunIdRef.current = rec.runId;
        setSimPhysics((prev) => ({
          ...prev,
          mode: 'real',
          scenario,
          runId: rec.runId,
          status: 'queued',
          step: 0,
          totalSteps: rec.progress.totalSteps,
          simTime: 0,
          pelvisPos: null,
          pelvisQuat: null,
          comGT: null,
          eulerDeg: null,
          floorContacts: 0,
          floorNormalForceN: 0,
          assistForceN: 0,
          finite: true,
          result: null,
          error: null,
          logs: [],
          balance: null,
          perturbationActive: false,
          perturbationForceN: [0, 0, 0],
          freeStand: null,
          dynamicBalance: null,
          dynamicBalanceSummary: null,
          assistApplied: false,
        }));
        toast(isDynamic ? 'Dynamic balance run submitted (MuJoCo: synthetic sensors -> estimator -> controller)' : isFreeStand ? 'Free-standing run submitted (MuJoCo, no gantry)' : 'Real physics run submitted (MuJoCo)', {
          description: isDynamic
            ? `DYNAMIC BALANCE · dynamic-balance controller · ${seconds}s sim time · sensor latency ${prevPhysics.sensorLatencyMs} ms, noise x${prevPhysics.sensorNoiseScale}, seed ${prevPhysics.sensorSeed}${prevPhysics.sensorFault ? `, fault ${prevPhysics.sensorFault}` : ''} · stepping ${prevPhysics.stepping ? 'ON' : 'OFF'}${perturbations && perturbations[0] ? ` · push ${perturbations[0].fx || perturbations[0].fy} N at ${perturbations[0].tStart}s` : ' · no perturbation'} · SYNTHETIC_SENSOR + ESTIMATED + REAL_PHYSICS_SIMULATION (not MOCK).`
            : isFreeStand
              ? `FREE STANDING · balance-pd · ${seconds}s sim time${perturbations && perturbations[0] ? ` · push ${perturbations[0].fx || perturbations[0].fy} N at ${perturbations[0].tStart}s` : ' · no perturbation'} · REAL_PHYSICS_SIMULATION (not MOCK).`
              : `${scenario} scenario · ${seconds}s sim time · REAL_PHYSICS_SIMULATION (not MOCK).`,
          tone: 'info',
        });
        return { ok: true, runId: rec.runId };
      } catch (err) {
        const error = err instanceof Error ? err.message : 'Runtime rejected the real physics task.';
        setSimPhysics((prev) => ({ ...prev, status: 'failed', error }));
        return { ok: false, error };
      }
    },
    [runtime, toast],
  );

  const pauseRealPhysics = useCallback(() => {
    const rid = physicsRunIdRef.current;
    if (!rid) return;
    try { runtime.pause(rid); } catch { /* ignore */ }
  }, [runtime]);
  const resumeRealPhysics = useCallback(() => {
    const rid = physicsRunIdRef.current;
    if (!rid) return;
    try { runtime.resume(rid); } catch { /* ignore */ }
  }, [runtime]);
  const cancelRealPhysics = useCallback(() => {
    const rid = physicsRunIdRef.current;
    if (!rid) return;
    void runtime.cancel(rid).catch(() => undefined);
  }, [runtime]);
  const clearRealPhysics = useCallback(() => {
    physicsRunIdRef.current = null;
    setSimPhysics((prev) => ({
      ...prev,
      runId: null,
      status: 'idle',
      step: 0,
      totalSteps: 0,
      simTime: 0,
      pelvisPos: null,
      pelvisQuat: null,
      comGT: null,
      eulerDeg: null,
      floorContacts: 0,
      floorNormalForceN: 0,
      assistForceN: 0,
      result: null,
      error: null,
      logs: [],
      balance: null,
      perturbationActive: false,
      perturbationForceN: [0, 0, 0],
      freeStand: null,
      dynamicBalance: null,
      dynamicBalanceSummary: null,
      assistApplied: false,
    }));
  }, []);

  const showGridRef = useRef(showGrid);
  showGridRef.current = showGrid;

  /** Real physics events for the active MuJoCo run: live state → 3D joints + readouts. */
  useEffect(() => {
    const handler = (event: RunEvent) => {
      const rid = physicsRunIdRef.current;
      if (!event.runId || !rid || event.runId !== rid) return;
      if (event.type === 'run.started' || event.type === 'run.queued') {
        setSimPhysics((prev) => (prev.runId === rid ? { ...prev, status: event.type === 'run.started' ? 'running' : 'queued' } : prev));
        return;
      }
      if (event.type === 'run.paused') {
        setSimPhysics((prev) => (prev.runId === rid ? { ...prev, status: 'paused' } : prev));
        return;
      }
      if (event.type === 'run.resumed') {
        setSimPhysics((prev) => (prev.runId === rid ? { ...prev, status: 'running' } : prev));
        return;
      }
      if (event.type === 'run.cancelling') {
        setSimPhysics((prev) => (prev.runId === rid ? { ...prev, status: 'cancelling' } : prev));
        return;
      }
      if (event.type === 'run.progress' && event.progress) {
        const d = event.data as
          | {
              engine?: string;
              simTime?: number;
              pelvis?: { pos: [number, number, number]; quat?: [number, number, number, number]; eulerDeg: [number, number, number] };
              com?: [number, number, number];
              jointsDeg?: Record<string, number>;
              contacts?: { floor_contacts: number; floor_normal_force_sum: number; ncon: number };
              assistForceN?: [number, number, number];
              balance?: {
                pitch_deg?: number; roll_deg?: number; com?: [number, number, number]; com_dev_x_mm?: number; com_dev_y_mm?: number;
                margin_x_mm?: number; margin_y_mm?: number; in_support?: boolean;
                support?: { contacts?: number } | null;
                controller?: { fallen?: boolean; fall_reason?: string | null; unstable_warn?: boolean; saturated_steps?: number; max_torque_ratio?: number; ankle_torque_nm?: number } | null;
              } | null;
              perturbation?: { active?: boolean; forceN?: [number, number, number] } | null;
              dynamicBalance?: BridgeDynamicBalance | null;
            }
          | undefined;
        const jointsDeg = d?.jointsDeg;
        if (jointsDeg) {
          // Sync the REAL MuJoCo joint state into the shared 3D viewport (not a preset animation).
          setRobotJoints((prev) => prev.map((j) => (typeof jointsDeg[j.name] === 'number' && Number.isFinite(jointsDeg[j.name]) ? { ...j, angle: clamp(jointsDeg[j.name]!, j.range[0], j.range[1]) } : j)));
          setRobotMode('stand');
        }
        setSimStep(event.progress.step);
        simStepRef.current = event.progress.step;
        const assist = d?.assistForceN ? Math.hypot(d.assistForceN[0], d.assistForceN[1], d.assistForceN[2]) : 0;
        const b = d?.balance;
        const dbal = d?.dynamicBalance ?? null;
        const balView: SimBalanceView | null = b
          ? {
              pitchDeg: b.pitch_deg ?? 0,
              rollDeg: b.roll_deg ?? 0,
              comX: b.com?.[0] ?? 0,
              comY: b.com?.[1] ?? 0,
              comDevXmm: b.com_dev_x_mm ?? 0,
              comDevYmm: b.com_dev_y_mm ?? 0,
              supportContacts: b.support?.contacts ?? 0,
              marginXmm: b.margin_x_mm ?? 0,
              marginYmm: b.margin_y_mm ?? 0,
              inSupport: b.in_support === true,
              ankleTorqueNm: b.controller?.ankle_torque_nm ?? 0,
              fallen: b.controller?.fallen === true,
              fallReason: b.controller?.fall_reason ?? null,
              unstableWarn: b.controller?.unstable_warn === true,
              saturatedSteps: b.controller?.saturated_steps ?? 0,
              maxTorqueRatio: b.controller?.max_torque_ratio ?? 0,
            }
          : null;
        const pertForce = d?.perturbation?.forceN ?? [0, 0, 0];
        setSimPhysics((prev) =>
          prev.runId === rid
            ? {
                ...prev,
                status: 'running',
                step: event.progress!.step,
                totalSteps: event.progress!.totalSteps,
                simTime: d?.simTime ?? prev.simTime,
                pelvisPos: d?.pelvis?.pos ?? prev.pelvisPos,
                pelvisQuat: d?.pelvis?.quat ?? prev.pelvisQuat,
                comGT: d?.com ?? prev.comGT,
                eulerDeg: d?.pelvis?.eulerDeg ?? prev.eulerDeg,
                floorContacts: d?.contacts?.floor_contacts ?? prev.floorContacts,
                floorNormalForceN: d?.contacts?.floor_normal_force_sum ?? prev.floorNormalForceN,
                assistForceN: assist,
                balance: balView,
                dynamicBalance: prev.scenario === 'dynamic-balance' ? dbal ?? prev.dynamicBalance : null,
                perturbationActive: d?.perturbation?.active === true,
                perturbationForceN: [pertForce[0] ?? 0, pertForce[1] ?? 0, pertForce[2] ?? 0],
                logs: runtime
                  .getLogs(rid)
                  .slice(-40)
                  .map(runtimeLogToUi),
              }
            : prev,
        );
        return;
      }
      if (event.type === 'run.log') {
        const uiLog = runtime.getLogs(rid).slice(-40).map(runtimeLogToUi);
        setSimPhysics((prev) => (prev.runId === rid ? { ...prev, logs: uiLog } : prev));
        return;
      }
      if (event.type === 'run.completed' || event.type === 'run.cancelled' || event.type === 'run.failed') {
        const status = event.type === 'run.completed' ? 'completed' : event.type === 'run.cancelled' ? 'cancelled' : 'failed';
        const rec = runtime.getRun(rid);
        const res = runtime.getResult(rid);
        const err = event.error?.message ?? rec?.error?.message ?? null;
        const uiLogs = runtime.getLogs(rid).slice(-40).map(runtimeLogToUi);
        const simRes = res && res.kind === 'simulation' ? (res as SimulationResult) : null;
        const physicsRes = simRes?.summary.physics ?? null;
        setSimPhysics((prev) =>
          prev.runId === rid
            ? {
                ...prev,
                status,
                result: simRes ?? prev.result,
                error: event.type === 'run.completed' ? null : err,
                logs: uiLogs,
                finite: err ? /non-finite/i.test(err) ? false : prev.finite : prev.finite,
                freeStand: physicsRes?.freeStand ?? prev.freeStand,
                dynamicBalanceSummary: physicsRes?.dynamicBalance ?? prev.dynamicBalanceSummary,
                assistApplied: physicsRes?.assistApplied === true,
                perturbationActive: false,
                perturbationForceN: [0, 0, 0],
              }
            : prev,
        );
        if (event.type === 'run.completed' && res && res.kind === 'simulation') {
          // Reflect the final MuJoCo pose in the viewport as well.
          const finals = res.summary.finalJointAnglesDeg;
          setRobotJoints((prev) =>
            prev.map((j) => {
              const v = finals[j.name];
              return typeof v === 'number' && Number.isFinite(v) ? { ...j, angle: clamp(v, j.range[0], j.range[1]) } : j;
            }),
          );
        }
        setRobotMode('stand');
        physicsRunIdRef.current = null;
      }
    };
    runtimeRunHandlersRef.current.push(handler);
    return () => {
      runtimeRunHandlersRef.current = runtimeRunHandlersRef.current.filter((h) => h !== handler);
    };
  }, [runtime]);

  const envConfigRef = useRef(envConfig);
  envConfigRef.current = envConfig;

  /** Submit a simulation task for a single manual step (trace + event log; UI step is synchronous). */
  const submitManualSimStep = useCallback(
    (step: number) => {
      try {
        const rec = runtime.submit(
          {
            kind: 'simulation',
            simulation: {
              robotId: 'zw-h1',
              envId: null,
              env: { ...envConfigRef.current },
              taskId: 'flat-locomotion',
              camera: 'iso',
              zoom: 1,
              showGrid: true,
              showLabels: false,
              seed: step,
              steps: 1,
              stepIntervalMs: 0,
            },
          },
          { idempotencyKey: `sim-manual-step-${step}-${Date.now()}` },
        );
        runKindByIdRef.current.set(rec.runId, 'simulation');
      } catch {
        /* runtime unavailable: UI step still executed locally */
      }
    },
    [runtime],
  );

  const stepSimulation = useCallback(() => {
    const next = simStepRef.current + 1;
    simStepRef.current = next;
    setSimStep(next);
    setRobotJoints(makeGaitPose(next, 0.25));
    pushLog(`Preview runtime: manual step executed (step ${next}).`);
    submitManualSimStep(next);
  }, [makeGaitPose, pushLog, submitManualSimStep]);

  /** Start/resume the simulation preview as a runtime task (mock simulation engine). */
  const setSimRunningState = useCallback(
    (v: boolean) => {
      if (v) {
        if (simRunIdRef.current) {
          // Resume a paused simulation task.
          try {
            runtime.resume(simRunIdRef.current);
            setSimRunning(true);
            setRobotMode('walking');
            pushLog('Preview runtime: play started (display animation only).');
          } catch (err) {
            toast('Playback could not resume', {
              description: err instanceof Error ? err.message : 'The runtime rejected the resume.',
              tone: 'warn',
            });
          }
          return;
        }
        try {
          const rec = runtime.submit(
            {
              kind: 'simulation',
              simulation: {
                robotId: 'zw-h1',
                envId: null,
                env: { ...envConfigRef.current },
                taskId: 'flat-locomotion',
                camera: 'iso',
                zoom: 1,
                showGrid: showGrid ? true : false,
                showLabels: showLabels ? true : false,
                seed: simStepRef.current,
                // Long-running display task: paused/reset by the user (schema caps steps at 10000).
                steps: 10000,
                stepIntervalMs: Math.max(40, Math.round(REFERENCE_STEP_MS / simSpeedRef.current)),
              },
            },
            { idempotencyKey: `sim-play-${simStepRef.current}-${Date.now()}` },
          );
          runKindByIdRef.current.set(rec.runId, 'simulation');
          simRunIdRef.current = rec.runId;
          runtime.setStepDelay(rec.runId, Math.max(40, Math.round(REFERENCE_STEP_MS / simSpeedRef.current)));
          setSimRunning(true);
          setRobotMode('walking');
          pushLog('Preview runtime: play started (display animation only).');
        } catch (err) {
          // Do not claim playback started when the runtime rejected the task.
          setSimRunning(false);
          setRobotMode('stand');
          toast('Preview playback could not start', {
            description: err instanceof Error ? err.message : 'The runtime rejected the simulation task.',
            tone: 'error',
          });
        }
      } else {
        setSimRunning(false);
        setRobotMode('stand');
        pushLog('Preview runtime: play stopped.');
        const runId = simRunIdRef.current;
        if (runId) {
          // Pause (not cancel) so Play can resume the same preview task.
          try {
            runtime.pause(runId);
          } catch {
            /* ignore: run may already be terminal or this tab is a follower */
          }
        }
      }
    },
    [pushLog, runtime, showGrid, showLabels, toast],
  );

  /* speed control: update the running simulation task's step delay */
  useEffect(() => {
    const runId = simRunIdRef.current;
    if (runId) runtime.setStepDelay(runId, Math.max(40, Math.round(REFERENCE_STEP_MS / simSpeed)));
  }, [simSpeed, runtime]);

  const resetViewMode = useCallback(() => {
    setCamera('iso');
    setCameraZoom(1);
  }, []);

  /* ------------------------------------------------------- environment */
  const [activeSavedEnvId, setActiveSavedEnvId] = useState<string | null>(null);
  const setEnvConfig = useCallback<AppState['setEnvConfig']>((key, value) => {
    setEnvConfigState((prev) => {
      const next = { ...prev, [key]: value };
      if (key === 'friction' && typeof value === 'number') {
        next.frictionStatic = Math.max(next.frictionStatic, value);
      }
      return next;
    });
    setActiveSavedEnvId(null);
  }, []);

  const envPresetId = useMemo<string | null>(() => {
    for (const p of ENV_PRESETS) {
      const c = presetToConfig(p);
      if (
        c.terrain === envConfig.terrain &&
        Math.abs(c.friction - envConfig.friction) < 1e-6 &&
        Math.abs(c.slopeDeg - envConfig.slopeDeg) < 1e-6 &&
        Math.abs(c.restitution - envConfig.restitution) < 1e-6 &&
        Math.abs(c.gridResolution - envConfig.gridResolution) < 1e-6
      ) {
        return p.id;
      }
    }
    return null;
  }, [envConfig]);

  const applyEnvPreset = useCallback((id: string) => {
    const preset = ENV_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    setEnvConfigState((prev) => ({ ...presetToConfig(preset), randomization: prev.randomization }));
    setActiveSavedEnvId(null);
  }, []);

  const resetEnvironment = useCallback(() => {
    setEnvConfigState(defaultEnvironmentConfig());
    setActiveSavedEnvId(null);
  }, []);

  const saveEnvironmentAs = useCallback<AppState['saveEnvironmentAs']>(
    (name, description) => {
      const trimmed = name.trim();
      if (trimmed.length < 2) return null;
      if (savedEnvironments.some((e) => e.name.toLowerCase() === trimmed.toLowerCase())) return null;
      const saved: SavedEnvironment = {
        id: `env-${Date.now().toString(36)}-${Math.floor(Math.random() * 1000)}`,
        name: trimmed,
        description: description.trim(),
        config: JSON.parse(JSON.stringify(envConfig)) as EnvironmentConfig,
        createdAt: new Date().toISOString(),
      };
      setSavedEnvironments((prev) => [saved, ...prev]);
      return saved;
    },
    [envConfig, savedEnvironments],
  );

  const updateSavedEnvironment = useCallback<AppState['updateSavedEnvironment']>(
    (id, patch) => {
      const target = savedEnvironments.find((e) => e.id === id);
      if (!target) return { ok: false, error: 'Saved environment not found.' };
      const nextName = patch.name !== undefined ? patch.name.trim() : target.name;
      if (nextName.length < 2) return { ok: false, error: 'Name must be at least 2 characters.' };
      if (savedEnvironments.some((e) => e.id !== id && e.name.toLowerCase() === nextName.toLowerCase())) {
        return { ok: false, error: 'A saved environment with this name already exists.' };
      }
      setSavedEnvironments((prev) =>
        prev.map((e) =>
          e.id === id
            ? {
                ...e,
                name: nextName,
                description: patch.description !== undefined ? patch.description.trim() : e.description,
                config: patch.config ? (JSON.parse(JSON.stringify(patch.config)) as EnvironmentConfig) : e.config,
              }
            : e,
        ),
      );
      return { ok: true };
    },
    [savedEnvironments],
  );

  const duplicateSavedEnvironment = useCallback<AppState['duplicateSavedEnvironment']>(
    (id) => {
      const src = savedEnvironments.find((e) => e.id === id);
      if (!src) return null;
      let baseName = `${src.name} copy`;
      let n = 2;
      while (savedEnvironments.some((e) => e.name.toLowerCase() === baseName.toLowerCase())) {
        baseName = `${src.name} copy ${n}`;
        n += 1;
      }
      const copy: SavedEnvironment = {
        id: `env-${Date.now().toString(36)}-${Math.floor(Math.random() * 1000)}`,
        name: baseName,
        description: src.description,
        config: JSON.parse(JSON.stringify(src.config)) as EnvironmentConfig,
        createdAt: new Date().toISOString(),
      };
      setSavedEnvironments((prev) => [copy, ...prev]);
      return copy;
    },
    [savedEnvironments],
  );

  const deleteSavedEnvironment = useCallback((id: string) => {
    setSavedEnvironments((prev) => prev.filter((e) => e.id !== id));
    setActiveSavedEnvId((prev) => (prev === id ? null : prev));
  }, []);

  const applySavedEnvironment = useCallback(
    (id: string) => {
      const env = savedEnvironments.find((e) => e.id === id);
      if (!env) return false;
      setEnvConfigState(JSON.parse(JSON.stringify(env.config)) as EnvironmentConfig);
      setActiveSavedEnvId(id);
      return true;
    },
    [savedEnvironments],
  );

  /* ------------------------------------------------------- evaluation */
  const setEvaluationConfig = useCallback<AppState['setEvaluationConfig']>((key, value) => {
    setEvaluationConfigState((prev) => ({ ...prev, [key]: value }));
  }, []);

  const createEvaluationTask = useCallback<AppState['createEvaluationTask']>(
    (name) => {
      const seeds = parseSeeds(evaluationConfig.seeds);
      if (seeds.length === 0) {
        setEvaluationTaskError('Enter at least one valid integer seed (e.g. 0, 1, 2).');
        return null;
      }
      if (evaluationConfig.episodeCount < 1 || evaluationConfig.episodeCount > 1000) {
        setEvaluationTaskError('Episode count must be between 1 and 1000.');
        return null;
      }
      setEvaluationTaskError(null);
      const task = buildEvaluationTask(
        `eval-${Date.now().toString(36)}`,
        name.trim() || 'Preview evaluation task',
        { ...evaluationConfig, seeds: seeds.join(', ') },
        'not_connected',
      );
      setEvaluationTask(task);
      toast('Evaluation task created (preview)', {
        description: 'Task structure is ready. No evaluation backend is connected, so no results are generated.',
        tone: 'info',
      });
      return task;
    },
    [evaluationConfig, toast],
  );

  const failEvaluationTask = useCallback(
    (reason: string) => {
      setEvaluationTask((prev) => {
        if (!prev) return prev;
        return { ...prev, status: 'failed', error: reason };
      });
      setEvaluationTaskError(reason);
      toast('Evaluation task marked as failed (preview)', { description: reason, tone: 'warn' });
    },
    [toast],
  );

  const rerunEvaluationPreview = useCallback(() => {
    setEvaluationTask((prev) => {
      if (!prev) return prev;
      return { ...prev, status: 'not_connected', error: null };
    });
    setEvaluationTaskError(null);
    toast('Evaluation task reset to Not Connected', {
      description: 'No evaluation backend is attached; no seed results were produced.',
      tone: 'info',
    });
  }, [toast]);

  const clearEvaluationTask = useCallback(() => {
    setEvaluationTask(null);
    setEvaluationTaskError(null);
  }, []);

  /* ------------------------------------------- mock evaluation (runtime) ---
     The evaluation task placeholder above stays "not_connected" (structure
     only). Separately, the user may run a MOCK evaluation through the Core
     Runtime evaluation adapter: deterministic per-seed fixtures, labelled
     MOCK and never presented as a real policy evaluation. */
  useEffect(() => {
    const handler = (event: RunEvent) => {
      if (!event.runId || event.runId !== evalRunIdRef.current) return;
      if (event.type === 'run.progress' && event.progress) {
        setMockEvaluation((prev) => ({ ...prev, status: 'running', step: event.progress!.step, totalSteps: event.progress!.totalSteps }));
      } else if (event.type === 'run.queued') {
        setMockEvaluation((prev) => ({ ...prev, status: 'queued' }));
      } else if (event.type === 'run.started') {
        setMockEvaluation((prev) => ({ ...prev, status: 'running' }));
      } else if (event.type === 'run.paused') {
        setMockEvaluation((prev) => ({ ...prev, status: 'paused' }));
      } else if (event.type === 'run.resumed') {
        setMockEvaluation((prev) => ({ ...prev, status: 'running' }));
      } else if (event.type === 'run.log' && event.log) {
        const uiLog = runtimeLogToUi(event.log);
        setMockEvaluation((prev) => ({ ...prev, logs: [...prev.logs, uiLog].slice(-120) }));
      } else if (event.type === 'run.completed') {
        const result = runtime.getResult(event.runId);
        setMockEvaluation((prev) => ({
          ...prev,
          status: 'completed',
          step: event.progress?.step ?? prev.step,
          totalSteps: event.progress?.totalSteps ?? prev.totalSteps,
          result: result && result.kind === 'evaluation' ? result : prev.result,
        }));
        evalRunIdRef.current = null;
      } else if (event.type === 'run.failed') {
        setMockEvaluation((prev) => ({ ...prev, status: 'failed', error: event.error ? `${event.error.code}: ${event.error.message}` : 'Evaluation failed.' }));
        evalRunIdRef.current = null;
      } else if (event.type === 'run.cancelled') {
        setMockEvaluation((prev) => ({ ...prev, status: 'cancelled', error: 'Cancelled by user.' }));
        evalRunIdRef.current = null;
      } else if (event.type === 'run.cancelling') {
        setMockEvaluation((prev) => ({ ...prev, status: 'cancelling' }));
      }
    };
    runtimeRunHandlersRef.current.push(handler);
    return () => {
      runtimeRunHandlersRef.current = runtimeRunHandlersRef.current.filter((h) => h !== handler);
    };
  }, [runtime]);

  const startMockEvaluation = useCallback<AppState['startMockEvaluation']>(() => {
    if (evalRunIdRef.current) {
      const cur = runtime.getRun(evalRunIdRef.current);
      if (cur && !['completed', 'failed', 'cancelled'].includes(cur.status)) {
        return { ok: false, error: 'A mock evaluation run is already active.' };
      }
    }
    const seeds = parseSeeds(evaluationConfig.seeds);
    if (seeds.length === 0) {
      const error = 'Enter at least one valid integer seed (e.g. 0, 1, 2).';
      setMockEvaluation((prev) => ({ ...prev, error }));
      return { ok: false, error };
    }
    if (evaluationConfig.episodeCount < 1 || evaluationConfig.episodeCount > 1000) {
      const error = 'Episode count must be between 1 and 1000.';
      setMockEvaluation((prev) => ({ ...prev, error }));
      return { ok: false, error };
    }
    try {
      const rec = runtime.submit(
        {
          kind: 'evaluation',
          evaluation: {
            checkpointId: evaluationConfig.checkpointId,
            environmentId: evaluationConfig.environmentId,
            episodeCount: evaluationConfig.episodeCount,
            seeds,
            episodeLengthSeconds: evaluationConfig.episodeLengthSeconds,
          },
          baselineExperimentId: baselineExperimentId || null,
        },
        { meta: { origin: 'runtime', seeds, episodeCount: evaluationConfig.episodeCount } },
      );
      runKindByIdRef.current.set(rec.runId, 'evaluation');
      evalRunIdRef.current = rec.runId;
      // Fast deterministic mock pacing (episodes are cheap fixtures; keep UI responsive).
      runtime.setStepDelay(rec.runId, 40);
      setMockEvaluation({
        runId: rec.runId,
        status: 'queued',
        step: 0,
        totalSteps: rec.progress.totalSteps,
        logs: [],
        result: null,
        error: null,
      });
      toast('Mock evaluation submitted (MOCK)', {
        description: `${seeds.length} seed(s) × ${evaluationConfig.episodeCount} episode(s) — deterministic MOCK fixtures, not a real policy evaluation.`,
        tone: 'info',
      });
      return { ok: true, runId: rec.runId };
    } catch (err) {
      const error = err instanceof Error ? err.message : 'Runtime rejected the evaluation.';
      setMockEvaluation((prev) => ({ ...prev, error }));
      return { ok: false, error };
    }
  }, [evaluationConfig, baselineExperimentId, runtime, toast]);

  const cancelMockEvaluation = useCallback(() => {
    const runId = evalRunIdRef.current;
    if (runId) {
      void runtime.cancel(runId).catch(() => undefined);
    }
  }, [runtime]);

  const clearMockEvaluation = useCallback(() => {
    cancelMockEvaluation();
    evalRunIdRef.current = null;
    setMockEvaluation({ runId: null, status: 'idle', step: 0, totalSteps: 0, logs: [], result: null, error: null });
  }, [cancelMockEvaluation]);

  /* ------------------------------------------------------- runtime info --- */
  const runtimeEngines = useMemo(
    () =>
      runtime.engines().map((c) => {
        const adapter = runtime.listRuns({ kind: c.kind })[0]?.engine;
        return { kind: c.kind, label: c.label, engineId: adapter?.id ?? `mock-${c.kind}`, version: adapter?.version ?? '1.0.0', mock: c.mock };
      }),
    [runtime],
  );
  const dismissRuntimeRecovery = useCallback(() => {
    setRuntimeRecovery({ recoveredRunIds: [], discardedPersistedState: false });
  }, []);
  const dismissRuntimeNotice = useCallback(() => {
    setRuntimeNotice(null);
  }, []);

  /* provider unmount: flush + stop the runtime (active runs stay non-terminal → recovery next start) */
  useEffect(() => {
    return () => {
      void runtime.shutdown().catch(() => undefined);
    };
  }, [runtime]);

  const value = useMemo<AppState>(
    () => ({
      sidebarCollapsed,
      setSidebarCollapsed,
      commandOpen,
      setCommandOpen,
      runtimeRecovery,
      dismissRuntimeRecovery,
      runtimeRole,
      runtimeNotice,
      dismissRuntimeNotice,
      runtimeEngines,
      persistence,
      resetDemoData,
      dismissPersistenceNotice,
      exportPreviewData,
      importPreviewData,
      experiments: experimentsView,
      selectedExperimentId,
      selectExperiment,
      createExperiment,
      duplicateExperiment,
      deleteExperiment,
      archiveExperiment,
      runs,
      getExperimentRuns,
      getLatestRun,
      trainingConfig,
      setTrainingConfig,
      resetTrainingConfig,
      rewardWeights,
      setRewardWeight,
      resetRewardWeights,
      targetExperimentId,
      setTargetExperiment,
      activeRunId,
      trainingStatus,
      trainingUpdate,
      trainingTotalUpdates,
      checkpoints,
      selectedCheckpointId,
      selectCheckpoint,
      startTraining,
      pauseTraining,
      resumeTraining,
      stopTraining,
      failRun,
      getRunProgress,
      getTrainingLogs,
      robotJoints,
      selectedJointName,
      selectJoint,
      setJointAngle,
      resetRobotPose,
      robotMode,
      camera,
      setCamera,
      cameraZoom,
      setCameraZoom,
      resetViewMode,
      showLabels,
      setShowLabels,
      showGrid,
      setShowGrid,
      simRunning,
      setSimRunning: setSimRunningState,
      simStep,
      stepSimulation,
      simSpeed,
      setSimSpeed,
      simPhysics,
      setSimPhysicsMode,
      setSimPhysicsScenario,
      setSimPhysicsPerturbation,
      setSimDynamicOption,
      refreshPhysicsWorker,
      startRealPhysics,
      pauseRealPhysics,
      resumeRealPhysics,
      cancelRealPhysics,
      clearRealPhysics,
      logs,
      pushLog,
      clearLogs,
      dt,
      envConfig,
      setEnvConfig,
      envPresetId,
      applyEnvPreset,
      resetEnvironment,
      savedEnvironments,
      saveEnvironmentAs,
      updateSavedEnvironment,
      duplicateSavedEnvironment,
      deleteSavedEnvironment,
      applySavedEnvironment,
      activeSavedEnvId,
      evaluationConfig,
      setEvaluationConfig,
      evaluationTask,
      evaluationTaskError,
      createEvaluationTask,
      failEvaluationTask,
      rerunEvaluationPreview,
      clearEvaluationTask,
      mockEvaluation,
      startMockEvaluation,
      cancelMockEvaluation,
      clearMockEvaluation,
      baselineExperimentId,
      setBaselineExperiment: setBaselineExperimentId,
      trend,
      toasts,
      toast,
      dismissToast,
    }),
    [
      sidebarCollapsed,
      commandOpen,
      runtimeRecovery,
      dismissRuntimeRecovery,
      runtimeRole,
      runtimeNotice,
      dismissRuntimeNotice,
      runtimeEngines,
      persistence,
      resetDemoData,
      dismissPersistenceNotice,
      experimentsView,
      selectedExperimentId,
      selectExperiment,
      createExperiment,
      duplicateExperiment,
      deleteExperiment,
      archiveExperiment,
      runs,
      getExperimentRuns,
      getLatestRun,
      trainingConfig,
      setTrainingConfig,
      resetTrainingConfig,
      rewardWeights,
      setRewardWeight,
      resetRewardWeights,
      targetExperimentId,
      setTargetExperiment,
      activeRunId,
      trainingStatus,
      trainingUpdate,
      trainingTotalUpdates,
      checkpoints,
      selectedCheckpointId,
      selectCheckpoint,
      startTraining,
      pauseTraining,
      resumeTraining,
      stopTraining,
      failRun,
      getRunProgress,
      getTrainingLogs,
      robotJoints,
      selectedJointName,
      selectJoint,
      setJointAngle,
      resetRobotPose,
      robotMode,
      camera,
      cameraZoom,
      resetViewMode,
      showLabels,
      showGrid,
      simRunning,
      setSimRunningState,
      simStep,
      stepSimulation,
      simSpeed,
      simPhysics,
      setSimPhysicsMode,
      setSimPhysicsScenario,
      setSimPhysicsPerturbation,
      setSimDynamicOption,
      refreshPhysicsWorker,
      startRealPhysics,
      pauseRealPhysics,
      resumeRealPhysics,
      cancelRealPhysics,
      clearRealPhysics,
      logs,
      pushLog,
      clearLogs,
      dt,
      envConfig,
      setEnvConfig,
      envPresetId,
      applyEnvPreset,
      resetEnvironment,
      savedEnvironments,
      saveEnvironmentAs,
      updateSavedEnvironment,
      duplicateSavedEnvironment,
      deleteSavedEnvironment,
      applySavedEnvironment,
      activeSavedEnvId,
      evaluationConfig,
      setEvaluationConfig,
      evaluationTask,
      evaluationTaskError,
      createEvaluationTask,
      failEvaluationTask,
      rerunEvaluationPreview,
      clearEvaluationTask,
      mockEvaluation,
      startMockEvaluation,
      cancelMockEvaluation,
      clearMockEvaluation,
      baselineExperimentId,
      setBaselineExperimentId,
      trend,
      toasts,
      toast,
      dismissToast,
    ],
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

/** Derive deterministic preview metrics for a completed preview run. */
function makePreviewMetrics(seed: number, runId: string): Record<string, number> {
  const hash = `${seed}:${runId}`;
  let h = 2166136261;
  for (let i = 0; i < hash.length; i += 1) {
    h ^= hash.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  const rng = seeded(h);
  const j = (amp: number) => 1 + (rng() - 0.5) * 2 * amp;
  return {
    meanSpeed: 0.62 * j(0.06),
    distance: 9.4 * j(0.06),
    stepSymmetry: 0.91 * j(0.03),
    uprightAngle: 4.2 * j(0.1),
    angularRate: 1.06 * j(0.1),
    fallRate: 0.03 * j(0.18),
    survivalTime: 12.8 * j(0.06),
  };
}

export function useAppState(): AppState {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error('useAppState must be used inside AppStateProvider');
  return ctx;
}

export { createContext };
