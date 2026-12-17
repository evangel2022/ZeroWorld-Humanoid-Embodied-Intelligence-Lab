import { Link, useNavigate } from 'react-router-dom';
import {
  Activity,
  ArrowRight,
  Bot,
  BrainCircuit,
  ChevronRight,
  Cpu,
  FlaskConical,
  Gauge,
  History,
  Info,
  Plus,
  Target,
  TrendingUp,
} from 'lucide-react';
import { useAppState } from '../lib/store';
import { PREVIEW_FLAG, ROBOTS, TASKS, TERRAINS, formatMetricValue, getRobot } from '../lib/data';
import { fmtNumber } from '../lib/format';
import { PageHeader } from '../components/ui/PageHeader';
import { Card, CardBody, CardHead } from '../components/ui/Card';
import { Badge, PreviewBadge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Stat } from '../components/ui/DataDisplay';
import { StatusPill, RunStatusPill } from '../components/ui/StatusPill';
import { LineChart } from '../components/charts/LineChart';
import { Sparkline } from '../components/charts/Sparkline';
import { ProfessionalHumanoidViewport, HUMANOID_MODEL_LABEL } from '../components/robot/ProfessionalHumanoidViewport';
import { InlineNote } from '../components/ui/DataDisplay';

function taskLabel(id: string): string {
  return TASKS.find((t) => t.id === id)?.name ?? id;
}

function terrainLabel(id: string): string {
  return TERRAINS.find((t) => t.id === id)?.name ?? id;
}

