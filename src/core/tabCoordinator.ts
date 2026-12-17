/* ==========================================================================
   ZW-PRE-RELEASE-001 · P1 Cross-tab runtime coordination (lightweight)

   Browser tabs share localStorage, so two open tabs must not both execute and
   overwrite the same runtime state. This module implements a deliberately
   simple *single-leader lease* (no distributed consensus):

     - A lock key `zeroworld:runtime:v1:lock` holds { tabId, expiresAt }.
     - A tab is LEADER while it owns a non-expired lock; the leader is the only
       tab allowed to submit/execute/persist runtime state.
     - The leader renews the lock every `heartbeatMs` (default 2000 ms) and the
       lock TTL is `lockTtlMs` (default 6000 ms). A second tab becomes a
       FOLLOWER: it mirrors the persisted state read-only and does not write.
     - When the leader tab closes/crashes (lock missing or expired), a follower
       acquires the lock, reloads the persisted state, and recovers any
       non-terminal runs it finds as FAILED (RECOVERY_INTERRUPTED) — the runs
       were interrupted in the dead leader. Never fake-completed.
     - The leader broadcasts a state revision (`zeroworld:runtime:v1:rev` +
       optional BroadcastChannel) after each successful save so followers reload.
     - Graceful shutdown releases the lock immediately so another tab can take
       over (and recover any active runs).

   Limitations (disclosed in RUNTIME-RELIABILITY.md): lease-based mutual
   exclusion can very briefly overlap if two tabs acquire at the same instant
   (last writer wins); localStorage is not transactional. For single-user local
   preview this is acceptable; there is no multi-user / multi-origin guarantee.
   ========================================================================== */
import type { RuntimeCoordinator } from './contracts';
import { RUNTIME_STORAGE_KEY } from './persistence';

/** Storage key holding the persisted runtime state (coordinator observes it for follower sync). */
const STATE_KEY = RUNTIME_STORAGE_KEY;

export const RUNTIME_LOCK_KEY = 'zeroworld:runtime:v1:lock';
export const RUNTIME_REV_KEY = 'zeroworld:runtime:v1:rev';
const CHANNEL_NAME = 'zeroworld-runtime';

export interface LockRecord {
  tabId: string;
  expiresAt: number;
}

export interface TabCoordinatorOptions {
  /** Minimal storage interface (localStorage in the browser; in-memory in tests). */
  storage: {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
  } | null;
  clock?: () => number;
  tabId?: string;
  lockKey?: string;
  revKey?: string;
  heartbeatMs?: number;
  lockTtlMs?: number;
  /** Scheduler abstraction for tests (defaults to global setInterval/clearInterval). */
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (id: unknown) => void;
  /** Optional BroadcastChannel-like (for browser use). */
  channel?: { postMessage: (msg: unknown) => void; addEventListener: (t: 'message', cb: (e: { data: unknown }) => void) => void; removeEventListener: (t: 'message', cb: (e: { data: unknown }) => void) => void; close: () => void } | null;
}

function randomTabId(): string {
  return `tab_${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 4)
    .toString(36)
    .padStart(4, '0')}`;
}

function parseLock(raw: string | null): LockRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<LockRecord>;
    if (typeof parsed.tabId === 'string' && typeof parsed.expiresAt === 'number') return { tabId: parsed.tabId, expiresAt: parsed.expiresAt };
  } catch {
    /* corrupt lock: treat as absent */
  }
  return null;
}

export class TabCoordinator implements RuntimeCoordinator {
  readonly tabId: string;
  private readonly storage: TabCoordinatorOptions['storage'];
  private readonly clock: () => number;
  private readonly lockKey: string;
  private readonly revKey: string;
  private readonly heartbeatMs: number;
  private readonly lockTtlMs: number;
  private readonly setIntervalFn: (fn: () => void, ms: number) => unknown;
  private readonly clearIntervalFn: (id: unknown) => void;
  private readonly channel: TabCoordinatorOptions['channel'];
  private leader = false;
  private started = false;
  private timer: unknown = null;
  private onRemote: ((raw?: string | null) => void) | null = null;
  private onRole: ((leader: boolean) => void) | null = null;
  private onChannelMessage: ((e: { data: unknown }) => void) | null = null;
  /** Rev value already seen/reloaded (avoids redundant reload loops). */
  private lastRev: string | null = null;
  /** Monotonic per-tab counter so two saves in the same millisecond still get distinct revs. */
  private revCounter = 0;
  private readonly remoteListeners: Array<() => void> = [];

  constructor(opts: TabCoordinatorOptions) {
    this.tabId = opts.tabId ?? randomTabId();
    this.storage = opts.storage;
    this.clock = opts.clock ?? (() => Date.now());
    this.lockKey = opts.lockKey ?? RUNTIME_LOCK_KEY;
    this.revKey = opts.revKey ?? RUNTIME_REV_KEY;
    this.heartbeatMs = opts.heartbeatMs ?? 2000;
    this.lockTtlMs = opts.lockTtlMs ?? 6000;
    this.setIntervalFn = opts.setInterval ?? ((fn, ms) => setInterval(fn, ms) as unknown);
    this.clearIntervalFn = opts.clearInterval ?? ((id) => clearInterval(id as ReturnType<typeof setInterval>));
    this.channel = opts.channel ?? null;
  }

