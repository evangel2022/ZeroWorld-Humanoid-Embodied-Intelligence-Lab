import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronRight,
  Copy,
  Download,
  FlaskConical,
  FolderOpen,
  Info,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { useAppState } from '../lib/store';
import { ROBOTS, TASKS, TERRAINS, METRIC_DEFS } from '../lib/data';
import { fmtDate, fmtNumber } from '../lib/format';
import { downloadTextFile, exportTimestamp } from '../lib/evaluationExport';
import { buildExperimentsCsv, buildExperimentsExportPayload } from '../lib/experimentExport';
import { PageHeader } from '../components/ui/PageHeader';
import { Card } from '../components/ui/Card';
import { PreviewBadge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Field, InputField, SelectField, TextareaField } from '../components/ui/Field';
import { EmptyState, InlineNote } from '../components/ui/DataDisplay';
import { Modal } from '../components/ui/Modal';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { StatusPill, RunStatusPill } from '../components/ui/StatusPill';
import type { Experiment, ExperimentStatus, TaskId, TerrainId } from '../lib/types';

type SortKey = 'updatedAt' | 'name' | 'status' | 'meanSpeed' | 'fallRate';

const STATUS_FILTERS: { id: 'all' | ExperimentStatus; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'running', label: 'Running' },
  { id: 'completed', label: 'Completed' },
  { id: 'draft', label: 'Draft' },
  { id: 'failed', label: 'Failed' },
  { id: 'archived', label: 'Archived' },
];

const STATUS_ORDER: Record<ExperimentStatus, number> = { running: 0, failed: 1, completed: 2, draft: 3, archived: 4 };

