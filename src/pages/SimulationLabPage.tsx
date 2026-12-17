import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  ChevronRight,
  CircleDot,
  Cpu,
  Info,
  Layers,
  Play,
  Pause,
  RefreshCw,
  RotateCcw,
  SkipForward,
  SlidersHorizontal,
  Square,
  Terminal,
  Trash2,
  Wind,
} from 'lucide-react';
import { useAppState } from '../lib/store';
import { JOINT_GROUPS, ROBOTS, TERRAINS, getRobot } from '../lib/data';
import { fmtDeg, fmtNumber } from '../lib/format';
import { PageHeader } from '../components/ui/PageHeader';
import { Card, CardBody, CardHead } from '../components/ui/Card';
import { Badge, PreviewBadge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Tabs } from '../components/ui/Tabs';
import { SelectField } from '../components/ui/Field';
import { InlineNote } from '../components/ui/DataDisplay';
import { ProfessionalHumanoidViewport } from '../components/robot/ProfessionalHumanoidViewport';
import { rootPoseFromPelvis, type PhysicsOverlay } from '../lib/physicsSync';
import { CameraPresetButtons } from '../components/robot/ViewportChrome';
import type { H1SceneStats } from '../components/robot/three/h1Scene';
import { clamp } from '../lib/format';

const SIM_SPEEDS = [0.25, 0.5, 1, 2] as const;

