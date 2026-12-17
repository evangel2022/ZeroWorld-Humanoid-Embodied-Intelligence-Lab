import { useEffect, useState } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Database, Info, X } from 'lucide-react';
import { useAppState } from '../lib/store';
import { NAV_ITEMS } from './navigation';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';
import { CommandPalette } from './CommandPalette';
import { Toasts } from '../components/ui/Toasts';
import { PreviewBanner } from '../components/ui/Banner';
import { Button } from '../components/ui/Button';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';

export function AppShell() {
  const { sidebarCollapsed, setCommandOpen, commandOpen, persistence, resetDemoData, dismissPersistenceNotice, runtimeRole, runtimeNotice, dismissRuntimeNotice } = useAppState();
  const [confirmReset, setConfirmReset] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();

  // Close the mobile nav drawer on route change.
  useEffect(() => {
    setNavOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (e.key === 'Escape' && navOpen) {
        setNavOpen(false);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen(!commandOpen);
        return;
      }
      if (typing) return;
      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setCommandOpen(true);
        return;
      }
      if (e.key >= '1' && e.key <= '6' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const item = NAV_ITEMS[Number(e.key) - 1];
        if (item) {
          e.preventDefault();
          navigate(item.path);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setCommandOpen, commandOpen, navigate, navOpen]);

  // Reset scroll position on route change.
  useEffect(() => {
    document.querySelector('.zw-content')?.scrollTo({ top: 0 });
  }, [location.pathname]);

  return (
    <div className={`zw-app${sidebarCollapsed ? ' is-collapsed' : ''}${navOpen ? ' is-nav-open' : ''}`}>
      <a className="zw-skip-link" href="#main-content" data-testid="skip-link">
        Skip to main content
      </a>
      <Sidebar onNavigate={() => setNavOpen(false)} />
      <div className="zw-main">
        <Topbar
          commandOpen={commandOpen}
          onCommandToggle={() => setCommandOpen(!commandOpen)}
          onNavToggle={() => setNavOpen((v) => !v)}
          navOpen={navOpen}
        />
        <main className="zw-content" id="main-content" tabIndex={-1} aria-label="Workspace content">
          <div style={{ padding: '0 20px' }}>
            <PreviewBanner />
            {persistence.message ? (
              <div className="zw-persist-banner" role="status" data-testid="persistence-banner">
                <Database aria-hidden="true" />
                <span className="zw-persist-banner__text">
                  <strong>Local Preview Data.</strong> {persistence.message}
                </span>
                <Button variant="ghost" size="sm" iconOnly aria-label="Dismiss persistence notice" onClick={dismissPersistenceNotice} icon={<X aria-hidden="true" />} />
              </div>
            ) : null}
            {runtimeNotice ? (
              <div
                className={`zw-persist-banner${runtimeNotice.tone === 'error' ? ' zw-persist-banner--error' : runtimeNotice.tone === 'warn' ? ' zw-persist-banner--warn' : ' zw-persist-banner--ok'}`}
                role={runtimeNotice.tone === 'error' ? 'alert' : 'status'}
                data-testid="runtime-notice-banner"
                data-tone={runtimeNotice.tone}
              >
                <Info aria-hidden="true" />
                <span className="zw-persist-banner__text">
                  <strong>{runtimeNotice.title}</strong> {runtimeNotice.message}
                </span>
                <Button variant="ghost" size="sm" iconOnly aria-label="Dismiss runtime notice" onClick={dismissRuntimeNotice} icon={<X aria-hidden="true" />} />
              </div>
            ) : null}
            {runtimeRole === 'follower' ? (
              <div className="zw-persist-banner zw-persist-banner--warn" role="status" data-testid="runtime-follower-banner">
                <Info aria-hidden="true" />
                <span className="zw-persist-banner__text">
                  <strong>Read-only follower tab.</strong> Another ZeroWorld tab currently owns the local runtime (task execution and persistence). This tab mirrors its state; submit or control runs from the leading tab.
                </span>
              </div>
            ) : null}
          </div>
          <Outlet />
        </main>
      </div>
      {navOpen ? (
        <div className="zw-sidebar-backdrop" aria-hidden="true" onClick={() => setNavOpen(false)} data-testid="nav-backdrop" />
      ) : null}
      <CommandPalette />
      <Toasts />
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
  );
}
