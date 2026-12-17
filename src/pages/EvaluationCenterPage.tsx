import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  ChevronRight,
  FileJson,
  FileSpreadsheet,
  FlaskConical,
  Gauge,
  Info,
  Play,
  ShieldCheck,
  Square,
  Target,
  Timer,
  TrendingDown,
  X,
} from 'lucide-react';
import { useAppState } from '../lib/store';
import { METRIC_DEFS, METRIC_BY_KEY, TASKS, TERRAINS, formatMetricValue, parseSeeds, getRobot } from '../lib/data';
import { fmtNumber, fmtPercent } from '../lib/format';
import { buildCsvReport, buildExportPayload, buildJsonReport, downloadTextFile, exportTimestamp } from '../lib/evaluationExport';
import { PageHeader } from '../components/ui/PageHeader';
import { Card, CardBody, CardHead } from '../components/ui/Card';
import { Badge, PreviewBadge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Checkbox, Slider } from '../components/ui/Controls';
import { EmptyState, InlineNote, Progress, Stat } from '../components/ui/DataDisplay';
import { StatusPill } from '../components/ui/StatusPill';
import { SelectField, InputField } from '../components/ui/Field';
import { BarChart } from '../components/charts/BarChart';
import { LineChart } from '../components/charts/LineChart';

