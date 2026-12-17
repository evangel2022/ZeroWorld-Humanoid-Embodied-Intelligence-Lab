import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  Activity,
  ArrowLeft,
  BarChart3,
  BrainCircuit,
  ChevronRight,
  Clock,
  Copy,
  Download,
  FlaskConical,
  FolderArchive,
  FolderOpen,
  Info,
  Play,
  RotateCcw,
  Save,
  Terminal,
  Trash2,
} from 'lucide-react';
import { useAppState } from '../lib/store';
import { METRIC_DEFS, REWARD_WEIGHT_META, formatMetricValue, getRobot, getTask, getTerrain } from '../lib/data';
import { buildCheckpointManifest } from '../lib/experimentExport';
import { downloadTextFile, exportTimestamp } from '../lib/evaluationExport';
import { isRuntimeTrainingRun } from '../lib/runtimeBridge';
import { fmtDate, fmtNumber, fmtPercent, fmtSigned, fmtTime } from '../lib/format';
import { PageHeader } from '../components/ui/PageHeader';
import { Card, CardBody, CardHead } from '../components/ui/Card';
import { Badge, PreviewBadge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Tabs } from '../components/ui/Tabs';
import { InlineNote, KeyValue } from '../components/ui/DataDisplay';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { StatusPill, RunStatusPill } from '../components/ui/StatusPill';
import { LineChart } from '../components/charts/LineChart';
import { Sparkline } from '../components/charts/Sparkline';
import { EmptyState } from '../components/ui/DataDisplay';
import { ProfessionalHumanoidViewport } from '../components/robot/ProfessionalHumanoidViewport';
import type { Experiment, TrainingRun } from '../lib/types';

type DetailTab = 'overview' | 'runs' | 'logs' | 'config' | 'checkpoints' | 'report';

function metricValueDisplay(key: string, value: number): string {
  return formatMetricValue(key, value);
}

