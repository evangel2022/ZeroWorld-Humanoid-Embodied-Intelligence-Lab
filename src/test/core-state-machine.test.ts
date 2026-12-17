import { describe, expect, it } from 'vitest';
import { allowedNextStatuses, applyTransition, assertTransition, canTransition, isTerminal } from '../core/stateMachine';
import { RUN_TRANSITIONS, type RunRecordBase, type RunStatus } from '../core/types';
import { RuntimeError } from '../core/contracts';

function mkRun(status: RunStatus): RunRecordBase {
  return {
    runId: 'run_test',
    kind: 'simulation',
    status,
    label: 'MOCK',
    source: 'runtime',
    createdAt: '2026-01-01T00:00:00.000Z',
    startedAt: null,
    finishedAt: null,
    updatedAt: '2026-01-01T00:00:00.000Z',
    progress: { step: 0, totalSteps: 10, ratio: 0 },
    error: null,
    artifacts: [],
  };
}

describe('Run state machine (P6)', () => {
  it('defines the legal transition table', () => {
    expect(RUN_TRANSITIONS.queued).toEqual(['running', 'cancelled', 'failed']);
    expect(RUN_TRANSITIONS.running).toEqual(['paused', 'cancelling', 'completed', 'failed']);
    expect(RUN_TRANSITIONS.paused).toEqual(['running', 'cancelling', 'cancelled', 'failed']);
    expect(RUN_TRANSITIONS.cancelling).toEqual(['cancelled', 'failed']);
    expect(RUN_TRANSITIONS.cancelled).toEqual([]);
    expect(RUN_TRANSITIONS.completed).toEqual([]);
    expect(RUN_TRANSITIONS.failed).toEqual([]);
  });

  it('allows every legal transition', () => {
    const legal: [RunStatus, RunStatus][] = [
      ['queued', 'running'],
      ['queued', 'cancelled'],
      ['queued', 'failed'],
      ['running', 'paused'],
      ['running', 'cancelling'],
      ['running', 'completed'],
      ['running', 'failed'],
      ['paused', 'running'],
      ['paused', 'cancelling'],
      ['paused', 'cancelled'],
      ['paused', 'failed'],
      ['cancelling', 'cancelled'],
      ['cancelling', 'failed'],
    ];
    for (const [from, to] of legal) {
      expect(canTransition(from, to), `${from} -> ${to}`).toBe(true);
      expect(assertTransition(from, to)).toBe(to);
    }
  });

  it('rejects every illegal transition with STATE_TRANSITION_INVALID', () => {
    const statuses: RunStatus[] = ['queued', 'running', 'paused', 'cancelling', 'cancelled', 'completed', 'failed'];
    for (const from of statuses) {
      for (const to of statuses) {
        const legal = RUN_TRANSITIONS[from].includes(to);
        if (legal) continue;
        expect(() => assertTransition(from, to), `${from} -> ${to}`).toThrowError(RuntimeError);
        try {
          assertTransition(from, to);
        } catch (e) {
          expect((e as RuntimeError).code).toBe('STATE_TRANSITION_INVALID');
          expect((e as RuntimeError).message).toContain(`${from} -> ${to}`);
        }
      }
    }
    // explicit spot checks
    expect(canTransition('completed', 'running')).toBe(false);
    expect(canTransition('cancelled', 'running')).toBe(false);
    expect(canTransition('failed', 'completed')).toBe(false);
    expect(canTransition('running', 'queued')).toBe(false);
    expect(canTransition('queued', 'completed')).toBe(false);
    expect(canTransition('paused', 'completed')).toBe(false);
  });

  it('applyTransition returns a new record, sets timestamps and progress on completion', () => {
    const queued = mkRun('queued');
    const running = applyTransition(queued, 'running', '2026-01-01T00:00:01.000Z');
    expect(running).not.toBe(queued);
    expect(queued.status).toBe('queued'); // input not mutated
    expect(running.status).toBe('running');
    expect(running.startedAt).toBe('2026-01-01T00:00:01.000Z');
    expect(running.updatedAt).toBe('2026-01-01T00:00:01.000Z');
    const completed = applyTransition(running, 'completed', '2026-01-01T00:00:09.000Z');
    expect(completed.finishedAt).toBe('2026-01-01T00:00:09.000Z');
    expect(completed.progress).toEqual({ step: 10, totalSteps: 10, ratio: 1 });
  });

  it('terminal states never transition and isTerminal is accurate', () => {
    for (const s of ['queued', 'running', 'paused', 'cancelling'] as RunStatus[]) {
      expect(isTerminal(s)).toBe(false);
      expect(allowedNextStatuses(s).length).toBeGreaterThan(0);
    }
    for (const s of ['cancelled', 'completed', 'failed'] as RunStatus[]) {
      expect(isTerminal(s)).toBe(true);
      expect(allowedNextStatuses(s)).toEqual([]);
      expect(() => applyTransition(mkRun(s), 'running', '2026-01-01T00:00:00.000Z')).toThrowError(RuntimeError);
    }
  });
});