export function EvaluationCenterPage() {
  const navigate = useNavigate();
  const {
    experiments,
    selectExperiment,
    baselineExperimentId,
    setBaselineExperiment,
    savedEnvironments,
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
    getLatestRun,
    runtimeEngines,
    toast,
  } = useAppState();

  const [selectedIds, setSelectedIds] = useState<string[]>(() => {
    const completed = experiments.filter((e) => e.status === 'completed').slice(0, 3);
    return completed.map((e) => e.id);
  });
  const [mode, setMode] = useState<'grouped' | 'table'>('grouped');
  const [taskName, setTaskName] = useState('Preview evaluation task');
  const [exportPulse, setExportPulse] = useState<string | null>(null);

  /* ---------------- baseline (single source of truth) ---------------- */
  const baseline = experiments.find((e) => e.id === baselineExperimentId) ?? null;
  const completed = experiments.filter((e) => e.status === 'completed');
  const baselineMetrics = baseline?.metrics ?? null;
  const baselineHasMetrics = baseline !== null && baselineMetrics !== null && typeof baselineMetrics.meanSpeed === 'number';
  const baselineRun = baseline ? getLatestRun(baseline.id) : null;

  /* ---------------- comparison selection ---------------- */
  const selectable = useMemo(
    () => experiments.filter((e) => e.status === 'completed' || e.status === 'running' || e.status === 'archived' || e.status === 'failed'),
    [experiments],
  );
  const selected = useMemo(() => experiments.filter((e) => selectedIds.includes(e.id)), [experiments, selectedIds]);
  const toggleExperiment = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id].slice(-4)));
  };

  /* ---------------- comparison charts (real metric data from experiments) ---------------- */
  const comparisonRows = METRIC_DEFS.map((m) => {
    const values = selected.map((e) => {
      const raw = e.metrics[m.key] ?? 0;
      return m.key === 'fallRate' || m.key === 'stepSymmetry' ? raw * 100 : raw;
    });
    const max = Math.max(0.0001, ...values.map((v) => Math.abs(v)));
    return { def: m, values, max };
  });

  /* ---------------- preview modeling demo (isolated) ---------------- */
  const [demoEpisodeLength, setDemoEpisodeLength] = useState(20);
  const demoFallRate = baseline?.metrics.fallRate ?? 0.03;
  const demoSurvival = baseline?.metrics.survivalTime ?? 12.8;
  const hazard = -Math.log(1 - Math.min(0.95, Math.max(0.001, demoFallRate))) / Math.max(1, demoSurvival);
  const demoDerivedFallRate = Math.max(0, Math.min(1, 1 - Math.exp(-hazard * demoEpisodeLength)));
  const demoExpectedSurvival = Math.min(demoSurvival, demoEpisodeLength);

  /* ---------------- evaluation task config ---------------- */
  const checkpointOptions = useMemo(() => {
    const opts: { value: string; label: string }[] = [{ value: '', label: '— No checkpoint selected —' }];
    for (const e of experiments) {
      const run = getLatestRun(e.id);
      const cps = run?.checkpoints ?? (e.checkpoint ? [e.checkpoint] : []);
      for (const c of cps) opts.push({ value: c.id, label: `${e.shortId} · ${c.id}` });
    }
    return opts;
  }, [experiments, getLatestRun]);

  const envOptions = useMemo(() => {
    const opts: { value: string; label: string }[] = [{ value: '', label: '— Environment Studio current config —' }];
    for (const s of savedEnvironments) {
      opts.push({ value: `saved:${s.id}`, label: `Saved: ${s.name}` });
    }
    for (const e of selected) {
      opts.push({ value: `exp:${e.id}`, label: `${e.shortId} · ${TERRAINS.find((t) => t.id === e.terrain)?.name ?? e.terrain}` });
    }
    return opts;
  }, [savedEnvironments, selected]);

  const seeds = parseSeeds(evaluationConfig.seeds);
  const seedsValid = seeds.length > 0;

  const handleCreateTask = () => {
    createEvaluationTask(taskName);
  };

  const handleExport = (format: 'json' | 'csv') => {
    const payload = buildExportPayload(evaluationTask, baseline, baselineRun);
    const ts = exportTimestamp();
    if (format === 'json') {
      const ok = downloadTextFile(`zeroworld-evaluation-preview-${ts}.json`, buildJsonReport(payload), 'application/json');
      if (ok) toast('JSON report exported', { description: 'Preview-tagged evaluation structure downloaded to your browser.', tone: 'success' });
      else toast('Export failed', { description: 'The browser blocked the download.', tone: 'error' });
    } else {
      const ok = downloadTextFile(`zeroworld-evaluation-preview-${ts}.csv`, buildCsvReport(payload), 'text/csv');
      if (ok) toast('CSV report exported', { description: 'Preview-tagged evaluation table downloaded to your browser.', tone: 'success' });
      else toast('Export failed', { description: 'The browser blocked the download.', tone: 'error' });
    }
    setExportPulse(format);
    setTimeout(() => setExportPulse(null), 1400);
  };

  const displayBars = baselineHasMetrics && baselineMetrics
    ? METRIC_DEFS.map((m) => {
        const value = baselineMetrics[m.key] ?? 0;
        return {
          id: m.key,
          label: m.label.replace(/^(Mean |Peak |Episode )/, '').replace(/^(\w)/, (c) => c.toUpperCase()),
          value,
          color: m.higherIsBetter ? 'var(--zw-chart-1)' : 'var(--zw-chart-5)',
        };
      })
    : [];

  return (
    <div className="zw-page" data-testid="page-evaluation">
      <PageHeader
        eyebrow={
          <>
            <span className="zw-eyebrow">Workspace</span>
            <PreviewBadge />
          </>
        }
        title="Evaluation Center"
        description="Preview baseline metrics, experiment comparison and a structured evaluation-task surface. All values are preview fixtures; no evaluation backend is connected."
        actions={
          <>
            <Button variant="outline" onClick={() => navigate('/experiments')} icon={<FlaskConical aria-hidden="true" />}>
              Experiments
            </Button>
            <Button
              variant="default"
              icon={<BarChart3 aria-hidden="true" />}
              onClick={() => setMode(mode === 'grouped' ? 'table' : 'grouped')}
            >
              {mode === 'grouped' ? 'Table view' : 'Chart view'}
            </Button>
            <Button
              variant="outline"
              icon={<FileJson aria-hidden="true" />}
              onClick={() => handleExport('json')}
              data-testid="export-json"
              className={exportPulse === 'json' ? 'is-pulse' : ''}
            >
              Export JSON
            </Button>
            <Button
              variant="outline"
              icon={<FileSpreadsheet aria-hidden="true" />}
              onClick={() => handleExport('csv')}
              data-testid="export-csv"
              className={exportPulse === 'csv' ? 'is-pulse' : ''}
            >
              Export CSV
            </Button>
          </>
        }
      />

      {/* Baseline selector */}
      <div className="zw-context-strip zw-mb-3" data-testid="evaluation-baseline-strip">
        <span className="zw-context-strip__item">
          <span className="zw-eyebrow">Preview baseline</span>
          <SelectField
            aria-label="Select preview baseline experiment"
            options={[
              { value: '', label: '— No baseline experiment selected —' },
              ...completed.map((e) => ({ value: e.id, label: `${e.shortId} · ${e.name}` })),
            ]}
            value={baselineExperimentId}
            onChange={(e) => {
              setBaselineExperiment(e.target.value);
              if (!e.target.value) {
                setBaselineExperiment('');
              }
            }}
            style={{ width: 300, height: 28, fontSize: 12 }}
            data-testid="baseline-select"
          />
        </span>
        {baseline ? (
          <span className="zw-context-strip__item">
            <StatusPill status={baseline.status} />
            <span className="zw-muted" style={{ fontSize: 11 }}>
              {getRobot(baseline.robotId).name} · {TASKS.find((t) => t.id === baseline.task)?.name ?? baseline.task} ·{' '}
              {TERRAINS.find((t) => t.id === baseline.terrain)?.name ?? baseline.terrain}
            </span>
          </span>
        ) : (
          <span className="zw-muted" style={{ fontSize: 12 }}>
            Select a completed baseline to populate the headline metrics.
          </span>
        )}
      </div>

      {/* Headline metrics (from baseline) */}
      {!baseline || !baselineHasMetrics ? (
        <Card className="zw-mb-3">
          <CardBody>
            <EmptyState
              icon={<Target aria-hidden="true" />}
              title="No baseline metrics available"
              description={
                !baseline
                  ? 'No baseline experiment is selected. Choose a completed experiment from the baseline selector to view headline metrics.'
                  : 'This experiment has no metric values yet. Complete a preview run or choose another baseline.'
              }
            />
          </CardBody>
        </Card>
      ) : (
        <div className="zw-stat-grid zw-mb-3" data-testid="evaluation-headline">
          <Stat
            label="Mean forward speed"
            icon={<Gauge aria-hidden="true" />}
            value={formatMetricValue('meanSpeed', baselineMetrics!.meanSpeed!)}
            foot={<span>Baseline {baseline.shortId} · preview fixture</span>}
          />
          <Stat
            label="Fall rate"
            icon={<AlertTriangle aria-hidden="true" />}
            value={formatMetricValue('fallRate', baselineMetrics!.fallRate!)}
            foot={
              <>
                <span className="zw-stat__delta is-down">
                  <ArrowDownRight aria-hidden="true" />
                  {fmtNumber((baselineMetrics!.fallRate ?? 0) * 100, 1)} pp
                </span>
                <span>Baseline {baseline.shortId}</span>
              </>
            }
          />
          <Stat
            label="Episode survival time"
            icon={<Timer aria-hidden="true" />}
            value={formatMetricValue('survivalTime', baselineMetrics!.survivalTime!)}
            foot={<span>Median before termination or timeout</span>}
          />
          <Stat
            label="Step symmetry"
            icon={<ShieldCheck aria-hidden="true" />}
            value={formatMetricValue('stepSymmetry', baselineMetrics!.stepSymmetry!)}
            foot={<span>Left / right stance balance</span>}
          />
        </div>
      )}

      <div className="zw-grid" style={{ gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, 1fr)', alignItems: 'start' }}>
        {/* Left column */}
        <div className="zw-stack" style={{ gap: 12 }}>
          <Card>
            <CardHead
              icon={<Activity aria-hidden="true" />}
              title="Locomotion & stability metrics"
              subtitle={baseline ? `Baseline ${baseline.shortId} · metric reference` : 'Select a baseline experiment'}
              meta={<PreviewBadge />}
            />
            <CardBody>
              {baselineHasMetrics && baselineMetrics ? (
                <div className="zw-grid zw-grid--3" style={{ gap: 12 }}>
                  {['meanSpeed', 'distance', 'stepSymmetry'].map((key) => {
                    const def = METRIC_BY_KEY[key];
                    if (!def) return null;
                    return (
                      <div key={key} className="zw-metric-mini">
                        <span className="zw-metric-mini__label">{def.label}</span>
                        <span className="zw-metric-mini__value">{formatMetricValue(key, baselineMetrics[key] ?? 0)}</span>
                        <span className="zw-metric-mini__desc">{def.description}</span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="zw-muted" style={{ fontSize: 12 }}>No baseline metrics — select a completed experiment above.</div>
              )}
            </CardBody>
          </Card>

          <div className="zw-grid zw-grid--2" style={{ gap: 12 }}>
            <Card>
              <CardHead icon={<ShieldCheck aria-hidden="true" />} title="Stability" subtitle="Torso deviation and angular rate" meta={<Badge tone="preview">Preview</Badge>} />
              <CardBody>
                <div className="zw-grid zw-grid--2" style={{ gap: 10 }}>
                  {(['uprightAngle', 'angularRate'] as const).map((key) => {
                    const def = METRIC_BY_KEY[key];
                    const avail = baselineHasMetrics && baselineMetrics ? baselineMetrics[key] : undefined;
                    return (
                      <Stat
                        key={key}
                        label={def?.label ?? key}
                        value={typeof avail === 'number' ? (key === 'uprightAngle' ? `${avail.toFixed(1)}°` : avail.toFixed(2)) : '—'}
                        unit={typeof avail === 'number' && key === 'angularRate' ? 'rad/s' : undefined}
                      />
                    );
                  })}
                </div>
                <div className="zw-mt-3">
                  <InlineNote icon={<Info aria-hidden="true" />}>
                    Values come from the selected baseline experiment&apos;s preview fixture metrics.
                  </InlineNote>
                </div>
              </CardBody>
            </Card>

            <Card>
              <CardHead icon={<Target aria-hidden="true" />} title="Fall rate & survival" subtitle="Episode termination preview" meta={<Badge tone="preview">Preview</Badge>} />
              <CardBody>
                <div className="zw-grid zw-grid--2" style={{ gap: 10 }}>
                  {(['fallRate', 'survivalTime'] as const).map((key) => {
                    const def = METRIC_BY_KEY[key];
                    const avail = baselineHasMetrics && baselineMetrics ? baselineMetrics[key] : undefined;
                    return (
                      <Stat
                        key={key}
                        label={def?.label ?? key}
                        value={
                          typeof avail === 'number'
                            ? key === 'fallRate'
                              ? fmtPercent(avail, 1)
                              : avail.toFixed(1)
                            : '—'
                        }
                        unit={typeof avail === 'number' && key === 'survivalTime' ? 's' : undefined}
                      />
                    );
                  })}
                </div>
              </CardBody>
            </Card>
          </div>

          {/* Preview modeling demo — explicitly isolated */}
          <Card>
            <CardHead
              icon={<Info aria-hidden="true" />}
              title="Preview modeling demo — episode length"
              subtitle="Illustrative math only — NOT an evaluation result"
              meta={<Badge tone="warn">Demo only</Badge>}
            />
            <CardBody>
              <div className="zw-modeling-demo" data-testid="preview-modeling-demo">
                <Slider
                  label="Illustrative episode length"
                  value={demoEpisodeLength}
                  min={5}
                  max={60}
                  step={1}
                  onChange={setDemoEpisodeLength}
                  format={(v) => `${v} s`}
                  hint="Recalculates an illustrative hazard-rate estimate below. This is a UI demo and does not change any metric or task."
                />
                <div className="zw-row-flex zw-between zw-wrap" style={{ gap: 8, marginTop: 10 }}>
                  <span className="zw-muted" style={{ fontSize: 12 }}>
                    Illustrative estimate (hazard rate from baseline fixture)
                  </span>
                  <span className="zw-mono" style={{ fontSize: 12, color: 'var(--zw-text)' }} data-testid="preview-demo-value">
                    {fmtPercent(demoDerivedFallRate, 1)} · {demoExpectedSurvival.toFixed(1)} s
                  </span>
                </div>
                <div className="zw-mt-2 zw-muted" style={{ fontSize: 11 }}>
                  This control is isolated in the “Preview modeling demo” card. It is not connected to the evaluation task, seeds, or
                  metric results.
                </div>
              </div>
            </CardBody>
          </Card>

          <Card>
            <CardHead icon={<BarChart3 aria-hidden="true" />} title="Baseline metric reference" subtitle={baseline ? `From baseline ${baseline.shortId}` : 'No baseline'} meta={<PreviewBadge />} />
            <CardBody>
              {mode === 'grouped' ? (
                baselineHasMetrics && displayBars.length > 0 ? (
                  <BarChart ariaLabel="Preview baseline metric reference values" data={displayBars} height={220} valueFormat={(v) => fmtNumber(v, 1)} />
                ) : (
                  <EmptyState icon={<BarChart3 aria-hidden="true" />} title="No baseline metric data" description="Select a baseline experiment with metrics." />
                )
              ) : (
                <div className="zw-table-wrap">
                  <table className="zw-table" data-testid="metric-table">
                    <thead>
                      <tr>
                        <th>Metric</th>
                        <th style={{ textAlign: 'right' }}>Baseline value</th>
                        <th>Direction</th>
                        <th>Description</th>
                      </tr>
                    </thead>
                    <tbody>
                      {METRIC_DEFS.map((m) => {
                        const v = baselineHasMetrics && baselineMetrics ? baselineMetrics[m.key] : undefined;
                        return (
                          <tr key={m.key}>
                            <td className="zw-table__strong">{m.label}</td>
                            <td className="zw-table__num">{typeof v === 'number' ? formatMetricValue(m.key, v) : '—'}</td>
                            <td>
                              <Badge tone={m.higherIsBetter ? 'ok' : 'warn'}>{m.higherIsBetter ? 'Higher is better' : 'Lower is better'}</Badge>
                            </td>
                            <td style={{ color: 'var(--zw-text-3)' }}>{m.description}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </CardBody>
          </Card>
        </div>

        {/* Right column */}
        <div className="zw-stack" style={{ gap: 12 }}>
          {/* Evaluation task configuration */}
          <Card>
            <CardHead
              icon={<FlaskConical aria-hidden="true" />}
              title="Evaluation task configuration"
              subtitle="Structure only — evaluation backend not connected"
              meta={<Badge tone="warn">Not connected</Badge>}
            />
            <CardBody>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <InputField
                  label="Task name"
                  value={taskName}
                  onChange={(e) => setTaskName(e.target.value)}
                  data-testid="eval-task-name"
                />
                <div className="zw-grid zw-grid--2" style={{ gap: 10 }}>
                  <SelectField
                    label="Checkpoint"
                    options={checkpointOptions}
                    value={evaluationConfig.checkpointId ?? ''}
                    onChange={(e) => setEvaluationConfig('checkpointId', e.target.value || null)}
                    data-testid="eval-checkpoint"
                  />
                  <SelectField
                    label="Test environment"
                    options={envOptions}
                    value={evaluationConfig.environmentId ?? ''}
                    onChange={(e) => setEvaluationConfig('environmentId', e.target.value || null)}
                    data-testid="eval-environment"
                  />
                </div>
                <div className="zw-grid zw-grid--2" style={{ gap: 10 }}>
                  <InputField
                    label="Episode count"
                    type="number"
                    numeric
                    min={1}
                    max={1000}
                    value={evaluationConfig.episodeCount}
                    onChange={(e) => setEvaluationConfig('episodeCount', Math.max(1, Math.floor(Number(e.target.value) || 1)))}
                    error={evaluationConfig.episodeCount < 1 || evaluationConfig.episodeCount > 1000 ? 'Episode count must be 1–1000.' : undefined}
                    data-testid="eval-episodes"
                  />
                  <InputField
                    label="Random seeds"
                    value={evaluationConfig.seeds}
                    onChange={(e) => setEvaluationConfig('seeds', e.target.value)}
                    error={!seedsValid ? 'Enter at least one integer seed, e.g. 0, 1, 2' : undefined}
                    hint={`${seeds.length} valid seed(s) parsed`}
                    data-testid="eval-seeds"
                  />
                </div>
                {evaluationTaskError ? (
                  <div className="zw-inline-note zw-inline-note--danger" data-testid="eval-error">
                    <AlertTriangle aria-hidden="true" />
                    <div>
                      <strong>Task error.</strong> {evaluationTaskError}
                    </div>
                  </div>
                ) : null}
                <div className="zw-row-flex zw-wrap" style={{ gap: 8 }}>
                  <Button variant="primary" icon={<Play aria-hidden="true" />} onClick={handleCreateTask} data-testid="eval-create">
                    Create preview task
                  </Button>
                  {evaluationTask ? (
                    <>
                      <Button variant="ghost" size="sm" onClick={() => failEvaluationTask('Manual demonstration: evaluation task marked failed. No backend connection.')} data-testid="eval-fail">
                        Mark failed
                      </Button>
                      <Button variant="ghost" size="sm" onClick={rerunEvaluationPreview} data-testid="eval-reset">
                        Reset to not connected
                      </Button>
                      <Button variant="ghost" size="sm" icon={<X aria-hidden="true" />} onClick={clearEvaluationTask}>
                        Clear task
                      </Button>
                    </>
                  ) : null}
                </div>
                <InlineNote icon={<Info aria-hidden="true" />}>
                  Creating a task stores its configuration and a per-seed plan only. Because no evaluation backend is connected,
                  no metric values are generated and every seed remains <strong>not_connected</strong>.
                </InlineNote>
              </div>
            </CardBody>
          </Card>

          {/* Mock evaluation run through the Core Runtime (MOCK engine) */}
          <Card>
            <CardHead
              icon={<Gauge aria-hidden="true" />}
              title="Mock evaluation run"
              subtitle="Runtime evaluation adapter · deterministic MOCK fixtures"
              meta={
                <div className="zw-row-flex" style={{ gap: 6 }}>
                  <Badge tone="preview">MOCK</Badge>
                  <Badge tone="neutral">{runtimeEngines.find((e) => e.kind === 'evaluation')?.engineId ?? 'mock-evaluation'}</Badge>
                </div>
              }
            />
            <CardBody>
              <div className="zw-muted" style={{ fontSize: 12, marginBottom: 10 }}>
                Submits the configured seeds × episode count to the local mock evaluation engine. Every value is a deterministic
                first-party fixture labelled <strong>MOCK</strong> — this is not a real policy evaluation and no simulator or policy is
                loaded.
              </div>
              <div className="zw-row-flex zw-wrap" style={{ gap: 8, marginBottom: 10 }}>
                <Button
                  variant="primary"
                  icon={<Play aria-hidden="true" />}
                  onClick={() => startMockEvaluation()}
                  disabled={mockEvaluation.status === 'queued' || mockEvaluation.status === 'running' || mockEvaluation.status === 'paused' || mockEvaluation.status === 'cancelling'}
                  data-testid="eval-mock-run"
                >
                  Run mock evaluation
                </Button>
                {mockEvaluation.status === 'running' || mockEvaluation.status === 'paused' || mockEvaluation.status === 'queued' || mockEvaluation.status === 'cancelling' ? (
                  <Button variant="ghost" size="sm" icon={<Square aria-hidden="true" />} onClick={cancelMockEvaluation} data-testid="eval-mock-cancel">
                    Cancel
                  </Button>
                ) : null}
                {mockEvaluation.status !== 'idle' ? (
                  <Button variant="ghost" size="sm" onClick={clearMockEvaluation} data-testid="eval-mock-clear">
                    Clear
                  </Button>
                ) : null}
                <Badge tone={mockEvaluation.status === 'completed' ? 'ok' : mockEvaluation.status === 'failed' ? 'danger' : 'neutral'} data-testid="eval-mock-status">
                  {mockEvaluation.status}
                </Badge>
              </div>
              {(mockEvaluation.status === 'queued' || mockEvaluation.status === 'running' || mockEvaluation.status === 'paused' || mockEvaluation.status === 'cancelling') && mockEvaluation.totalSteps > 0 ? (
                <div data-testid="eval-mock-progress">
                  <Progress
                    label={`Mock evaluation progress (${mockEvaluation.step}/${mockEvaluation.totalSteps} episodes)`}
                    value={mockEvaluation.step}
                    max={mockEvaluation.totalSteps}
                    size="sm"
                  />
                </div>
              ) : null}
              {mockEvaluation.error ? (
                <div className="zw-inline-note zw-inline-note--danger zw-mt-2" role="alert" data-testid="eval-mock-error">
                  <AlertTriangle aria-hidden="true" />
                  <span>{mockEvaluation.error}</span>
                </div>
              ) : null}
              {mockEvaluation.result ? (
                <div className="zw-mt-3" data-testid="eval-mock-result">
                  <div className="zw-table-wrap">
                    <table className="zw-table">
                      <thead>
                        <tr>
                          <th>Seed</th>
                          <th style={{ textAlign: 'right' }}>Mean return</th>
                          <th style={{ textAlign: 'right' }}>Fall rate</th>
                          <th style={{ textAlign: 'right' }}>Survival (s)</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {mockEvaluation.result.summary.perSeed.map((s) => (
                          <tr key={s.seed}>
                            <td className="zw-table__num">{s.seed}</td>
                            <td className="zw-table__num">{s.meanReturn === null ? '—' : fmtNumber(s.meanReturn, 1)}</td>
                            <td className="zw-table__num">{s.fallRate === null ? '—' : fmtPercent(s.fallRate, 1)}</td>
                            <td className="zw-table__num">{s.survivalTime === null ? '—' : fmtNumber(s.survivalTime, 2)}</td>
                            <td>
                              <Badge tone="preview">{s.status}</Badge>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="zw-grid zw-grid--3 zw-mt-2" style={{ gap: 8 }} data-testid="eval-mock-summary">
                    {mockEvaluation.result.summary.summaries.map((s) => (
                      <div key={s.metric} className="zw-kv zw-kv--mono">
                        <span className="zw-kv__key">{s.metric === 'meanReturn' ? 'Mean return' : s.metric === 'fallRate' ? 'Fall rate' : 'Survival time'}</span>
                        <span className="zw-kv__val">
                          {s.mean === null ? '—' : fmtNumber(s.mean, 2)} ± {s.std === null ? '—' : fmtNumber(s.std, 2)} (n={s.validSamples}/{s.totalSeeds})
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="zw-mono zw-mt-2" style={{ fontSize: 10.5, color: 'var(--zw-text-4)' }}>
                    digest {mockEvaluation.result.summary.digest.slice(0, 12)} · {mockEvaluation.result.notes}
                  </div>
                </div>
              ) : null}
              {mockEvaluation.logs.length > 0 ? (
                <div className="zw-log-view zw-log-view--panel zw-mt-3" role="log" aria-label="Mock evaluation logs" data-testid="eval-mock-logs">
                  {mockEvaluation.logs.slice(-8).map((l) => (
                    <div key={l.id} className="zw-log-line">
                      <span className="zw-log-line__time">{l.time}</span>
                      <span className={`zw-log-line__level zw-log-line__level--${l.level}`}>{l.level.toUpperCase()}</span>
                      <span className="zw-log-line__msg">{l.message}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </CardBody>
          </Card>

          {/* Multi-seed result structure */}
          <Card>
            <CardHead
              icon={<Activity aria-hidden="true" />}
              title="Multi-seed results"
              subtitle="mean / std / valid samples"
              meta={<Badge tone={evaluationTask ? (evaluationTask.status === 'failed' ? 'danger' : 'warn') : 'neutral'}>{evaluationTask ? (evaluationTask.status === 'failed' ? 'Failed' : 'Not connected') : 'No task'}</Badge>}
            />
            <CardBody>
              {!evaluationTask ? (
                <EmptyState
                  icon={<Activity aria-hidden="true" />}
                  title="No evaluation task yet"
                  description="Configure a checkpoint, test environment, episode count and seed list above, then create a preview task structure. No real results will be generated without a backend."
                />
              ) : (
                <div className="zw-stack" style={{ gap: 12 }} data-testid="eval-results">
                  {evaluationTask.status === 'failed' ? (
                    <div className="zw-inline-note zw-inline-note--danger">
                      <AlertTriangle aria-hidden="true" />
                      <div>
                        <strong>Task failed (preview state).</strong> {evaluationTask.error ?? 'Unknown error'}
                      </div>
                    </div>
                  ) : (
                    <div className="zw-inline-note">
                      <Info aria-hidden="true" />
                      <div>
                        <strong>Not connected.</strong> No evaluation backend is attached. Seed rows are a plan only; metric values are
                        intentionally empty rather than fabricated.
                      </div>
                    </div>
                  )}
                  <div className="zw-table-wrap">
                    <table className="zw-table" data-testid="seed-plan-table">
                      <thead>
                        <tr>
                          <th>Seed</th>
                          <th>Status</th>
                          <th style={{ textAlign: 'right' }}>Mean return</th>
                          <th style={{ textAlign: 'right' }}>Fall rate</th>
                          <th style={{ textAlign: 'right' }}>Survival</th>
                        </tr>
                      </thead>
                      <tbody>
                        {evaluationTask.seedResults.map((r) => (
                          <tr key={r.seed}>
                            <td className="zw-table__strong zw-mono">{r.seed}</td>
                            <td>
                              <Badge tone={evaluationTask.status === 'failed' ? 'danger' : 'warn'}>
                                {evaluationTask.status === 'failed' ? 'Failed' : 'Not connected'}
                              </Badge>
                            </td>
                            <td className="zw-table__num">{r.meanReturn ?? '—'}</td>
                            <td className="zw-table__num">{r.fallRate === null ? '—' : fmtPercent(r.fallRate, 1)}</td>
                            <td className="zw-table__num">{r.survivalTime === null ? '—' : `${r.survivalTime.toFixed(1)} s`}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="zw-table-wrap">
                    <table className="zw-table" data-testid="seed-summary-table">
                      <thead>
                        <tr>
                          <th>Metric</th>
                          <th style={{ textAlign: 'right' }}>Mean</th>
                          <th style={{ textAlign: 'right' }}>Std</th>
                          <th style={{ textAlign: 'right' }}>Valid samples</th>
                        </tr>
                      </thead>
                      <tbody>
                        {evaluationTask.summaries.map((s) => (
                          <tr key={s.metric}>
                            <td className="zw-table__strong">{s.metric}</td>
                            <td className="zw-table__num">{s.mean === null ? '—' : fmtNumber(s.mean, 3)}</td>
                            <td className="zw-table__num">{s.std === null ? '—' : fmtNumber(s.std, 3)}</td>
                            <td className="zw-table__num">
                              {s.validSamples} / {s.totalSeeds}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </CardBody>
          </Card>

          {/* Comparison selection */}
          <Card>
            <CardHead
              icon={<FlaskConical aria-hidden="true" />}
              title="Experiment comparison"
              subtitle="Select up to four experiments to compare"
              meta={<Badge tone="neutral">{selected.length} selected</Badge>}
            />
            <CardBody>
              <div className="zw-stack" style={{ gap: 6 }}>
                {selectable.map((e) => {
                  const checked = selectedIds.includes(e.id);
                  return (
                    <div key={e.id} className={`zw-compare-row${checked ? ' is-checked' : ''}`}>
                      <Checkbox
                        checked={checked}
                        onChange={() => toggleExperiment(e.id)}
                        label={
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <span className="zw-mono" style={{ fontSize: 11, color: 'var(--zw-text-3)' }}>{e.shortId}</span>
                            <span style={{ color: 'var(--zw-text)' }}>{e.name}</span>
                            <StatusPill status={e.status} />
                          </span>
                        }
                      />
                      <span className="zw-muted" style={{ fontSize: 11 }}>
                        {TERRAINS.find((t) => t.id === e.terrain)?.name} · {TASKS.find((t) => t.id === e.task)?.name}
                      </span>
                    </div>
                  );
                })}
              </div>
              <div className="zw-mt-2" style={{ display: 'flex', gap: 8 }}>
                <Button variant="ghost" size="sm" icon={<X aria-hidden="true" />} onClick={() => setSelectedIds([])} disabled={selectedIds.length === 0}>
                  Clear selection
                </Button>
              </div>
            </CardBody>
          </Card>

          {selected.length === 0 ? (
            <Card>
              <CardBody>
                <EmptyState
                  icon={<BarChart3 aria-hidden="true" />}
                  title="Select experiments to compare"
                  description="Choose at least two experiments above to populate the comparison charts."
                />
              </CardBody>
            </Card>
          ) : (
            <>
              <Card>
                <CardHead icon={<TrendingDown aria-hidden="true" />} title="Comparison chart" subtitle="Mean return across preview update axis" meta={<PreviewBadge />} />
                <CardBody>
                  {selected.length === 1 ? (
                    <LineChart
                      ariaLabel="Preview learning curve comparison"
                      labels={selected[0]!.learningCurve.filter((_, i) => i % 4 === 0).map((c) => String(c.update))}
                      height={220}
                      series={[
                        {
                          id: selected[0]!.id,
                          label: selected[0]!.shortId,
                          color: 'var(--zw-chart-1)',
                          values: selected[0]!.learningCurve.filter((_, i) => i % 4 === 0).map((c) => c.reward),
                          showArea: true,
                        },
                      ]}
                    />
                  ) : (
                    <LineChart
                      ariaLabel="Preview learning curve comparison"
                      labels={selected[0]!.learningCurve.filter((_, i) => i % 4 === 0).map((c) => String(c.update))}
                      height={220}
                      series={selected.map((e, i) => {
                        const colors = ['var(--zw-chart-1)', 'var(--zw-chart-2)', 'var(--zw-chart-3)', 'var(--zw-chart-4)'];
                        return {
                          id: e.id,
                          label: e.shortId,
                          color: colors[i % colors.length]!,
                          values: e.learningCurve.filter((_, i2) => i2 % 4 === 0).map((c) => c.reward),
                          showArea: false,
                        };
                      })}
                    />
                  )}
                </CardBody>
              </Card>

              <Card>
                <CardHead icon={<BarChart3 aria-hidden="true" />} title="Metric comparison" subtitle="Normalised to the group maximum per metric" meta={<PreviewBadge />} />
                <CardBody>
                  <div className="zw-comparison" data-testid="comparison-bars">
                    {comparisonRows.map(({ def, values, max }) => (
                      <div key={def.key} className="zw-comparison__row">
                        <div className="zw-comparison__head">
                          <span className="zw-comparison__label">{def.label}</span>
                          <span className="zw-comparison__unit">{def.unit}</span>
                        </div>
                        <div className="zw-comparison__bars">
                          {values.map((v, i) => {
                            const exp = selected[i]!;
                            const w = Math.max(2, (Math.abs(v) / max) * 100);
                            return (
                              <div key={exp.id} className="zw-comparison__bar-line">
                                <span className="zw-comparison__id zw-mono">{exp.shortId}</span>
                                <div className="zw-comparison__track">
                                  <div
                                    className="zw-comparison__fill"
                                    style={{
                                      width: `${w}%`,
                                      background: ['var(--zw-chart-1)', 'var(--zw-chart-2)', 'var(--zw-chart-3)', 'var(--zw-chart-4)'][i % 4],
                                    }}
                                  />
                                </div>
                                <span className="zw-comparison__val zw-mono">
                                  {def.key === 'fallRate' || def.key === 'stepSymmetry' ? fmtPercent(v, 1) : fmtNumber(v, def.decimals)}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </CardBody>
              </Card>

              <Card>
                <CardHead icon={<FlaskConical aria-hidden="true" />} title="Selected experiments" meta={<Badge tone="neutral">{selected.length}</Badge>} />
                <CardBody flush>
                  {selected.map((e) => (
                    <button
                      key={e.id}
                      type="button"
                      className="zw-row zw-row--interactive"
                      style={{ width: '100%', textAlign: 'left', color: 'inherit' }}
                      onClick={() => {
                        selectExperiment(e.id);
                        navigate(`/experiments/${e.id}`);
                      }}
                    >
                      <div className="zw-row__main">
                        <div className="zw-row__title">{e.name}</div>
                        <div className="zw-row__sub">
                          <span className="zw-mono">{e.shortId}</span>
                          <span>·</span>
                          <span>{e.task}</span>
                          <span>·</span>
                          <span>{e.terrain}</span>
                        </div>
                      </div>
                      <StatusPill status={e.status} />
                      <ChevronRight aria-hidden="true" style={{ width: 14, height: 14, color: 'var(--zw-text-4)' }} />
                    </button>
                  ))}
                </CardBody>
              </Card>
            </>
          )}
        </div>
      </div>

      <div className="zw-mt-4">
        <InlineNote icon={<ArrowUpRight aria-hidden="true" />}>
          <strong>Comparison note.</strong> All values on this page are deterministic preview fixtures. They illustrate the
          intended evaluation methodology and layout, and must not be interpreted as measured locomotion or stability
          performance of a trained policy. Exported JSON/CSV files are tagged <strong>preview: true</strong> and{' '}
          <strong>backendConnected: false</strong>.
        </InlineNote>
      </div>
    </div>
  );
}
