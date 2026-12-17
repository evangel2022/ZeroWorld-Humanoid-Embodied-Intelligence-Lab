/* ==========================================================================
   ZW-CORE-ARCHITECTURE-001 · Local Scheduler (P7)

   Manages a FIFO queue of run ids and a concurrency limit. The scheduler
   itself is deliberately simple and synchronous:
     - enqueue(runId), remove(runId), dequeue()
     - hasCapacity() -> active.size < maxConcurrency
     - duplicate run ids are ignored (queue protection)
   Execution is wired in CoreRuntime: after a state change the runtime calls
   `pump()` which takes queued runs while capacity allows.
   ========================================================================== */

export interface SchedulerOptions {
  maxConcurrency: number;
}

export class Scheduler {
  readonly maxConcurrency: number;
  private queue: string[] = [];
  private readonly active = new Set<string>();
  private readonly queued = new Set<string>();

  constructor(opts: SchedulerOptions) {
    this.maxConcurrency = Math.max(1, Math.floor(opts.maxConcurrency));
  }

  /** Append a run id to the queue (ignores duplicates and already active runs). */
  enqueue(runId: string): boolean {
    if (this.queued.has(runId) || this.active.has(runId)) return false;
    this.queue.push(runId);
    this.queued.add(runId);
    return true;
  }

  /** Remove a run from the queue (e.g. cancelled while queued). */
  remove(runId: string): boolean {
    if (!this.queued.has(runId)) return false;
    this.queued.delete(runId);
    this.queue = this.queue.filter((id) => id !== runId);
    return true;
  }

  /** Take the next queued run id (marks it active) or null. Respects the concurrency limit. */
  dequeue(): string | null {
    if (!this.hasCapacity()) return null;
    const id = this.queue.shift();
    if (!id) return null;
    this.queued.delete(id);
    this.active.add(id);
    return id;
  }

  /** Mark an active run as finished (frees a concurrency slot). */
  release(runId: string): void {
    this.active.delete(runId);
  }

  /**
   * Atomically take a specific queued run id: removes it from the queue and
   * marks it active (used by the runtime pump so concurrency slots are
   * accounted for before execution starts).
   */
  takeQueued(runId: string): boolean {
    if (!this.queued.has(runId)) return false;
    this.queued.delete(runId);
    this.queue = this.queue.filter((id) => id !== runId);
    this.active.add(runId);
    return true;
  }

  hasCapacity(): boolean {
    return this.active.size < this.maxConcurrency;
  }

  get activeCount(): number {
    return this.active.size;
  }

  get queuedCount(): number {
    return this.queue.length;
  }

  queuedIds(): string[] {
    return [...this.queue];
  }

  activeIds(): string[] {
    return [...this.active];
  }

  clear(): void {
    this.queue = [];
    this.queued.clear();
    this.active.clear();
  }
}
