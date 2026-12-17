import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ChevronRight,
  CircleCheck,
  Copy,
  Droplet,
  FlaskConical,
  Info,
  Mountain,
  Move3d,
  Pencil,
  RotateCcw,
  Save,
  Trash2,
  Wind,
} from 'lucide-react';
import { useAppState } from '../lib/store';
import { ENV_PRESETS, TERRAINS } from '../lib/data';
import { fmtDate, fmtDeg, fmtNumber } from '../lib/format';
import { PageHeader } from '../components/ui/PageHeader';
import { Card, CardBody, CardHead } from '../components/ui/Card';
import { Badge, PreviewBadge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Slider, SwitchRow } from '../components/ui/Controls';
import { InlineNote, EmptyState } from '../components/ui/DataDisplay';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { Modal } from '../components/ui/Modal';
import { InputField } from '../components/ui/Field';
import { ProfessionalHumanoidViewport } from '../components/robot/ProfessionalHumanoidViewport';
import type { TerrainId } from '../lib/types';

const SECTION_LINKS = [
  { id: 'env-sec-terrain', label: 'Terrain' },
  { id: 'env-sec-surface', label: 'Friction & slope' },
  { id: 'env-sec-initial', label: 'Initial state' },
  { id: 'env-sec-summary', label: 'Summary' },
];
const sections = SECTION_LINKS.map((s) => s.id);

const DIFFICULTY_TONE: Record<string, 'ok' | 'warn' | 'danger' | 'neutral'> = {
  Stable: 'ok',
  Moderate: 'warn',
  Challenging: 'warn',
  Severe: 'danger',
};

