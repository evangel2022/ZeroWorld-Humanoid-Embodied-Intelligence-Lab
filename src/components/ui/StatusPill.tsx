import type { ExperimentStatus } from '../../lib/types';
import { Badge } from './Badge';

const STATUS_META: Record<ExperimentStatus, { label: string; tone: 'ok' | 'accent' | 'neutral' | 'outline' | 'danger' }> = {
  completed: { label: 'Completed', tone: 'ok' },
  running: { label: 'Running', tone: 'accent' },
  draft: { label: 'Draft', tone: 'neutral' },
  archived: { label: 'Archived', tone: 'outline' },
  failed: { label: 'Failed', tone: 'danger' },
};

export function StatusPill({ status, testId }: { status: ExperimentStatus; testId?: string }) {
  const meta = STATUS_META[status];
  return (
    <Badge
      tone={meta.tone}
      icon={<span className={`zw-dot${status === 'running' ? ' zw-dot--accent zw-dot--pulse' : status === 'failed' ? ' zw-dot--danger' : ''}`} />}
      data-testid={testId}
    >
      {meta.label}
    </Badge>
  );
}

const RUN_META: Record<string, { label: string; tone: 'ok' | 'accent' | 'neutral' | 'outline' | 'danger' | 'warn' | 'info' }> = {
  queued: { label: 'Queued', tone: 'neutral' },
  running: { label: 'Running', tone: 'accent' },
  paused: { label: 'Paused', tone: 'warn' },
  completed: { label: 'Completed', tone: 'ok' },
  failed: { label: 'Failed', tone: 'danger' },
  stopped: { label: 'Stopped', tone: 'outline' },
};

export function RunStatusPill({ status }: { status: string }) {
  const meta = RUN_META[status] ?? { label: status, tone: 'neutral' as const };
  return (
    <Badge
      tone={meta.tone}
      icon={<span className={`zw-dot${status === 'running' ? ' zw-dot--accent zw-dot--pulse' : status === 'failed' ? ' zw-dot--danger' : status === 'paused' ? ' zw-dot--warn' : status === 'completed' ? ' zw-dot--ok' : ''}`} />}
    >
      {meta.label}
    </Badge>
  );
}
