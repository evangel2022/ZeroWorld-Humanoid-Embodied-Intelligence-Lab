import { useState } from 'react';
import { NavLink } from 'react-router-dom';
import { DatabaseZap, PanelLeftClose, PanelLeftOpen, RotateCcw } from 'lucide-react';
import { useAppState } from '../lib/store';
import { NAV_ITEMS } from './navigation';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { DataTransferDialog } from '../components/ui/DataTransferDialog';

export function BrandMark({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <path
        d="M16 5.5 25.5 10.75v10.5L16 26.5 6.5 21.25v-10.5Z"
        fill="none"
        stroke="var(--zw-accent)"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <circle cx="16" cy="16" r="3.2" fill="var(--zw-accent)" />
      <path
        d="M16 5.5v7.3M25.5 10.75 19.5 14.2M25.5 21.25 19.5 17.8M16 26.5v-7.3M6.5 21.25l6-3.45M6.5 10.75l6 3.45"
        stroke="var(--zw-accent)"
        strokeWidth="1.2"
        opacity="0.55"
      />
    </svg>
  );
}

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { sidebarCollapsed, setSidebarCollapsed, experiments, trainingStatus, resetDemoData } = useAppState();
  const [confirmReset, setConfirmReset] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  return (
    <aside className="zw-sidebar" id="primary-navigation" aria-label="Primary navigation" data-testid="sidebar">
      <div className="zw-brand">
        <span className="zw-brand__mark">
          <BrandMark />
        </span>
        <div className="zw-brand__text">
          <span className="zw-brand__name">ZeroWorld</span>
          <span className="zw-brand__sub">Embodied Intelligence Lab</span>
        </div>
      </div>

      <nav className="zw-nav" aria-label="Workspace sections">
        <div className="zw-nav__section-label">Workspace</div>
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.id}
              to={item.path}
              end={item.path === '/'}
              aria-label={item.label}
              className={({ isActive }) => `zw-nav__item${isActive ? ' is-active' : ''}`}
              data-tip={sidebarCollapsed ? item.label : undefined}
              onClick={() => onNavigate?.()}
            >
              <Icon aria-hidden="true" />
              <span className="zw-nav__label">{item.label}</span>
              {item.id === 'experiments' ? (
                <span className="zw-nav__badge" data-testid="nav-experiments-count">
                  {experiments.length}
                </span>
              ) : null}
              {item.id === 'training' && (trainingStatus === 'running' || trainingStatus === 'paused') ? (
                <span className="zw-nav__badge zw-nav__badge--live" data-testid="nav-training-live" aria-label="Preview run active">
                  {trainingStatus === 'running' ? '●' : '❚❚'}
                </span>
              ) : null}
            </NavLink>
          );
        })}
      </nav>

      <div className="zw-sidebar__footer">
        <button
          type="button"
          className="zw-sidebar__collapse"
          onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
          aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-expanded={!sidebarCollapsed}
          data-testid="sidebar-collapse"
        >
          {sidebarCollapsed ? <PanelLeftOpen aria-hidden="true" /> : <PanelLeftClose aria-hidden="true" />}
          <span>Collapse sidebar</span>
        </button>
        <div className="zw-sidebar__build">
          <span className="zw-sidebar__build-dot" aria-hidden="true" />
          <span className="zw-sidebar__build-text">
            <strong>UI · Local Preview Data</strong>
            Simulation engine not attached
          </span>
        </div>
        <button
          type="button"
          className="zw-sidebar__reset"
          onClick={() => setTransferOpen(true)}
          data-testid="open-data-transfer"
          data-tip="Import / export preview data"
        >
          <DatabaseZap aria-hidden="true" />
          <span>Import / export data</span>
        </button>
        <button
          type="button"
          className="zw-sidebar__reset"
          onClick={() => setConfirmReset(true)}
          data-testid="reset-demo-data"
          data-tip="Reset local preview data"
        >
          <RotateCcw aria-hidden="true" />
          <span>Reset demo data</span>
        </button>
        <DataTransferDialog open={transferOpen} onClose={() => setTransferOpen(false)} />
        <ConfirmDialog
          open={confirmReset}
          title="Reset demo data?"
          description="All preview experiments, runs, saved environments, training configuration and evaluation task structure stored in this browser will be removed and replaced with the default demo fixtures. No backend data is affected."
          confirmLabel="Reset demo data"
          onCancel={() => setConfirmReset(false)}
          onConfirm={() => {
            resetDemoData();
            setConfirmReset(false);
          }}
          testId="confirm-reset-demo"
        />
      </div>
    </aside>
  );
}
