import type { ReactNode } from 'react';
import { FlaskConical } from 'lucide-react';

export type BadgeTone = 'neutral' | 'accent' | 'preview' | 'ok' | 'warn' | 'danger' | 'info' | 'outline';

interface BadgeProps {
  tone?: BadgeTone;
  size?: 'sm' | 'md';
  icon?: ReactNode;
  className?: string;
  children: ReactNode;
  'data-testid'?: string;
}

export function Badge({ tone = 'neutral', size = 'sm', icon, className = '', children, ...rest }: BadgeProps) {
  return (
    <span
      className={['zw-badge', `zw-badge--${tone}`, size === 'md' ? 'zw-badge--lg' : '', className]
        .filter(Boolean)
        .join(' ')}
      {...rest}
    >
      {icon}
      {children}
    </span>
  );
}

/** Explicit marker for any surface populated by preview fixtures rather than real runs. */
export function PreviewBadge({ label = 'Preview data' }: { label?: string }) {
  return (
    <Badge tone="preview" icon={<FlaskConical aria-hidden="true" />}>
      {label}
    </Badge>
  );
}
