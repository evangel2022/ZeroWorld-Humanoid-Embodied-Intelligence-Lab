import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CornerDownLeft, Search } from 'lucide-react';
import { useAppState } from '../lib/store';
import { NAV_ITEMS } from './navigation';

interface CommandEntry {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  run: () => void;
}

export function CommandPalette() {
  const { commandOpen, setCommandOpen, experiments, selectExperiment, setCamera, setSidebarCollapsed, sidebarCollapsed } =
    useAppState();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (commandOpen) {
      setQuery('');
      setActive(0);
      const t = setTimeout(() => inputRef.current?.focus(), 10);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [commandOpen]);

  const entries = useMemo<CommandEntry[]>(() => {
    const nav = NAV_ITEMS.map((n) => {
      const Icon = n.icon;
      return {
        id: `nav-${n.id}`,
        group: 'Navigate',
        label: n.label,
        hint: `Key ${n.hint}`,
        icon: <Icon aria-hidden="true" />,
        run: () => navigate(n.path),
      };
    });
    const exps = experiments.map((e) => ({
      id: `exp-${e.id}`,
      group: 'Experiments',
      label: `${e.shortId} · ${e.name}`,
      hint: e.status,
      icon: <Search aria-hidden="true" />,
      run: () => {
        selectExperiment(e.id);
        navigate(`/experiments/${e.id}`);
      },
    }));
    const actions: CommandEntry[] = [
      {
        id: 'act-collapse',
        group: 'Actions',
        label: sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar',
        icon: <Search aria-hidden="true" />,
        run: () => setSidebarCollapsed(!sidebarCollapsed),
      },
      {
        id: 'act-sim-front',
        group: 'Actions',
        label: 'Simulation Lab — Front camera',
        icon: <Search aria-hidden="true" />,
        run: () => {
          setCamera('front');
          navigate('/simulation');
        },
      },
      {
        id: 'act-sim-side',
        group: 'Actions',
        label: 'Simulation Lab — Side camera',
        icon: <Search aria-hidden="true" />,
        run: () => {
          setCamera('side');
          navigate('/simulation');
        },
      },
    ];
    return [...nav, ...actions, ...exps];
  }, [navigate, experiments, selectExperiment, setCamera, setSidebarCollapsed, sidebarCollapsed]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((e) => `${e.label} ${e.group}`.toLowerCase().includes(q));
  }, [entries, query]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  if (!commandOpen) return null;

  const close = () => setCommandOpen(false);
  const choose = (entry: CommandEntry | undefined) => {
    if (!entry) return;
    entry.run();
    close();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(filtered.length - 1, a + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(filtered[active]);
    }
  };

  const groups: { group: string; items: { entry: CommandEntry; index: number }[] }[] = [];
  filtered.forEach((entry, index) => {
    let g = groups.find((x) => x.group === entry.group);
    if (!g) {
      g = { group: entry.group, items: [] };
      groups.push(g);
    }
    g.items.push({ entry, index });
  });

  return (
    <div
      className="zw-command"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      data-testid="command-palette"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="zw-command__panel">
        <div className="zw-command__input-row">
          <Search aria-hidden="true" />
          <input
            ref={inputRef}
            className="zw-command__input"
            placeholder="Jump to a page, experiment or action…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            aria-label="Command search"
            data-testid="command-input"
          />
          <span className="zw-kbd">ESC</span>
        </div>
        <div className="zw-command__list" ref={listRef} role="listbox" aria-label="Commands">
          {filtered.length === 0 ? (
            <div className="zw-empty" style={{ padding: '26px 16px' }}>
              <div className="zw-empty__title">No results</div>
              <div className="zw-empty__desc">Try a page name or experiment ID.</div>
            </div>
          ) : (
            groups.map((g) => (
              <div key={g.group}>
                <div className="zw-command__group">{g.group}</div>
                {g.items.map(({ entry, index }) => (
                  <button
                    key={entry.id}
                    type="button"
                    role="option"
                    aria-selected={index === active}
                    className={`zw-command__item${index === active ? ' is-active' : ''}`}
                    onMouseEnter={() => setActive(index)}
                    onClick={() => choose(entry)}
                  >
                    {entry.icon}
                    <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{entry.label}</span>
                    {entry.hint ? <span className="zw-command__item-hint">{entry.hint}</span> : null}
                  </button>
                ))}
              </div>
            ))
          )}
        </div>
        <div className="zw-command__foot">
          <span>
            <span className="zw-kbd">↑</span>
            <span className="zw-kbd">↓</span> navigate
          </span>
          <span>
            <CornerDownLeft size={11} aria-hidden="true" /> open
          </span>
          <span>
            <span className="zw-kbd">ESC</span> close
          </span>
        </div>
      </div>
    </div>
  );
}