export function DashboardPage() {
  const navigate = useNavigate();
  const {
    experiments,
    selectExperiment,
    robotJoints,
    camera,
    setCamera,
    cameraZoom,
    setCameraZoom,
    resetViewMode,
    showGrid,
    setShowGrid,
    showLabels,
    setShowLabels,
    simRunning,
    setSimRunning,
    envConfig,
    trend,
    runs,
    trainingStatus,
    trainingUpdate,
    trainingTotalUpdates,
    baselineExperimentId,
    getLatestRun,
  } = useAppState();

  const completed = experiments.filter((e) => e.status === 'completed');
  const running = experiments.filter((e) => e.status === 'running');
  const failed = experiments.filter((e) => e.status === 'failed');
  const latest = [...experiments].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));

  const baseline = experiments.find((e) => e.id === baselineExperimentId) ?? completed[0] ?? experiments[0];
  const baselineMetrics = baseline?.metrics ?? {};
  const latestRun = runs.reduce<typeof runs[number] | null>((acc, r) => (!acc || r.createdAt > acc.createdAt ? r : acc), null);
  const activeExperiment = experiments.find((e) => e.status === 'running') ?? null;
  const demoRobot = ROBOTS[0]!;
  const simulationRobot = getRobot(activeExperiment?.robotId ?? demoRobot.id);

  const trendLabels = trend.map((d) => d.day);
  const evaluations = trend.map((d) => d.evaluations);
  const meanSpeedSeries = trend.map((d) => d.meanSpeed);
  const fallRateSeries = trend.map((d) => d.fallRate * 100);

  const spark = (metric: 'reward' | 'policyLoss' | 'valueLoss') =>
    baseline?.learningCurve.filter((_, i) => i % 4 === 0).map((c) => c[metric]) ?? [];

  return (
    <div className="zw-page" data-testid="page-dashboard">
      <PageHeader
        eyebrow={
          <>
            <span className="zw-eyebrow">Workspace</span>
            <PreviewBadge />
          </>
        }
        title="Dashboard"
        description="Overview of the ZeroWorld humanoid research workspace — robot reference rig, simulation status, experiment activity and preview metrics."
        actions={
          <>
            <Button variant="default" icon={<History aria-hidden="true" />} onClick={() => navigate('/experiments')}>
              All experiments
            </Button>
            <Button variant="primary" icon={<Plus aria-hidden="true" />} onClick={() => navigate('/experiments?new=1')}>
              New experiment
            </Button>
          </>
        }
      />

      {/* Stat row */}
      <div className="zw-stat-grid zw-mb-3" data-testid="dashboard-stats">
        <Stat
          label="Experiments"
          icon={<FlaskConical aria-hidden="true" />}
          value={experiments.length}
          foot={
            <>
              <Badge tone="ok">{completed.length} completed</Badge>
              <span>{running.length} running</span>
              {failed.length > 0 ? <Badge tone="danger">{failed.length} failed</Badge> : null}
            </>
          }
        />
        <Stat
          label="Robot reference rigs"
          icon={<Bot aria-hidden="true" />}
          value={demoRobot.name}
          unit={`· ${demoRobot.dof} DoF`}
          foot={<span>{ROBOTS.length} reference rigs in registry — preview fixture</span>}
        />
        <Stat
          label="Baseline mean forward speed"
          icon={<Gauge aria-hidden="true" />}
          value={fmtNumber(baselineMetrics.meanSpeed ?? 0, 2)}
          unit="m/s"
          foot={<span>Baseline {baseline?.shortId ?? '—'} · preview fixture</span>}
        />
        <Stat
          label="Baseline fall rate"
          icon={<Target aria-hidden="true" />}
          value={formatMetricValue('fallRate', baselineMetrics.fallRate ?? 0)}
          foot={<span>Lower is better · baseline {baseline?.shortId ?? '—'}</span>}
        />
      </div>

      {/* Active status strip */}
      <div className="zw-status-strip zw-mb-3" data-testid="dashboard-status-strip">
        <div className="zw-status-strip__cell">
          <span className="zw-eyebrow">Training preview</span>
          {trainingStatus === 'running' || trainingStatus === 'paused' ? (
            <span className="zw-row-flex" style={{ gap: 6 }}>
              <Badge tone={trainingStatus === 'running' ? 'accent' : 'warn'}>
                {trainingStatus === 'running' ? 'Running' : 'Paused'}
              </Badge>
              <span className="zw-mono" style={{ fontSize: 12, color: 'var(--zw-text-2)' }}>
                update {trainingUpdate} / {trainingTotalUpdates}
              </span>
            </span>
          ) : (
            <span className="zw-muted" style={{ fontSize: 12 }}>
              No active preview run — open Training Center to start one.
            </span>
          )}
        </div>
        <div className="zw-status-strip__cell">
          <span className="zw-eyebrow">Latest run</span>
          {latestRun ? (
            <span className="zw-row-flex" style={{ gap: 6, minWidth: 0 }}>
              <RunStatusPill status={latestRun.status} />
              <span className="zw-mono" style={{ fontSize: 11, color: 'var(--zw-text-3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {latestRun.runId} · {experiments.find((e) => e.id === latestRun.experimentId)?.shortId ?? latestRun.experimentId}
              </span>
            </span>
          ) : (
            <span className="zw-muted" style={{ fontSize: 12 }}>
              No preview runs yet.
            </span>
          )}
        </div>
        <div className="zw-status-strip__cell">
          <span className="zw-eyebrow">Simulation viewport</span>
          <span className="zw-row-flex" style={{ gap: 6 }}>
            <Badge tone={simRunning ? 'accent' : 'neutral'} icon={<span className={`zw-dot${simRunning ? ' zw-dot--accent zw-dot--pulse' : ''}`} />}>
              {simRunning ? 'Playing preview' : 'Paused'}
            </Badge>
            <span className="zw-muted" style={{ fontSize: 11 }}>
              {simulationRobot.name} · {camera}
            </span>
          </span>
        </div>
      </div>

      {/* Main grid */}
      <div
        className="zw-grid"
        style={{ gridTemplateColumns: 'minmax(0, 1.55fr) minmax(0, 1fr)', alignItems: 'start' }}
      >
        {/* Robot preview + status */}
        <div className="zw-stack zw-gap-3" style={{ gap: 14 }}>
          <Card>
            <CardHead
              icon={<Bot aria-hidden="true" />}
              title="Humanoid robot preview"
              subtitle={`${simulationRobot.name} reference rig · 3D WebGL viewport (${HUMANOID_MODEL_LABEL})`}
              meta={
                <>
                  <Badge tone="preview">Preview</Badge>
                  <Button variant="ghost" size="sm" onClick={() => navigate('/simulation')} iconRight={<ArrowRight aria-hidden="true" />}>
                    Open lab
                  </Button>
                </>
              }
            />
            <CardBody flush>
              <div style={{ padding: 10 }}>
                <ProfessionalHumanoidViewport
                  mode="compact"
                  height={410}
                  joints={robotJoints}
                  camera={camera}
                  zoom={cameraZoom}
                  onZoomChange={setCameraZoom}
                  onCameraChange={setCamera}
                  onResetView={resetViewMode}
                  showGrid={showGrid}
                  onToggleGrid={() => setShowGrid(!showGrid)}
                  showLabels={showLabels}
                  onToggleLabels={() => setShowLabels(!showLabels)}
                  env={envConfig}
                  testId="dashboard-viewport"
                  topLeft={<Badge tone="preview">Preview pose · not simulated</Badge>}
                  bottomLeft={
                    <div className="zw-viewport__readout">
                      <span>
                        dof <b>{simulationRobot.dof}</b>
                      </span>
                      <span>
                        mass <b>{fmtNumber(simulationRobot.massKg, 2)} kg</b>
                      </span>
                      <span>
                        height <b>{fmtNumber(simulationRobot.heightM, 2)} m</b>
                      </span>
                      <span>
                        terrain <b>{terrainLabel(envConfig.terrain)}</b>
                      </span>
                    </div>
                  }
                />
              </div>
            </CardBody>
            <div className="zw-card__foot" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Cpu aria-hidden="true" style={{ width: 13, height: 13 }} />
                {simulationRobot.designation}
              </span>
              <span>Joint limits and dimensions are display parameters only.</span>
            </div>
          </Card>

          <Card>
            <CardHead
              icon={<BrainCircuit aria-hidden="true" />}
              title="Training summary"
              subtitle={`Baseline ${baseline?.shortId ?? '—'} · preview fixture — no training process is attached`}
              meta={
                <>
                  <PreviewBadge />
                  <Button variant="ghost" size="sm" onClick={() => navigate('/training')} iconRight={<ArrowRight aria-hidden="true" />}>
                    Training Center
                  </Button>
                </>
              }
            />
            <CardBody>
              <div className="zw-grid zw-grid--3" style={{ gap: 12 }}>
                <div>
                  <div className="zw-eyebrow" style={{ marginBottom: 6 }}>
                    Mean return · preview fixture
                  </div>
                  <div className="zw-row-flex zw-between">
                    <span className="zw-mono" style={{ fontSize: 20, fontWeight: 600 }}>
                      {fmtNumber(baseline?.learningCurve.at(-1)?.reward ?? 0, 0)}
                    </span>
                    <Sparkline values={spark('reward')} color="var(--zw-chart-1)" ariaLabel="Preview mean return sparkline" />
                  </div>
                </div>
                <div>
                  <div className="zw-eyebrow" style={{ marginBottom: 6 }}>
                    Updates completed
                  </div>
                  <div className="zw-row-flex zw-between">
                    <span className="zw-mono" style={{ fontSize: 20, fontWeight: 600 }}>
                      {baseline?.config.maxUpdates ?? 0}
                    </span>
                    <Sparkline values={spark('valueLoss').map((v) => 1 / (1 + v))} color="var(--zw-chart-2)" ariaLabel="Preview value loss sparkline" />
                  </div>
                </div>
                <div>
                  <div className="zw-eyebrow" style={{ marginBottom: 6 }}>
                    Policy loss · preview
                  </div>
                  <div className="zw-row-flex zw-between">
                    <span className="zw-mono" style={{ fontSize: 20, fontWeight: 600 }}>
                      {fmtNumber(baseline?.learningCurve.at(-1)?.policyLoss ?? 0, 4)}
                    </span>
                    <Sparkline values={spark('policyLoss').map((v) => -v)} color="var(--zw-chart-4)" ariaLabel="Preview policy loss sparkline" />
                  </div>
                </div>
              </div>
              <div className="zw-divider" />
              <InlineNote icon={<Info aria-hidden="true" />}>
                <strong>Preview fixture.</strong> These summaries illustrate the intended layout from the selected baseline
                experiment. Real training metrics will populate this panel once the training system is implemented.
              </InlineNote>
            </CardBody>
          </Card>
        </div>

        {/* Right column */}
        <div className="zw-stack" style={{ gap: 14 }}>
          {/* Simulation status */}
          <Card>
            <CardHead
              icon={<Activity aria-hidden="true" />}
              title="Simulation status"
              meta={<Badge tone={simRunning ? 'accent' : 'neutral'} icon={<span className={`zw-dot${simRunning ? ' zw-dot--accent zw-dot--pulse' : ''}`} />}>{simRunning ? 'Playing' : 'Paused'}</Badge>}
            />
            <CardBody>
              <div className="zw-kv">
                <span className="zw-kv__key">Engine</span>
                <span className="zw-kv__val">
                  <span className="zw-row-flex" style={{ gap: 6, flexWrap: 'wrap' }} data-testid="dashboard-engine-status">
                    <Badge tone="preview">MOCK runtime</Badge>
                    <Badge tone="warn">Not attached</Badge>
                  </span>
                </span>
                <span className="zw-kv__key">Viewport</span>
                <span className="zw-kv__val">Preview state · 3D WebGL (Unitree H1)</span>
                <span className="zw-kv__key">Camera</span>
                <span className="zw-kv__val zw-mono">
                  {camera} · {cameraZoom.toFixed(2)}×
                </span>
                <span className="zw-kv__key">Active terrain</span>
                <span className="zw-kv__val">{terrainLabel(envConfig.terrain)}</span>
                <span className="zw-kv__key">Training preview</span>
                <span className="zw-kv__val">
                  {trainingStatus === 'idle' ? (
                    <Badge tone="neutral">Idle</Badge>
                  ) : (
                    <Badge tone={trainingStatus === 'running' ? 'accent' : trainingStatus === 'paused' ? 'warn' : 'ok'}>
                      {trainingStatus} · update {trainingUpdate}/{trainingTotalUpdates}
                    </Badge>
                  )}
                </span>
              </div>
              <div className="zw-mt-3" style={{ display: 'flex', gap: 8 }}>
                <Button
                  variant={simRunning ? 'default' : 'primary'}
                  size="sm"
                  icon={<Activity aria-hidden="true" />}
                  onClick={() => setSimRunning(!simRunning)}
                >
                  {simRunning ? 'Pause preview' : 'Play preview'}
                </Button>
                <Button variant="outline" size="sm" onClick={() => navigate('/simulation')}>
                  Open Simulation Lab
                </Button>
              </div>
              <div className="zw-mt-3">
                <InlineNote icon={<Info aria-hidden="true" />}>
                  Playback animates a display-only joint sweep. No physics is simulated.
                </InlineNote>
              </div>
            </CardBody>
          </Card>

          {/* Experiment overview */}
          <Card>
            <CardHead
              icon={<FlaskConical aria-hidden="true" />}
              title="Experiment overview"
              meta={
                <Button variant="ghost" size="sm" onClick={() => navigate('/experiments')} iconRight={<ArrowRight aria-hidden="true" />}>
                  View all
                </Button>
              }
            />
            <CardBody flush>
              {latest.slice(0, 5).map((exp) => {
                const latestRunOf = getLatestRun(exp.id);
                return (
                  <div
                    key={exp.id}
                    className="zw-row zw-row--interactive"
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      selectExperiment(exp.id);
                      navigate(`/experiments/${exp.id}`);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        selectExperiment(exp.id);
                        navigate(`/experiments/${exp.id}`);
                      }
                    }}
                  >
                    <div className="zw-row__main">
                      <div className="zw-row__title">
                        <span className="zw-mono" style={{ color: 'var(--zw-text-3)', fontSize: 11, marginRight: 8 }}>
                          {exp.shortId}
                        </span>
                        {exp.name}
                      </div>
                      <div className="zw-row__sub">
                        <span>{taskLabel(exp.task)}</span>
                        <span>·</span>
                        <span>{latestRunOf ? `${latestRunOf.runId}` : 'No runs yet'}</span>
                      </div>
                    </div>
                    <div className="zw-row__aside">
                      {latestRunOf ? <RunStatusPill status={latestRunOf.status} /> : null}
                      <StatusPill status={exp.status} />
                      <ChevronRight aria-hidden="true" style={{ width: 14, height: 14, color: 'var(--zw-text-4)' }} />
                    </div>
                  </div>
                );
              })}
            </CardBody>
          </Card>
        </div>
      </div>

      {/* Charts row */}
      <div className="zw-grid zw-mt-4" style={{ gridTemplateColumns: 'minmax(0, 1.55fr) minmax(0, 1fr)', alignItems: 'start' }}>
        <Card>
          <CardHead
            icon={<TrendingUp aria-hidden="true" />}
            title="Evaluation activity trend"
            subtitle="Preview fixture · 28-day window"
            meta={<PreviewBadge />}
          />
          <CardBody>
            <LineChart
              ariaLabel="Preview evaluation activity — evaluations per day and mean forward speed"
              labels={trendLabels}
              xTickCount={7}
              height={230}
              series={[
                { id: 'evals', label: 'Evaluations / day', color: 'var(--zw-chart-1)', values: evaluations, showArea: true },
                { id: 'speed', label: 'Mean forward speed (m/s)', color: 'var(--zw-chart-2)', values: meanSpeedSeries, showArea: false },
                { id: 'fall', label: 'Fall rate (%)', color: 'var(--zw-chart-5)', values: fallRateSeries, showArea: false },
              ]}
            />
          </CardBody>
        </Card>

        <Card>
          <CardHead icon={<Activity aria-hidden="true" />} title="Recent experiments" subtitle="Latest activity" />
          <CardBody flush>
            {latest.slice(0, 6).map((exp) => {
              const latestRunOf = getLatestRun(exp.id);
              return (
                <Link
                  key={exp.id}
                  to={`/experiments/${exp.id}`}
                  className="zw-row zw-row--interactive"
                  style={{ color: 'inherit' }}
                  onClick={() => selectExperiment(exp.id)}
                >
                  <span className={`zw-dot ${exp.status === 'completed' ? 'zw-dot--ok' : exp.status === 'running' ? 'zw-dot--accent zw-dot--pulse' : exp.status === 'failed' ? 'zw-dot--danger' : ''}`} />
                  <div className="zw-row__main">
                    <div className="zw-row__title">{exp.name}</div>
                    <div className="zw-row__sub">
                      <span className="zw-mono">{exp.shortId}</span>
                      <span>·</span>
                      <span>{latestRunOf ? `${latestRunOf.runId} · update ${latestRunOf.currentUpdate}/${latestRunOf.totalUpdates}` : 'No runs yet'}</span>
                    </div>
                  </div>
                  <div className="zw-row__aside">
                    <StatusPill status={exp.status} />
                  </div>
                </Link>
              );
            })}
          </CardBody>
        </Card>
      </div>

      <div className="zw-mt-4">
        <InlineNote icon={<Info aria-hidden="true" />}>
          <strong>Scope note.</strong> {PREVIEW_FLAG ? 'This build is the UI prototype (ZW-UI-COMPLETION-001). ' : ''}
          No simulation engine, robot training system, reinforcement-learning pipeline or backend is included or
          connected. Preview runs, metrics and experiments are deterministic fixtures.
        </InlineNote>
      </div>
    </div>
  );
}