export function EnvironmentStudioPage() {
  const navigate = useNavigate();
  const {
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
  } = useAppState();

  const [saveName, setSaveName] = useState('');
  const [saveDesc, setSaveDesc] = useState('');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  // Edit modal state for an existing saved environment (rename/description/update config).
  const [editTarget, setEditTarget] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [editApplyCurrent, setEditApplyCurrent] = useState(false);
  const terrain = TERRAINS.find((t) => t.id === envConfig.terrain) ?? (TERRAINS[0] as (typeof TERRAINS)[number]);

  const openEdit = (id: string) => {
    const env = savedEnvironments.find((s) => s.id === id);
    if (!env) return;
    setEditTarget(id);
    setEditName(env.name);
    setEditDesc(env.description);
    setEditError(null);
    setEditApplyCurrent(false);
  };
  const submitEdit = () => {
    if (!editTarget) return;
    const name = editName.trim();
    if (name.length < 2) {
      setEditError('Name must be at least 2 characters.');
      return;
    }
    const res = updateSavedEnvironment(editTarget, {
      name,
      description: editDesc,
      ...(editApplyCurrent ? { config: envConfig } : {}),
    });
    if (!res.ok) {
      setEditError(res.error ?? 'Could not update the environment.');
      return;
    }
    toast('Saved environment updated', {
      description: `“${name}” ${editApplyCurrent ? 'now uses the current working configuration.' : 'name/description updated.'}`,
      tone: 'success',
    });
    setEditTarget(null);
  };
  const activeSavedName = activeSavedEnvId ? savedEnvironments.find((s) => s.id === activeSavedEnvId)?.name ?? null : null;

  const setTerrain = (id: TerrainId) => {
    setEnvConfig('terrain', id);
    const t = TERRAINS.find((x) => x.id === id);
    if (t) {
      setEnvConfig('terrain', id);
      if (id === 'slopes' && envConfig.slopeDeg === 0) setEnvConfig('slopeDeg', 8);
      if (id === 'tilted' && envConfig.slopeDeg === 0) setEnvConfig('slopeDeg', 12);
      if (id !== 'slopes' && id !== 'tilted') setEnvConfig('slopeDeg', 0);
    }
  };

  const frictionTone = envConfig.friction < 0.3 ? 'danger' : envConfig.friction < 0.6 ? 'warn' : 'ok';

  const summaryRows = useMemo(
    () => [
      { key: 'Terrain', value: terrain.name },
      { key: 'Friction μ', value: fmtNumber(envConfig.friction, 2) },
      { key: 'Static μ', value: fmtNumber(envConfig.frictionStatic, 2) },
      { key: 'Slope', value: fmtDeg(envConfig.slopeDeg, 1) },
      { key: 'Restitution', value: fmtNumber(envConfig.restitution, 3) },
      { key: 'Gravity', value: `${fmtNumber(envConfig.gravity, 2)} m/s²` },
      { key: 'Ground size', value: `${fmtNumber(envConfig.groundSize, 1)} × ${fmtNumber(envConfig.groundSize, 1)} m` },
      { key: 'Initial height', value: `${fmtNumber(envConfig.initialHeight, 2)} m` },
      { key: 'Initial yaw', value: fmtDeg(envConfig.initialYaw, 0) },
      { key: 'Push perturbation', value: envConfig.pushEnabled ? `${envConfig.pushMagnitude} N every ${envConfig.pushInterval}s` : 'Off' },
    ],
    [envConfig, terrain],
  );

  return (
    <div className="zw-page" data-testid="page-environment">
      <PageHeader
        eyebrow={
          <>
            <span className="zw-eyebrow">Workspace</span>
            <PreviewBadge />
          </>
        }
        title="Environment Studio"
        description="Compose the contact environment that a future training run would use: terrain type, surface friction, initial pose and perturbation settings. Values here are UI state only — nothing is sent to a simulator."
        actions={
          <>
            <Button variant="outline" icon={<RotateCcw aria-hidden="true" />} onClick={() => { resetEnvironment(); toast('Environment reset', { description: 'Restored to the default flat reference configuration.', tone: 'info' }); }}>
              Reset environment
            </Button>
            <Button
              variant="primary"
              icon={<Save aria-hidden="true" />}
              onClick={() => {
                setSaveName('');
                setSaveDesc('');
                setSaveError(null);
                setSaveOpen(true);
              }}
              data-testid="save-environment"
            >
              Save as named environment
            </Button>
          </>
        }
      />

      <div
        className="zw-grid"
        style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.05fr)', alignItems: 'start' }}
      >
        {/* Left: configuration */}
        <div className="zw-stack" style={{ gap: 12 }}>
          <Card>
            <CardHead
              icon={<FlaskConical aria-hidden="true" />}
              title="Environment presets"
              subtitle="Apply a starting configuration, then refine below"
              meta={<Badge tone="neutral">{envPresetId ? ENV_PRESETS.find((p) => p.id === envPresetId)?.name ?? 'Preset' : 'Custom'}</Badge>}
            />
            <CardBody>
              <div className="zw-preset-grid">
                {ENV_PRESETS.map((p) => {
                  const active = envPresetId === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className={`zw-preset zw-preset--card${active ? ' is-active' : ''}`}
                      aria-pressed={active}
                      onClick={() => {
                        applyEnvPreset(p.id);
                        toast(`Preset applied: ${p.name}`, { description: 'Terrain and surface parameters updated.', tone: 'info' });
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span className="zw-preset__name">{p.name}</span>
                        {active ? <CircleCheck aria-hidden="true" style={{ width: 14, height: 14, color: 'var(--zw-accent-strong)' }} /> : null}
                      </div>
                      <span className="zw-preset__desc">{p.description}</span>
                      <div className="zw-row-flex" style={{ gap: 4, marginTop: 2, flexWrap: 'wrap' }}>
                        <Badge tone="neutral">μ {p.friction.toFixed(2)}</Badge>
                        <Badge tone="neutral">{p.terrain}</Badge>
                        {p.slope > 0 ? <Badge tone="neutral">{p.slope}°</Badge> : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            </CardBody>
          </Card>

          <Card>
            <CardHead
              icon={<Save aria-hidden="true" />}
              title="Saved environments"
              subtitle="Named environments stored in browser-local preview data"
              meta={
                <div className="zw-row-flex" style={{ gap: 6 }}>
                  {activeSavedName ? (
                    <Badge tone="accent" data-testid="active-saved-env-badge">
                      Active: {activeSavedName}
                    </Badge>
                  ) : null}
                  <Badge tone="neutral">{savedEnvironments.length}</Badge>
                </div>
              }
            />
            <CardBody>
              {savedEnvironments.length === 0 ? (
                <EmptyState
                  icon={<Save aria-hidden="true" />}
                  title="No saved environments yet"
                  description="Use “Save as named environment” to store the current configuration. Saved environments can be applied here and selected from Training Center / Experiments."
                />
              ) : (
                <div className="zw-stack" style={{ gap: 8 }} data-testid="saved-environments-list">
                  {savedEnvironments.map((s) => {
                    const isActive = activeSavedEnvId === s.id;
                    return (
                      <div key={s.id} className={`zw-saved-env${isActive ? ' is-active' : ''}`} data-testid={`saved-env-row-${s.id}`}>
                        <div className="zw-saved-env__main">
                          <div className="zw-saved-env__name">
                            {s.name}
                            {isActive ? <Badge tone="accent">In use</Badge> : null}
                          </div>
                          <div className="zw-saved-env__meta">
                            {TERRAINS.find((t) => t.id === s.config.terrain)?.name} · μ {s.config.friction.toFixed(2)} · slope {s.config.slopeDeg.toFixed(0)}° · saved {fmtDate(s.createdAt)}
                          </div>
                          {s.description ? <div className="zw-saved-env__desc">{s.description}</div> : null}
                        </div>
                        <div className="zw-row-flex" style={{ gap: 6 }}>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              applySavedEnvironment(s.id);
                              toast(`Applied saved environment: ${s.name}`, { description: 'Environment Studio configuration replaced with the saved values.', tone: 'info' });
                            }}
                            data-testid={`apply-saved-env-${s.id}`}
                          >
                            Apply
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            iconOnly
                            aria-label={`Edit saved environment ${s.name}`}
                            onClick={() => openEdit(s.id)}
                            icon={<Pencil aria-hidden="true" />}
                            data-testid={`edit-saved-env-${s.id}`}
                          />
                          <Button
                            variant="ghost"
                            size="sm"
                            iconOnly
                            aria-label={`Duplicate saved environment ${s.name}`}
                            onClick={() => {
                              const copy = duplicateSavedEnvironment(s.id);
                              if (copy) toast('Saved environment duplicated', { description: `“${copy.name}” created as a separate saved environment.`, tone: 'info' });
                            }}
                            icon={<Copy aria-hidden="true" />}
                            data-testid={`duplicate-saved-env-${s.id}`}
                          />
                          <Button
                            variant="ghost"
                            size="sm"
                            iconOnly
                            aria-label={`Delete saved environment ${s.name}`}
                            onClick={() => setDeleteTarget(s.id)}
                            icon={<Trash2 aria-hidden="true" />}
                            data-testid={`delete-saved-env-${s.id}`}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHead icon={<Mountain aria-hidden="true" />} title="Ground configuration" meta={<Badge tone="preview">Preview</Badge>} />
            <CardBody>
              <div id="env-sec-terrain" />
              <div className="zw-eyebrow zw-mb-2">Terrain selection</div>
              <div className="zw-terrain-grid" role="radiogroup" aria-label="Terrain selection" data-testid="terrain-grid">
                {TERRAINS.map((t) => {
                  const active = envConfig.terrain === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={`zw-terrain${active ? ' is-active' : ''}`}
                      onClick={() => setTerrain(t.id)}
                      data-testid={`terrain-${t.id}`}
                    >
                      <TerrainThumb terrain={t.id} active={active} />
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <span className="zw-terrain__name">{t.name}</span>
                        <span className={`zw-terrain__dot zw-terrain__dot--${DIFFICULTY_TONE[t.difficulty]}`} />
                      </div>
                      <span className="zw-terrain__desc">{t.description}</span>
                      <span className="zw-terrain__diff">{t.difficulty}</span>
                    </button>
                  );
                })}
              </div>

              <div className="zw-divider" />

              <div className="zw-grid zw-grid--2" style={{ gap: '12px 20px' }}>
                <Slider
                  label="Ground size (m)"
                  value={envConfig.groundSize}
                  min={4}
                  max={40}
                  step={1}
                  onChange={(v) => setEnvConfig('groundSize', v)}
                  format={(v) => `${v} m`}
                />
                <Slider
                  label="Grid resolution (m)"
                  value={envConfig.gridResolution}
                  min={0.05}
                  max={0.3}
                  step={0.01}
                  onChange={(v) => setEnvConfig('gridResolution', v)}
                  format={(v) => v.toFixed(2)}
                />
                <Slider
                  label="Gravity (m/s²)"
                  value={envConfig.gravity}
                  min={1}
                  max={20}
                  step={0.01}
                  onChange={(v) => setEnvConfig('gravity', v)}
                  format={(v) => v.toFixed(2)}
                />
                <Slider
                  label="Restitution"
                  value={envConfig.restitution}
                  min={0}
                  max={0.9}
                  step={0.01}
                  onChange={(v) => setEnvConfig('restitution', v)}
                  format={(v) => v.toFixed(2)}
                />
              </div>
            </CardBody>
          </Card>

          <Card>
            <CardHead icon={<Droplet aria-hidden="true" />} title="Friction parameters" meta={<Badge tone={frictionTone}>{frictionTone === 'ok' ? 'Nominal' : frictionTone === 'warn' ? 'Low traction' : 'Slippery'}</Badge>} /><div id="env-sec-surface" />
            <CardBody>
              <div className="zw-grid zw-grid--2" style={{ gap: '12px 20px' }}>
                <Slider
                  label="Friction coefficient μ"
                  value={envConfig.friction}
                  min={0}
                  max={1.5}
                  step={0.01}
                  onChange={(v) => setEnvConfig('friction', v)}
                  format={(v) => v.toFixed(2)}
                  testId="friction-slider"
                  hint="Combined contact friction for foot/ground pairs."
                />
                <Slider
                  label="Static friction μs"
                  value={envConfig.frictionStatic}
                  min={0}
                  max={1.8}
                  step={0.01}
                  onChange={(v) => setEnvConfig('frictionStatic', v)}
                  format={(v) => v.toFixed(2)}
                  hint="Kept at or above the dynamic coefficient."
                />
              </div>
              <div className="zw-divider" />
              <div className="zw-grid zw-grid--2" style={{ gap: '12px 20px' }}>
                <Slider
                  label="Slope angle"
                  value={envConfig.slopeDeg}
                  min={0}
                  max={20}
                  step={0.5}
                  onChange={(v) => setEnvConfig('slopeDeg', v)}
                  format={(v) => `${v.toFixed(1)}°`}
                  hint="Tilts the ground plate about the lateral axis."
                />
                <Slider
                  label="Contact drag"
                  value={envConfig.drag}
                  min={0}
                  max={0.5}
                  step={0.01}
                  onChange={(v) => setEnvConfig('drag', v)}
                  format={(v) => v.toFixed(2)}
                />
              </div>
            </CardBody>
          </Card>

          <Card>
            <CardHead icon={<Move3d aria-hidden="true" />} title="Initial-state configuration" meta={<Badge tone="preview">Preview</Badge>} /><div id="env-sec-initial" />
            <CardBody>
              <div className="zw-grid zw-grid--2" style={{ gap: '12px 20px' }}>
                <Slider
                  label="Initial base height (m)"
                  value={envConfig.initialHeight}
                  min={0.8}
                  max={2.4}
                  step={0.01}
                  onChange={(v) => setEnvConfig('initialHeight', v)}
                  format={(v) => v.toFixed(2)}
                />
                <Slider
                  label="Initial yaw"
                  value={envConfig.initialYaw}
                  min={-180}
                  max={180}
                  step={1}
                  onChange={(v) => setEnvConfig('initialYaw', v)}
                  format={(v) => `${v}°`}
                />
                <Slider
                  label="Mass offset (kg)"
                  value={envConfig.massOffset}
                  min={-5}
                  max={5}
                  step={0.1}
                  onChange={(v) => setEnvConfig('massOffset', v)}
                  format={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`}
                  hint="Adds payload mass to the reference rig."
                />
              </div>
              <div className="zw-divider" />
              <SwitchRow
                label="Enable push perturbations"
                description="Apply a lateral impulse at a fixed interval during rollouts."
                checked={envConfig.pushEnabled}
                onChange={(v) => setEnvConfig('pushEnabled', v)}
                testId="push-toggle"
              />
              {envConfig.pushEnabled ? (
                <div className="zw-grid zw-grid--2 zw-mt-3" style={{ gap: '12px 20px' }}>
                  <Slider
                    label="Push magnitude (N)"
                    value={envConfig.pushMagnitude}
                    min={5}
                    max={200}
                    step={5}
                    onChange={(v) => setEnvConfig('pushMagnitude', v)}
                    format={(v) => `${v} N`}
                  />
                  <Slider
                    label="Push interval (s)"
                    value={envConfig.pushInterval}
                    min={0.5}
                    max={10}
                    step={0.5}
                    onChange={(v) => setEnvConfig('pushInterval', v)}
                    format={(v) => `${v.toFixed(1)} s`}
                  />
                </div>
              ) : null}
              <div className="zw-divider" />
              <SwitchRow
                label="Domain randomisation"
                description="Randomise friction and mass per episode when training begins in a later phase."
                checked={envConfig.domainRand}
                onChange={(v) => setEnvConfig('domainRand', v)}
                testId="domain-rand-toggle"
              />
              {envConfig.domainRand ? (
                <div className="zw-grid zw-grid--2 zw-mt-3" style={{ gap: '12px 20px' }} data-testid="randomization-ranges">
                  <div className="zw-stack" style={{ gap: 6 }}>
                    <Slider
                      label="Friction range · min"
                      value={envConfig.randomization.friction[0]}
                      min={0}
                      max={1}
                      step={0.05}
                      onChange={(v) => setEnvConfig('randomization', { ...envConfig.randomization, friction: [Math.min(v, envConfig.randomization.friction[1]), envConfig.randomization.friction[1]] })}
                      format={(v) => v.toFixed(2)}
                    />
                    <Slider
                      label="Friction range · max"
                      value={envConfig.randomization.friction[1]}
                      min={0}
                      max={1.5}
                      step={0.05}
                      onChange={(v) => setEnvConfig('randomization', { ...envConfig.randomization, friction: [envConfig.randomization.friction[0], Math.max(v, envConfig.randomization.friction[0])] })}
                      format={(v) => v.toFixed(2)}
                    />
                  </div>
                  <div className="zw-stack" style={{ gap: 6 }}>
                    <Slider
                      label="Mass offset · min (kg)"
                      value={envConfig.randomization.massOffset[0]}
                      min={-5}
                      max={0}
                      step={0.1}
                      onChange={(v) => setEnvConfig('randomization', { ...envConfig.randomization, massOffset: [Math.min(v, envConfig.randomization.massOffset[1]), envConfig.randomization.massOffset[1]] })}
                      format={(v) => v.toFixed(1)}
                    />
                    <Slider
                      label="Mass offset · max (kg)"
                      value={envConfig.randomization.massOffset[1]}
                      min={0}
                      max={5}
                      step={0.1}
                      onChange={(v) => setEnvConfig('randomization', { ...envConfig.randomization, massOffset: [envConfig.randomization.massOffset[0], Math.max(v, envConfig.randomization.massOffset[0])] })}
                      format={(v) => v.toFixed(1)}
                    />
                  </div>
                </div>
              ) : null}
            </CardBody>
          </Card>
        </div>

        {/* Right: preview + summary */}
        <div className="zw-stack" style={{ gap: 12 }}>
          <Card>
            <CardHead
              icon={<Wind aria-hidden="true" />}
              title="Environment preview"
              subtitle="Unitree H1 on real 3D terrain geometry — preview only, no physics"
              meta={<Badge tone="preview">Preview</Badge>}
            />
            <CardBody flush>
              <div style={{ padding: 10 }}>
                <ProfessionalHumanoidViewport
                  mode="env"
                  height={440}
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
                  testId="env-viewport"
                  topLeft={<Badge tone="preview">{terrain.name} · {fmtDeg(envConfig.slopeDeg, 1)}</Badge>}
                  bottomLeft={
                    <div className="zw-viewport__readout" data-testid="env-readout">
                      <span>
                        μ <b>{fmtNumber(envConfig.friction, 2)}</b>
                      </span>
                      <span>
                        slope <b>{fmtDeg(envConfig.slopeDeg, 1)}</b>
                      </span>
                      <span>
                        μs <b>{fmtNumber(envConfig.frictionStatic, 2)}</b>
                      </span>
                      <span>
                        e <b>{fmtNumber(envConfig.restitution, 2)}</b>
                      </span>
                    </div>
                  }
                />
              </div>
            </CardBody>
          </Card>

          <Card id="env-sec-summary">
            <CardHead
              icon={<FlaskConical aria-hidden="true" />}
              title="Configuration summary"
              subtitle="Preview values passed to a future engine"
              meta={
                <Button variant="ghost" size="sm" onClick={() => navigate('/training')} iconRight={<ChevronRight aria-hidden="true" />}>
                  Training Center
                </Button>
              }
            />
            <CardBody>
              <div className="zw-kv zw-kv--mono">
                {summaryRows.map((r) => (
                  <div key={r.key} style={{ display: 'contents' }}>
                    <span className="zw-kv__key">{r.key}</span>
                    <span className="zw-kv__val">{r.value}</span>
                  </div>
                ))}
              </div>
              <div className="zw-mt-3">
                <InlineNote icon={<Info aria-hidden="true" />}>
                  <strong>Preview only.</strong> Saving stores this configuration in browser memory for the current
                  session. No simulator, backend or file system is touched; the visual preview is an approximation.
                </InlineNote>
              </div>
            </CardBody>
            <div className="zw-card__foot" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <div className="zw-steps" role="navigation" aria-label="Environment sections">
                {SECTION_LINKS.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className="zw-step"
                    onClick={() => {
                      document.getElementById(s.id)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    }}
                    data-testid={`section-link-${s.id}`}
                  >
                    <span className="zw-step__num">
                      {sections.indexOf(s.id) + 1}
                    </span>
                    {s.label}
                  </button>
                ))}
              </div>
              <span className="zw-muted" style={{ fontSize: 11 }}>
                Section links scroll to the corresponding panel
              </span>
            </div>
          </Card>
        </div>
      </div>

      <Modal
        open={saveOpen}
        onClose={() => setSaveOpen(false)}
        title="Save named environment"
        description="Stores a snapshot of the current environment configuration in browser-local preview data. It can be applied here or selected in Training Center / Experiments."
        icon={<Save aria-hidden="true" />}
        iconTone="accent"
        testId="save-environment-dialog"
        footer={
          <>
            <Button variant="ghost" onClick={() => setSaveOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              data-testid="save-environment-submit"
              onClick={() => {
                const name = saveName.trim();
                if (name.length < 2) {
                  setSaveError('Enter a name of at least 2 characters.');
                  return;
                }
                if (savedEnvironments.some((s) => s.name.toLowerCase() === name.toLowerCase())) {
                  setSaveError('A saved environment with this name already exists.');
                  return;
                }
                const saved = saveEnvironmentAs(name, saveDesc);
                if (!saved) {
                  setSaveError('Could not save this environment.');
                  return;
                }
                setSaveOpen(false);
                toast('Environment saved locally', {
                  description: `“${saved.name}” stored in browser-local preview data. No backend or file was written.`,
                  tone: 'success',
                });
              }}
            >
              Save environment
            </Button>
          </>
        }
      >
        <div className="zw-stack" style={{ gap: 12 }}>
          <InputField
            label="Environment name"
            placeholder="e.g. Lab Flat · low friction"
            value={saveName}
            onChange={(e) => {
              setSaveName(e.target.value);
              if (saveError) setSaveError(null);
            }}
            error={saveError ?? undefined}
            autoFocus
            data-testid="save-environment-name"
          />
          <InputField
            label="Description (optional)"
            placeholder="What is this environment for?"
            value={saveDesc}
            onChange={(e) => setSaveDesc(e.target.value)}
            data-testid="save-environment-desc"
          />
          <div className="zw-muted" style={{ fontSize: 12 }}>
            Snapshot: {terrain.name} · μ {envConfig.friction.toFixed(2)} · μs {envConfig.frictionStatic.toFixed(2)} · slope {envConfig.slopeDeg.toFixed(1)}° · restitution {envConfig.restitution.toFixed(2)}
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Delete saved environment?"
        description="This named environment will be removed from browser-local preview data. Existing experiments keep their own environment snapshot."
        confirmLabel="Delete environment"
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (deleteTarget) {
            const name = savedEnvironments.find((s) => s.id === deleteTarget)?.name ?? deleteTarget;
            deleteSavedEnvironment(deleteTarget);
            toast('Saved environment deleted', { description: `“${name}” removed from local preview data.`, tone: 'info' });
          }
          setDeleteTarget(null);
        }}
        testId="confirm-delete-environment"
      />

      <Modal
        open={editTarget !== null}
        onClose={() => setEditTarget(null)}
        title="Edit saved environment"
        description="Rename or re-describe this saved environment, and optionally replace its stored configuration with the current working values."
        icon={<Pencil aria-hidden="true" />}
        iconTone="accent"
        testId="edit-environment-dialog"
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditTarget(null)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={submitEdit} data-testid="edit-environment-submit">
              Save changes
            </Button>
          </>
        }
      >
        <div className="zw-stack" style={{ gap: 12 }}>
          <InputField
            label="Environment name"
            value={editName}
            onChange={(e) => {
              setEditName(e.target.value);
              if (editError) setEditError(null);
            }}
            error={editError ?? undefined}
            autoFocus
            data-testid="edit-environment-name"
          />
          <InputField
            label="Description (optional)"
            value={editDesc}
            onChange={(e) => setEditDesc(e.target.value)}
            data-testid="edit-environment-desc"
          />
          <SwitchRow
            label="Replace stored configuration with current working config"
            description={
              <>
                {terrain.name} · μ {envConfig.friction.toFixed(2)} · slope {envConfig.slopeDeg.toFixed(0)}° · restitution {envConfig.restitution.toFixed(2)}
              </>
            }
            checked={editApplyCurrent}
            onChange={setEditApplyCurrent}
            testId="edit-environment-use-current"
          />
        </div>
      </Modal>
    </div>
  );
}

function TerrainThumb({ terrain, active }: { terrain: TerrainId; active: boolean }) {
  const stroke = active ? 'var(--zw-accent)' : '#3a4560';
  const fill = active ? 'rgba(107,138,253,0.14)' : 'rgba(255,255,255,0.02)';
  return (
    <svg viewBox="0 0 120 56" className="zw-terrain__thumb" aria-hidden="true">
      <rect x="0.5" y="0.5" width="119" height="55" rx="6" fill="#0c0f14" stroke={stroke} strokeWidth="1" />
      {terrain === 'flat' ? (
        <path d="M4 42 L116 42" stroke={stroke} strokeWidth="2" />
      ) : null}
      {terrain === 'slopes' ? (
        <g>
          <path d="M4 46 L116 20" stroke={stroke} strokeWidth="2" />
          <path d="M4 48 L116 48" stroke="#2a3140" strokeWidth="1" strokeDasharray="2 3" />
        </g>
      ) : null}
      {terrain === 'steps' ? (
        <path d="M4 46 L24 46 L24 38 L44 38 L44 30 L64 30 L64 22 L84 22 L84 14 L116 14" fill="none" stroke={stroke} strokeWidth="2" />
      ) : null}
      {terrain === 'rough' ? (
        <path d="M4 44 L12 36 L20 42 L28 30 L36 40 L44 32 L52 42 L60 28 L68 40 L76 34 L84 42 L92 30 L100 40 L108 34 L116 42" fill={fill} stroke={stroke} strokeWidth="1.8" strokeLinejoin="round" />
      ) : null}
      {terrain === 'tilted' ? (
        <g>
          <path d="M14 46 L106 16" stroke={stroke} strokeWidth="2" />
          <path d="M14 48 L106 48" stroke="#2a3140" strokeWidth="1" strokeDasharray="2 3" />
          <path d="M92 18 L92 32" stroke="var(--zw-warn)" strokeWidth="1.2" opacity="0.8" />
        </g>
      ) : null}
    </svg>
  );
}
