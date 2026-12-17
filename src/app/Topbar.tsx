import { useLocation } from 'react-router-dom';
import { ChevronRight, Command, Menu, X } from 'lucide-react';
import { NAV_ITEMS } from './navigation';
import { Badge, PreviewBadge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { APP_CHANNEL, APP_VERSION } from '../lib/version';

interface TopbarProps {
  commandOpen: boolean;
  onCommandToggle: () => void;
  onNavToggle?: () => void;
  navOpen?: boolean;
}

export function Topbar({ commandOpen, onCommandToggle, onNavToggle, navOpen = false }: TopbarProps) {
  const { pathname } = useLocation();
  return (
    <header className="zw-topbar" data-testid="topbar">
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        className="zw-nav-toggle"
        aria-label={navOpen ? 'Close navigation' : 'Open navigation'}
        aria-expanded={navOpen}
        aria-controls="primary-navigation"
        onClick={onNavToggle}
        data-testid="nav-toggle"
        icon={navOpen ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
      />
      <div className="zw-topbar__brand">
        <span className="zw-topbar__title">ZeroWorld</span>
        <Badge tone="neutral">Research workstation</Badge>
      </div>
      <span className="zw-topbar__sep" aria-hidden="true" />
      <Breadcrumb pathname={pathname} />
      <div className="zw-topbar__spacer" />

      <div className="zw-topbar__actions">
        <Button
          variant="outline"
          size="sm"
          onClick={onCommandToggle}
          aria-haspopup="dialog"
          aria-expanded={commandOpen}
          data-testid="command-trigger"
          icon={<Command aria-hidden="true" />}
        >
          Search
          <span className="zw-kbd" style={{ marginLeft: 2 }}>
            Ctrl K
          </span>
        </Button>
        <span className="zw-topbar__sep" aria-hidden="true" />
        <PreviewBadge label={APP_CHANNEL} />
        <Badge tone="outline">v{APP_VERSION}</Badge>
      </div>
    </header>
  );
}

function Breadcrumb({ pathname }: { pathname: string }) {
  const crumbs: { label: string }[] = [];
  if (pathname.startsWith('/experiments/')) {
    crumbs.push({ label: 'Experiments' });
    crumbs.push({ label: decodeURIComponent(pathname.split('/')[2] ?? 'Detail') });
  } else {
    const item = NAV_ITEMS.find((n) => n.path === pathname);
    crumbs.push({ label: item?.label ?? 'Workspace' });
  }
  return (
    <nav className="zw-topbar__crumb" aria-label="Breadcrumb">
      {crumbs.map((c, i) => (
        <span key={i} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          {i > 0 ? <ChevronRight aria-hidden="true" /> : null}
          <span style={{ color: i === crumbs.length - 1 ? 'var(--zw-text-2)' : 'var(--zw-text-4)' }}>{c.label}</span>
        </span>
      ))}
    </nav>
  );
}
