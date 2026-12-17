import { describe, expect, it } from 'vitest';
import { Scheduler } from '../core/scheduler';

describe('Scheduler (P7)', () => {
  it('enforces FIFO ordering and ignores duplicate enqueue', () => {
    const s = new Scheduler({ maxConcurrency: 1 });
    expect(s.enqueue('a')).toBe(true);
    expect(s.enqueue('b')).toBe(true);
    expect(s.enqueue('a')).toBe(false); // duplicate ignored
    expect(s.queuedIds()).toEqual(['a', 'b']);
    expect(s.dequeue()).toBe('a');
    expect(s.enqueue('a')).toBe(false); // active → not re-queued
    expect(s.dequeue()).toBeNull(); // concurrency limit 1: 'a' active
    s.release('a');
    expect(s.dequeue()).toBe('b');
    expect(s.dequeue()).toBeNull();
  });

  it('limits concurrency and frees slots on release', () => {
    const s = new Scheduler({ maxConcurrency: 2 });
    s.enqueue('a');
    s.enqueue('b');
    s.enqueue('c');
    expect(s.hasCapacity()).toBe(true);
    expect(s.dequeue()).toBe('a');
    expect(s.dequeue()).toBe('b');
    expect(s.hasCapacity()).toBe(false); // at limit (2 active)
    expect(s.dequeue()).toBeNull(); // cannot exceed
    expect(s.activeIds()).toEqual(['a', 'b']);
    expect(s.queuedIds()).toEqual(['c']);
    s.release('a');
    expect(s.hasCapacity()).toBe(true);
    expect(s.dequeue()).toBe('c');
    expect(s.activeCount).toBe(2);
  });

  it('remove() cancels a queued task without touching active ones', () => {
    const s = new Scheduler({ maxConcurrency: 1 });
    s.enqueue('a');
    s.enqueue('b');
    s.dequeue(); // a active
    expect(s.remove('a')).toBe(false); // active cannot be removed from queue
    expect(s.remove('b')).toBe(true);
    expect(s.queuedIds()).toEqual([]);
    expect(s.remove('b')).toBe(false);
  });

  it('clamps concurrency to at least 1 and exposes counts', () => {
    const s = new Scheduler({ maxConcurrency: 0 });
    expect(s.maxConcurrency).toBe(1);
    s.enqueue('x');
    expect(s.queuedCount).toBe(1);
    s.clear();
    expect(s.queuedCount).toBe(0);
    expect(s.activeCount).toBe(0);
  });
});
