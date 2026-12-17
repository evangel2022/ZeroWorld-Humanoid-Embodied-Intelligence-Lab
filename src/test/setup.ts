import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

afterEach(() => {
  cleanup();
  // Preview state persists to localStorage; isolate tests from each other.
  try {
    window.localStorage.clear();
  } catch {
    /* ignore */
  }
});

// Minimal in-memory Storage for jsdom (jsdom in this setup exposes window but
// not localStorage). Keeps persistence tests deterministic.
if (typeof window !== 'undefined' && !window.localStorage) {
  const store = new Map<string, string>();
  const memoryStorage: Storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k) => (store.has(k) ? (store.get(k) as string) : null),
    key: (i) => Array.from(store.keys())[i] ?? null,
    removeItem: (k) => {
      store.delete(k);
    },
    setItem: (k, v) => {
      store.set(k, String(v));
    },
  };
  Object.defineProperty(window, 'localStorage', { value: memoryStorage, configurable: true });
  if (!('localStorage' in globalThis)) {
    Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage, configurable: true });
  }
}

// jsdom does not implement these browser APIs used by the viewport.
if (!('ResizeObserver' in globalThis)) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

if (!Element.prototype.scrollTo) {
  Element.prototype.scrollTo = function scrollTo() {};
}

if (!Element.prototype.setPointerCapture) {
  Element.prototype.setPointerCapture = function setPointerCapture() {};
}

if (!Element.prototype.requestFullscreen) {
  Element.prototype.requestFullscreen = () => Promise.resolve();
}

// jsdom has no canvas implementation / WebGL. Returning null makes the 3D viewport
// exercise its explicit "WebGL is not available" fallback deterministically instead
// of printing jsdom "Not implemented: getContext" errors to stderr.
if (typeof HTMLCanvasElement !== 'undefined') {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext'];
}
