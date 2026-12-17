/* ==========================================================================
   ZW-CORE-ARCHITECTURE-001 · Run State Machine (P6)

   Legal transitions only. Any illegal transition throws RuntimeError with
   code STATE_TRANSITION_INVALID — callers (runtime, scheduler, adapters)
   must not mutate `run.status` directly.

     queued ──► running ──► completed
       │          │  ▲
       │          ▼  │
       │        paused ──► cancelled
       │          │
       │        running ──► cancelling ──► cancelled
       │          │              │
       │          ▼              ▼
       │        failed         failed
       ▼
     cancelled / failed

   Terminal states (cancelled, completed, failed) never transition again.
   ========================================================================== */
import { RUN_TRANSITIONS, type RunRecordBase, type RunStatus } from './types';
import { RuntimeError } from './contracts';

export function canTransition(from: RunStatus, to: RunStatus): boolean {
  return RUN_TRANSITIONS[from].includes(to);
}

export function allowedNextStatuses(from: RunStatus): ReadonlyArray<RunStatus> {
  return RUN_TRANSITIONS[from];
}

export function isTerminal(status: RunStatus): boolean {
  return RUN_TRANSITIONS[status].length === 0;
}

/**
 * Assert a legal transition. Returns the target status on success.
 * Throws RuntimeError('STATE_TRANSITION_INVALID') with a descriptive message
 * when `from -> to` is not allowed (e.g. completed -> running, cancelled -> running).
 */
export function assertTransition(from: RunStatus, to: RunStatus): RunStatus {
  if (!canTransition(from, to)) {
    throw new RuntimeError('STATE_TRANSITION_INVALID', `Illegal run state transition: ${from} -> ${to} (allowed: ${RUN_TRANSITIONS[from].join(', ') || 'none (terminal)'}).`);
  }
  return to;
}

/** Apply a transition to a run record (returns a NEW record, never mutates the input). */
export function applyTransition(run: RunRecordBase, to: RunStatus, at: string, patch: Partial<RunRecordBase> = {}): RunRecordBase {
  assertTransition(run.status, to);
  const next: RunRecordBase = { ...run, ...patch, status: to, updatedAt: at };
  if (to === 'running' && !next.startedAt) next.startedAt = at;
  if (isTerminal(to)) {
    next.finishedAt = at;
    if (to === 'completed') next.progress = { ...next.progress, step: next.progress.totalSteps, ratio: 1 };
  }
  return next;
}

/** A short human-readable description of a run's lifecycle state (for UI/disclosure). */
export function describeStatus(status: RunStatus): string {
  switch (status) {
    case 'queued':
      return 'Queued — waiting for a scheduler slot.';
    case 'running':
      return 'Running — engine steps are executing.';
    case 'paused':
      return 'Paused — execution suspended by the user.';
    case 'cancelling':
      return 'Cancelling — waiting for the engine to acknowledge cancellation.';
    case 'cancelled':
      return 'Cancelled — engine stopped; no result produced.';
    case 'completed':
      return 'Completed — deterministic mock result produced.';
    case 'failed':
      return 'Failed — see the error details.';
  }
}
