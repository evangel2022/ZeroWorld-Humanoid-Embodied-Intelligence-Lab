import type { ReactNode } from 'react';

export interface TabItem<T extends string = string> {
  id: T;
  label: ReactNode;
  icon?: ReactNode;
  count?: number;
}

interface TabsProps<T extends string> {
  items: TabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  className?: string;
}

export function Tabs<T extends string>({ items, value, onChange, ariaLabel, className = '' }: TabsProps<T>) {
  return (
    <div className={`zw-tabs ${className}`} role="tablist" aria-label={ariaLabel}>
      {items.map((item) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            className={`zw-tab${active ? ' is-active' : ''}`}
            onClick={() => onChange(item.id)}
          >
            {item.icon}
            {item.label}
            {typeof item.count === 'number' ? <span className="zw-tab__count">{item.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

interface SegmentedProps<T extends string> {
  options: { id: T; label: ReactNode; icon?: ReactNode }[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  size?: 'sm' | 'md';
  className?: string;
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = 'md',
  className = '',
}: SegmentedProps<T>) {
  return (
    <div
      className={`zw-segmented${size === 'sm' ? ' zw-segmented--sm' : ''} ${className}`}
      role="group"
      aria-label={ariaLabel}
    >
      {options.map((opt) => (
        <button
          key={opt.id}
          type="button"
          className={`zw-segmented__btn${opt.id === value ? ' is-active' : ''}`}
          aria-pressed={opt.id === value}
          onClick={() => onChange(opt.id)}
        >
          {opt.icon}
          {opt.label}
        </button>
      ))}
    </div>
  );
}
