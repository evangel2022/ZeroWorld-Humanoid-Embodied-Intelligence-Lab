import type { ReactNode } from 'react';

interface StatProps {
  label: ReactNode;
  value: ReactNode;
  unit?: ReactNode;
  icon?: ReactNode;
  foot?: ReactNode;
  testId?: string;
}

export function Stat({ label, value, unit, icon, foot, testId }: StatProps) {
  return (
    <div className="zw-stat" data-testid={testId}>
      <div className="zw-stat__head">
        {icon}
        <span>{label}</span>
      </div>
      <div className="zw-stat__value">
        <span>{value}</span>
        {unit ? <span className="zw-stat__unit">{unit}</span> : null}
      </div>
      {foot ? <div className="zw-stat__foot">{foot}</div> : null}
    </div>
  );
}

interface ProgressProps {
  label?: ReactNode;
  value: number;
  max?: number;
  valueLabel?: ReactNode;
  tone?: 'accent' | 'ok' | 'warn' | 'danger';
  size?: 'sm' | 'md';
  ariaLabel?: string;
}

export function Progress({
  label,
  value,
  max = 100,
  valueLabel,
  tone = 'accent',
  size = 'md',
  ariaLabel,
}: ProgressProps) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return (
    <div className={`zw-progress${size === 'sm' ? ' zw-progress--sm' : ''}`}>
      {label || valueLabel ? (
        <div className="zw-progress__head">
          <span>{label}</span>
          <span className="zw-progress__value">{valueLabel ?? `${Math.round(pct)}%`}</span>
        </div>
      ) : null}
      <div
        className="zw-progress__track"
        role="progressbar"
        aria-label={ariaLabel ?? (typeof label === 'string' ? label : 'Progress')}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={Math.round(value)}
      >
        <div className={`zw-progress__fill${tone !== 'accent' ? ` zw-progress__fill--${tone}` : ''}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="zw-empty">
      {icon ? <div className="zw-empty__icon">{icon}</div> : null}
      <div className="zw-empty__title">{title}</div>
      {description ? <div className="zw-empty__desc">{description}</div> : null}
      {action ? <div className="zw-mt-2">{action}</div> : null}
    </div>
  );
}

export function KeyValue({ rows, mono = false }: { rows: { key: ReactNode; value: ReactNode }[]; mono?: boolean }) {
  return (
    <dl className={`zw-kv${mono ? ' zw-kv--mono' : ''}`}>
      {rows.map((row, i) => (
        <div key={i} style={{ display: 'contents' }}>
          <dt className="zw-kv__key">{row.key}</dt>
          <dd className="zw-kv__val">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function InlineNote({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <div className="zw-inline-note">
      {icon}
      <div>{children}</div>
    </div>
  );
}

export function Steps({
  steps,
  current,
  onSelect,
}: {
  steps: { id: string; label: string }[];
  current: number;
  onSelect?: (index: number) => void;
}) {
  return (
    <div className="zw-steps" role="group" aria-label="Environment setup steps">
      {steps.map((s, i) => (
        <button
          key={s.id}
          type="button"
          className={`zw-step${i === current ? ' is-active' : ''}${i < current ? ' is-done' : ''}`}
          onClick={() => onSelect?.(i)}
        >
          <span className="zw-step__num">{i < current ? '✓' : i + 1}</span>
          {s.label}
        </button>
      ))}
    </div>
  );
}
