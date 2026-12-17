import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  Bookmark,
  BrainCircuit,
  Check,
  CircleCheck,
  Cpu,
  Eye,
  FlaskConical,
  Gauge,
  History,
  Info,
  Play,
  Pause,
  RotateCcw,
  Save,
  Server,
  Square,
  Terminal,
  TrendingDown,
  Trophy,
  Wrench,
} from 'lucide-react';
import { useAppState } from '../lib/store';
import {
  ACTION_SPACE,
  DEFAULT_REWARD_WEIGHTS,
  HIDDEN_UNIT_OPTIONS,
  REWARD_WEIGHT_META,
  ROBOT_JOINTS,
  TRAINING_PRESETS,
  buildTrainingCurve,
  getRobot,
  getTask,
  getTerrain,
  type RewardWeightKey,
} from '../lib/data';
import { fmtDate, fmtInt, fmtNumber } from '../lib/format';
import { isRuntimeTrainingRun } from '../lib/runtimeBridge';
import { buildCheckpointManifest } from '../lib/experimentExport';
import { downloadTextFile, exportTimestamp } from '../lib/evaluationExport';
import { PageHeader } from '../components/ui/PageHeader';
import { Card, CardBody, CardHead } from '../components/ui/Card';
import { Badge, PreviewBadge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { SelectField, InputField } from '../components/ui/Field';
import { Slider, SwitchRow } from '../components/ui/Controls';
import { InlineNote, Progress, KeyValue, EmptyState } from '../components/ui/DataDisplay';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { Modal } from '../components/ui/Modal';
import { StatusPill, RunStatusPill } from '../components/ui/StatusPill';
import { LineChart } from '../components/charts/LineChart';
import { DonutChart } from '../components/charts/DonutChart';
import { RoundMeter } from '../components/charts/RoundMeter';

const LR_OPTIONS = [1e-4, 1.5e-4, 2e-4, 2.5e-4, 3e-4, 4e-4, 5e-4].map((v) => ({
  value: String(v),
  label: `${v.toExponential(1)}`,
}));

function formatLr(v: number): string {
  return v.toExponential(1);
}

export function TrainingCenterPage() {
  const navigate = useNavigate();
  const {
    experiments,
    trainingConfig,
    setTrainingConfig,
    resetTrainingConfig,
    rewardWeights,
    setRewardWeight,
    resetRewardWeights,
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
    getTrainingLogs,
    activeRunId,
    targetExperimentId,
    setTargetExperiment,
    createExperiment,
    envConfig,
    getLatestRun,
    getExperimentRuns,
    runtimeRecovery,
    dismissRuntimeRecovery,
    toast,
  } = useAppState();

  const [presetId, setPresetId] = useState<string | null>('balanced');
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const [newExpOpen, setNewExpOpen] = useState(false);
  const [newExpName, setNewExpName] = useState('');
  const [newExpError, setNewExpError] = useState<string | null>(null);

  const maxUpdates = trainingConfig.maxUpdates;
  const running = trainingStatus === 'running';
  const paused = trainingStatus === 'paused';
  const finished = trainingStatus === 'finished';

  const targetExperiment = experiments.find((e) => e.id === targetExperimentId) ?? null;
  const latestTargetRun = targetExperiment ? getLatestRun(targetExperiment.id) : null;

  const curve = useMemo(
    () => buildTrainingCurve(trainingConfig.seed, maxUpdates, 720),
    [trainingConfig.seed, maxUpdates],
  );

  const labels = curve.map((c) => String(c.update));
  const fullReward = curve.map((c) => c.reward);
  const fullPolicyLoss = curve.map((c) => c.policyLoss);
  const fullValueLoss = curve.map((c) => c.valueLoss);
  const fullEntropy = curve.map((c) => c.entropy);

  const revealCount = trainingStatus === 'idle' ? 0 : Math.min(curve.length, trainingUpdate + 1);
  const rewardSeries = fullReward.slice(0, revealCount);
  const policySeries = fullPolicyLoss.slice(0, revealCount);
  const valueSeries = fullValueLoss.slice(0, revealCount);
  const entropySeries = fullEntropy.slice(0, revealCount);

  const currentReward = rewardSeries.at(-1) ?? 0;
  const latestPolicyLoss = policySeries.at(-1) ?? 0;
  const progressPct = maxUpdates > 0 ? (trainingUpdate / maxUpdates) * 100 : 0;

  const applyPreset = (id: string) => {
    const preset = TRAINING_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    setPresetId(id);
    for (const [k, v] of Object.entries(preset.patch)) {
      setTrainingConfig(k as keyof typeof trainingConfig, v as never);
    }
    toast(`Preset applied: ${preset.name}`, { description: 'Hyperparameters updated in the preview form.', tone: 'info' });
  };

  const customDirty = useMemo(() => {
    const p = TRAINING_PRESETS.find((x) => x.id === presetId);
    if (!p) return true;
    return Object.entries(p.patch).some(([k, v]) => trainingConfig[k as keyof typeof trainingConfig] !== v);
  }, [presetId, trainingConfig]);

  const totalReward = REWARD_WEIGHT_META.reduce((acc, m) => acc + rewardWeights[m.key], 0);
  const donutSegments = REWARD_WEIGHT_META.map((m, i) => ({
    id: m.key,
    label: m.label,
    value: rewardWeights[m.key],
    color: ['var(--zw-chart-1)', 'var(--zw-chart-2)', 'var(--zw-chart-3)', 'var(--zw-chart-4)', 'var(--zw-chart-5)', '#7d8698'][i] ?? '#7d8698',
  }));

  const selectedCheckpoint = checkpoints.find((c) => c.id === selectedCheckpointId) ?? checkpoints.find((c) => c.status === 'selected') ?? null;

  const statusBadge = running ? (
    <Badge tone="accent" icon={<span className="zw-dot zw-dot--accent zw-dot--pulse" />}>
      Running · preview
    </Badge>
  ) : paused ? (
    <Badge tone="warn">Paused · preview</Badge>
  ) : finished ? (
    <Badge tone="ok">Completed · preview</Badge>
  ) : (
    <Badge tone="neutral">Idle</Badge>
  );

  const trainingLogs = getTrainingLogs(120);

  /* ---------------- context: robot / task / environment for the run ------- */
  const robotId = targetExperiment?.robotId ?? 'zw-h1';
  const taskId = targetExperiment?.task ?? 'flat-locomotion';
  const robot = getRobot(robotId);
  const task = getTask(taskId);
  const terrain = getTerrain(envConfig.terrain);

  const handleStart = () => {
    const run = startTraining();
    if (!run) return;
  };

  const openNewExperiment = () => {
    setNewExpName(targetExperiment ? `${targetExperiment.name} — run` : `Preview experiment ${experiments.length + 1}`);
    setNewExpError(null);
    setNewExpOpen(true);
  };

  const submitNewExperiment = () => {
    const trimmed = newExpName.trim();
    if (trimmed.length < 3) {
      setNewExpError('Give the experiment a name of at least 3 characters.');
      return;
    }
    if (experiments.some((e) => e.name.toLowerCase() === trimmed.toLowerCase())) {
      setNewExpError('An experiment with this name already exists.');
      return;
    }
    const exp = createExperiment({
      name: trimmed,
      task: taskId,
      terrain: envConfig.terrain,
      robotId,
      config: { ...trainingConfig },
      env: JSON.parse(JSON.stringify(envConfig)),
      reward: { ...rewardWeights },
    });
    setTargetExperiment(exp.id);
    setNewExpOpen(false);
    toast('Target experiment created (preview)', {
      description: `${exp.shortId} bound to the current PPO / environment / reward configuration.`,
      tone: 'success',
    });
  };

  const targetArchived = targetExperiment?.status === 'archived';

  return (
    <div className="zw-page" data-testid="page-training">
      <PageHeader
        eyebrow={
          <>
            <span className="zw-eyebrow">Workspace</span>
            <PreviewBadge />
          </>
        }
        title="Training Center"
        description="Configure the PPO preview form, target an experiment, run a preview timer and inspect the run's logs and checkpoint fixtures. No model is trained and no backend is attached."
        actions={
          <>
            <Button variant="outline" icon={<RotateCcw aria-hidden="true" />} onClick={() => setConfirmReset(true)}>
              Reset configuration
            </Button>
            {running ? (
              <>
                <Button variant="default" icon={<Pause aria-hidden="true" />} onClick={pauseTraining} data-testid="training-pause">
                  Pause
                </Button>
                <Button variant="danger" icon={<Square aria-hidden="true" />} onClick={() => setConfirmStop(true)} data-testid="training-stop">
                  Stop
                </Button>
              </>
            ) : paused ? (
              <>
                <Button variant="primary" icon={<Play aria-hidden="true" />} onClick={resumeTraining} data-testid="training-resume">
                  Resume preview
                </Button>
                <Button variant="danger" icon={<Square aria-hidden="true" />} onClick={() => setConfirmStop(true)} data-testid="training-stop">
                  Stop
                </Button>
              </>
            ) : (
              <Button
                variant="primary"
                icon={<Play aria-hidden="true" />}
                onClick={handleStart}
                data-testid="training-start"
                disabled={!targetExperiment || targetArchived}
                data-tip={!targetExperiment ? 'Select a target experiment first' : targetArchived ? 'Target experiment is archived' : undefined}
              >
                {finished ? 'Run preview again' : 'Start preview run'}
              </Button>
            )}
          </>
        }
      />

      {/* Context strip: target experiment, robot, task, environment */}
      <div className="zw-context-strip zw-mb-3" data-testid="training-context-strip">
        <span className="zw-context-strip__item">
          <span className="zw-eyebrow">Target experiment</span>
          {targetExperiment ? (
            <span className="zw-row-flex" style={{ gap: 6 }}>
              <Badge tone="neutral">{targetExperiment.shortId}</Badge>
              <StatusPill status={targetExperiment.status} />
              <Button variant="ghost" size="sm" onClick={() => navigate(`/experiments/${targetExperiment.id}`)}>
                Open
              </Button>
            </span>
          ) : (
            <Badge tone="warn">None selected</Badge>
          )}
        </span>
        <span className="zw-context-strip__item">
          <span className="zw-eyebrow">Robot</span>
          <Badge tone="neutral">{robot.name} · {robot.dof} DoF</Badge>
        </span>
        <span className="zw-context-strip__item">
          <span className="zw-eyebrow">Task</span>
          <Badge tone="neutral">{task?.name ?? taskId}</Badge>
        </span>
        <span className="zw-context-strip__item">
          <span className="zw-eyebrow">Environment</span>
          <Badge tone="neutral">{terrain?.name ?? envConfig.terrain}</Badge>
        </span>
      </div>

      {runtimeRecovery.recoveredRunIds.length > 0 || runtimeRecovery.discardedPersistedState ? (
        <div className="zw-inline-note zw-inline-note--danger zw-mb-3" role="status" data-testid="runtime-recovery-note">
          <AlertTriangle aria-hidden="true" />
          <span>
            <strong>Runtime recovery.</strong>{' '}
            {runtimeRecovery.recoveredRunIds.length > 0
              ? `${runtimeRecovery.recoveredRunIds.length} run${runtimeRecovery.recoveredRunIds.length > 1 ? 's were' : ' was'} still non-terminal when the previous session ended and ${runtimeRecovery.recoveredRunIds.length > 1 ? 'were' : 'was'} marked FAILED (RECOVERY_INTERRUPTED) — never fake-completed. Resubmit to run again.`
              : 'Persisted runtime state was invalid and discarded; the runtime started empty.'}{' '}
            <Button variant="ghost" size="sm" onClick={dismissRuntimeRecovery}>
              Dismiss
            </Button>
          </span>
        </div>
      ) : null}

      <div className="zw-grid" style={{ gridTemplateColumns: 'minmax(0, 340px) minmax(0, 1fr)', alignItems: 'start' }}>
        {/* Left: PPO configuration */}
        <div className="zw-stack" style={{ gap: 12 }}>
          <Card>
            <CardHead icon={<BrainCircuit aria-hidden="true" />} title="Target experiment" meta={<Badge tone="neutral">{experiments.length} available</Badge>} />
            <CardBody>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <SelectField
                  label="Bind preview run to"
                  options={[
                    { value: '', label: '— Select experiment —' },
                    ...experiments.map((e) => ({
                      value: e.id,
                      label: `${e.shortId} · ${e.name}${e.status === 'draft' ? ' (draft)' : e.status === 'archived' ? ' (archived)' : ''}`,
                    })),
                  ]}
                  value={targetExperimentId ?? ''}
                  onChange={(e) => setTargetExperiment(e.target.value || null)}
                  data-testid="target-experiment-select"
                  hint="Runs are written to this experiment; its status is derived from its runs."
                />
                <div className="zw-row-flex zw-wrap" style={{ gap: 8 }}>
                  <Button variant="default" size="sm" icon={<Save aria-hidden="true" />} onClick={openNewExperiment} data-testid="training-new-experiment">
                    New experiment from current config
                  </Button>
                  {!targetExperiment && experiments[0] ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        const draft = experiments.find((e) => e.status === 'draft') ?? experiments[0]!;
                        setTargetExperiment(draft.id);
                      }}
                    >
                      Pick {experiments.find((e) => e.status === 'draft')?.shortId ?? experiments[0].shortId}
                    </Button>
                  ) : null}
                </div>
                {targetExperiment ? (
                  <div className="zw-inline-note">
                    <Info aria-hidden="true" />
                    <div>
                      <strong>{targetExperiment.shortId}</strong> · {targetExperiment.name} — {latestTargetRun ? `latest run ${latestTargetRun.runId} (${latestTargetRun.status})` : 'no runs yet'}.
                      {targetExperiment.status === 'draft' ? ' Starting a run switches it to running.' : ''}
                    </div>
                  </div>
                ) : (
                  <InlineNote icon={<Info aria-hidden="true" />}>
                    Select an existing experiment or create a new one. A preview run record will be created with a unique
                    runId and bound to the experiment.
                  </InlineNote>
                )}
              </div>
            </CardBody>
          </Card>

          <Card>
            <CardHead icon={<BrainCircuit aria-hidden="true" />} title="PPO configuration" meta={<Badge tone="accent">PPO</Badge>} />
            <CardBody>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <SelectField
                  label="Algorithm"
                  options={[{ value: 'PPO', label: 'PPO · Proximal Policy Optimization' }]}
                  value={trainingConfig.algorithm}
                  disabled
                  hint="Only PPO is offered in this preview form."
                />
                <div className="zw-grid zw-grid--2" style={{ gap: 10 }}>
                  <SelectField
                    label="Learning rate"
                    options={LR_OPTIONS}
                    value={String(trainingConfig.learningRate)}
                    onChange={(e) => setTrainingConfig('learningRate', Number(e.target.value))}
                    data-testid="lr-select"
                  />
                  <SelectField
                    label="Activation"
                    options={[
                      { value: 'tanh', label: 'tanh' },
                      { value: 'relu', label: 'ReLU' },
                      { value: 'elu', label: 'ELU' },
                    ]}
                    value={trainingConfig.activation}
                    onChange={(e) => setTrainingConfig('activation', e.target.value as 'tanh' | 'relu' | 'elu')}
                  />
                </div>
                <Slider label="Discount factor γ" value={trainingConfig.gamma} min={0.9} max={0.999} step={0.001} onChange={(v) => setTrainingConfig('gamma', v)} format={(v) => v.toFixed(3)} />
                <Slider label="GAE λ" value={trainingConfig.gaeLambda} min={0.8} max={1} step={0.01} onChange={(v) => setTrainingConfig('gaeLambda', v)} format={(v) => v.toFixed(2)} />
                <Slider label="Clip range ε" value={trainingConfig.clipRange} min={0.05} max={0.4} step={0.01} onChange={(v) => setTrainingConfig('clipRange', v)} format={(v) => v.toFixed(2)} />
                <Slider label="Entropy coefficient" value={trainingConfig.entropyCoeff} min={0} max={0.05} step={0.001} onChange={(v) => setTrainingConfig('entropyCoeff', v)} format={(v) => v.toFixed(3)} />
              </div>
            </CardBody>
          </Card>

          <Card>
            <CardHead icon={<Gauge aria-hidden="true" />} title="Training parameters" meta={<Badge tone="preview">Preview</Badge>} />
            <CardBody>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div className="zw-grid zw-grid--2" style={{ gap: 10 }}>
                  <InputField label="Rollout steps" type="number" numeric min={256} max={32768} step={256} value={trainingConfig.rolloutSteps} onChange={(e) => setTrainingConfig('rolloutSteps', Math.max(256, Number(e.target.value) || 0))} />
                  <InputField label="Minibatch size" type="number" numeric min={8} max={1024} step={8} value={trainingConfig.minibatchSize} onChange={(e) => setTrainingConfig('minibatchSize', Math.max(8, Number(e.target.value) || 0))} />
                  <InputField label="Epochs / update" type="number" numeric min={1} max={40} value={trainingConfig.epochsPerUpdate} onChange={(e) => setTrainingConfig('epochsPerUpdate', Math.max(1, Number(e.target.value) || 1))} />
                  <InputField label="Seed" type="number" numeric min={0} max={9999} value={trainingConfig.seed} onChange={(e) => setTrainingConfig('seed', Math.max(0, Math.floor(Number(e.target.value) || 0)))} data-testid="seed-input" />
                </div>
                <SelectField
                  label="Policy hidden units"
                  options={HIDDEN_UNIT_OPTIONS.map((o) => ({ value: o, label: o }))}
                  value={trainingConfig.hiddenUnits}
                  onChange={(e) => setTrainingConfig('hiddenUnits', e.target.value)}
                />
                <Slider label="Max updates" value={trainingConfig.maxUpdates} min={10} max={400} step={10} onChange={(v) => setTrainingConfig('maxUpdates', v)} format={(v) => `${v}`} hint="Preview runs advance one update every 300 ms." />
                <SwitchRow label="Normalize observations" description="Standardize observation inputs at runtime." checked={trainingConfig.obsNorm} onChange={(v) => setTrainingConfig('obsNorm', v)} />
                <SwitchRow label="Normalize rewards" description="Scale reward signal during rollouts." checked={trainingConfig.rewardNorm} onChange={(v) => setTrainingConfig('rewardNorm', v)} />
              </div>
            </CardBody>
          </Card>

          <Card>
            <CardHead icon={<Bookmark aria-hidden="true" />} title="Presets" meta={customDirty ? <Badge tone="warn">Custom</Badge> : <Badge tone="ok">Preset</Badge>} />
            <CardBody>
              <div className="zw-stack" style={{ gap: 8 }}>
                {TRAINING_PRESETS.map((p) => {
                  const active = presetId === p.id && !customDirty;
                  return (
                    <button key={p.id} type="button" className={`zw-preset${active ? ' is-active' : ''}`} onClick={() => applyPreset(p.id)} aria-pressed={active}>
                      <div style={{ minWidth: 0, textAlign: 'left' }}>
                        <div className="zw-preset__name">{p.name}</div>
                        <div className="zw-preset__desc">{p.description}</div>
                      </div>
                      {active ? <Check aria-hidden="true" style={{ width: 14, height: 14, color: 'var(--zw-accent-strong)', flex: 'none' }} /> : null}
                    </button>
                  );
                })}
              </div>
            </CardBody>
          </Card>
        </div>

        {/* Right: status + charts */}
        <div className="zw-stack" style={{ gap: 12 }}>
          <Card>
            <CardHead
              icon={<Activity aria-hidden="true" />}
              title="Training status"
              subtitle={activeRunId ? `Run ${activeRunId} · bound to ${targetExperiment?.shortId ?? '—'}` : 'Local preview timer · no backend'}
              meta={
                <span className="zw-row-flex" style={{ gap: 6 }}>
                  {statusBadge}
                  {trainingStatus === 'running' || trainingStatus === 'paused' ? (
                    <Button variant="ghost" size="sm" icon={<AlertTriangle aria-hidden="true" />} onClick={() => failRun()} data-testid="training-fail" data-tip="Demonstrate the failed state">
                      Mark failed
                    </Button>
                  ) : null}
                </span>
              }
            />
            <CardBody>
              <div className="zw-grid" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 12 }}>
                <div>
                  <div className="zw-eyebrow" style={{ marginBottom: 4 }}>Update</div>
                  <div className="zw-mono" style={{ fontSize: 20, fontWeight: 600 }} data-testid="training-update">
                    {trainingUpdate}
                    <span style={{ color: 'var(--zw-text-4)', fontSize: 13, fontWeight: 400 }}> / {trainingTotalUpdates}</span>
                  </div>
                </div>
                <div>
                  <div className="zw-eyebrow" style={{ marginBottom: 4 }}>Mean return</div>
                  <div className="zw-mono" style={{ fontSize: 20, fontWeight: 600 }} data-testid="training-return">
                    {revealCount > 0 ? fmtNumber(currentReward, 0) : '—'}
                  </div>
                </div>
                <div>
                  <div className="zw-eyebrow" style={{ marginBottom: 4 }}>Policy loss</div>
                  <div className="zw-mono" style={{ fontSize: 20, fontWeight: 600 }}>
                    {revealCount > 0 ? fmtNumber(latestPolicyLoss, 4) : '—'}
                  </div>
                </div>
                <div>
                  <div className="zw-eyebrow" style={{ marginBottom: 4 }}>Checkpoints</div>
                  <div className="zw-mono" style={{ fontSize: 20, fontWeight: 600 }} data-testid="training-checkpoint-count">{checkpoints.length}</div>
                </div>
              </div>
              <div className="zw-divider" />
              <div className="zw-row-flex zw-gap-3" style={{ alignItems: 'center' }}>
                <RoundMeter value={progressPct / 100} sublabel="Progress" color={finished ? 'var(--zw-ok)' : 'var(--zw-accent)'} size={74} />
                <div className="zw-grow">
                  <Progress label="Preview run progress" value={trainingUpdate} max={trainingTotalUpdates} valueLabel={`${fmtInt(progressPct)}%`} tone={finished ? 'ok' : 'accent'} />
                  <div className="zw-row-flex zw-between zw-mt-3" style={{ gap: 12 }}>
                    <div>
                      <div className="zw-eyebrow" style={{ marginBottom: 2 }}>Elapsed (preview timer)</div>
                      <div className="zw-mono" style={{ fontSize: 12, color: 'var(--zw-text-2)' }}>{fmtInt(trainingUpdate * 0.3)} s</div>
                    </div>
                    <div>
                      <div className="zw-eyebrow" style={{ marginBottom: 2 }}>Remaining (preview timer)</div>
                      <div className="zw-mono" style={{ fontSize: 12, color: 'var(--zw-text-2)' }}>{fmtInt(Math.max(0, trainingTotalUpdates - trainingUpdate) * 0.3)} s</div>
                    </div>
                    <div>
                      <div className="zw-eyebrow" style={{ marginBottom: 2 }}>Seed</div>
                      <div className="zw-mono" style={{ fontSize: 12, color: 'var(--zw-text-2)' }}>{trainingConfig.seed}</div>
                    </div>
                  </div>
                </div>
              </div>
              <div className="zw-mt-3">
                <InlineNote icon={<Info aria-hidden="true" />}>
                  <strong>Preview mode.</strong> Starting a run submits a task to the local MOCK runtime training engine, which advances
                  deterministic update steps and records progress/logs/checkpoint metadata. No model is trained, no rollout is collected
                  and no weights or files are produced.
                </InlineNote>
              </div>
            </CardBody>
          </Card>

          <Card>
            <CardHead icon={<TrendingDown aria-hidden="true" />} title="Reward chart" subtitle="Preview fixture · mean episodic return over updates" meta={<PreviewBadge />} />
            <CardBody>
              {revealCount === 0 ? (
                <div className="zw-chart-placeholder" data-testid="reward-empty">
                  <div className="zw-chart-placeholder__icon"><TrendingDown aria-hidden="true" /></div>
                  <div className="zw-chart-placeholder__title">No preview run yet</div>
                  <div className="zw-chart-placeholder__desc">
                    Start a preview run to reveal a deterministic fixture curve. This is a presentation placeholder — no training is performed.
                  </div>
                  <div className="zw-chart-placeholder__axes" aria-hidden="true">
                    <span>update</span>
                    <span>mean return</span>
                  </div>
                </div>
              ) : (
                <LineChart
                  ariaLabel="Preview reward curve — mean return by update"
                  labels={labels}
                  height={250}
                  xTickCount={7}
                  series={[{ id: 'reward', label: 'Mean return (preview)', color: 'var(--zw-chart-1)', values: rewardSeries, showArea: true }]}
                />
              )}
            </CardBody>
          </Card>

          <div className="zw-grid zw-grid--2" style={{ gap: 12 }}>
            <Card>
              <CardHead icon={<Activity aria-hidden="true" />} title="Loss & entropy" meta={<Badge tone="preview">Preview</Badge>} />
              <CardBody>
                <LineChart
                  ariaLabel="Preview policy loss, value loss and entropy by update"
                  labels={labels}
                  height={190}
                  xTickCount={5}
                  series={[
                    { id: 'policy', label: 'Policy loss', color: 'var(--zw-chart-4)', values: policySeries, showArea: false },
                    { id: 'value', label: 'Value loss', color: 'var(--zw-chart-3)', values: valueSeries, showArea: false },
                    { id: 'entropy', label: 'Entropy', color: 'var(--zw-chart-2)', values: entropySeries, showArea: false },
                  ]}
                />
              </CardBody>
            </Card>

            <Card>
              <CardHead icon={<CircleCheck aria-hidden="true" />} title="Reward composition" subtitle="Preview weights — not used for training" meta={<Badge tone="preview">Preview</Badge>} />
              <CardBody>
                <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                  <DonutChart ariaLabel="Preview reward weight distribution" segments={donutSegments} centerValue={totalReward.toFixed(2)} centerLabel="Σ weight" size={124} />
                  <div className="zw-stack zw-grow" style={{ gap: 7, minWidth: 170 }}>
                    {REWARD_WEIGHT_META.map((m, i) => (
                      <div key={m.key} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                        <span className="zw-legend-swatch" style={{ background: ['var(--zw-chart-1)', 'var(--zw-chart-2)', 'var(--zw-chart-3)', 'var(--zw-chart-4)', 'var(--zw-chart-5)', '#7d8698'][i] }} />
                        <span style={{ color: 'var(--zw-text-2)', flex: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{m.label}</span>
                        <span className="zw-mono" style={{ color: 'var(--zw-text)', fontSize: 11 }}>{rewardWeights[m.key].toFixed(2)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </CardBody>
            </Card>
          </div>

          {/* Observation & Action space panels */}
          <div className="zw-grid zw-grid--2" style={{ gap: 12 }}>
            <Card>
              <CardHead icon={<Eye aria-hidden="true" />} title="Observation space" subtitle={`Derived from ${robot.name} metadata · preview`} meta={<Badge tone="preview">Preview</Badge>} />
              <CardBody>
                <div className="zw-kv zw-kv--mono">
                  <span className="zw-kv__key">Base pose</span>
                  <span className="zw-kv__val">{robot.baseDof} DoF (position + orientation)</span>
                  <span className="zw-kv__key">Base velocity</span>
                  <span className="zw-kv__val">{robot.baseDof} DoF (linear + angular)</span>
                  <span className="zw-kv__key">Joint state</span>
                  <span className="zw-kv__val">{robot.dof} positions + {robot.dof} velocities</span>
                  <span className="zw-kv__key">Total nominal dim</span>
                  <span className="zw-kv__val">{robot.baseDof * 2 + robot.dof * 2}</span>
                  <span className="zw-kv__key">Observation norm.</span>
                  <span className="zw-kv__val">{trainingConfig.obsNorm ? 'On' : 'Off'}</span>
                  <span className="zw-kv__key">Source</span>
                  <span className="zw-kv__val">Robot metadata ({robot.id}) — display estimate</span>
                </div>
                <div className="zw-mt-3">
                  <InlineNote icon={<Info aria-hidden="true" />}>
                    Observation layout is derived from the robot registry metadata. No real observation pipeline exists yet.
                  </InlineNote>
                </div>
              </CardBody>
            </Card>

            <Card>
              <CardHead icon={<Wrench aria-hidden="true" />} title="Action space" subtitle={`Derived from ${robot.name} metadata · preview`} meta={<Badge tone="preview">Preview</Badge>} />
              <CardBody>
                <div className="zw-kv zw-kv--mono">
                  <span className="zw-kv__key">Type</span>
                  <span className="zw-kv__val">{ACTION_SPACE.type}</span>
                  <span className="zw-kv__key">Action dim</span>
                  <span className="zw-kv__val">{robot.actuators} actuators</span>
                  <span className="zw-kv__key">Joint mapping</span>
                  <span className="zw-kv__val">{ROBOT_JOINTS.length} revolute joints</span>
                  <span className="zw-kv__key">Range</span>
                  <span className="zw-kv__val">Normalized [-1, 1] → joint limits</span>
                  <span className="zw-kv__key">Actuator model</span>
                  <span className="zw-kv__val">Not available in preview</span>
                </div>
                <div className="zw-mt-3">
                  <div className="zw-eyebrow zw-mb-2">Joint map (preview ranges)</div>
                  <div className="zw-table-wrap" style={{ maxHeight: 168, overflowY: 'auto', border: '1px solid var(--zw-line-soft)', borderRadius: 8 }}>
                    <table className="zw-table" data-testid="action-joint-map">
                      <thead>
                        <tr>
                          <th>Joint</th>
                          <th>Group</th>
                          <th style={{ textAlign: 'right' }}>Range</th>
                          <th style={{ textAlign: 'right' }}>Home</th>
                        </tr>
                      </thead>
                      <tbody>
                        {ROBOT_JOINTS.map((j) => (
                          <tr key={j.name}>
                            <td className="zw-table__strong zw-mono" style={{ fontSize: 11 }}>{j.name}</td>
                            <td style={{ color: 'var(--zw-text-3)', fontSize: 11 }}>{j.group}</td>
                            <td className="zw-table__num">{j.range[0]}°…{j.range[1]}°</td>
                            <td className="zw-table__num">{j.home}°</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
                <div className="zw-mt-3">
                  <InlineNote icon={<Info aria-hidden="true" />}>{ACTION_SPACE.note}</InlineNote>
                </div>
              </CardBody>
            </Card>
          </div>

          {/* Training logs + resource monitoring */}
          <div className="zw-grid zw-grid--2" style={{ gap: 12 }}>
            <Card>
              <CardHead
                icon={<Terminal aria-hidden="true" />}
                title="Training logs"
                subtitle={activeRunId ? `${activeRunId} · preview run log` : targetExperiment ? `Latest run of ${targetExperiment.shortId}` : 'No run selected'}
                meta={<Badge tone="preview">Preview</Badge>}
              />
              <CardBody flush>
                {trainingLogs.length === 0 ? (
                  <EmptyState
                    icon={<Terminal aria-hidden="true" />}
                    title="No training logs"
                    description="Start a preview run to generate log lines. Preview logs come from the local timer — no backend log stream exists."
                  />
                ) : (
                  <div className="zw-log-view zw-log-view--panel" data-testid="training-logs">
                    {trainingLogs.map((l) => (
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

            <Card>
              <CardHead
                icon={<Server aria-hidden="true" />}
                title="Resource monitoring"
                subtitle="CPU / GPU utilisation"
                meta={<Badge tone="warn">Not connected</Badge>}
              />
              <CardBody>
                <div className="zw-resource-notice" data-testid="resource-not-connected">
                  <div className="zw-resource-notice__icon"><Cpu aria-hidden="true" /></div>
                  <div>
                    <div className="zw-resource-notice__title">Resource monitor not connected</div>
                    <div className="zw-resource-notice__desc">
                      No training host, worker process or GPU is attached. Real CPU / GPU utilisation, memory and throughput
                      will appear here once the backend is connected. No live values are fabricated.
                    </div>
                  </div>
                </div>
                <div className="zw-kv zw-kv--mono zw-mt-3">
                  <span className="zw-kv__key">CPU</span>
                  <span className="zw-kv__val">— not connected</span>
                  <span className="zw-kv__key">GPU</span>
                  <span className="zw-kv__val">— not connected</span>
                  <span className="zw-kv__key">Throughput</span>
                  <span className="zw-kv__val">— not connected</span>
                  <span className="zw-kv__key">Worker</span>
                  <span className="zw-kv__val">None</span>
                </div>
              </CardBody>
            </Card>
          </div>

          <Card>
            <CardHead
              icon={<Save aria-hidden="true" />}
              title="Reward shaping weights"
              subtitle="Snapshotted into new runs / experiments"
              meta={
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<RotateCcw aria-hidden="true" />}
                  onClick={() => {
                    resetRewardWeights();
                    toast('Reward weights reset', { description: 'Restored to preview defaults.', tone: 'info' });
                  }}
                >
                  Reset weights
                </Button>
              }
            />
            <CardBody>
              <div className="zw-grid zw-grid--2" style={{ gap: '12px 24px' }}>
                {REWARD_WEIGHT_META.map((m) => (
                  <Slider
                    key={m.key}
                    label={m.label}
                    value={rewardWeights[m.key as RewardWeightKey]}
                    min={0}
                    max={2}
                    step={0.05}
                    onChange={(v) => setRewardWeight(m.key as RewardWeightKey, v)}
                    format={(v) => v.toFixed(2)}
                    testId={`reward-slider-${m.key}`}
                  />
                ))}
              </div>
              <div className="zw-mt-3">
                <Button
                  variant="default"
                  size="sm"
                  onClick={() => {
                    for (const k of Object.keys(DEFAULT_REWARD_WEIGHTS) as RewardWeightKey[]) {
                      setRewardWeight(k, DEFAULT_REWARD_WEIGHTS[k]);
                    }
                    toast('Reward weights restored to defaults', { tone: 'info' });
                  }}
                >
                  Restore preview defaults
                </Button>
              </div>
            </CardBody>
          </Card>

          <Card>
            <CardHead
              icon={<Save aria-hidden="true" />}
              title="Checkpoints"
              subtitle={`Generated by the preview timer for ${activeRunId ?? latestTargetRun?.runId ?? 'the latest run'}`}
              meta={<Badge tone="preview">Preview</Badge>}
            />
            <CardBody flush>
              {checkpoints.length === 0 ? (
                <EmptyState
                  icon={<Save aria-hidden="true" />}
                  title="No checkpoints yet"
                  description="Start a preview run to simulate checkpoint generation. No files are written to disk."
                />
              ) : (
                <>
                  <div className="zw-table-wrap">
                    <table className="zw-table" data-testid="checkpoint-table">
                      <thead>
                        <tr>
                          <th>Checkpoint</th>
                          <th>Update</th>
                          <th style={{ textAlign: 'right' }}>Mean return</th>
                          <th>Status</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {checkpoints.map((c) => {
                          const isSelected = selectedCheckpoint?.id === c.id;
                          return (
                            <tr key={c.id} className={isSelected ? 'is-selected' : ''}>
                              <td className="zw-table__strong">
                                <span className="zw-row-flex" style={{ gap: 8 }}>
                                  {c.id}
                                  {isSelected ? <Check aria-hidden="true" style={{ width: 13, height: 13, color: 'var(--zw-accent-strong)' }} /> : null}
                                </span>
                              </td>
                              <td className="zw-table__num">u {c.update}</td>
                              <td className="zw-table__num">{fmtNumber(c.meanReturn, 1)}</td>
                              <td>{isSelected ? <Badge tone="accent">Selected</Badge> : c.status === 'discarded' ? <Badge tone="outline">Discarded</Badge> : <Badge tone="neutral">Eligible</Badge>}</td>
                              <td style={{ textAlign: 'right', width: 110 }}>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  disabled={isSelected}
                                  onClick={() => {
                                    selectCheckpoint(c.id);
                                    toast('Checkpoint selected', { description: `${c.id} marked as the selected preview checkpoint. No model is loaded.`, tone: 'info' });
                                  }}
                                >
                                  {isSelected ? 'Selected' : 'Select'}
                                </Button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <div style={{ padding: '10px 16px' }}>
                    <div className="zw-row-flex zw-between zw-wrap" style={{ gap: 8 }}>
                      <span className="zw-muted" style={{ fontSize: 12 }}>
                        Selected checkpoint:{' '}
                        <span className="zw-mono" style={{ color: 'var(--zw-text)' }}>{selectedCheckpoint?.id ?? '—'}</span>
                      </span>
                      <Button
                        variant="outline"
                        size="sm"
                        icon={<Save aria-hidden="true" />}
                        data-testid="training-export-manifest"
                        onClick={() => {
                          if (!targetExperiment) return;
                          const manifest = buildCheckpointManifest(
                            targetExperiment,
                            selectedCheckpoint?.id ?? null,
                            latestTargetRun?.checkpoints ?? checkpoints,
                          );
                          const ok = downloadTextFile(
                            `zeroworld-checkpoint-manifest-${targetExperiment.shortId}-${exportTimestamp()}.json`,
                            JSON.stringify(manifest, null, 2),
                            'application/json',
                          );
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
                    </div>
                  </div>
                </>
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHead icon={<Trophy aria-hidden="true" />} title="Best checkpoint" meta={<Badge tone="ok">Preview</Badge>} />
            <CardBody>
              {selectedCheckpoint ? (
                <div className="zw-grid" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 12 }}>
                  <KeyValue
                    mono
                    rows={[
                      { key: 'Checkpoint', value: selectedCheckpoint.id },
                      { key: 'Update', value: `u ${selectedCheckpoint.update}` },
                      { key: 'Mean return', value: fmtNumber(selectedCheckpoint.meanReturn, 1) },
                    ]}
                  />
                  <KeyValue
                    mono
                    rows={[
                      { key: 'Seed', value: String(trainingConfig.seed) },
                      { key: 'Hidden units', value: trainingConfig.hiddenUnits },
                      { key: 'Learning rate', value: formatLr(trainingConfig.learningRate) },
                    ]}
                  />
                </div>
              ) : (
                <div className="zw-muted" style={{ fontSize: 12 }}>
                  No checkpoint selected. Complete a preview run to generate fixture checkpoints.
                </div>
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHead
              icon={<History aria-hidden="true" />}
              title="Run history"
              subtitle={targetExperiment ? `Preview runs bound to ${targetExperiment.shortId}` : 'Select a target experiment to see its runs'}
              meta={<Badge tone="neutral">{targetExperiment ? getExperimentRuns(targetExperiment.id).length : 0}</Badge>}
            />
            <CardBody>
              {!targetExperiment ? (
                <div className="zw-muted" style={{ fontSize: 12 }}>
                  Choose a target experiment above; its preview run history, status and completion times appear here.
                </div>
              ) : getExperimentRuns(targetExperiment.id).length === 0 ? (
                <EmptyState
                  icon={<History aria-hidden="true" />}
                  title="No runs for this experiment yet"
                  description="Start a preview run to create the first run record. It is a UI preview timer — no model is trained."
                />
              ) : (
                <>
                  <div className="zw-table-wrap">
                    <table className="zw-table" data-testid="training-run-history">
                      <thead>
                        <tr>
                          <th>Run</th>
                          <th>Status</th>
                          <th>Source</th>
                          <th style={{ textAlign: 'right' }}>Updates</th>
                          <th>Seed</th>
                          <th>Started</th>
                          <th>Finished</th>
                          <th style={{ textAlign: 'right' }}>Checkpoints</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[...getExperimentRuns(targetExperiment.id)]
                          .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
                          .slice(0, 8)
                          .map((r) => (
                            <tr key={r.runId} data-testid={`training-history-row-${r.runId}`}>
                              <td className="zw-mono" style={{ fontSize: 11 }}>
                                {r.runId}
                              </td>
                              <td>
                                <RunStatusPill status={r.status} />
                              </td>
                              <td>
                                <Badge tone={isRuntimeTrainingRun(r) ? 'preview' : 'neutral'}>
                                  {isRuntimeTrainingRun(r) ? 'MOCK runtime' : 'Legacy preview'}
                                </Badge>
                              </td>
                              <td className="zw-table__num">
                                {r.currentUpdate}/{r.totalUpdates}
                              </td>
                              <td className="zw-table__num">{r.seed}</td>
                              <td style={{ fontSize: 12, color: 'var(--zw-text-3)' }}>{fmtDate(r.startedAt ?? r.createdAt)}</td>
                              <td style={{ fontSize: 12, color: 'var(--zw-text-3)' }}>{r.finishedAt ? fmtDate(r.finishedAt) : '—'}</td>
                              <td className="zw-table__num">{r.checkpoints.length}</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="zw-row-flex zw-between zw-wrap" style={{ gap: 8, marginTop: 10 }}>
                    <span className="zw-muted" style={{ fontSize: 12 }}>
                      Showing up to 8 most recent runs · each run pins its config/environment snapshot. Source markers: <strong>MOCK runtime</strong> = executed by the local Core Runtime; <strong>Legacy preview</strong> = read-only fixture history from the old preview timer (not resumable).
                    </span>
                    <Button variant="ghost" size="sm" onClick={() => navigate(`/experiments/${targetExperiment.id}`)}>
                      Open experiment detail →
                    </Button>
                  </div>
                </>
              )}
            </CardBody>
          </Card>
        </div>
      </div>

      <ConfirmDialog
        open={confirmReset}
        title="Reset PPO configuration?"
        description="All hyperparameters and reward weights in this preview form will return to their defaults. Nothing outside this page is affected."
        confirmLabel="Reset configuration"
        onCancel={() => setConfirmReset(false)}
        onConfirm={() => {
          resetTrainingConfig();
          resetRewardWeights();
          setPresetId('balanced');
          setConfirmReset(false);
          toast('Configuration reset', { description: 'PPO preview form restored to defaults.', tone: 'info' });
        }}
        testId="confirm-reset"
      />
      <ConfirmDialog
        open={confirmStop}
        title="Stop preview run?"
        description="The preview timer will stop, the run is marked stopped and run progress is preserved. Checkpoint fixtures remain attached to the run."
        confirmLabel="Stop preview run"
        onCancel={() => setConfirmStop(false)}
        onConfirm={() => {
          stopTraining();
          setConfirmStop(false);
          toast('Preview run stopped', { tone: 'info' });
        }}
        testId="confirm-stop"
      />
      <Modal
        open={newExpOpen}
        onClose={() => setNewExpOpen(false)}
        title="New experiment from current configuration"
        description="Creates a draft experiment that copies the current PPO configuration, the Environment Studio configuration and the reward weights. It becomes the target for the next preview run."
        icon={<FlaskConical aria-hidden="true" />}
        iconTone="accent"
        testId="training-new-experiment-dialog"
        footer={
          <>
            <Button variant="ghost" onClick={() => setNewExpOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={submitNewExperiment} data-testid="training-new-experiment-submit">
              Create draft
            </Button>
          </>
        }
      >
        <div style={{ padding: '0 0 4px' }}>
          <InputField
            label="Experiment name"
            value={newExpName}
            onChange={(e) => {
              setNewExpName(e.target.value);
              if (newExpError) setNewExpError(null);
            }}
            error={newExpError ?? undefined}
            autoFocus
            data-testid="training-new-experiment-name"
          />
          <div className="zw-mt-2 zw-muted" style={{ fontSize: 12 }}>
            Robot: {robot.name} · Task: {task?.name ?? taskId} · Environment: {terrain?.name ?? envConfig.terrain} · Seed: {trainingConfig.seed}
          </div>
        </div>
      </Modal>
    </div>
  );
}