export function SimulationLabPage() {
  const navigate = useNavigate();
  const {
    robotJoints,
    selectedJointName,
    selectJoint,
    setJointAngle,
    resetRobotPose,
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
    setSimRunning,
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
    dt,
    logs,
    clearLogs,
    envConfig,
    setEnvConfig,
    savedEnvironments,
    applySavedEnvironment,
    activeSavedEnvId,
    robotMode,
    experiments,
    runs,
  } = useAppState();

  const [jointTab, setJointTab] = useState<'all' | 'legs' | 'arms' | 'torso'>('all');
  const [logFilter, setLogFilter] = useState<'all' | 'info' | 'warn' | 'error'>('all');
  const [stats, setStats] = useState<H1SceneStats | null>(null);

  /* DSH-ZW-REAL-SIMULATION-001: real physics (MuJoCo) worker availability probe.
     Only polls while the Real physics mode is selected — the default MOCK mode does
     not touch the bridge (no network calls, no console noise when it is not running). */
  const realMode = simPhysics.mode === 'real';
  useEffect(() => {
    if (!realMode) return;
    void refreshPhysicsWorker();
    const timer = setInterval(() => {
      void refreshPhysicsWorker();
    }, 4000);
    return () => clearInterval(timer);
  }, [realMode, refreshPhysicsWorker]);

  const physicsRunning = simPhysics.status === 'queued' || simPhysics.status === 'running' || simPhysics.status === 'paused' || simPhysics.status === 'cancelling';
  const workerReady = Boolean(simPhysics.worker && simPhysics.worker.reachable && simPhysics.worker.alive && simPhysics.worker.modelLoaded);
  const physicsResultInfo = simPhysics.result?.summary.physics ?? null;
  const physicsProgressRatio = simPhysics.totalSteps > 0 ? Math.min(1, simPhysics.step / simPhysics.totalSteps) : 0;
  /* DSH-ZW-FREE-STANDING-001 · free-standing scenario helpers */
  const freeStandMode = simPhysics.mode === 'real' && simPhysics.scenario === 'free-stand';
  const freeStand = simPhysics.freeStand;
  const FREE_STAND_PUSH_PRESETS = [0, 50, 100, 150, 200, 300] as const;
  const FREE_STAND_DIRS = ['+x', '-x', '+y', '-y'] as const;
  const freeStandLiveOutcome = simPhysics.balance?.fallen ? 'fallen' : simPhysics.balance ? 'standing' : null;
  /* DSH-ZW-DYNAMIC-BALANCE-001 · dynamic balance scenario helpers */
  const dynBalanceMode = simPhysics.mode === 'real' && simPhysics.scenario === 'dynamic-balance';
  const dyn = simPhysics.dynamicBalance;
  const dynSummary = simPhysics.dynamicBalanceSummary;
  const dynEst = dyn?.estimate ?? null;
  const dynCtl = dyn?.controller ?? null;
  const dynSensor = dyn?.sensor ?? null;
  // P4: MuJoCo pelvis pose (GT) -> GLB root pose; estimate overlay (CoM / CoP / capture point / support / feet).
  const dynRootPose = dynBalanceMode && simPhysics.pelvisPos && simPhysics.pelvisQuat ? rootPoseFromPelvis(simPhysics.pelvisPos, simPhysics.pelvisQuat) : null;
  const dynOverlay: PhysicsOverlay | null = dynBalanceMode && dynEst
    ? {
        com: dynEst.com,
        cop: dynEst.support.cop,
        capturePoint: dynEst.capturePoint,
        support: dynEst.support.polygon,
        feet: dynEst.footPos ?? { left: null, right: null },
        contacts: dynEst.support.contacts,
      }
    : null;
  const physicsStatusLabel: Record<typeof simPhysics.status, string> = {
    idle: 'idle',
    queued: 'queued',
    running: 'running',
    paused: 'paused',
    cancelling: 'cancelling',
    cancelled: 'cancelled',
    completed: 'completed',
    failed: 'failed',
  };

  const selectedJoint = robotJoints.find((j) => j.name === selectedJointName) ?? robotJoints[0];
  const terrain = TERRAINS.find((t) => t.id === envConfig.terrain);
  const activeExperiment = experiments.find((e) => e.status === 'running') ?? null;
  const activeRun = activeExperiment ? runs.find((r) => r.experimentId === activeExperiment.id && (r.status === 'running' || r.status === 'paused')) ?? null : null;
  const simRobotId = activeExperiment?.robotId ?? 'zw-h1';
  const simRobot = getRobot(simRobotId);

  const visibleJoints = useMemo(() => {
    if (jointTab === 'all') return robotJoints;
    if (jointTab === 'legs') return robotJoints.filter((j) => j.group === 'left-leg' || j.group === 'right-leg');
    if (jointTab === 'arms') return robotJoints.filter((j) => j.group === 'left-arm' || j.group === 'right-arm');
    return robotJoints.filter((j) => j.group === 'torso');
  }, [robotJoints, jointTab]);

  const visibleLogs = useMemo(
    () => (logFilter === 'all' ? logs : logs.filter((l) => l.level === logFilter)),
    [logs, logFilter],
  );

  const handleResetView = () => {
    resetViewMode();
  };

  return (
    <div className="zw-page" data-testid="page-simulation">
      <PageHeader
        eyebrow={
          <>
            <span className="zw-eyebrow">Workspace</span>
            <PreviewBadge />
          </>
        }
        title="Simulation Lab"
        description="Inspect the Unitree H1 reference rig, drive individual joints and explore the camera controls — in MOCK preview mode, or run a REAL MuJoCo CPU physics simulation through the local worker bridge."
        actions={
          <>
            <Button variant="outline" icon={<SlidersHorizontal aria-hidden="true" />} onClick={() => navigate('/environment')}>
              Environment Studio
            </Button>
            <Button variant="default" icon={<RotateCcw aria-hidden="true" />} onClick={resetRobotPose} data-testid="reset-pose">
              Reset pose
            </Button>
          </>
        }
      />

      <div className="zw-context-strip zw-mb-3" data-testid="sim-context-strip">
        <span className="zw-context-strip__item">
          <span className="zw-eyebrow">Robot</span>
          <span className="zw-row-flex" style={{ gap: 6 }}>
            <Badge tone="neutral">{simRobot.name}</Badge>
            <span className="zw-muted" style={{ fontSize: 11 }}>
              {simRobot.dof} DoF · {ROBOTS.length} rigs in registry
            </span>
          </span>
        </span>
        <span className="zw-context-strip__item">
          <span className="zw-eyebrow">Environment</span>
          <span className="zw-row-flex" style={{ gap: 6 }}>
            <Badge tone="neutral">{terrain?.name ?? '—'}</Badge>
            <span className="zw-muted" style={{ fontSize: 11 }}>
              μ {fmtNumber(envConfig.friction, 2)} · slope {fmtDeg(envConfig.slopeDeg, 1)}
            </span>
          </span>
        </span>
        <span className="zw-context-strip__item">
          <span className="zw-eyebrow">Active run</span>
          {activeExperiment && activeRun ? (
            <span className="zw-row-flex" style={{ gap: 6 }}>
              <Badge tone="accent">{activeExperiment.shortId}</Badge>
              <span className="zw-mono" style={{ fontSize: 11, color: 'var(--zw-text-3)' }}>
                {activeRun.runId} · update {activeRun.currentUpdate}/{activeRun.totalUpdates}
              </span>
            </span>
          ) : (
            <span className="zw-muted" style={{ fontSize: 12 }}>
              No experiment running — viewport shows reference rig
            </span>
          )}
        </span>
        <span className="zw-muted" style={{ fontSize: 11, marginLeft: 'auto' }}>
          Model switching: select a running experiment in Experiments/Training; registry has {ROBOTS.length} rigs.
        </span>
      </div>

      {/* DSH-ZW-REAL-SIMULATION-001 · engine mode: Mock preview vs Real physics (MuJoCo) */}
      <div className="zw-card zw-mb-3" data-testid="sim-engine-mode" style={{ padding: '10px 14px' }}>
        <div className="zw-row-flex" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="zw-eyebrow">Engine</span>
          <div className="zw-segmented" role="group" aria-label="Simulation engine mode">
            <button
              type="button"
              className="zw-segmented__btn"
              aria-pressed={!realMode}
              onClick={() => setSimPhysicsMode('mock')}
              data-testid="sim-engine-mode-mock"
            >
              Mock preview
            </button>
            <button
              type="button"
              className="zw-segmented__btn"
              aria-pressed={realMode}
              onClick={() => setSimPhysicsMode('real')}
              data-testid="sim-engine-mode-real"
            >
              Real physics · MuJoCo
            </button>
          </div>
          {!realMode ? (
            <Badge tone="preview">MOCK / PREVIEW — deterministic fixtures, no physics</Badge>
          ) : (
            <Badge tone="accent" icon={<Activity aria-hidden="true" />}>
              REAL_PHYSICS_SIMULATION — MuJoCo CPU rigid-body physics
            </Badge>
          )}
          <span className="zw-muted" style={{ fontSize: 11, marginLeft: 'auto' }}>
            {realMode
              ? 'Mock preview controls are replaced by the MuJoCo worker controls below.'
              : 'Switch to Real physics to run MuJoCo through the local worker bridge (127.0.0.1:8787).'}
          </span>
        </div>
      </div>

      <div
        className="zw-grid"
        style={{ gridTemplateColumns: 'minmax(0, 1.6fr) minmax(320px, 1fr)', alignItems: 'start' }}
      >
        {/* Left: viewport + toolbar */}
        <div className="zw-stack" style={{ gap: 12 }}>
          {/* DSH-ZW-REAL-SIMULATION-001 · real physics (MuJoCo) control + state panel */}
          {realMode ? (
            <div className="zw-card" data-testid="sim-physics-panel" style={{ padding: '12px 14px' }}>
              <div className="zw-row-flex" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <Cpu aria-hidden="true" style={{ width: 15, height: 15, color: 'var(--zw-text-3)' }} />
                <strong style={{ fontSize: 12.5 }}>Real physics · MuJoCo worker</strong>
                <span data-testid="sim-physics-status">
                  {workerReady ? (
                    <Badge tone="ok" icon={<CircleDot aria-hidden="true" />}>
                      Worker connected{simPhysics.worker?.mujocoVersion ? ` · MuJoCo ${simPhysics.worker.mujocoVersion}` : ''}
                    </Badge>
                  ) : (
                    <Badge tone="warn">Worker unavailable</Badge>
                  )}
                </span>
                <Badge tone={simPhysics.status === 'failed' ? 'danger' : simPhysics.status === 'completed' ? 'ok' : 'neutral'} data-testid="sim-physics-run-state">
                  {physicsStatusLabel[simPhysics.status]}
                </Badge>
                {simPhysics.runId ? (
                  <span className="zw-mono zw-muted" style={{ fontSize: 10.5 }}>
                    {simPhysics.runId}
                  </span>
                ) : null}
                <div className="zw-toolbar__spacer" />
                <Button variant="ghost" size="sm" icon={<RefreshCw aria-hidden="true" />} onClick={() => void refreshPhysicsWorker()} data-testid="sim-physics-check">
                  Check worker
                </Button>
              </div>

              {!workerReady ? (
                <div className="zw-mt-2" data-testid="sim-physics-unavailable" role="status">
                  <InlineNote icon={<Info aria-hidden="true" />}>
                    <strong>Real physics unavailable.</strong>{' '}
                    {simPhysics.worker?.error ?? 'The MuJoCo worker bridge is not reachable.'} Start the local bridge with{' '}
                    <span className="zw-mono">node simulation/worker_bridge.mjs</span> (requires the project-local{' '}
                    <span className="zw-mono">.venv-mujoco</span> with MuJoCo 3.3.7), then press “Check worker”. No simulation
                    is running and no result is being faked.
                  </InlineNote>
                </div>
              ) : null}

              <div className="zw-row-flex zw-mt-3" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <span className="zw-eyebrow">Scenario</span>
                <SelectField
                  aria-label="Real physics scenario"
                  options={[
                    { value: 'dynamic-balance', label: 'Dynamic balance — SYNTHETIC_SENSOR → estimator → controller (+ recovery stepping)' },
                    { value: 'free-stand', label: 'Free standing — autonomous balance, NO gantry (balance-pd controller)' },
                    { value: 'stand', label: 'Stand (legacy, ASSISTED) — virtual gantry spring-damper' },
                    { value: 'drop', label: 'Drop — free fall + floor impact (no controller)' },
                  ]}
                  value={simPhysics.scenario}
                  onChange={(e) => setSimPhysicsScenario(e.target.value as 'stand' | 'drop' | 'free-stand' | 'dynamic-balance')}
                  disabled={physicsRunning}
                  style={{ height: 28, fontSize: 11.5, minWidth: 380 }}
                  data-testid="sim-physics-scenario"
                />
                {!physicsRunning ? (
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<Play aria-hidden="true" />}
                    onClick={() => {
                      void refreshPhysicsWorker();
                      const res = startRealPhysics({ scenario: simPhysics.scenario, seconds: simPhysics.scenario === 'free-stand' || simPhysics.scenario === 'dynamic-balance' ? 10 : 5 });
                      if (!res.ok && res.error) console.warn('[sim] real physics start rejected:', res.error);
                    }}
                    disabled={!workerReady}
                    data-testid="sim-physics-start"
                  >
                    {simPhysics.scenario === 'free-stand' ? 'Run free standing' : simPhysics.scenario === 'dynamic-balance' ? 'Run dynamic balance' : 'Run real physics'}
                  </Button>
                ) : null}
                {simPhysics.status === 'running' ? (
                  <Button variant="default" size="sm" icon={<Pause aria-hidden="true" />} onClick={pauseRealPhysics} data-testid="sim-physics-pause">
                    Pause
                  </Button>
                ) : null}
                {simPhysics.status === 'paused' ? (
                  <Button variant="primary" size="sm" icon={<Play aria-hidden="true" />} onClick={resumeRealPhysics} data-testid="sim-physics-resume">
                    Resume
                  </Button>
                ) : null}
                {physicsRunning ? (
                  <Button variant="default" size="sm" icon={<Square aria-hidden="true" />} onClick={cancelRealPhysics} data-testid="sim-physics-cancel">
                    Cancel
                  </Button>
                ) : null}
                {simPhysics.status !== 'idle' && !physicsRunning ? (
                  <Button variant="ghost" size="sm" onClick={clearRealPhysics} data-testid="sim-physics-clear">
                    Clear
                  </Button>
                ) : null}
              </div>

              {simPhysics.error ? (
                <div className="zw-mt-2" data-testid="sim-physics-error" role="alert">
                  <InlineNote icon={<Info aria-hidden="true" />}>
                    <strong>Real physics error.</strong> {simPhysics.error} — the task is marked failed; no result was recorded.
                  </InlineNote>
                </div>
              ) : null}

              {/* DSH-ZW-FREE-STANDING-001 · free-standing controller + disturbance input */}
              {simPhysics.scenario === 'free-stand' ? (
                <div className="zw-mt-3" data-testid="sim-free-stand-panel" style={{ borderTop: '1px solid var(--zw-border, rgba(255,255,255,0.08))', paddingTop: 10 }}>
                  <div className="zw-row-flex" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <Badge tone="accent" icon={<Activity aria-hidden="true" />} data-testid="sim-free-stand-mode">
                      FREE STANDING · no gantry · no external support
                    </Badge>
                    <span className="zw-mono" style={{ fontSize: 10.5, color: 'var(--zw-text-3)' }} data-testid="sim-free-stand-controller">
                      controller: balance-pd (PD kp 600/kd 40 + qfrc_bias gravity comp. + ankle CoM/CoP feedback k 1800/kd 550) · assist force = 0 N
                    </span>
                  </div>
                  <div className="zw-row-flex zw-mt-2" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <span className="zw-eyebrow">Disturbance push</span>
                    <SelectField
                      aria-label="Free-standing disturbance magnitude"
                      options={FREE_STAND_PUSH_PRESETS.map((m) => ({ value: String(m), label: m === 0 ? 'None (no push)' : `${m} N for 0.1 s` }))}
                      value={String(simPhysics.perturbationMagN)}
                      onChange={(e) => setSimPhysicsPerturbation({ magN: Number(e.target.value) })}
                      disabled={physicsRunning}
                      style={{ height: 26, fontSize: 11, width: 150 }}
                      data-testid="sim-free-stand-push-mag"
                    />
                    <SelectField
                      aria-label="Free-standing disturbance direction"
                      options={FREE_STAND_DIRS.map((d) => ({ value: d, label: d === '+x' ? '+x (forward, onto toes)' : d === '-x' ? '−x (backward, onto heels)' : d === '+y' ? '+y (lateral left)' : '−y (lateral right)' }))}
                      value={simPhysics.perturbationDir}
                      onChange={(e) => setSimPhysicsPerturbation({ dir: e.target.value as (typeof FREE_STAND_DIRS)[number] })}
                      disabled={physicsRunning}
                      style={{ height: 26, fontSize: 11, width: 180 }}
                      data-testid="sim-free-stand-push-dir"
                    />
                    <span className="zw-muted" style={{ fontSize: 10.5 }}>
                      at t = {simPhysics.perturbationStartS.toFixed(1)} s (external force on pelvis — NOT a support)
                    </span>
                  </div>
                  <div className="zw-row-flex zw-mt-2" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }} data-testid="sim-free-stand-live">
                    <span className="zw-eyebrow">Standing state</span>
                    {simPhysics.runId ? (
                      freeStandLiveOutcome === 'fallen' ? (
                        <Badge tone="danger" data-testid="sim-free-stand-live-outcome">FALLEN — instability detected</Badge>
                      ) : freeStandLiveOutcome === 'standing' ? (
                        <Badge tone={simPhysics.balance?.unstableWarn ? 'warn' : 'ok'} data-testid="sim-free-stand-live-outcome">
                          {simPhysics.balance?.unstableWarn ? 'STANDING (unstable transient detected)' : 'STANDING'}
                        </Badge>
                      ) : (
                        <Badge tone="neutral" data-testid="sim-free-stand-live-outcome">—</Badge>
                      )
                    ) : (
                      <Badge tone="neutral" data-testid="sim-free-stand-live-outcome">idle</Badge>
                    )}
                    <span className="zw-mono" style={{ fontSize: 10.5 }} data-testid="sim-free-stand-perturbation">
                      {simPhysics.perturbationActive
                        ? `PUSH ACTIVE: ${simPhysics.perturbationForceN.map((v) => v.toFixed(0)).join(', ')} N`
                        : simPhysics.perturbationMagN > 0
                          ? `next push: ${simPhysics.perturbationMagN} N ${simPhysics.perturbationDir} at t=${simPhysics.perturbationStartS.toFixed(1)}s`
                          : 'no push configured'}
                    </span>
                  </div>
                  {simPhysics.balance ? (
                    <div className="zw-kv zw-kv--mono zw-mt-2" data-testid="sim-free-stand-telemetry">
                      <span className="zw-kv__key">Attitude (pitch, roll)</span>
                      <span className="zw-kv__val" data-testid="sim-free-stand-attitude">
                        <b>{simPhysics.balance.pitchDeg.toFixed(2)}°</b> pitch · {simPhysics.balance.rollDeg.toFixed(2)}° roll
                      </span>
                      <span className="zw-kv__key">CoM (x, y)</span>
                      <span className="zw-kv__val" data-testid="sim-free-stand-com">
                        {simPhysics.balance.comX.toFixed(4)} , {simPhysics.balance.comY.toFixed(4)} m (dev {simPhysics.balance.comDevXmm.toFixed(1)} / {simPhysics.balance.comDevYmm.toFixed(1)} mm)
                      </span>
                      <span className="zw-kv__key">Support</span>
                      <span className="zw-kv__val" data-testid="sim-free-stand-support">
                        {simPhysics.balance.supportContacts} foot contact(s) · margin x {simPhysics.balance.marginXmm.toFixed(1)} mm · {simPhysics.balance.inSupport ? 'CoM inside support' : 'CoM OUTSIDE support'}
                      </span>
                      <span className="zw-kv__key">Controller</span>
                      <span className="zw-kv__val" data-testid="sim-free-stand-ctrl-state">
                        balance-pd · ankle {simPhysics.balance.ankleTorqueNm.toFixed(1)} N·m · torque ratio {simPhysics.balance.maxTorqueRatio.toFixed(2)} · saturated steps {simPhysics.balance.saturatedSteps} · {simPhysics.balance.fallen ? `fallen (${simPhysics.balance.fallReason ?? '—'})` : 'upright'}
                      </span>
                    </div>
                  ) : (
                    <div className="zw-muted zw-mt-2" style={{ fontSize: 11 }}>
                      Run the free-standing scenario to see controller state, attitude, CoM and support telemetry.
                    </div>
                  )}
                  {freeStand && simPhysics.status === 'completed' ? (
                    <div className="zw-mt-2" data-testid="sim-free-stand-outcome">
                      <Badge tone={freeStand.outcome === 'standing' ? 'ok' : freeStand.outcome === 'fallen' ? 'danger' : 'warn'} data-testid="sim-free-stand-outcome-badge">
                        {freeStand.outcome === 'standing' ? 'STANDING — free-standing success' : freeStand.outcome === 'fallen' ? 'FALLEN — free-standing failed' : 'UNSTABLE — tilted'}
                      </Badge>{' '}
                      <span className="zw-mono" style={{ fontSize: 10.5 }}>
                        stood {freeStand.standTimeS.toFixed(2)} s of {freeStand.simulatedTimeS.toFixed(2)} s · max |pitch| {freeStand.maxAbsPitchDeg.toFixed(2)}° · max |roll| {freeStand.maxAbsRollDeg.toFixed(2)}° · max CoM dev {freeStand.maxComDeviationMm.toFixed(1)} mm · max ankle {freeStand.maxAnkleTorqueNm.toFixed(1)} N·m · saturated {freeStand.saturatedSteps} · assist {freeStand.assistForceN.toFixed(1)} N
                        {freeStand.fell ? ` · fell at ${freeStand.fallTimeS?.toFixed(2)} s (${freeStand.fallReason ?? '—'})` : ''}
                      </span>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* DSH-ZW-DYNAMIC-BALANCE-001 · synthetic sensors + independent estimator + dynamic balance + stepping */}
              {simPhysics.scenario === 'dynamic-balance' ? (
                <div className="zw-mt-3" data-testid="sim-dyn-balance-panel" style={{ borderTop: '1px solid var(--zw-border, rgba(255,255,255,0.08))', paddingTop: 10 }}>
                  <div className="zw-row-flex" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <Badge tone="accent" icon={<Activity aria-hidden="true" />} data-testid="sim-dyn-mode">
                      DYNAMIC BALANCE · SYNTHETIC_SENSOR → ESTIMATOR → CONTROLLER · no gantry · no assist
                    </Badge>
                    <span className="zw-mono" style={{ fontSize: 10.5, color: 'var(--zw-text-3)' }} data-testid="sim-dyn-controller">
                      capture-point ankle feedback k_cp {1200} + PD 600/40 + gravity comp (estimated state) + static feedforward · stepping {simPhysics.stepping ? 'ON' : 'OFF'}
                    </span>
                  </div>
                  <div className="zw-row-flex zw-mt-2" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <span className="zw-eyebrow">Sensor (synthetic)</span>
                    <SelectField
                      aria-label="Dynamic balance sensor latency"
                      options={[{ value: '0', label: '0 ms' }, { value: '20', label: '20 ms' }, { value: '40', label: '40 ms' }, { value: '80', label: '80 ms' }]}
                      value={String(simPhysics.sensorLatencyMs)}
                      onChange={(e) => setSimDynamicOption({ latencyMs: Number(e.target.value) })}
                      disabled={physicsRunning}
                      style={{ height: 26, fontSize: 11, width: 92 }}
                      data-testid="sim-dyn-sensor-latency"
                    />
                    <SelectField
                      aria-label="Dynamic balance sensor noise scale"
                      options={[{ value: '0', label: 'noise ×0' }, { value: '0.5', label: 'noise ×0.5' }, { value: '1', label: 'noise ×1' }, { value: '2', label: 'noise ×2' }, { value: '4', label: 'noise ×4' }]}
                      value={String(simPhysics.sensorNoiseScale)}
                      onChange={(e) => setSimDynamicOption({ noiseScale: Number(e.target.value) })}
                      disabled={physicsRunning}
                      style={{ height: 26, fontSize: 11, width: 104 }}
                      data-testid="sim-dyn-sensor-noise"
                    />
                    <SelectField
                      aria-label="Dynamic balance sensor fault injection"
                      options={[
                        { value: '', label: 'no sensor fault' },
                        { value: 'accel_bias_step', label: 'fault: accel bias step (+4 m/s², 3–5 s)' },
                        { value: 'contact_dropout', label: 'fault: contact dropout (3–5 s)' },
                      ]}
                      value={simPhysics.sensorFault ?? ''}
                      onChange={(e) => setSimDynamicOption({ fault: e.target.value ? (e.target.value as 'accel_bias_step' | 'contact_dropout') : null })}
                      disabled={physicsRunning}
                      style={{ height: 26, fontSize: 11, width: 250 }}
                      data-testid="sim-dyn-sensor-fault"
                    />
                    <label className="zw-row-flex" style={{ gap: 6, alignItems: 'center', fontSize: 11 }} data-testid="sim-dyn-stepping-wrap">
                      <input type="checkbox" checked={simPhysics.stepping} onChange={(e) => setSimDynamicOption({ stepping: e.target.checked })} disabled={physicsRunning} data-testid="sim-dyn-stepping" /> recovery stepping (experimental — default off)
                    </label>
                  </div>
                  <div className="zw-row-flex zw-mt-2" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <span className="zw-eyebrow">Disturbance push</span>
                    <SelectField
                      aria-label="Dynamic balance disturbance magnitude"
                      options={FREE_STAND_PUSH_PRESETS.map((m) => ({ value: String(m), label: m === 0 ? 'None (no push)' : `${m} N for 0.1 s` }))}
                      value={String(simPhysics.perturbationMagN)}
                      onChange={(e) => setSimPhysicsPerturbation({ magN: Number(e.target.value) })}
                      disabled={physicsRunning}
                      style={{ height: 26, fontSize: 11, width: 150 }}
                      data-testid="sim-dyn-push-mag"
                    />
                    <SelectField
                      aria-label="Dynamic balance disturbance direction"
                      options={FREE_STAND_DIRS.map((d) => ({ value: d, label: d }))}
                      value={simPhysics.perturbationDir}
                      onChange={(e) => setSimPhysicsPerturbation({ dir: e.target.value as (typeof FREE_STAND_DIRS)[number] })}
                      disabled={physicsRunning}
                      style={{ height: 26, fontSize: 11, width: 80 }}
                      data-testid="sim-dyn-push-dir"
                    />
                    <span className="zw-muted" style={{ fontSize: 10.5 }}>external force on pelvis at t = {simPhysics.perturbationStartS.toFixed(1)} s — NOT a support</span>
                  </div>
                  <div className="zw-row-flex zw-mt-2" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }} data-testid="sim-dyn-live">
                    <span className="zw-eyebrow">Live</span>
                    {simPhysics.runId ? (
                      (dynCtl?.fallen || dynSummary?.fell) ? (
                        <Badge tone="danger" data-testid="sim-dyn-live-outcome">FALLEN — instability detected</Badge>
                      ) : (dynCtl?.fsm === 'swing') ? (
                        <Badge tone="warn" data-testid="sim-dyn-live-outcome">SWING — stepping ({dynCtl.swingFoot} foot)</Badge>
                      ) : (
                        <Badge tone="ok" data-testid="sim-dyn-live-outcome">STANDING · FSM {dynCtl?.fsm ?? 'double'}</Badge>
                      )
                    ) : (
                      <Badge tone="neutral" data-testid="sim-dyn-live-outcome">idle</Badge>
                    )}
                    <span className="zw-mono" style={{ fontSize: 10.5 }} data-testid="sim-dyn-step-state">
                      steps planned {dyn?.steps.length ?? 0} · step index {dynCtl?.stepIndex ?? 0} · {simPhysics.perturbationActive ? `PUSH ACTIVE ${simPhysics.perturbationForceN.map((v) => v.toFixed(0)).join(', ')} N` : 'no push active'}
                    </span>
                  </div>
                  {dynEst ? (
                    <div className="zw-kv zw-kv--mono zw-mt-2" data-testid="sim-dyn-telemetry">
                      <span className="zw-kv__key">GT · pelvis attitude (roll, pitch, yaw)</span>
                      <span className="zw-kv__val" data-testid="sim-dyn-gt-attitude">
                        {simPhysics.eulerDeg ? simPhysics.eulerDeg.map((v) => v.toFixed(2)).join('° , ') + '°' : '—'} <span style={{ color: 'var(--zw-text-4)' }}>(physical engine — Ground Truth)</span>
                      </span>
                      <span className="zw-kv__key">GT · CoM / pelvis z</span>
                      <span className="zw-kv__val" data-testid="sim-dyn-gt-com">
                        CoM {simPhysics.comGT ? simPhysics.comGT.map((v) => v.toFixed(4)).join(' , ') + ' m' : '—'} · pelvis z {simPhysics.pelvisPos ? simPhysics.pelvisPos[2].toFixed(4) : '—'} m
                      </span>
                      <span className="zw-kv__key">SYNTHETIC_SENSOR · IMU (gyro, accel) · contacts</span>
                      <span className="zw-kv__val" data-testid="sim-dyn-sensor">
                        {dynSensor ? (
                          <>t {dynSensor.t.toFixed(2)} s · gyro [{dynSensor.gyro.map((v) => v.toFixed(2)).join(', ')}] rad/s · accel [{dynSensor.accel.map((v) => v.toFixed(2)).join(', ')}] m/s² · contact L {String(dynSensor.contacts.left)} / R {String(dynSensor.contacts.right)} · force {dynSensor.normalForceN?.toFixed(0) ?? '—'} N{dynSensor.delayed ? ' · delayed' : ''}{dynSensor.fault ? ' · FAULT' : ''} <span style={{ color: 'var(--zw-text-4)' }}>(synthetic — never Ground Truth)</span></>
                        ) : 'waiting for sensor frames…'}
                      </span>
                      <span className="zw-kv__key">ESTIMATE · attitude (roll, pitch) · gyro bias</span>
                      <span className="zw-kv__val" data-testid="sim-dyn-est-attitude">
                        est {dynEst.attitude.roll_deg.toFixed(2)}° / {dynEst.attitude.pitch_deg.toFixed(2)}° · bias [{dynEst.gyroBiasEst.map((v) => v.toFixed(4)).join(', ')}] rad/s (yaw not observable: {String(dynEst.attitude.yaw_observable)}) · quality {dynEst.anomaly.quality} · {dynEst.anomaly.degraded ? `DEGRADED (${dynEst.anomaly.flags.join(', ')})` : 'nominal'}
                      </span>
                      <span className="zw-kv__key">ESTIMATE · CoM, velocity, capture point</span>
                      <span className="zw-kv__val" data-testid="sim-dyn-est-com">
                        CoM [{dynEst.com.map((v) => v.toFixed(4)).join(', ')}] m · v [{dynEst.comVel.map((v) => v.toFixed(3)).join(', ')}] m/s · CP [{dynEst.capturePoint ? dynEst.capturePoint.map((v) => v.toFixed(3)).join(', ') : '—'}] m · ω0 {dynEst.omega0.toFixed(2)}
                      </span>
                      <span className="zw-kv__key">ESTIMATE · support polygon, CoP, feet</span>
                      <span className="zw-kv__val" data-testid="sim-dyn-est-support">
                        support {dynEst.support.mode} · contacts L {String(dynEst.support.contacts.left)} / R {String(dynEst.support.contacts.right)} · polygon {dynEst.support.polygon ? `x [${dynEst.support.polygon.x_min.toFixed(3)}, ${dynEst.support.polygon.x_max.toFixed(3)}] y [${dynEst.support.polygon.y_min.toFixed(3)}, ${dynEst.support.polygon.y_max.toFixed(3)}]` : '—'} · CoP {dynEst.support.cop ? `[${dynEst.support.cop.map((v) => v.toFixed(3)).join(', ')}]` : '—'} · {dynEst.support.in_support ? 'CoM inside' : 'CoM OUTSIDE'}
                      </span>
                      <span className="zw-kv__key">CONTROLLER · FSM, swing, torques</span>
                      <span className="zw-kv__val" data-testid="sim-dyn-ctl">
                        {dynCtl?.fsm ?? '—'} · swing {dynCtl?.swingFoot ?? '—'} · phase {dynCtl?.phase.toFixed(2) ?? '—'} · cp ref {dynCtl?.cpRef ? dynCtl.cpRef.map((v) => v.toFixed(3)).join(', ') : '—'} · ankle L {dynCtl?.ankleTorqueL?.toFixed(1) ?? '—'} / R {dynCtl?.ankleTorqueR?.toFixed(1) ?? '—'} N·m · knee L {dynCtl?.kneeTorqueL?.toFixed(1) ?? '—'} N·m · sat {dynCtl?.saturatedSteps ?? 0} · max ratio {dynCtl?.maxTorqueRatio?.toFixed(2) ?? '—'}
                      </span>
                      <span className="zw-kv__key">ACTUAL RESULT · step records (landing = estimated foot pose)</span>
                      <span className="zw-kv__val" data-testid="sim-dyn-steps">
                        {dyn && dyn.steps.length > 0 ? dyn.steps.map((s) => `#${s.index} ${s.direction} ${s.swingFoot} t=${s.tStart.toFixed(2)}s→${s.tEnd?.toFixed(2) ?? '—'}s plan [${s.plannedXY.map((v) => v.toFixed(2)).join(', ')}] actual [${s.actualXY ? s.actualXY.map((v) => v.toFixed(2)).join(', ') : '—'}] err ${s.landingErrorM !== null ? (s.landingErrorM * 100).toFixed(1) + ' cm' : '—'} lift ${s.swingHeightM !== null ? (s.swingHeightM * 100).toFixed(1) + ' cm' : '—'} contact ${String(s.landedContact)} ${s.success === true ? 'SUCCESS' : s.success === false ? 'FAIL' : 'pending'}`).join(' · ') : 'no steps yet'}
                      </span>
                    </div>
                  ) : (
                    <div className="zw-muted zw-mt-2" style={{ fontSize: 11 }}>Run the dynamic-balance scenario: synthetic sensor frames → independent estimator → controller; the panel shows GT, sensor, estimate, controller state and step records separately.</div>
                  )}
                  {dynSummary && simPhysics.status === 'completed' ? (
                    <div className="zw-mt-2" data-testid="sim-dyn-outcome">
                      <Badge tone={dynSummary.outcome === 'standing' ? 'ok' : dynSummary.outcome === 'fallen' ? 'danger' : 'warn'} data-testid="sim-dyn-outcome-badge">
                        {dynSummary.outcome === 'standing' ? 'STANDING — dynamic balance success' : dynSummary.outcome === 'fallen' ? 'FALLEN — dynamic balance failed' : 'UNSTABLE — tilted'}
                      </Badge>{' '}
                      <span className="zw-mono" style={{ fontSize: 10.5 }}>
                        stood {dynSummary.standTimeS.toFixed(2)} s of {dynSummary.simulatedTimeS.toFixed(2)} s · max |pitch| {dynSummary.maxAbsPitchDeg.toFixed(2)}° · max |roll| {dynSummary.maxAbsRollDeg.toFixed(2)}° · steps {dynSummary.stepsPlanned} planned / {dynSummary.stepsLanded} landed / {dynSummary.stepsSuccess} successful · max landing error {(dynSummary.maxStepLandingErrorM * 100).toFixed(1)} cm · torque ratio {dynSummary.maxTorqueRatio.toFixed(2)} · saturation {(dynSummary.saturatedFraction * 100).toFixed(1)}% · assist {dynSummary.assistForceN.toFixed(1)} N
                        {dynSummary.fell ? ` · fell at ${dynSummary.fallTimeS?.toFixed(2)} s (${dynSummary.fallReason ?? '—'})` : ''}
                      </span>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {simPhysics.runId ? (
                <div className="zw-mt-3">
                  <div style={{ height: 6, borderRadius: 3, background: 'var(--zw-surface-3)', overflow: 'hidden' }}>
                    <div style={{ width: `${Math.round(physicsProgressRatio * 100)}%`, height: '100%', background: 'var(--zw-accent, #6ea8ff)', transition: 'width 80ms linear' }} />
                  </div>
                  <div className="zw-kv zw-kv--mono zw-mt-2" data-testid="sim-physics-progress">
                    <span className="zw-kv__key">Sim time</span>
                    <span className="zw-kv__val">
                      <b data-testid="sim-physics-simtime">{simPhysics.simTime.toFixed(2)}</b> s
                    </span>
                    <span className="zw-kv__key">Physics steps</span>
                    <span className="zw-kv__val">
                      <b data-testid="sim-physics-steps">{simPhysics.step}</b> / {simPhysics.totalSteps} @ 0.002 s
                    </span>
                    <span className="zw-kv__key">Pelvis (x, y, z)</span>
                    <span className="zw-kv__val" data-testid="sim-physics-pelvis">
                      {simPhysics.pelvisPos ? simPhysics.pelvisPos.map((v) => v.toFixed(3)).join(' , ') + ' m' : '—'}
                    </span>
                    <span className="zw-kv__key">Pelvis orientation (roll, pitch, yaw)</span>
                    <span className="zw-kv__val">{simPhysics.eulerDeg ? simPhysics.eulerDeg.map((v) => v.toFixed(1)).join('° , ') + '°' : '—'}</span>
                    <span className="zw-kv__key">Ground contacts (floor)</span>
                    <span className="zw-kv__val" data-testid="sim-physics-contacts">
                      {simPhysics.floorContacts} contact(s)
                    </span>
                    <span className="zw-kv__key">Floor normal force</span>
                    <span className="zw-kv__val" data-testid="sim-physics-floor-force">
                      {simPhysics.floorNormalForceN.toFixed(1)} N
                    </span>
                    <span className="zw-kv__key">{freeStandMode || dynBalanceMode ? 'External assist (gantry)' : 'Virtual gantry assist'}</span>
                    <span className="zw-kv__val" data-testid="sim-physics-assist">
                      {freeStandMode || dynBalanceMode ? `none — ${simPhysics.assistForceN.toFixed(1)} N` : `${simPhysics.assistForceN.toFixed(1)} N`}
                    </span>
                    <span className="zw-kv__key">Numerically finite</span>
                    <span className="zw-kv__val">{simPhysics.finite ? 'yes' : 'NO — numerical anomaly'}</span>
                  </div>
                  <div className="zw-mt-3" style={{ maxHeight: 120, overflowY: 'auto', fontFamily: 'var(--zw-font-mono)', fontSize: 10.5, lineHeight: 1.65 }} data-testid="sim-physics-log" role="log" aria-live="off">
                    {simPhysics.logs.length === 0 ? (
                      <div style={{ color: 'var(--zw-text-4)' }}>No MuJoCo log lines yet.</div>
                    ) : (
                      simPhysics.logs.map((l) => (
                        <div key={l.id} style={{ display: 'flex', gap: 8 }}>
                          <span style={{ color: 'var(--zw-text-4)', flex: 'none' }}>{l.time}</span>
                          <span style={{ color: l.level === 'error' ? 'var(--zw-danger)' : l.level === 'warn' ? 'var(--zw-warn)' : 'var(--zw-text-3)' }}>{l.message}</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              ) : (
                <div className="zw-muted zw-mt-2" style={{ fontSize: 11.5 }}>
                  {simPhysics.scenario === 'free-stand'
                    ? 'No free-standing run yet. Press “Run free standing” — a 10 s MuJoCo simulation with NO gantry and NO external assist: the balance-pd controller keeps the H1 upright; the configured push (if any) is applied at t = ' + simPhysics.perturbationStartS.toFixed(1) + ' s. If the robot falls, the run result reports outcome = fallen and the fall time (nothing is hidden).'
                    : `No real physics run yet. Press “Run real physics” to start a 5 s MuJoCo simulation of the H1 ${simPhysics.scenario === 'stand' ? 'standing pose (legacy assisted)' : 'drop'} through the worker.`}
                </div>
              )}

              {physicsResultInfo && simPhysics.status === 'completed' ? (
                <div className="zw-mt-3" data-testid="sim-physics-result">
                  <InlineNote icon={<Info aria-hidden="true" />}>
                    <strong>REAL_PHYSICS_SIMULATION result.</strong> engine {physicsResultInfo.engine} {physicsResultInfo.mujocoVersion} ·
                    scenario {physicsResultInfo.scenario} · controller {physicsResultInfo.controller} · {physicsResultInfo.steps} steps @{' '}
                    {physicsResultInfo.timestepSeconds} s ({physicsResultInfo.simulatedSeconds} s sim) · floor contacts{' '}
                    {physicsResultInfo.floorContacts} · floor normal force {physicsResultInfo.floorNormalForceSumN.toFixed(1)} N ·
                    final pelvis z {physicsResultInfo.finalPelvisPos[2].toFixed(4)} m · min/max pelvis z{' '}
                    {physicsResultInfo.minPelvisZ.toFixed(3)}/{physicsResultInfo.maxPelvisZ.toFixed(3)} m · max contact force{' '}
                    {physicsResultInfo.maxContactNormalForceN.toFixed(1)} N · max assist {physicsResultInfo.maxAssistForceN.toFixed(1)} N ·{' '}
                    {physicsResultInfo.assistNote}
                    {physicsResultInfo.freeStand ? (
                      <>
                        {' '}
                        <span data-testid="sim-physics-result-outcome">
                          Outcome: <b>{physicsResultInfo.freeStand.outcome}</b>
                          {physicsResultInfo.freeStand.fell ? ` · fell at ${physicsResultInfo.freeStand.fallTimeS?.toFixed(2)} s (${physicsResultInfo.freeStand.fallReason ?? '—'})` : ''} · stood{' '}
                          {physicsResultInfo.freeStand.standTimeS.toFixed(2)} s · max |pitch| {physicsResultInfo.freeStand.maxAbsPitchDeg.toFixed(2)}° · max |roll|{' '}
                          {physicsResultInfo.freeStand.maxAbsRollDeg.toFixed(2)}° · max CoM dev {physicsResultInfo.freeStand.maxComDeviationMm.toFixed(1)} mm · max ankle torque{' '}
                          {physicsResultInfo.freeStand.maxAnkleTorqueNm.toFixed(1)} N·m · saturated steps {physicsResultInfo.freeStand.saturatedSteps} · assist {physicsResultInfo.freeStand.assistForceN.toFixed(1)} N
                          {physicsResultInfo.perturbations && physicsResultInfo.perturbations.length > 0
                            ? ` · perturbation: ${physicsResultInfo.perturbations.map((p) => `${Math.hypot(p.fx, p.fy)} N ${p.fx >= 0 && p.fy >= 0 ? '+' : '-'}x/${p.fy >= 0 ? '+' : '-'}y at t=${p.tStart}s for ${p.duration}s`).join('; ')}`
                            : ' · no perturbation'}
                        </span>
                      </>
                    ) : null}
                    {physicsResultInfo.dynamicBalance ? (
                      <>
                        {' '}
                        <span data-testid="sim-physics-result-outcome">
                          Outcome: <b>{physicsResultInfo.dynamicBalance.outcome}</b>
                          {physicsResultInfo.dynamicBalance.fell ? ` · fell at ${physicsResultInfo.dynamicBalance.fallTimeS?.toFixed(2)} s (${physicsResultInfo.dynamicBalance.fallReason ?? '—'})` : ''} · stood{' '}
                          {physicsResultInfo.dynamicBalance.standTimeS.toFixed(2)} s · steps {physicsResultInfo.dynamicBalance.stepsPlanned} planned / {physicsResultInfo.dynamicBalance.stepsLanded} landed / {physicsResultInfo.dynamicBalance.stepsSuccess} successful · max |pitch|{' '}
                          {physicsResultInfo.dynamicBalance.maxAbsPitchDeg.toFixed(2)}° · max |roll| {physicsResultInfo.dynamicBalance.maxAbsRollDeg.toFixed(2)}° · max landing error {(physicsResultInfo.dynamicBalance.maxStepLandingErrorM * 100).toFixed(1)} cm · torque ratio {physicsResultInfo.dynamicBalance.maxTorqueRatio.toFixed(2)} · assist {physicsResultInfo.dynamicBalance.assistForceN.toFixed(1)} N
                          {physicsResultInfo.sensor ? ` · SYNTHETIC_SENSOR latency ${physicsResultInfo.sensor.latencyMs ?? '—'} ms, noise x${physicsResultInfo.sensor.noiseScale ?? '—'}, seed ${physicsResultInfo.sensor.seed ?? '—'}` : ''}
                        </span>
                      </>
                    ) : null}
                  </InlineNote>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="zw-toolbar" role="toolbar" aria-label="Simulation toolbar" data-testid="sim-toolbar">
            {!realMode ? (
              <>
                <div className="zw-toolbar__group">
                  {simRunning ? (
                    <Button variant="default" size="sm" icon={<Pause aria-hidden="true" />} onClick={() => setSimRunning(false)} data-testid="sim-pause">
                      Pause
                    </Button>
                  ) : (
                    <Button variant="primary" size="sm" icon={<Play aria-hidden="true" />} onClick={() => setSimRunning(true)} data-testid="sim-play">
                      Play preview
                    </Button>
                  )}
                  <Button variant="default" size="sm" icon={<SkipForward aria-hidden="true" />} onClick={stepSimulation} data-testid="sim-step" disabled={simRunning}>
                    Step
                  </Button>
                  <Button variant="ghost" size="sm" icon={<RotateCcw aria-hidden="true" />} onClick={resetRobotPose}>
                    Reset
                  </Button>
                </div>
                <span className="zw-toolbar__divider" aria-hidden="true" />
                <div className="zw-toolbar__group">
                  <span className="zw-eyebrow" style={{ marginRight: 2 }}>
                    Speed
                  </span>
                  {SIM_SPEEDS.map((s) => (
                    <Button
                      key={s}
                      variant="ghost"
                      size="sm"
                      active={simSpeed === s}
                      onClick={() => setSimSpeed(s)}
                      aria-pressed={simSpeed === s}
                    >
                      {s}×
                    </Button>
                  ))}
                </div>
                <span className="zw-toolbar__divider" aria-hidden="true" />
              </>
            ) : (
              <>
                <div className="zw-toolbar__group">
                  <Badge tone="accent" icon={<Activity aria-hidden="true" />}>
                    MuJoCo physics — state comes from the worker, not a preset animation
                  </Badge>
                </div>
                <span className="zw-toolbar__divider" aria-hidden="true" />
              </>
            )}
            <div className="zw-toolbar__group">
              <CameraPresetButtons value={camera} onChange={setCamera} />
            </div>
            <div className="zw-toolbar__spacer" />
            <Badge tone="accent" icon={<CircleDot aria-hidden="true" />}>
              {realMode ? `step ${simPhysics.step}` : `step ${simStep}`}
            </Badge>
            <Badge tone={robotMode === 'walking' ? 'info' : 'neutral'}>{robotMode}</Badge>
          </div>

          <ProfessionalHumanoidViewport
            mode="sim"
            height={540}
            joints={robotJoints}
            camera={camera}
            zoom={cameraZoom}
            onZoomChange={setCameraZoom}
            onCameraChange={setCamera}
            onResetView={handleResetView}
            showGrid={showGrid}
            onToggleGrid={() => setShowGrid(!showGrid)}
            showLabels={showLabels}
            onToggleLabels={() => setShowLabels(!showLabels)}
            env={envConfig}
            selectedJoint={selectedJointName}
            onSelectJoint={selectJoint}
            modelLabel="UNITREE H1 · 19 DoF"
            onStats={setStats}
            rootPose={dynRootPose}
            overlay={dynOverlay}
            testId="sim-viewport"
            topLeft={
              realMode ? (
                <>
                  <Badge tone="accent" icon={<Activity aria-hidden="true" />}>
                    {freeStandMode
                      ? `FREE STANDING · REAL PHYSICS · MuJoCo${simPhysics.worker?.mujocoVersion ? ` ${simPhysics.worker.mujocoVersion}` : ''} · no gantry · physics-computed pose`
                      : dynBalanceMode
                        ? `DYNAMIC BALANCE · SYNTHETIC_SENSOR → ESTIMATOR → CONTROLLER · MuJoCo${simPhysics.worker?.mujocoVersion ? ` ${simPhysics.worker.mujocoVersion}` : ''} · root pose synced`
                        : `REAL PHYSICS · MuJoCo${simPhysics.worker?.mujocoVersion ? ` ${simPhysics.worker.mujocoVersion}` : ''} · physics-computed pose`}
                  </Badge>
                  {freeStandMode && simPhysics.runId ? (
                    <Badge tone={simPhysics.balance?.fallen || freeStand?.fell ? 'danger' : 'ok'} data-testid="sim-viewport-standing">
                      {simPhysics.balance?.fallen || freeStand?.fell ? 'FALLEN' : 'STANDING'}
                    </Badge>
                  ) : null}
                  {dynBalanceMode && simPhysics.runId ? (
                    <Badge tone={dynCtl?.fallen || dynSummary?.fell ? 'danger' : 'ok'} data-testid="sim-viewport-standing">
                      {dynCtl?.fallen || dynSummary?.fell ? 'FALLEN' : dynCtl?.fsm === 'swing' ? 'SWING' : 'STANDING'}
                    </Badge>
                  ) : null}
                  {freeStandMode && (simPhysics.balance?.fallen || freeStand?.fell) ? (
                    <Badge tone="danger" data-testid="sim-viewport-fallen-note">
                      base pose not rendered in 3D — see pelvis/attitude telemetry (pelvis z {simPhysics.pelvisPos ? simPhysics.pelvisPos[2].toFixed(2) : (freeStand?.fallTimeS ? '—' : '—')} m)
                    </Badge>
                  ) : null}
                  <Badge tone="neutral">View: {camera}</Badge>
                </>
              ) : (
                <>
                  <Badge tone="preview">Preview state · not simulated</Badge>
                  <Badge tone="neutral">View: {camera}</Badge>
                </>
              )
            }
            bottomLeft={
              <div className="zw-viewport__readout" data-testid="sim-readout">
                {realMode ? (
                  <>
                    <span>
                      sim t <b>{simPhysics.simTime.toFixed(2)} s</b>
                    </span>
                    <span>
                      step <b>{simPhysics.step}</b>
                    </span>
                    <span>
                      contacts <b>{simPhysics.floorContacts}</b>
                    </span>
                    <span>
                      floor force <b>{simPhysics.floorNormalForceN.toFixed(0)} N</b>
                    </span>
                    {freeStandMode ? (
                      <span>
                        pelvis z <b>{simPhysics.pelvisPos ? simPhysics.pelvisPos[2].toFixed(2) : '—'} m</b> · pitch <b>{simPhysics.balance ? simPhysics.balance.pitchDeg.toFixed(1) : '—'}°</b>
                      </span>
                    ) : null}
                    {dynBalanceMode ? (
                      <span data-testid="sim-viewport-dyn-readout">
                        GT pitch <b>{simPhysics.eulerDeg ? simPhysics.eulerDeg[1].toFixed(1) : '—'}°</b> · est pitch <b>{dynEst ? dynEst.attitude.pitch_deg.toFixed(1) : '—'}°</b> · CP <b>{dynEst?.capturePoint ? dynEst.capturePoint.map((v) => v.toFixed(2)).join(', ') : '—'}</b> · FSM <b>{dynCtl?.fsm ?? '—'}</b>
                      </span>
                    ) : null}
                  </>
                ) : (
                  <>
                    <span>
                      dt <b>{dt.toFixed(3)} s</b>
                    </span>
                    <span>
                      step <b>{simStep}</b>
                    </span>
                    <span>
                      joints <b>{robotJoints.length}</b>
                    </span>
                    <span>
                      terrain <b>{terrain?.name ?? '—'}</b>
                    </span>
                  </>
                )}
              </div>
            }
            bottomRight={
              <div className="zw-segmented zw-segmented--sm" role="group" aria-label="Zoom">
                <button
                  type="button"
                  className="zw-segmented__btn"
                  aria-label="Zoom out"
                  onClick={() => setCameraZoom(Math.max(0.65, Math.round((cameraZoom - 0.1) * 100) / 100))}
                >
                  −
                </button>
                <button
                  type="button"
                  className="zw-segmented__btn"
                  onClick={() => setCameraZoom(1)}
                  aria-label={`Zoom ${Math.round(cameraZoom * 100)} percent, click to reset`}
                >
                  {Math.round(cameraZoom * 100)}%
                </button>
                <button
                  type="button"
                  className="zw-segmented__btn"
                  aria-label="Zoom in"
                  onClick={() => setCameraZoom(Math.min(2.4, Math.round((cameraZoom + 0.1) * 100) / 100))}
                >
                  +
                </button>
              </div>
            }
            className="sim-viewport"
          />

          <div className="zw-grid" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 12 }}>
            <Card>
              <CardHead icon={<SlidersHorizontal aria-hidden="true" />} title="Environment information" meta={<Badge tone="preview">Preview</Badge>} />
              <CardBody>
                <div className="zw-kv zw-kv--mono">
                  <span className="zw-kv__key">Terrain preset</span>
                  <span className="zw-kv__val">{terrain?.name ?? '—'}</span>
                  <span className="zw-kv__key">Friction μ</span>
                  <span className="zw-kv__val">{fmtNumber(envConfig.friction, 2)}</span>
                  <span className="zw-kv__key">Slope</span>
                  <span className="zw-kv__val">{fmtDeg(envConfig.slopeDeg, 1)}</span>
                  <span className="zw-kv__key">Restitution</span>
                  <span className="zw-kv__val">{fmtNumber(envConfig.restitution, 3)}</span>
                  <span className="zw-kv__key">Gravity</span>
                  <span className="zw-kv__val">{fmtNumber(envConfig.gravity, 2)} m/s²</span>
                  <span className="zw-kv__key">Ground size</span>
                  <span className="zw-kv__val">
                    {fmtNumber(envConfig.groundSize, 1)} × {fmtNumber(envConfig.groundSize, 1)} m
                  </span>
                </div>
                <div className="zw-mt-3">
                  <div className="zw-eyebrow zw-mb-2">Scene terrain (quick select)</div>
                  <div className="zw-row-flex" style={{ gap: 6, flexWrap: 'wrap' }} role="group" aria-label="Scene terrain">
                    {TERRAINS.map((t) => (
                      <Button
                        key={t.id}
                        variant={envConfig.terrain === t.id ? 'primary' : 'outline'}
                        size="sm"
                        active={envConfig.terrain === t.id}
                        aria-pressed={envConfig.terrain === t.id}
                        onClick={() => {
                          setEnvConfig('terrain', t.id);
                          if (t.id === 'slopes' && envConfig.slopeDeg === 0) setEnvConfig('slopeDeg', 8);
                          if (t.id === 'tilted' && envConfig.slopeDeg === 0) setEnvConfig('slopeDeg', 12);
                          if (t.id !== 'slopes' && t.id !== 'tilted') setEnvConfig('slopeDeg', 0);
                        }}
                        data-testid={`sim-terrain-${t.id}`}
                      >
                        {t.name}
                      </Button>
                    ))}
                  </div>
                  {savedEnvironments.length > 0 ? (
                    <div className="zw-mt-3">
                      <div className="zw-eyebrow zw-mb-2">Apply saved environment</div>
                      <div className="zw-row-flex" style={{ gap: 6, flexWrap: 'wrap' }}>
                        {savedEnvironments.map((s) => (
                          <Button
                            key={s.id}
                            variant="outline"
                            size="sm"
                            aria-pressed={activeSavedEnvId === s.id}
                            onClick={() => applySavedEnvironment(s.id)}
                            data-testid={`sim-apply-saved-env-${s.id}`}
                          >
                            {s.name}
                          </Button>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  <div className="zw-row-flex" style={{ gap: 8, marginTop: 12 }}>
                    <Button variant="outline" size="sm" onClick={() => navigate('/environment')} iconRight={<ChevronRight aria-hidden="true" />}>
                      Configure environment
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => navigate('/training')} iconRight={<ChevronRight aria-hidden="true" />}>
                      Training Center
                    </Button>
                  </div>
                </div>
              </CardBody>
            </Card>

            <Card>
              <CardHead icon={<Info aria-hidden="true" />} title="Robot summary" meta={<Badge tone="neutral">{simRobot.name}</Badge>} />
              <CardBody>
                <div className="zw-kv zw-kv--mono">
                  <span className="zw-kv__key">Degrees of freedom</span>
                  <span className="zw-kv__val">{simRobot.dof}</span>
                  <span className="zw-kv__key">Actuators</span>
                  <span className="zw-kv__val">{simRobot.actuators}</span>
                  <span className="zw-kv__key">Mass</span>
                  <span className="zw-kv__val">{fmtNumber(simRobot.massKg, 2)} kg</span>
                  <span className="zw-kv__key">Height</span>
                  <span className="zw-kv__val">{fmtNumber(simRobot.heightM, 2)} m</span>
                  <span className="zw-kv__key">3D mesh</span>
                  <span className="zw-kv__val">{simRobot.modelAsset ? `${simRobot.modelAsset.triangles.toLocaleString('en-US')} tris · ${simRobot.modelAsset.meshes} parts` : '—'}</span>
                  <span className="zw-kv__key">Renderer</span>
                  <span className="zw-kv__val">{stats && stats.fps > 0 ? `${stats.fps} fps · load ${stats.loadMs} ms` : '3D scene initialising…'}</span>
                  <span className="zw-kv__key">Selected joint</span>
                  <span className="zw-kv__val">{selectedJoint?.name ?? '—'}</span>
                </div>
                <div className="zw-mt-3">
                  <InlineNote icon={<Info aria-hidden="true" />}>
                    {simRobot.modelAsset
                      ? `3D reference mesh: Unitree H1 (MuJoCo Menagerie, ${simRobot.modelAsset.license}). Geometry, mass and joint limits are read from the MJCF/STL asset — display only, no physics.`
                      : 'Reference rig only. Dimensions are display parameters, not a validated simulator model.'}
                  </InlineNote>
                </div>
              </CardBody>
            </Card>
          </div>
        </div>

        {/* Right: joints + logs */}
        <div className="zw-stack" style={{ gap: 12 }}>
          <div className="zw-panel">
            <div className="zw-panel__head">
              <Cpu aria-hidden="true" style={{ width: 15, height: 15, color: 'var(--zw-text-3)' }} />
              <span className="zw-panel__title">Joint inspector</span>
              <div className="zw-panel__meta">
                <Badge tone="neutral">{robotJoints.length} joints</Badge>
              </div>
            </div>
            <div style={{ padding: '0 8px' }}>
              <Tabs
                ariaLabel="Joint groups"
                value={jointTab}
                onChange={setJointTab}
                items={[
                  { id: 'all', label: 'All' },
                  { id: 'legs', label: 'Legs' },
                  { id: 'arms', label: 'Arms' },
                  { id: 'torso', label: 'Torso' },
                ]}
              />
            </div>
            <div
              style={{ maxHeight: 330, overflowY: 'auto' }}
              role="listbox"
              aria-label="Robot joints"
              data-testid="joint-list"
            >
              {visibleJoints.map((j) => {
                const selected = j.name === selectedJointName;
                const range = j.range[1] - j.range[0];
                const offset = ((j.angle - j.range[0]) / range) * 100;
                const pct = clamp(offset, 0, 100);
                // Bar is centered on the range midpoint: left half = lower bound, right half = upper bound.
                const mid = (j.range[0] + j.range[1]) / 2;
                const halfSpan = Math.max(mid - j.range[0], j.range[1] - mid, 1);
                const startPct = clamp(((Math.min(j.angle, 0) - mid) / halfSpan) * 50 + 50, 0, 100);
                const endPct = clamp(((Math.max(j.angle, 0) - mid) / halfSpan) * 50 + 50, 0, 100);
                const fillWidth = Math.max(1.5, endPct - startPct);
                const negative = j.angle < 0;
                return (
                  <div
                    key={j.name}
                    className={`zw-joint-row${selected ? ' is-selected' : ''}`}
                    role="option"
                    aria-selected={selected}
                    tabIndex={0}
                    onClick={() => selectJoint(j.name)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        selectJoint(j.name);
                      }
                    }}
                    data-testid={`joint-row-${j.name}`}
                  >
                    <span className="zw-joint-row__name">{j.short}</span>
                    <div className="zw-joint-row__bar" aria-hidden="true">
                      <div
                        className={`zw-joint-row__fill${negative ? ' is-negative' : ''}`}
                        style={{ left: `${startPct}%`, width: `${fillWidth}%` }}
                      />
                    </div>
                    <span className="zw-joint-row__value">
                      {j.angle >= 0 ? '+' : ''}
                      {j.angle.toFixed(1)}
                      <span className="zw-joint-row__unit">°</span>
                    </span>
                    <span className="zw-joint-row__limit">
                      {j.range[0]}…{j.range[1]}
                    </span>
                    <span className="zw-sr-only">{pct}% of range</span>
                  </div>
                );
              })}
            </div>
          </div>

          <Card>
            <CardHead
              icon={<Layers aria-hidden="true" />}
              title="Selected joint"
              subtitle={selectedJoint?.name}
              meta={<Badge tone="accent">{selectedJoint?.segment}</Badge>}
            />
            <CardBody>
              {selectedJoint ? (
                <>
                  <div className="zw-row-flex zw-between" style={{ marginBottom: 8 }}>
                    <span className="zw-muted" style={{ fontSize: 12 }}>
                      Target angle
                    </span>
                    <span className="zw-mono" style={{ fontSize: 18, fontWeight: 600 }} data-testid="selected-joint-angle">
                      {selectedJoint.angle >= 0 ? '+' : ''}
                      {selectedJoint.angle.toFixed(1)}°
                    </span>
                  </div>
                  <input
                    type="range"
                    className="zw-range"
                    aria-label={`Set ${selectedJoint.name} angle`}
                    min={selectedJoint.range[0]}
                    max={selectedJoint.range[1]}
                    step={0.1}
                    value={selectedJoint.angle}
                    onChange={(e) => setJointAngle(selectedJoint.name, Number(e.target.value))}
                    style={{ width: '100%', accentColor: 'var(--zw-accent)' }}
                    data-testid="joint-angle-slider"
                  />
                  <div className="zw-row-flex zw-between" style={{ marginTop: 4 }}>
                    <span className="zw-mono" style={{ fontSize: 10, color: 'var(--zw-text-4)' }}>
                      {selectedJoint.range[0]}°
                    </span>
                    <span className="zw-mono" style={{ fontSize: 10, color: 'var(--zw-text-4)' }}>
                      {selectedJoint.range[1]}°
                    </span>
                  </div>
                  <div className="zw-divider" />
                  <div className="zw-kv zw-kv--mono">
                    <span className="zw-kv__key">Home</span>
                    <span className="zw-kv__val">{selectedJoint.home}°</span>
                    <span className="zw-kv__key">Range</span>
                    <span className="zw-kv__val">
                      {selectedJoint.range[0]}° … {selectedJoint.range[1]}°
                    </span>
                    <span className="zw-kv__key">Group</span>
                    <span className="zw-kv__val">{JOINT_GROUPS.find((g) => g.id === selectedJoint.group)?.label}</span>
                  </div>
                  <div className="zw-mt-3" style={{ display: 'flex', gap: 8 }}>
                    <Button variant="default" size="sm" icon={<RotateCcw aria-hidden="true" />} onClick={() => setJointAngle(selectedJoint.name, selectedJoint.home)}>
                      Return to home
                    </Button>
                    <Button variant="ghost" size="sm" icon={<Wind aria-hidden="true" />} onClick={() => setJointAngle(selectedJoint.name, selectedJoint.range[1])}>
                      Upper limit
                    </Button>
                  </div>
                </>
              ) : null}
            </CardBody>
          </Card>

          <div className="zw-panel">
            <div className="zw-panel__head">
              <Terminal aria-hidden="true" style={{ width: 15, height: 15, color: 'var(--zw-text-3)' }} />
              <span className="zw-panel__title">Preview runtime log</span>
              <div className="zw-panel__meta">
                <SelectField
                  aria-label="Filter log level"
                  options={[
                    { value: 'all', label: 'All levels' },
                    { value: 'info', label: 'Info' },
                    { value: 'warn', label: 'Warning' },
                    { value: 'error', label: 'Error' },
                  ]}
                  value={logFilter}
                  onChange={(e) => setLogFilter(e.target.value as typeof logFilter)}
                  style={{ height: 26, fontSize: 11, width: 110 }}
                />
                <Button variant="ghost" size="sm" iconOnly aria-label="Clear log" onClick={clearLogs} icon={<Trash2 aria-hidden="true" />} />
              </div>
            </div>
            <div
              style={{ maxHeight: 190, overflowY: 'auto', padding: '8px 12px', fontFamily: 'var(--zw-font-mono)', fontSize: 10.5, lineHeight: 1.7 }}
              data-testid="runtime-log"
              role="log"
              aria-live="off"
            >
              {visibleLogs.length === 0 ? (
                <div style={{ color: 'var(--zw-text-4)', padding: '10px 0' }}>No entries match this filter.</div>
              ) : (
                visibleLogs.map((l) => (
                  <div key={l.id} style={{ display: 'flex', gap: 8 }}>
                    <span style={{ color: 'var(--zw-text-4)', flex: 'none' }}>{l.time}</span>
                    <span
                      style={{
                        flex: 'none',
                        width: 38,
                        color: l.level === 'warn' ? 'var(--zw-warn)' : l.level === 'error' ? 'var(--zw-danger)' : 'var(--zw-text-4)',
                      }}
                    >
                      {l.level.toUpperCase()}
                    </span>
                    <span style={{ color: l.level === 'warn' ? '#d8b877' : 'var(--zw-text-3)' }}>{l.message}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="zw-mt-4">
        <InlineNote icon={<Info aria-hidden="true" />}>
          {realMode ? (
            <>
              <strong>Real physics viewport (REAL_PHYSICS_SIMULATION).</strong> The Unitree H1 mesh (MuJoCo Menagerie,
              BSD-3-Clause) is rendered in WebGL and its 19 joint nodes follow the <em>MuJoCo-computed</em> joint angles
              streamed by the local worker bridge (Python 3.12 + MuJoCo 3.3.7, CPU rigid-body stepping at 2 ms). The
              <span className="zw-mono"> free-stand</span> scenario runs the <strong>balance-pd controller with NO virtual
              gantry, NO external support and NO equality constraints</strong> — only the robot's own joint torques act
              (an optional <em>disturbance push</em> is an external test force, not a support; it is shown in the panel and the
              result). A fall is detected and reported honestly (outcome = fallen + fall time) — nothing is hidden or
              frozen. The <span className="zw-mono">stand</span> scenario is the <em>legacy assisted</em> mode (documented
              virtual gantry spring-damper) and is NOT a free-standing result. The <span className="zw-mono">drop</span>
              scenario has no controller and no assist — the robot simply falls and hits the floor. This is a physics
              simulation, not a training run and not MOCK/PREVIEW data; no model weights are produced. The 3D mesh itself
              is a separate presentation layer (GLB in WebGL, same as mock mode) — only the pose values come from physics.
            </>
          ) : (
            <>
              <strong>Preview viewport.</strong> The 3D view renders the Unitree H1 reference mesh (MuJoCo Menagerie,
              BSD-3-Clause) in WebGL and rotates its MJCF joint nodes from the same Joint Inspector state. No MuJoCo
              environment, contact model or actuator dynamics exists in this mode; playback is display-only (MOCK/PREVIEW).
              Switch the engine to <em>Real physics · MuJoCo</em> above to run a real rigid-body simulation through the
              local worker bridge. Camera presets are real 3D camera positions (front / side / top / iso) with orbit, pan
              and zoom. <span className="zw-mono">dt = {dt.toFixed(3)} s</span> is a fixed display parameter in mock mode.
            </>
          )}
        </InlineNote>
      </div>
    </div>
  );
}