  /* ------------------------------------------------------------- storage -- */
  private readLock(): LockRecord | null {
    try {
      return parseLock(this.storage?.getItem(this.lockKey) ?? null);
    } catch {
      return null;
    }
  }

  private writeLock(): void {
    const rec: LockRecord = { tabId: this.tabId, expiresAt: this.clock() + this.lockTtlMs };
    try {
      this.storage?.setItem(this.lockKey, JSON.stringify(rec));
    } catch {
      /* lock storage failure: stay leader of an unwritable storage (persistence will report) */
    }
  }

  /** Try to become (or stay) leader. Returns the resulting role. */
  private tryAcquire(): boolean {
    const lock = this.readLock();
    const now = this.clock();
    if (!lock || lock.tabId === this.tabId || lock.expiresAt <= now) {
      this.writeLock();
      return true;
    }
    return false;
  }

  /**
   * Leader check against the LIVE lease (race protection, acceptance P4):
   *  - if the cached role is follower → false;
   *  - if the lock belongs to another tab and is still valid → false (stolen);
   *  - if the lock is absent or expired (our heartbeat was delayed while we were
   *    still the only owner) → re-claim the lease and stay leader;
   *  - otherwise (our lock) → true.
   * The runtime calls this right before every write so a stale leader that lost
   * the lease (e.g. after a background pause) never overwrites the new leader.
   */
  isLeader(): boolean {
    if (!this.leader) return false;
    const lock = this.readLock();
    const now = this.clock();
    if (lock && lock.tabId !== this.tabId && lock.expiresAt > now) return false; // stolen by another tab
    // Own lock, or the lease lapsed with no other owner: renew and remain leader.
    if (!lock || lock.tabId !== this.tabId) {
      this.writeLock();
    } else if (lock.expiresAt <= now) {
      this.writeLock();
    }
    return true;
  }

  /** Alias kept for the coordinator contract: a leader is a tab that owns the lock. */
  get role(): 'leader' | 'follower' {
    return this.leader ? 'leader' : 'follower';
  }

  /* ------------------------------------------------------------- lifecycle - */
  start(): void {
    if (this.started) return;
    this.started = true;
    // Initial role: acquire if free/expired/mine.
    this.leader = this.tryAcquire();
    // If we were handed a still-valid lock from a previous run in this tab, take it over.
    this.lastRev = this.readRev();
    this.timer = this.setIntervalFn(() => this.heartbeat(), this.heartbeatMs);
    if (this.channel) {
      this.onChannelMessage = (e) => {
        const data = e.data as { type?: string; rev?: string } | null;
        if (data && data.type === 'saved') this.handleRemoteRev(typeof data.rev === 'string' ? data.rev : null);
        if (data && data.type === 'lock-released') this.heartbeat();
      };
      this.channel.addEventListener('message', this.onChannelMessage);
    }
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    if (this.timer !== null) {
      this.clearIntervalFn(this.timer);
      this.timer = null;
    }
    if (this.channel && this.onChannelMessage) {
      this.channel.removeEventListener('message', this.onChannelMessage);
      this.onChannelMessage = null;
    }
  }

  /** Heartbeat: leaders renew the lease; followers try to take over an expired/absent lock. */
  heartbeat(): void {
    if (!this.started) return;
    if (this.leader) {
      const lock = this.readLock();
      if (lock && lock.tabId !== this.tabId && lock.expiresAt > this.clock()) {
        // Another tab stole the lock (e.g. our writes were blocked): demote.
        this.setLeader(false);
        return;
      }
      this.writeLock();
      return;
    }
    // Follower: attempt takeover when the lease is free/expired.
    if (this.tryAcquire()) {
      this.setLeader(true);
    }
  }

  /** Release the lease (graceful shutdown). Another tab can take over immediately. */
  release(): void {
    const lock = this.readLock();
    if (lock && lock.tabId === this.tabId) {
      try {
        this.storage?.removeItem(this.lockKey);
      } catch {
        /* ignore */
      }
    }
    this.leader = false;
    try {
      this.channel?.postMessage({ type: 'lock-released', tabId: this.tabId });
    } catch {
      /* ignore */
    }
  }

  private setLeader(next: boolean): void {
    if (this.leader === next) return;
    this.leader = next;
    try {
      this.onRole?.(next);
    } catch {
      /* listener errors must not break coordination */
    }
  }