export function ExperimentsPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    experiments,
    selectExperiment,
    duplicateExperiment,
    deleteExperiment,
    createExperiment,
    archiveExperiment,
    getLatestRun,
    toast,
    trainingConfig,
    envConfig,
    rewardWeights,
    savedEnvironments,
  } = useAppState();

  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | ExperimentStatus>('all');
  const [terrainFilter, setTerrainFilter] = useState<'all' | TerrainId>('all');
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'updatedAt', dir: 'desc' });
  const [selected, setSelected] = useState<string[]>([]);
  const [newOpen, setNewOpen] = useState(searchParams.get('new') === '1');
  const [deleteTarget, setDeleteTarget] = useState<Experiment | null>(null);

  // ----- new-experiment form state
  const [name, setName] = useState('');
  const [task, setTask] = useState<TaskId>('flat-locomotion');
  const [terrain, setTerrain] = useState<TerrainId>('flat');
  const [notes, setNotes] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [robotId, setRobotId] = useState<string>('zw-h1');
  const [envSource, setEnvSource] = useState<string>('current');

  const clearNewParam = () => {
    if (searchParams.get('new') === '1') {
      const next = new URLSearchParams(searchParams);
      next.delete('new');
      setSearchParams(next, { replace: true });
    }
  };

  const openNew = () => {
    setName('');
    setTask('flat-locomotion');
    setTerrain('flat');
    setNotes('');
    setNameError(null);
    setRobotId('zw-h1');
    setEnvSource('current');
    setNewOpen(true);
  };

  const closeNew = () => {
    setNewOpen(false);
    clearNewParam();
  };

  const submitNew = () => {
    const trimmed = name.trim();
    if (trimmed.length < 3) {
      setNameError('Give the experiment a name of at least 3 characters.');
      return;
    }
    if (experiments.some((e) => e.name.toLowerCase() === trimmed.toLowerCase())) {
      setNameError('An experiment with this name already exists.');
      return;
    }
    // Bind the CURRENT training config, environment config and reward weights (real copy).
    const envToUse =
      envSource !== 'current'
        ? savedEnvironments.find((s) => s.id === envSource)?.config ?? envConfig
        : envConfig;
    const exp = createExperiment({
      name: trimmed,
      task,
      terrain: envToUse.terrain,
      notes: notes.trim(),
      robotId,
      config: { ...trainingConfig },
      env: JSON.parse(JSON.stringify(envToUse)),
      reward: { ...rewardWeights },
    });
    setNewOpen(false);
    clearNewParam();
    toast('Experiment created (preview)', {
      description: `${exp.shortId} draft created with the current training / environment / reward configuration. Nothing was scheduled or run.`,
      tone: 'success',
    });
    navigate(`/experiments/${exp.id}`);
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let out = experiments.filter((e) => {
      if (statusFilter !== 'all' && e.status !== statusFilter) return false;
      if (terrainFilter !== 'all' && e.terrain !== terrainFilter) return false;
      if (q && !`${e.shortId} ${e.name} ${e.notes} ${e.task} ${e.terrain}`.toLowerCase().includes(q)) return false;
      return true;
    });
    out = [...out].sort((a, b) => {
      let cmp = 0;
      if (sort.key === 'name') cmp = a.name.localeCompare(b.name);
      else if (sort.key === 'status') cmp = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
      else if (sort.key === 'meanSpeed') cmp = (a.metrics.meanSpeed ?? 0) - (b.metrics.meanSpeed ?? 0);
      else if (sort.key === 'fallRate') cmp = (a.metrics.fallRate ?? 0) - (b.metrics.fallRate ?? 0);
      else cmp = a.updatedAt < b.updatedAt ? -1 : a.updatedAt > b.updatedAt ? 1 : 0;
      return sort.dir === 'asc' ? cmp : -cmp;
    });
    return out;
  }, [experiments, query, statusFilter, terrainFilter, sort]);

  /** Archive-only quick action that respects the run-derived status model. */
  const archiveEndpoint = (id: string, archived: boolean) => {
    archiveExperiment(id, archived);
    toast(archived ? 'Experiment archived (preview)' : 'Experiment unarchived (preview)', {
      description: 'Archived is the only manually settable status. Running/completed/draft/failed are derived from training runs.',
      tone: 'info',
    });
  };

  const toggleSort = (key: SortKey) => {
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'desc' }));
  };

  const sortIcon = (key: SortKey) => {
    if (sort.key !== key) return <ArrowUpDown aria-hidden="true" />;
    return sort.dir === 'asc' ? <ArrowUp aria-hidden="true" /> : <ArrowDown aria-hidden="true" />;
  };

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: experiments.length };
    for (const e of experiments) c[e.status] = (c[e.status] ?? 0) + 1;
    return c;
  }, [experiments]);

  const allSelected = filtered.length > 0 && filtered.every((e) => selected.includes(e.id));

  /* ---- export selected (or all filtered when nothing is selected) ---- */
  const [exportOpen, setExportOpen] = useState(false);
  const exportTargets = useMemo(
    () => (selected.length > 0 ? experiments.filter((e) => selected.includes(e.id)) : filtered),
    [experiments, selected, filtered],
  );
  const exportJson = () => {
    const payload = buildExperimentsExportPayload(exportTargets, getLatestRun);
    const ok = downloadTextFile(`zeroworld-experiments-preview-${exportTimestamp()}.json`, JSON.stringify(payload, null, 2), 'application/json');
    setExportOpen(false);
    if (ok) toast('Experiments JSON exported', { description: `${exportTargets.length} preview record(s) downloaded.`, tone: 'success' });
    else toast('Export failed', { description: 'The browser blocked the download.', tone: 'error' });
  };
  const exportCsv = () => {
    const ok = downloadTextFile(`zeroworld-experiments-preview-${exportTimestamp()}.csv`, buildExperimentsCsv(exportTargets, getLatestRun), 'text/csv');
    setExportOpen(false);
    if (ok) toast('Experiments CSV exported', { description: `${exportTargets.length} preview record(s) downloaded.`, tone: 'success' });
    else toast('Export failed', { description: 'The browser blocked the download.', tone: 'error' });
  };
  /* ---- compare the selected experiments (≥2) ---- */
  const [compareOpen, setCompareOpen] = useState(false);
  const compareRows = useMemo(() => {
    const list = experiments.filter((e) => selected.includes(e.id));
    if (list.length < 2) return [];
    return METRIC_DEFS.map((m) => ({
      def: m,
      values: list.map((e) => e.metrics[m.key]),
      best: (() => {
        const vals = list.map((e) => e.metrics[m.key]).filter((v) => typeof v === 'number') as number[];
        if (vals.length === 0) return null;
        return m.higherIsBetter ? Math.max(...vals) : Math.min(...vals);
      })(),
    }));
  }, [experiments, selected]);
  const compareList = useMemo(
    () => experiments.filter((e) => selected.includes(e.id)).slice(0, 4),
    [experiments, selected],
  );

  const confirmDelete = () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    deleteExperiment(target.id);
    setSelected((prev) => prev.filter((id) => id !== target.id));
    setDeleteTarget(null);
    toast('Experiment removed (preview)', {
      description: `${target.shortId} was removed from browser state. No persistent data existed to delete.`,
      tone: 'info',
    });
  };

  return (
    <div className="zw-page" data-testid="page-experiments">
      <PageHeader
        eyebrow={
          <>
            <span className="zw-eyebrow">Workspace</span>
            <PreviewBadge />
          </>
        }
        title="Experiments"
        description="Browse the experiment index, inspect configuration summaries and open evaluation reports. All entries are preview fixtures."
        actions={
          <>
            <Button
              variant="default"
              icon={<Copy aria-hidden="true" />}
              disabled={selected.length !== 1}
              onClick={() => {
                const target = experiments.find((e) => e.id === selected[0]);
                if (!target) return;
                const copy = duplicateExperiment(target.id);
                if (copy) {
                  toast('Experiment duplicated (preview)', { description: `${copy.shortId} created as a draft fixture.`, tone: 'info' });
                  navigate(`/experiments/${copy.id}`);
                }
              }}
            >
              Duplicate
            </Button>
            <Button
              variant="default"
              icon={<FolderOpen aria-hidden="true" />}
              disabled={selected.length !== 1}
              onClick={() => {
                const target = experiments.find((e) => e.id === selected[0]);
                if (target) archiveEndpoint(target.id, target.status !== 'archived');
              }}
            >
              {selected.length === 1 && experiments.find((e) => e.id === selected[0])?.status === 'archived'
                ? 'Unarchive'
                : 'Archive'}
            </Button>
            <Button
              variant="danger"
              icon={<Trash2 aria-hidden="true" />}
              disabled={selected.length === 0}
              onClick={() => {
                const target = experiments.find((e) => e.id === selected[0]);
                if (target) setDeleteTarget(target);
              }}
            >
              Delete
            </Button>
            <Button
              variant="default"
              icon={<ArrowUpDown aria-hidden="true" />}
              disabled={selected.length < 2}
              onClick={() => setCompareOpen(true)}
              data-testid="compare-selected"
            >
              Compare{selected.length >= 2 ? ` (${selected.length})` : ''}
            </Button>
            <Button variant="default" icon={<Download aria-hidden="true" />} onClick={() => setExportOpen(true)} data-testid="export-experiments">
              Export
            </Button>
            <Button variant="primary" icon={<Plus aria-hidden="true" />} onClick={openNew} data-testid="new-experiment">
              New experiment
            </Button>
          </>
        }
      />

      <Card>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 14px', flexWrap: 'wrap' }}>
          <div className="zw-search" style={{ flex: '1 1 240px', maxWidth: 340 }}>
            <Search aria-hidden="true" />
            <input
              className="zw-input"
              placeholder="Search by ID, name, task or terrain…"
              aria-label="Search experiments"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              data-testid="experiment-search"
            />
          </div>
          <div className="zw-tabs" role="tablist" aria-label="Filter by status" style={{ borderBottom: 'none' }}>
            {STATUS_FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                role="tab"
                aria-selected={statusFilter === f.id}
                className={`zw-tab${statusFilter === f.id ? ' is-active' : ''}`}
                style={{ height: 30 }}
                onClick={() => setStatusFilter(f.id)}
              >
                {f.label}
                <span className="zw-tab__count">{counts[f.id] ?? 0}</span>
              </button>
            ))}
          </div>
          <div className="zw-toolbar__spacer" />
          <Field label={undefined} className="zw-inline-select">
            <select
              className="zw-select"
              aria-label="Filter by terrain"
              style={{ width: 150 }}
              value={terrainFilter}
              onChange={(e) => setTerrainFilter(e.target.value as 'all' | TerrainId)}
            >
              <option value="all">All terrains</option>
              {TERRAINS.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </Field>
          <span className="zw-muted" style={{ fontSize: 12 }}>
            {filtered.length} of {experiments.length}
          </span>
        </div>

        {filtered.length === 0 ? (
          <EmptyState
            icon={<FolderOpen aria-hidden="true" />}
            title="No experiments match these filters"
            description="Clear the search or filters, or create a new experiment fixture."
            action={
              <Button
                variant="default"
                size="sm"
                onClick={() => {
                  setQuery('');
                  setStatusFilter('all');
                  setTerrainFilter('all');
                }}
              >
                Clear filters
              </Button>
            }
          />
        ) : (
          <div className="zw-table-wrap">
            <table className="zw-table" data-testid="experiments-table">
              <thead>
                <tr>
                  <th style={{ width: 38 }}>
                    <input
                      type="checkbox"
                      className="zw-table-check"
                      aria-label="Select all experiments"
                      checked={allSelected}
                      onChange={(e) => setSelected(e.target.checked ? filtered.map((x) => x.id) : [])}
                    />
                  </th>
                  <th>
                    <button type="button" className="zw-table__sort" onClick={() => toggleSort('name')}>
                      Experiment {sortIcon('name')}
                    </button>
                  </th>
                  <th>
                    <button type="button" className="zw-table__sort" onClick={() => toggleSort('status')}>
                      Status {sortIcon('status')}
                    </button>
                  </th>
                  <th>Latest run</th>
                  <th>Task</th>
                  <th>Terrain</th>
                  <th style={{ textAlign: 'right' }}>
                    <button type="button" className="zw-table__sort" onClick={() => toggleSort('meanSpeed')}>
                      Mean speed {sortIcon('meanSpeed')}
                    </button>
                  </th>
                  <th style={{ textAlign: 'right' }}>
                    <button type="button" className="zw-table__sort" onClick={() => toggleSort('fallRate')}>
                      Fall rate {sortIcon('fallRate')}
                    </button>
                  </th>
                  <th>
                    <button type="button" className="zw-table__sort" onClick={() => toggleSort('updatedAt')}>
                      Updated {sortIcon('updatedAt')}
                    </button>
                  </th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {filtered.map((exp) => {
                  const checked = selected.includes(exp.id);
                  const latestRun = getLatestRun(exp.id);
                  return (
                    <tr
                      key={exp.id}
                      className={checked ? 'is-selected' : ''}
                      onClick={() => selectExperiment(exp.id)}
                      style={{ cursor: 'pointer' }}
                      data-testid={`experiment-row-${exp.id}`}
                    >
                      <td onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          className="zw-table-check"
                          aria-label={`Select ${exp.shortId}`}
                          checked={checked}
                          onChange={(e) =>
                            setSelected((prev) => (e.target.checked ? [...prev, exp.id] : prev.filter((id) => id !== exp.id)))
                          }
                        />
                      </td>
                      <td style={{ maxWidth: 320 }}>
                        <Link
                          to={`/experiments/${exp.id}`}
                          className="zw-table__strong"
                          style={{ display: 'block', color: 'var(--zw-text)' }}
                          onClick={(e) => {
                            e.stopPropagation();
                            selectExperiment(exp.id);
                          }}
                        >
                          {exp.name}
                        </Link>
                        <span className="zw-mono" style={{ fontSize: 10.5, color: 'var(--zw-text-4)' }}>
                          {exp.shortId}
                        </span>
                      </td>
                      <td>
                        <StatusPill status={exp.status} testId={'exp-status-' + exp.id} />
                      </td>
                      <td>
                        {latestRun ? (
                          <span className="zw-row-flex" style={{ gap: 6 }}>
                            <RunStatusPill status={latestRun.status} />
                            <span className="zw-mono" style={{ fontSize: 10.5, color: 'var(--zw-text-4)' }}>
                              {latestRun.currentUpdate}/{latestRun.totalUpdates}
                            </span>
                          </span>
                        ) : (
                          <span className="zw-muted" style={{ fontSize: 11 }}>
                            No runs yet
                          </span>
                        )}
                      </td>
                      <td style={{ color: 'var(--zw-text-3)' }}>{TASKS.find((t) => t.id === exp.task)?.name ?? exp.task}</td>
                      <td style={{ color: 'var(--zw-text-3)' }}>{TERRAINS.find((t) => t.id === exp.terrain)?.name ?? exp.terrain}</td>
                      <td className="zw-table__num">{fmtNumber(exp.metrics.meanSpeed ?? 0, 2)} m/s</td>
                      <td className="zw-table__num">{(exp.metrics.fallRate ?? 0) * 100 < 100 ? `${fmtNumber((exp.metrics.fallRate ?? 0) * 100, 1)}%` : '—'}</td>
                      <td style={{ color: 'var(--zw-text-3)', fontSize: 12 }}>{fmtDate(exp.updatedAt)}</td>
                      <td style={{ textAlign: 'right' }}>
                        <Link
                          to={`/experiments/${exp.id}`}
                          className="zw-row-flex"
                          style={{ justifyContent: 'flex-end', color: 'var(--zw-text-4)' }}
                          aria-label={`Open ${exp.shortId}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            selectExperiment(exp.id);
                          }}
                        >
                          <ChevronRight aria-hidden="true" style={{ width: 14, height: 14 }} />
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <div className="zw-mt-4">
        <InlineNote icon={<Info aria-hidden="true" />}>
          <strong>Fixture index.</strong> These eight experiment entries are deterministic preview records used to
          demonstrate the list, detail and report surfaces. Creating, duplicating or deleting here changes only
          browser state for the current session.
        </InlineNote>
      </div>

      {/* New experiment dialog */}
      <Modal
        open={newOpen}
        onClose={closeNew}
        title="New experiment"
        description="Create a draft preview fixture. This does not queue or start any training."
        icon={<FlaskConical aria-hidden="true" />}
        iconTone="accent"
        width="wide"
        testId="new-experiment-modal"
        footer={
          <>
            <Button variant="ghost" onClick={closeNew}>
              Cancel
            </Button>
            <Button variant="primary" onClick={submitNew} data-testid="create-experiment">
              Create draft
            </Button>
          </>
        }
      >
        <div className="zw-stack" style={{ gap: 14 }}>
          <InputField
            label="Experiment name"
            placeholder="e.g. Flat-ground gait baseline"
            value={name}
            error={nameError ?? undefined}
            onChange={(e) => {
              setName(e.target.value);
              if (nameError) setNameError(null);
            }}
            autoFocus
            data-testid="experiment-name-input"
          />
          <div className="zw-grid zw-grid--2" style={{ gap: 12 }}>
            <SelectField
              label="Task"
              options={TASKS.map((t) => ({ value: t.id, label: t.name }))}
              value={task}
              onChange={(e) => setTask(e.target.value as TaskId)}
            />
            <SelectField
              label="Robot"
              options={ROBOTS.map((r) => ({ value: r.id, label: `${r.name} · ${r.dof} DoF` }))}
              value={robotId}
              onChange={(e) => setRobotId(e.target.value)}
            />
          </div>
          <div className="zw-grid zw-grid--2" style={{ gap: 12 }}>
            <SelectField
              label="Environment source"
              options={[
                { value: 'current', label: `Current Environment Studio config (${TERRAINS.find((t) => t.id === envConfig.terrain)?.name ?? '—'})` },
                ...savedEnvironments.map((s) => ({ value: s.id, label: `Saved: ${s.name}` })),
              ]}
              value={envSource}
              onChange={(e) => setEnvSource(e.target.value)}
            />
            <SelectField
              label="Terrain (when using current env)"
              options={TERRAINS.map((t) => ({ value: t.id, label: t.name }))}
              value={terrain}
              onChange={(e) => setTerrain(e.target.value as TerrainId)}
              disabled={envSource !== 'current'}
            />
          </div>
          <TextareaField
            label="Notes"
            placeholder="Optional description of the hypothesis or configuration intent…"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={3}
          />
          <InlineNote icon={<Info aria-hidden="true" />}>
            The draft copies the current configuration: PPO (seed {trainingConfig.seed}, lr {trainingConfig.learningRate.toExponential(1)},
            {trainingConfig.maxUpdates} updates), environment ({envSource === 'current' ? `current · ${TERRAINS.find((t) => t.id === envConfig.terrain)?.name ?? envConfig.terrain}` : 'selected saved environment'}),
            and reward weights. Nothing runs until you start a preview run in the Training Center.
          </InlineNote>
        </div>
      </Modal>

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Delete experiment?"
        description={
          deleteTarget
            ? `${deleteTarget.shortId} “${deleteTarget.name}” will be removed from the preview index. This only affects browser state in this session.`
            : ''
        }
        confirmLabel="Delete experiment"
        onCancel={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
        testId="confirm-delete-experiment"
      />

      <Modal
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        title="Export experiments"
        description={
          selected.length > 0
            ? `Exports the ${selected.length} selected experiment record(s) as preview-tagged JSON or CSV.`
            : `No rows are selected — this exports the ${filtered.length} filtered experiment record(s).`
        }
        icon={<Download aria-hidden="true" />}
        iconTone="accent"
        testId="export-experiments-dialog"
        footer={
          <>
            <Button variant="ghost" onClick={() => setExportOpen(false)}>
              Cancel
            </Button>
            <Button variant="default" onClick={exportCsv} data-testid="export-experiments-csv">
              Export CSV
            </Button>
            <Button variant="primary" onClick={exportJson} data-testid="export-experiments-json">
              Export JSON
            </Button>
          </>
        }
      >
        <InlineNote icon={<Info aria-hidden="true" />}>
          <strong>Preview only.</strong> Exports include the {exportTargets.length} record(s) with their latest run summary and fixture
          metrics. Every payload is tagged <code>preview: true</code> and <code>backendConnected: false</code>; metrics are deterministic
          fixtures, not real training results.
        </InlineNote>
        <div className="zw-stack" style={{ gap: 6, marginTop: 12, maxHeight: 240, overflowY: 'auto' }}>
          {exportTargets.map((e) => (
            <div key={e.id} className="zw-row-flex" style={{ gap: 8, justifyContent: 'space-between' }}>
              <span className="zw-row-flex" style={{ gap: 8, minWidth: 0 }}>
                <span className="zw-mono" style={{ fontSize: 11 }}>
                  {e.shortId}
                </span>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.name}</span>
              </span>
              <StatusPill status={e.status} />
            </div>
          ))}
        </div>
      </Modal>

      <Modal
        open={compareOpen}
        onClose={() => setCompareOpen(false)}
        title={`Compare experiments (${compareList.length})`}
        description="Preview fixture metrics side-by-side. The best value per metric is highlighted; no real evaluation is performed."
        icon={<ArrowUpDown aria-hidden="true" />}
        iconTone="accent"
        width="wide"
        testId="compare-experiments-dialog"
      >
        {compareList.length < 2 ? (
          <InlineNote icon={<Info aria-hidden="true" />}>Select at least two experiments in the table to compare them.</InlineNote>
        ) : (
          <div className="zw-table-wrap">
            <table className="zw-table zw-compare-table" data-testid="compare-experiments-table">
              <thead>
                <tr>
                  <th className="zw-table__metric">Metric</th>
                  {compareList.map((e) => (
                    <th key={e.id}>
                      <span className="zw-mono" style={{ fontSize: 10.5 }}>
                        {e.shortId}
                      </span>
                      <div style={{ fontWeight: 500, fontSize: 11.5 }}>{e.name}</div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="zw-table__metric">Task</td>
                  {compareList.map((e) => (
                    <td key={e.id}>{TASKS.find((t) => t.id === e.task)?.name ?? e.task}</td>
                  ))}
                </tr>
                <tr>
                  <td className="zw-table__metric">Terrain</td>
                  {compareList.map((e) => (
                    <td key={e.id}>{TERRAINS.find((t) => t.id === e.terrain)?.name ?? e.terrain}</td>
                  ))}
                </tr>
                <tr>
                  <td className="zw-table__metric">Seed</td>
                  {compareList.map((e) => (
                    <td key={e.id} className="zw-table__num">
                      {e.config.seed}
                    </td>
                  ))}
                </tr>
                {compareRows.map(({ def, values, best }) => (
                  <tr key={def.key}>
                    <td className="zw-table__metric">
                      {def.label}
                      <span className="zw-muted" style={{ fontSize: 10.5 }}>
                        {' '}
                        ({def.unit})
                      </span>
                    </td>
                    {values.map((v, i) => {
                      const isBest = best !== null && v === best && values.filter((x) => x === best).length < values.length;
                      return (
                        <td key={`${def.key}-${i}`} className="zw-table__num" style={isBest ? { color: 'var(--zw-ok)', fontWeight: 600 } : undefined}>
                          {typeof v === 'number' ? fmtNumber(v, def.decimals) : '—'}
                          {isBest ? <span aria-label="best value"> ✓</span> : null}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div style={{ marginTop: 12 }}>
          <InlineNote icon={<Info aria-hidden="true" />}>
            {selected.length > 2 ? 'Only the first selected experiments are compared. ' : ''}Values come from the fixture records; they are
            deterministic preview data and must not be read as training outcomes.
          </InlineNote>
        </div>
      </Modal>
    </div>
  );
}