export function ExperimentDetailPage() {
  const { experimentId } = useParams();
  const navigate = useNavigate();
  const {
    experiments,
    duplicateExperiment,
    deleteExperiment,
    archiveExperiment,
    getLatestRun,
    getExperimentRuns,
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
    toast,
    setTargetExperiment,
    startTraining,
    trainingStatus,
  } = useAppState();

  const experiment: Experiment | undefined = experiments.find((e) => e.id === experimentId);
  const [tab, setTab] = useState<DetailTab>('overview');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const expRuns = useMemo(() => (experiment ? getExperimentRuns(experiment.id) : []), [experiment, getExperimentRuns]);
  const latestRun = experiment ? getLatestRun(experiment.id) : null;

  if (!experiment) {
    return (
      <div className="zw-page" data-testid="page-experiment-missing">
        <Card>
          <CardBody>
            <EmptyState
              icon={<FolderOpen aria-hidden="true" />}
              title="Experiment not found"
              description="This experiment may have been removed from the preview index, or the link is out of date."
              action={
                <Button variant="primary" onClick={() => navigate('/experiments')} icon={<ArrowLeft aria-hidden="true" />}>
                  Back to experiments
                </Button>
              }
            />
          </CardBody>
        </Card>
      </div>
    );
  }

  const exp = experiment;
  const task = getTask(exp.task);
  const terrain = getTerrain(exp.terrain);
  const robot = getRobot(exp.robotId);
  const curve = exp.learningCurve.length > 0 ? exp.learningCurve : [];
  const sampled = curve.filter((_, i) => i % 4 === 0);
  const labels = sampled.map((c) => String(c.update));
  const hasMetrics = Object.keys(exp.metrics).length > 0;

  const metricRows = METRIC_DEFS.map((m) => {
    const value = exp.metrics[m.key];
    return {
      def: m,
      hasValue: typeof value === 'number',
      display: typeof value === 'number' ? metricValueDisplay(m.key, value) : '—',
      value: typeof value === 'number' ? value : 0,
    };
  });

  const configRows = [
    { key: 'Algorithm', value: exp.config.algorithm },
    { key: 'Learning rate', value: exp.config.learningRate.toExponential(1) },
    { key: 'Discount γ', value: exp.config.gamma.toFixed(3) },
    { key: 'GAE λ', value: exp.config.gaeLambda.toFixed(2) },
    { key: 'Clip range ε', value: exp.config.clipRange.toFixed(2) },
    { key: 'Entropy coeff.', value: exp.config.entropyCoeff.toFixed(3) },
    { key: 'Rollout steps', value: String(exp.config.rolloutSteps) },
    { key: 'Minibatch size', value: String(exp.config.minibatchSize) },
    { key: 'Epochs / update', value: String(exp.config.epochsPerUpdate) },
    { key: 'Hidden units', value: exp.config.hiddenUnits },
    { key: 'Activation', value: exp.config.activation },
    { key: 'Seed', value: String(exp.config.seed) },
    { key: 'Max updates', value: String(exp.config.maxUpdates) },
    { key: 'Obs. normalisation', value: exp.config.obsNorm ? 'On' : 'Off' },
    { key: 'Reward normalisation', value: exp.config.rewardNorm ? 'On' : 'Off' },
  ];

  const envRows = [
    { key: 'Terrain', value: terrain?.name ?? exp.env.terrain },
    { key: 'Friction μ', value: fmtNumber(exp.env.friction, 2) },
    { key: 'Static μ', value: fmtNumber(exp.env.frictionStatic, 2) },
    { key: 'Slope', value: `${exp.env.slopeDeg.toFixed(1)}°` },
    { key: 'Restitution', value: fmtNumber(exp.env.restitution, 3) },
    { key: 'Gravity', value: `${fmtNumber(exp.env.gravity, 2)} m/s²` },
    { key: 'Ground size', value: `${fmtNumber(exp.env.groundSize, 1)} m` },
    { key: 'Grid resolution', value: `${fmtNumber(exp.env.gridResolution, 2)} m` },
    { key: 'Initial height', value: `${fmtNumber(exp.env.initialHeight, 2)} m` },
    { key: 'Initial yaw', value: `${exp.env.initialYaw.toFixed(0)}°` },
    { key: 'Push perturbations', value: exp.env.pushEnabled ? `${exp.env.pushMagnitude} N / ${exp.env.pushInterval}s` : 'Off' },
    { key: 'Domain randomisation', value: exp.env.domainRand ? `On · μ ${exp.env.randomization.friction[0]}–${exp.env.randomization.friction[1]}` : 'Off' },
  ];

  const checkpoint = latestRun?.checkpoints.find((c) => c.status === 'selected') ?? latestRun?.checkpoints[0] ?? exp.checkpoint ?? null;

  const handleDuplicate = () => {
    const copy = duplicateExperiment(exp.id);
    if (copy) {
      toast('Experiment duplicated (preview)', { description: `${copy.shortId} created as a draft fixture.`, tone: 'info' });
      navigate(`/experiments/${copy.id}`);
    }
  };

  const handleArchive = (archived: boolean) => {
    archiveExperiment(exp.id, archived);
    toast(archived ? 'Experiment archived (preview)' : 'Experiment unarchived (preview)', {
      description: 'Archived is the only manually settable status. Running/completed/draft/failed are derived from runs.',
      tone: 'info',
    });
  };

  /** Create a draft bound to current studio config, then start a preview run. */
  const runFromHere = () => {
    setTargetExperiment(exp.id);
    if (exp.status === 'draft') {
      // draft: use the current Studio config to start a run tied to this experiment
      const run = startTraining(exp.id);
      if (run) navigate('/training');
    } else {
      navigate('/training');
    }
  };

  return (
    <div className="zw-page" data-testid="page-experiment-detail">
      <PageHeader
        eyebrow={
          <>
            <Link to="/experiments" className="zw-breadcrumb-link">
              <ArrowLeft aria-hidden="true" style={{ width: 12, height: 12 }} />
              Experiments
            </Link>
            <span className="zw-mono" style={{ fontSize: 11, color: 'var(--zw-text-4)' }}>
              {exp.shortId}
            </span>
            <PreviewBadge />
          </>
        }
        title={
          <>
            {exp.name}
            <StatusPill status={exp.status} testId={'detail-status-' + exp.id} />
          </>
        }
        description={exp.notes || 'No notes recorded for this preview fixture.'}
        meta={
          <div className="zw-row-flex zw-wrap" style={{ gap: 8 }}>
            <Badge tone="neutral" icon={<Clock aria-hidden="true" />}>
              Created {fmtTime(exp.createdAt)}
            </Badge>
            <Badge tone="neutral">Updated {fmtDate(exp.updatedAt)}</Badge>
            <Badge tone="neutral">{robot.name}</Badge>
            <Badge tone="neutral">{task?.name ?? exp.task}</Badge>
            <Badge tone="neutral">{terrain?.name ?? exp.terrain}</Badge>
            {latestRun ? (
              <Badge tone="accent" icon={<Play aria-hidden="true" />}>
                Latest run {latestRun.runId}
              </Badge>
            ) : null}
          </div>
        }
        actions={
          <>
            <Button variant="default" icon={<Copy aria-hidden="true" />} onClick={handleDuplicate}>
              Duplicate
            </Button>
            <Button variant="default" icon={<FolderArchive aria-hidden="true" />} onClick={() => handleArchive(exp.status !== 'archived')}>
              {exp.status === 'archived' ? 'Unarchive' : 'Archive'}
            </Button>
            <Button variant="default" icon={<Trash2 aria-hidden="true" />} onClick={() => setConfirmDelete(true)} data-testid="detail-delete">
              Delete
            </Button>
            <Button
              variant="primary"
              icon={<Play aria-hidden="true" />}
              onClick={runFromHere}
              disabled={exp.status === 'archived' || trainingStatus === 'running' || trainingStatus === 'paused'}
              data-testid="detail-run"
              data-tip="Start a preview run for this experiment in the Training Center"
            >
              {exp.status === 'running' ? 'Training preview running' : 'Start preview run'}
            </Button>
          </>
        }
      />

      <div className="zw-tabs" style={{ marginBottom: 14 }}>
        <Tabs
          ariaLabel="Experiment sections"
          value={tab}
          onChange={setTab}
          items={[
            { id: 'overview', label: 'Overview', icon: <Activity aria-hidden="true" /> },
            { id: 'runs', label: 'Runs', icon: <Play aria-hidden="true" />, count: expRuns.length },
            { id: 'logs', label: 'Logs', icon: <Terminal aria-hidden="true" />, count: latestRun?.logs.length ?? 0 },
            { id: 'config', label: 'Configuration', icon: <BrainCircuit aria-hidden="true" /> },
            { id: 'checkpoints', label: 'Checkpoints', icon: <Save aria-hidden="true" />, count: latestRun?.checkpoints.length ?? (exp.checkpoint ? 1 : 0) },
            { id: 'report', label: 'Evaluation report', icon: <BarChart3 aria-hidden="true" /> },
          ]}
        />
      </div>

      {tab === 'overview' ? (
        <div className="zw-grid" style={{ gridTemplateColumns: 'minmax(0, 1.5fr) minmax(0, 1fr)', alignItems: 'start' }}>
          <div className="zw-stack" style={{ gap: 12 }}>
            <Card>
              <CardHead
                icon={<FlaskConical aria-hidden="true" />}
                title="Learning curve"
                subtitle={curve.length > 0 ? 'Preview fixture — does not represent a trained policy' : 'No preview run completed yet'}
                meta={<PreviewBadge />}
              />
              <CardBody>
                {curve.length > 0 ? (
                  <LineChart
                    ariaLabel="Preview learning curve for this experiment"
                    labels={labels}
                    height={240}
                    xTickCount={7}
                    series={[
                      { id: 'reward', label: 'Mean return (preview)', color: 'var(--zw-chart-1)', values: sampled.map((c) => c.reward), showArea: true },
                      { id: 'policy', label: 'Policy loss (preview)', color: 'var(--zw-chart-4)', values: sampled.map((c) => c.policyLoss), showArea: false },
                    ]}
                  />
                ) : (
                  <EmptyState
                    icon={<BarChart3 aria-hidden="true" />}
                    title="No learning curve yet"
                    description="This draft has no preview run. Start a preview run from the Training Center to generate a deterministic fixture curve."
                    action={
                      <Button variant="primary" size="sm" onClick={runFromHere} icon={<Play aria-hidden="true" />}>
                        Start preview run
                      </Button>
                    }
                  />
                )}
              </CardBody>
            </Card>

            <Card>
              <CardHead icon={<Activity aria-hidden="true" />} title="Metric summary" meta={<Badge tone="preview">Preview</Badge>} />
              <CardBody>
                {!hasMetrics ? (
                  <div className="zw-muted" style={{ fontSize: 12 }}>
                    No metrics recorded. Metrics are generated by a completed preview run (fixture data only).
                  </div>
                ) : (
                  <div className="zw-table-wrap">
                    <table className="zw-table">
                      <thead>
                        <tr>
                          <th>Metric</th>
                          <th style={{ textAlign: 'right' }}>Value</th>
                          <th>Direction</th>
                          <th style={{ width: 120 }}>Trend</th>
                        </tr>
                      </thead>
                      <tbody>
                        {metricRows.map(({ def, display, value, hasValue }) => (
                          <tr key={def.key}>
                            <td className="zw-table__strong">{def.label}</td>
                            <td className="zw-table__num">{display}</td>
                            <td>
                              <Badge tone={def.higherIsBetter ? 'ok' : 'warn'}>{def.higherIsBetter ? 'Higher is better' : 'Lower is better'}</Badge>
                            </td>
                            <td>
                              {hasValue ? (
                                <Sparkline
                                  values={[value * 0.82, value * 0.88, value * 0.93, value * 0.97, value]}
                                  color={def.higherIsBetter ? 'var(--zw-chart-2)' : 'var(--zw-chart-5)'}
                                  ariaLabel={`${def.label} preview trend`}
                                />
                              ) : (
                                <span className="zw-muted">—</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardBody>
            </Card>
          </div>

          <div className="zw-stack" style={{ gap: 12 }}>
            <Card>
              <CardHead icon={<Activity aria-hidden="true" />} title="Status" meta={<StatusPill status={exp.status} testId={'detail-card-status-' + exp.id} />} />
              <CardBody>
                <div className="zw-stack" style={{ gap: 6 }}>
                  <div className="zw-eyebrow">Status is derived from training runs</div>
                  <div className="zw-muted" style={{ fontSize: 12, lineHeight: 1.5 }}>
                    running / completed / failed / draft are computed from this experiment&apos;s runs. Only{' '}
                    <strong>archived</strong> is a manual flag.
                  </div>
                  <div className="zw-row-flex zw-wrap" style={{ gap: 6, marginTop: 4 }}>
                    <Button
                      variant={exp.status === 'archived' ? 'primary' : 'default'}
                      size="sm"
                      icon={<FolderArchive aria-hidden="true" />}
                      onClick={() => handleArchive(exp.status !== 'archived')}
                    >
                      {exp.status === 'archived' ? 'Unarchive experiment' : 'Archive experiment'}
                    </Button>
                  </div>
                </div>
                <div className="zw-divider" />
                <KeyValue
                  rows={[
                    { key: 'Runs', value: `${expRuns.length}` },
                    { key: 'Latest run', value: latestRun ? latestRun.runId : '—' },
                    { key: 'Latest run status', value: latestRun ? latestRun.status : '—' },
                    { key: 'Seed', value: String(exp.config.seed) },
                    { key: 'Checkpoint', value: checkpoint ? checkpoint.id : '—' },
                  ]}
                  mono
                />
              </CardBody>
            </Card>

            <Card>
              <CardHead icon={<Activity aria-hidden="true" />} title="Robot reference" subtitle={`${robot.name} · preview pose`} meta={<Badge tone="preview">Preview</Badge>} />
              <CardBody flush>
                <div style={{ padding: 8 }}>
                  <ProfessionalHumanoidViewport
                    mode="compact"
                    height={280}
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
                    env={exp.env}
                    testId="detail-viewport"
                  />
                </div>
              </CardBody>
            </Card>

            <Card>
              <CardHead icon={<BarChart3 aria-hidden="true" />} title="Evaluation report" meta={<PreviewBadge />} />
              <CardBody>
                <div className="zw-muted" style={{ fontSize: 12, lineHeight: 1.55, marginBottom: 10 }}>
                  Open the structured evaluation report for this preview fixture (locomotion, stability and termination metrics).
                </div>
                <div className="zw-row-flex" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <Button variant="outline" size="sm" onClick={() => setTab('report')} iconRight={<ChevronRight aria-hidden="true" />}>
                    Open report
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => navigate('/evaluation')}>
                    Evaluation Center
                  </Button>
                </div>
              </CardBody>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === 'runs' ? <RunsTab runs={expRuns} experiment={exp} onOpenLogs={() => setTab('logs')} /> : null}

      {tab === 'logs' ? (
        <Card>
          <CardHead
            icon={<Terminal aria-hidden="true" />}
            title="Run logs"
            subtitle={latestRun ? `${latestRun.runId} · preview run log` : 'No runs yet'}
            meta={<Badge tone="preview">Preview</Badge>}
          />
          <CardBody flush>
            {!latestRun || latestRun.logs.length === 0 ? (
              <EmptyState
                icon={<Terminal aria-hidden="true" />}
                title="No logs for this experiment"
                description="Start a preview run to generate log lines. Preview logs are generated by the local timer — no backend log stream exists."
              />
            ) : (
              <div className="zw-log-view" data-testid="detail-logs">
                {latestRun.logs.map((l) => (
                  <div key={l.id} className="zw-log-line">
                    <span className="zw-log-line__time">{l.time}</span>
                    <span className={`zw-log-line__level zw-log-line__level--${l.level}`}>{l.level.toUpperCase()}</span>
                    <span className="zw-log-line__msg">{l.message}</span>
                  </div>
                ))}
              </div>
            )}
          </CardBody>
        </Card>
      ) : null}

      {tab === 'config' ? (
        <div className="zw-grid zw-grid--2" style={{ gap: 12, alignItems: 'start' }}>
          <Card>
            <CardHead
              icon={<BrainCircuit aria-hidden="true" />}
              title="Training configuration summary"
              subtitle="Snapshot copied at experiment creation / latest run"
              meta={<Badge tone="preview">Preview</Badge>}
            />
            <CardBody>
              <KeyValue rows={configRows} mono />
              <div className="zw-mt-3">
                <InlineNote icon={<Info aria-hidden="true" />}>
                  Editing the live form in the Training Center does not mutate this experiment&apos;s snapshot. Creating a
                  new run from the experiment re-binds the current configuration at run start.
                </InlineNote>
              </div>
            </CardBody>
          </Card>
          <div className="zw-stack" style={{ gap: 12 }}>
            <Card>
              <CardHead icon={<FlaskConical aria-hidden="true" />} title="Environment configuration summary" meta={<Badge tone="preview">Preview</Badge>} />
              <CardBody>
                <KeyValue rows={envRows} mono />
              </CardBody>
            </Card>
            <Card>
              <CardHead
                icon={<Activity aria-hidden="true" />}
                title="Reward shaping"
                meta={<Badge tone="preview">Preview</Badge>}
              />
              <CardBody>
                <div className="zw-kv zw-kv--mono">
                  {REWARD_WEIGHT_META.map((m) => (
                    <div key={m.key} style={{ display: 'contents' }}>
                      <span className="zw-kv__key">{m.label}</span>
                      <span className="zw-kv__val">{(exp.reward[m.key] ?? 0).toFixed(2)}</span>
                    </div>
                  ))}
                </div>
                <div className="zw-mt-3">
                  <InlineNote icon={<Info aria-hidden="true" />}>
                    Reward weights are snapshotted per experiment from the Training Center form at creation / run start.
                  </InlineNote>
                </div>
              </CardBody>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === 'checkpoints' ? (
        <Card>
          <CardHead
            icon={<Save aria-hidden="true" />}
            title="Model checkpoints"
            subtitle="Preview checkpoint fixtures from the latest run"
            meta={<Badge tone="preview">Preview</Badge>}
          />
          <CardBody>
            {latestRun && latestRun.checkpoints.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div className="zw-mono" style={{ fontSize: 11, color: 'var(--zw-text-3)' }}>
                  Source run: {latestRun.runId} · {latestRun.checkpoints.length} checkpoint fixture(s)
                </div>
                <div className="zw-table-wrap">
                  <table className="zw-table" data-testid="detail-checkpoint-table">
                    <thead>
                      <tr>
                        <th>Checkpoint</th>
                        <th>Update</th>
                        <th style={{ textAlign: 'right' }}>Mean return</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {latestRun.checkpoints.map((c) => (
                        <tr key={c.id}>
                          <td className="zw-table__strong zw-mono">{c.id}</td>
                          <td className="zw-table__num">u {c.update}</td>
                          <td className="zw-table__num">{fmtNumber(c.meanReturn, 1)}</td>
                          <td>{c.status === 'selected' ? <Badge tone="accent">Selected</Badge> : <Badge tone="neutral">Candidate</Badge>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="zw-row-flex zw-wrap" style={{ gap: 8 }}>
                  <Button
                    variant="default"
                    size="sm"
                    icon={<Download aria-hidden="true" />}
                    data-testid="detail-export-manifest"
                    onClick={() => {
                      const manifest = buildCheckpointManifest(exp, latestRun.checkpoints.find((c) => c.status === 'selected')?.id ?? null, latestRun.checkpoints);
                      const ok = downloadTextFile(`zeroworld-checkpoint-manifest-${exp.shortId}-${exportTimestamp()}.json`, JSON.stringify(manifest, null, 2), 'application/json');
                      if (ok) {
                        toast('Checkpoint manifest exported (preview)', {
                          description: 'Manifest only — no model weights exist in this UI preview. The file states this explicitly.',
                          tone: 'success',
                        });
                      } else {
                        toast('Export failed', { description: 'The browser blocked the download.', tone: 'error' });
                      }
                    }}
                  >
                    Export manifest
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<RotateCcw aria-hidden="true" />}
                    onClick={() => toast('Nothing to restore', { description: 'No model is loaded in this preview.', tone: 'info' })}
                  >
                    Load for evaluation
                  </Button>
                  <InlineNote icon={<Info aria-hidden="true" />}>
                    Checkpoint presentation only. No weights, optimiser state or artifact files exist.
                  </InlineNote>
                </div>
              </div>
            ) : checkpoint ? (
              <EmptyState
                icon={<Save aria-hidden="true" />}
                title="Checkpoint fixture present but not linked to a run"
                description="This fixture carries a seed checkpoint; start a preview run to generate run-linked checkpoints."
              />
            ) : (
              <EmptyState
                icon={<Save aria-hidden="true" />}
                title="No checkpoint for this experiment"
                description="Draft experiments have no checkpoint. Start a preview run in the Training Center to generate fixture checkpoints."
                action={
                  <Button variant="default" size="sm" onClick={() => navigate('/training')}>
                    Open Training Center
                  </Button>
                }
              />
            )}
          </CardBody>
        </Card>
      ) : null}

      {tab === 'report' ? (
        <div className="zw-stack" style={{ gap: 12 }}>
          <Card>
            <CardHead
              icon={<BarChart3 aria-hidden="true" />}
              title="Evaluation report"
              subtitle={`${exp.shortId} · ${exp.name}`}
              meta={
                <>
                  <PreviewBadge />
                  <Button variant="ghost" size="sm" onClick={() => navigate('/evaluation')} iconRight={<ChevronRight aria-hidden="true" />}>
                    Evaluation Center
                  </Button>
                </>
              }
            />
            <CardBody>
              {!hasMetrics ? (
                <EmptyState
                  icon={<BarChart3 aria-hidden="true" />}
                  title="No evaluation metrics yet"
                  description="Metrics appear after a preview run completes. No real evaluation backend is connected."
                />
              ) : (
                <>
                  <div className="zw-grid zw-grid--2" style={{ gap: 12 }}>
                    <div>
                      <div className="zw-eyebrow zw-mb-2">Locomotion</div>
                      <div className="zw-table-wrap">
                        <table className="zw-table">
                          <tbody>
                            {metricRows
                              .filter((m) => ['meanSpeed', 'distance', 'stepSymmetry'].includes(m.def.key))
                              .map(({ def, display }) => (
                                <tr key={def.key}>
                                  <td style={{ color: 'var(--zw-text-3)' }}>{def.label}</td>
                                  <td className="zw-table__num">{display}</td>
                                </tr>
                              ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                    <div>
                      <div className="zw-eyebrow zw-mb-2">Stability & termination</div>
                      <div className="zw-table-wrap">
                        <table className="zw-table">
                          <tbody>
                            {metricRows
                              .filter((m) => ['uprightAngle', 'angularRate', 'fallRate', 'survivalTime'].includes(m.def.key))
                              .map(({ def, display }) => (
                                <tr key={def.key}>
                                  <td style={{ color: 'var(--zw-text-3)' }}>{def.label}</td>
                                  <td className="zw-table__num">{display}</td>
                                </tr>
                              ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                  <div className="zw-divider" />
                  <div className="zw-grid zw-grid--3" style={{ gap: 12 }}>
                    <div className="zw-metric-mini">
                      <span className="zw-metric-mini__label">Mean forward speed</span>
                      <span className="zw-metric-mini__value">{fmtSigned((exp.metrics.meanSpeed ?? 0) - 0.58, 2)} m/s</span>
                      <span className="zw-metric-mini__desc">Relative to the configured preview baseline (0.58 m/s reference).</span>
                    </div>
                    <div className="zw-metric-mini">
                      <span className="zw-metric-mini__label">Fall rate</span>
                      <span className="zw-metric-mini__value">{fmtPercent(exp.metrics.fallRate ?? 0, 1)}</span>
                      <span className="zw-metric-mini__desc">Share of episodes terminated by a fall (preview).</span>
                    </div>
                    <div className="zw-metric-mini">
                      <span className="zw-metric-mini__label">Episode survival</span>
                      <span className="zw-metric-mini__value">{fmtNumber(exp.metrics.survivalTime ?? 0, 1)} s</span>
                      <span className="zw-metric-mini__desc">Median episode duration (preview).</span>
                    </div>
                  </div>
                </>
              )}
              <div className="zw-mt-4">
                <InlineNote icon={<Info aria-hidden="true" />}>
                  <strong>Preview report.</strong> This report renders deterministic fixture numbers so the reporting
                  surface can be reviewed. It is not an evaluation of any trained model.
                </InlineNote>
              </div>
            </CardBody>
          </Card>
        </div>
      ) : null}

      <ConfirmDialog
        open={confirmDelete}
        title="Delete experiment?"
        description={`${exp.shortId} “${exp.name}” and its ${expRuns.length} preview run(s) will be removed from the preview index. This only affects browser-local preview state.`}
        confirmLabel="Delete experiment"
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => {
          deleteExperiment(exp.id);
          setConfirmDelete(false);
          toast('Experiment removed (preview)', { description: `${exp.shortId} was removed from browser state.`, tone: 'info' });
          navigate('/experiments');
        }}
        testId="confirm-detail-delete"
      />
    </div>
  );
}

/* ------------------------------------------------------------------ Runs tab */
function RunsTab({ runs, experiment, onOpenLogs }: { runs: TrainingRun[]; experiment: Experiment; onOpenLogs: () => void }) {
  if (runs.length === 0) {
    return (
      <Card>
        <CardBody>
          <EmptyState
            icon={<Play aria-hidden="true" />}
            title="No training runs yet"
            description="Start a preview run from the Training Center (or from the button above) to create a run record bound to this experiment."
          />
        </CardBody>
      </Card>
    );
  }
  return (
    <div className="zw-stack" style={{ gap: 12 }}>
      {runs.map((r) => (
        <Card key={r.runId}>
          <CardHead
            icon={<Play aria-hidden="true" />}
            title={r.runId}
            subtitle={`${experiment.shortId} · created ${fmtTime(r.createdAt)}`}
            meta={
              <>
                <RunStatusPill status={r.status} />
                <Badge tone="preview">{isRuntimeTrainingRun(r) ? 'MOCK runtime' : 'Preview fixture'}</Badge>
              </>
            }
          />
          <CardBody>
            <div className="zw-grid" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 12 }}>
              <div>
                <div className="zw-eyebrow zw-mb-2">Progress</div>
                <div className="zw-mono" style={{ fontSize: 16, fontWeight: 600 }}>
                  {r.currentUpdate} / {r.totalUpdates}
                </div>
              </div>
              <div>
                <div className="zw-eyebrow zw-mb-2">Started</div>
                <div className="zw-mono" style={{ fontSize: 12 }}>{r.startedAt ? fmtTime(r.startedAt) : '—'}</div>
              </div>
              <div>
                <div className="zw-eyebrow zw-mb-2">Finished</div>
                <div className="zw-mono" style={{ fontSize: 12 }}>{r.finishedAt ? fmtTime(r.finishedAt) : '—'}</div>
              </div>
              <div>
                <div className="zw-eyebrow zw-mb-2">Seed / checkpoints</div>
                <div className="zw-mono" style={{ fontSize: 12 }}>{r.seed} · {r.checkpoints.length} ckpt</div>
              </div>
            </div>
            <div className="zw-divider" />
            <div className="zw-grid" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr) minmax(0,1fr)', gap: 12 }}>
              <KeyValue mono rows={[{ key: 'Robot', value: r.robotId }, { key: 'Task', value: r.taskId }]} />
              <KeyValue mono rows={[{ key: 'Terrain', value: r.environmentSnapshot.terrain }, { key: 'Friction μ', value: String(r.environmentSnapshot.friction) }]} />
              <KeyValue mono rows={[{ key: 'Learning rate', value: r.trainingConfigSnapshot.learningRate.toExponential(1) }, { key: 'Hidden units', value: r.trainingConfigSnapshot.hiddenUnits }]} />
            </div>
            {r.failureReason ? (
              <div className="zw-mt-3">
                <div className="zw-inline-note zw-inline-note--danger">
                  <Info aria-hidden="true" />
                  <div>
                    <strong>Failure reason.</strong> {r.failureReason}
                  </div>
                </div>
              </div>
            ) : null}
            <div className="zw-mt-3">
              <div className="zw-row-flex zw-wrap" style={{ gap: 8, alignItems: 'center' }}>
                <span className="zw-muted" style={{ fontSize: 12 }}>
                  {r.logs.length} log line(s) · {r.status === 'failed' ? 'failed preview run' : 'preview timer run'}
                </span>
                <Button variant="ghost" size="sm" icon={<Terminal aria-hidden="true" />} onClick={onOpenLogs}>
                  View logs
                </Button>
              </div>
            </div>
          </CardBody>
        </Card>
      ))}
    </div>
  );
}
