import { describe, expect, it, vi } from 'vitest';
import { EventBus, makeEventId, makeLogEntry, makeProgress } from '../core/eventBus';
import type { RunEvent } from '../core/types';

function ev(runId: string, seq: number, type: RunEvent['type'] = 'run.progress'): RunEvent {
  return { eventId: makeEventId(runId, seq), runId, seq, type, at: '2026-01-01T00:00:00.000Z' };
}

describe('EventBus (P8)', () => {
  it('builds stable event ids and log ids from runId + seq', () => {
    expect(makeEventId('run-abc', 1)).toBe('evt_run-abc_000001');
    expect(makeEventId('run-abc', 1)).toBe(makeEventId('run-abc', 1));
    expect(makeEventId('', 3)).toBe('evt_runtime_000003');
    const log = makeLogEntry('run-abc', 2, '2026-01-01T00:00:00.000Z', 'info', 'hello');
    expect(log.id).toBe('log_run-abc_000002');
    expect(log.runId).toBe('run-abc');
    expect(makeProgress(3, 10)).toEqual({ step: 3, totalSteps: 10, ratio: 0.3 });
    expect(makeProgress(20, 10).step).toBe(10); // clamped
    expect(makeProgress(-1, 10).ratio).toBe(0);
  });

  it('delivers each event once per subscriber even if published twice (idempotent consumption)', () => {
    const bus = new EventBus();
    const seen: string[] = [];
    bus.subscribe((e) => seen.push(e.eventId));
    const e1 = ev('run-a', 1);
    bus.publish(e1);
    bus.publish(e1); // duplicate publication → must not be delivered twice
    expect(seen).toEqual(['evt_run-a_000001']);
    bus.publish(ev('run-a', 2));
    expect(seen).toEqual(['evt_run-a_000001', 'evt_run-a_000002']);
    expect(bus.published).toBe(3);
  });

  it('filters by runId, types and afterSeq; unsubscribe stops delivery', () => {
    const bus = new EventBus();
    const a: RunEvent[] = [];
    const unsub = bus.subscribe((e) => a.push(e), { runId: 'run-a' });
    const types: RunEvent[] = [];
    bus.subscribe((e) => types.push(e), { types: ['run.started', 'run.completed'] });
    const after: RunEvent[] = [];
    bus.subscribe((e) => after.push(e), { runId: 'run-a', afterSeq: 2 });
    bus.publish(ev('run-a', 1, 'run.started'));
    bus.publish(ev('run-b', 1, 'run.started'));
    bus.publish(ev('run-a', 2, 'run.progress'));
    bus.publish(ev('run-a', 3, 'run.completed'));
    expect(a.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(types.map((e) => `${e.runId}:${e.type}`)).toEqual(['run-a:run.started', 'run-b:run.started', 'run-a:run.completed']);
    expect(after.map((e) => e.seq)).toEqual([3]);
    unsub();
    bus.publish(ev('run-a', 4, 'run.progress'));
    expect(a.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(bus.subscriberCount()).toBe(2);
  });

  it('isolates throwing listeners so other subscribers still receive events', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const errors: unknown[] = [];
    const bus = new EventBus({ onListenerError: (e) => errors.push(e) });
    const good: string[] = [];
    bus.subscribe(() => {
      throw new Error('boom');
    });
    bus.subscribe((e) => good.push(e.eventId));
    bus.publish(ev('run-x', 1));
    expect(good).toEqual(['evt_run-x_000001']);
    expect(errors).toHaveLength(1);
    void warn;
  });
});
