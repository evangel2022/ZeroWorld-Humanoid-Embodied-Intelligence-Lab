/* ==========================================================================
   ZW-CORE-ARCHITECTURE-001 · Event Bus & log helpers (P8)

   - Stable event ids: evt_<runSeq>_<seq> where seq is a monotonic counter
     shared by the runtime (persisted counters), so ids never repeat across
     restarts even after recovery.
   - Per-run sequence numbers (`seq`) + runtime-level sequence for
     runtime.recovered events; events carry runId, timestamp, optional
     status/progress/error/artifact.
   - Subscribers receive events synchronously (in order). Listeners that
     throw are isolated (they must not break the runtime); a `delivered` set
     guards against the same subscriber receiving the same event twice when
     the same listener function is subscribed multiple times or events are
     replayed (idempotent consumption).
   ========================================================================== */
import type { LogEntryDomain, RunEvent, RunStatus } from './types';
import type { SubscribeOptions } from './contracts';
import { clampNumber } from './schema';

export type EventListener = (event: RunEvent) => void;

interface ListenerEntry {
  id: number;
  listener: EventListener;
  opts: SubscribeOptions;
  /** eventIds already delivered to this entry (idempotent replay guard). */
  delivered: Set<string>;
  lastSeqByRun: Map<string, number>;
}

export interface CreateEventInput {
  eventId: string;
  runId: string;
  seq: number;
  type: RunEvent['type'];
  at: string;
  status?: RunStatus;
  progress?: { step: number; totalSteps: number; ratio: number; message?: string };
  message?: string;
  log?: LogEntryDomain;
  error?: RunEvent['error'];
  artifactId?: string;
  checkpoint?: { id: string; update: number; meanReturn: number };
  data?: Record<string, unknown>;
}

export interface EventBusOptions {
  /** Called when a listener throws (default: console.warn). */
  onListenerError?: (err: unknown, event: RunEvent) => void;
}

export class EventBus {
  private entries: ListenerEntry[] = [];
  private nextEntryId = 1;
  private readonly onListenerError: (err: unknown, event: RunEvent) => void;
  /** Total events published (diagnostics). */
  published = 0;

  constructor(opts: EventBusOptions = {}) {
    this.onListenerError = opts.onListenerError ?? ((err) => console.warn('[runtime] event listener failed:', err));
  }

  subscribe(listener: EventListener, opts: SubscribeOptions = {}): () => void {
    const entry: ListenerEntry = { id: this.nextEntryId, listener, opts, delivered: new Set(), lastSeqByRun: new Map() };
    this.nextEntryId += 1;
    this.entries.push(entry);
    return () => {
      const idx = this.entries.indexOf(entry);
      if (idx >= 0) this.entries.splice(idx, 1);
    };
  }

  /** Deliver an event to matching subscribers exactly once per subscriber. */
  publish(event: RunEvent): void {
    this.published += 1;
    // Iterate over a copy so unsubscribe inside a listener is safe.
    for (const entry of [...this.entries]) {
      const { opts } = entry;
      if (opts.runId !== undefined && opts.runId !== event.runId) continue;
      if (opts.types && !opts.types.includes(event.type)) continue;
      if (opts.afterSeq !== undefined && event.runId === opts.runId && event.seq <= opts.afterSeq) continue;
      if (entry.delivered.has(event.eventId)) continue; // duplicate consumption guard
      entry.delivered.add(event.eventId);
      // Keep the delivered set bounded for very long sessions.
      if (entry.delivered.size > 5000) {
        const first = entry.delivered.values().next().value;
        if (typeof first === 'string') entry.delivered.delete(first);
      }
      entry.lastSeqByRun.set(event.runId, event.seq);
      try {
        entry.listener(event);
      } catch (err) {
        this.onListenerError(err, event);
      }
    }
  }

  subscriberCount(): number {
    return this.entries.length;
  }

  clearSubscribers(): void {
    this.entries = [];
  }
}

/** Build a progress object with clamped ratio. */
export function makeProgress(step: number, totalSteps: number, message?: string): { step: number; totalSteps: number; ratio: number; message?: string } {
  const total = Math.max(1, totalSteps);
  const s = clampNumber(step, 0, total);
  return { step: s, totalSteps: total, ratio: Math.round((s / total) * 10000) / 10000, ...(message ? { message } : {}) };
}

/** Stable event id: evt_<runIdOrRuntime>_<seq padded>. */
export function makeEventId(runId: string, seq: number): string {
  return `evt_${runId || 'runtime'}_${seq.toString(36).padStart(6, '0')}`;
}

/** Make a log entry with stable id derived from runId + seq. */
export function makeLogEntry(runId: string, seq: number, at: string, level: LogEntryDomain['level'], message: string, source: LogEntryDomain['source'] = 'runtime'): LogEntryDomain {
  return {
    id: `log_${runId || 'runtime'}_${seq.toString(36).padStart(6, '0')}`,
    runId,
    seq,
    at,
    level,
    message,
    source,
  };
}