  /* --------------------------------------------------------------- notify - */
  private readRev(): string | null {
    try {
      return this.storage?.getItem(this.revKey) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Remote revision notification (rev key storage event or BroadcastChannel
   * message). Tells the runtime to mirror the latest persisted state. The
   * state-key storage event delivers the authoritative payload directly via
   * `handleRemoteRaw` (avoids cross-tab read lag), so this path is best-effort.
   */
  private handleRemoteRev(rev: string | null): void {
    if (rev === null) return;
    if (rev === this.lastRev) return;
    this.lastRev = rev;
    try {
      this.onRemote?.(null);
    } catch {
      /* ignore */
    }
  }

  /** Authoritative remote state payload from a state-key storage event. */
  private handleRemoteRaw(raw: string): void {
    try {
      this.onRemote?.(raw);
    } catch {
      /* ignore */
    }
  }

  /** Leader: broadcast that a new state revision was persisted. */
  notifySaved(savedAt: string): void {
    // Include a monotonic per-tab counter: two saves within the same millisecond must
    // still produce distinct revs, otherwise followers skip the second state (P1: the
    // completion save could collide with the last progress save).
    this.revCounter += 1;
    const rev = `${this.tabId}:${savedAt}:${this.revCounter}`;
    this.lastRev = rev;
    try {
      this.storage?.setItem(this.revKey, rev);
    } catch {
      /* ignore: followers may miss the wakeup but the lease/lock still bounds staleness */
    }
    try {
      this.channel?.postMessage({ type: 'saved', rev, tabId: this.tabId });
    } catch {
      /* ignore */
    }
  }

  /* -------------------------------------------------------------- hooks --- */
  setOnRemoteChange(cb: ((raw?: string | null) => void) | null): void {
    this.onRemote = cb;
  }

  setOnRoleChange(cb: ((leader: boolean) => void) | null): void {
    this.onRole = cb;
  }

  /**
   * React to a storage event. `newValue` is supplied by the browser StorageEvent
   * payload for the state/rev keys:
   *  - state key → authoritative remote state payload (mirror directly);
   *  - rev key   → read the latest rev and notify the runtime to re-read;
   *  - lock key  → heartbeat (takeover check).
   */
  handleStorageEvent(key: string | null, newValue?: string | null): void {
    if (key === STATE_KEY && typeof newValue === 'string' && newValue.length > 0) this.handleRemoteRaw(newValue);
    if (key === this.revKey || key === null) this.handleRemoteRev(this.readRev());
    if (key === this.lockKey || key === null) this.heartbeat();
  }

  /** Register a browser storage-event bridge; returns a disposer. */
  addStorageListener(target: {
    addEventListener: (t: 'storage', cb: (e: { key: string | null; newValue?: string | null }) => void) => void;
    removeEventListener: (t: 'storage', cb: (e: { key: string | null; newValue?: string | null }) => void) => void;
  } | null): () => void {
    if (!target) return () => undefined;
    const cb = (e: { key: string | null; newValue?: string | null }) => this.handleStorageEvent(e.key, e.newValue);
    target.addEventListener('storage', cb);
    const dispose = () => target.removeEventListener('storage', cb);
    this.remoteListeners.push(dispose);
    return dispose;
  }
}

/** Create the browser coordinator (window storage + storage events + optional BroadcastChannel). */
export function createBrowserTabCoordinator(opts: { clock?: () => number; tabId?: string } = {}): TabCoordinator | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    // Probe storage (Safari private mode etc. may throw).
    const k = '__zw_lock_probe__';
    window.localStorage.setItem(k, '1');
    window.localStorage.removeItem(k);
    let channel: TabCoordinatorOptions['channel'] = null;
    try {
      const BC = (globalThis as { BroadcastChannel?: new (name: string) => BroadcastChannel }).BroadcastChannel;
      if (BC) {
        const bc = new BC(CHANNEL_NAME);
        channel = {
          postMessage: (msg) => bc.postMessage(msg),
          addEventListener: (t, cb) => bc.addEventListener(t, cb as unknown as EventListener),
          removeEventListener: (t, cb) => bc.removeEventListener(t, cb as unknown as EventListener),
          close: () => bc.close(),
        };
      }
    } catch {
      channel = null;
    }
    const coordinator = new TabCoordinator({
      storage: window.localStorage,
      clock: opts.clock,
      tabId: opts.tabId,
      channel,
    });
    coordinator.addStorageListener(window);
    return coordinator;
  } catch {
    return null;
  }
}

/** In-memory shared storage for unit tests simulating multiple tabs in one process. */
export class SharedMemoryStorage {
  private map = new Map<string, string>();
  private readonly storage = {
    getItem: (k: string) => (this.map.has(k) ? (this.map.get(k) as string) : null),
    setItem: (k: string, v: string) => {
      this.map.set(k, String(v));
      this.notify(k);
    },
    removeItem: (k: string) => {
      this.map.delete(k);
      this.notify(k);
    },
  };
  private listeners: Array<(key: string | null) => void> = [];
  /** A storage-like view for one simulated tab. */
  forTab(): TabCoordinatorOptions['storage'] {
    return this.storage;
  }
  subscribe(cb: (key: string | null) => void): () => void {
    this.listeners.push(cb);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== cb);
    };
  }
  private notify(key: string): void {
    for (const l of [...this.listeners]) {
      try {
        l(key);
      } catch {
        /* ignore */
      }
    }
  }
  keys(): string[] {
    return [...this.map.keys()];
  }
  get raw(): Map<string, string> {
    return this.map;
  }
}

export { RUNTIME_STORAGE_KEY };
