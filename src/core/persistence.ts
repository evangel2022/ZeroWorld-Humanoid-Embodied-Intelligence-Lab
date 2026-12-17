/* ==========================================================================
   ZW-CORE-ARCHITECTURE-001 · Runtime persistence adapters (P9/P14)

   - RUNTIME_STORAGE_KEY  : 'zeroworld:runtime:v1' — NEW key, separate from
                            the legacy preview key ('zeroworld:preview:v1').
                            Legacy preview data is never overwritten here;
                            the UI layer migrates it through the Runtime.
   - MemoryPersistence    : in-memory adapter for unit tests / non-browser.
   - BrowserPersistence   : localStorage-backed adapter with graceful failure
                            (unavailable storage / quota errors return false).
   ========================================================================== */
import type { RuntimePersistence } from './contracts';

export const RUNTIME_STORAGE_KEY = 'zeroworld:runtime:v1';
export const LEGACY_PREVIEW_KEY = 'zeroworld:preview:v1';

export class MemoryPersistence implements RuntimePersistence {
  private raw: string | null;
  readonly saves: string[] = [];
  constructor(initial: string | null = null) {
    this.raw = initial;
  }
  load(): string | null {
    return this.raw;
  }
  save(raw: string): boolean {
    this.raw = raw;
    this.saves.push(raw);
    return true;
  }
  clear(): void {
    this.raw = null;
  }
}

function getStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    // Probe write access (Safari private mode etc. can throw).
    const k = '__zw_probe__';
    window.localStorage.setItem(k, '1');
    window.localStorage.removeItem(k);
    return window.localStorage;
  } catch {
    return null;
  }
}

export class BrowserPersistence implements RuntimePersistence {
  private readonly key: string;
  constructor(key: string = RUNTIME_STORAGE_KEY) {
    this.key = key;
  }
  load(): string | null {
    const s = getStorage();
    if (!s) return null;
    try {
      return s.getItem(this.key);
    } catch {
      return null;
    }
  }
  save(raw: string): boolean {
    const s = getStorage();
    if (!s) return false;
    try {
      s.setItem(this.key, raw);
      return true;
    } catch {
      return false;
    }
  }
  clear(): void {
    const s = getStorage();
    if (!s) return;
    try {
      s.removeItem(this.key);
    } catch {
      /* ignore */
    }
  }
}
