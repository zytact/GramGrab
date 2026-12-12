/**
 * Unit tests for the browser compatibility shim (src/lib/browser.ts).
 *
 * Strategy: each test group saves/restores globalThis.browser and
 * globalThis.chrome, resets the module registry so the shim is
 * re-evaluated with the desired globals, then dynamically imports it.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vite-plus/test';

// Helpers -------------------------------------------------------------------

type G = Record<string, unknown>;

async function loadShim() {
  const mod = await import('./browser');
  return mod.browser;
}

// We use vi.resetModules() + dynamic import so the shim re-evaluates
// globalThis on every test.

describe('browser shim', () => {
  let savedBrowser: unknown;
  let savedChrome: unknown;

  beforeEach(() => {
    savedBrowser = (globalThis as G)['browser'];
    savedChrome = (globalThis as G)['chrome'];
    vi.resetModules();
  });

  afterEach(() => {
    (globalThis as G)['browser'] = savedBrowser;
    (globalThis as G)['chrome'] = savedChrome;
    vi.resetModules();
  });

  // ── 1. Native `browser` present ──────────────────────────────────────────

  describe('when globalThis.browser is present', () => {
    it('delegates calls to the native browser object', async () => {
      const native = {
        runtime: {
          sendMessage: vi.fn().mockResolvedValue({ native: true }),
          onMessage: { addListener: vi.fn() },
        },
        tabs: { query: vi.fn().mockResolvedValue([{ id: 99 }]) },
        downloads: { download: vi.fn().mockResolvedValue(1) },
        storage: {
          get: vi.fn().mockResolvedValue({ a: 1 }),
          set: vi.fn().mockResolvedValue(undefined),
        },
      };
      (globalThis as G)['browser'] = native;
      (globalThis as G)['chrome'] = undefined;

      const shim = await loadShim();
      // Delegating runtime.sendMessage
      const msg = await shim.runtime.sendMessage({ type: 'TEST' });
      expect(msg).toEqual({ native: true });
      expect(native.runtime.sendMessage).toHaveBeenCalledWith({ type: 'TEST' });
      // Delegating tabs.query
      const tabs = await shim.tabs.query({ active: true });
      expect(tabs).toEqual([{ id: 99 }]);
    });

    it('maps native browser.storage.local to the shim storage interface', async () => {
      const native = {
        runtime: {
          getURL: vi.fn(path => `moz-extension://test/${path}`),
          sendMessage: vi.fn().mockResolvedValue({}),
          onMessage: { addListener: vi.fn() },
        },
        tabs: {
          query: vi.fn().mockResolvedValue([]),
          create: vi.fn().mockResolvedValue({ id: 4 }),
          update: vi.fn().mockResolvedValue({}),
        },
        downloads: { download: vi.fn().mockResolvedValue(1) },
        storage: {
          local: {
            get: vi.fn().mockResolvedValue({ saved: true }),
            set: vi.fn().mockResolvedValue(undefined),
            remove: vi.fn().mockResolvedValue(undefined),
          },
        },
        windows: { update: vi.fn().mockResolvedValue({}) },
      };
      (globalThis as G)['browser'] = native;
      (globalThis as G)['chrome'] = undefined;

      const shim = await loadShim();
      await shim.storage.set({ workspace: true });
      await shim.storage.remove('workspace');
      expect(await shim.storage.get('workspace')).toEqual({ saved: true });
      expect(native.storage.local.set).toHaveBeenCalledWith({ workspace: true });
      expect(native.storage.local.remove).toHaveBeenCalledWith('workspace');
    });
  });

  // ── 2. Chrome fallback ───────────────────────────────────────────────────

  describe('when only globalThis.chrome is present', () => {
    function makeChrome() {
      return {
        runtime: {
          lastError: undefined as { message?: string } | undefined,
          getURL: vi.fn((path: string) => `chrome-extension://test/${path}`),
          sendMessage: vi.fn().mockResolvedValue({ ok: true }),
          onMessage: { addListener: vi.fn() },
        },
        tabs: { query: vi.fn().mockResolvedValue([{ id: 1 }]) },
        downloads: { download: vi.fn().mockRejectedValue(new Error('download failed')) },
        storage: {
          local: {
            get: vi.fn().mockResolvedValue({ foo: 'bar' }),
            set: vi.fn().mockResolvedValue(undefined),
          },
        },
        contextMenus: {
          create: vi.fn(),
          removeAll: vi.fn((callback: () => void) => callback()),
          update: vi.fn(),
          onClicked: { addListener: vi.fn() },
        },
      };
    }

    beforeEach(() => {
      (globalThis as G)['browser'] = undefined;
    });

    it('delegates to the promise-based chrome APIs', async () => {
      const chrome = makeChrome();
      (globalThis as G)['chrome'] = chrome;

      const shim = await loadShim();
      await expect(shim.runtime.sendMessage({ type: 'TEST' })).resolves.toEqual({ ok: true });
      await expect(shim.tabs.query({ active: true })).resolves.toEqual([{ id: 1 }]);
      await expect(shim.storage.get('foo')).resolves.toEqual({ foo: 'bar' });
      await shim.storage.set({ key: 'value' });
      expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ type: 'TEST' });
      const listener = vi.fn();
      shim.runtime.onMessage.addListener(listener);
      expect(chrome.runtime.onMessage.addListener).toHaveBeenCalledWith(listener);
      expect(chrome.storage.local.set).toHaveBeenCalledWith({ key: 'value' });
    });

    it('keeps every other API working when Chromium exposes no context menus', async () => {
      const chrome: Partial<ReturnType<typeof makeChrome>> = makeChrome();
      delete chrome.contextMenus;
      (globalThis as G)['chrome'] = chrome;

      const shim = await loadShim();
      await expect(shim.contextMenus.removeAll()).resolves.toBeUndefined();
      await expect(shim.tabs.query({})).resolves.toEqual([{ id: 1 }]);
    });

    it('passes a rejected chrome call through to the caller', async () => {
      (globalThis as G)['chrome'] = makeChrome();

      const shim = await loadShim();
      await expect(
        shim.downloads.download({ url: 'https://example.com/file.jpg' })
      ).rejects.toThrow('download failed');
    });

    it('settles Chromium context menu callbacks, which return no promise before Chromium 123', async () => {
      const chrome = makeChrome();
      chrome.contextMenus.update.mockImplementation(
        (_id: string, _properties: unknown, callback: () => void) => {
          chrome.runtime.lastError = { message: 'No menu item' };
          callback();
          chrome.runtime.lastError = undefined;
        }
      );
      (globalThis as G)['chrome'] = chrome;

      const shim = await loadShim();
      await expect(shim.contextMenus.removeAll()).resolves.toBeUndefined();
      await expect(shim.contextMenus.update('gramgrab', { visible: true })).rejects.toThrow(
        'No menu item'
      );
      await expect(shim.contextMenus.refresh()).resolves.toBeUndefined();
      expect(() => shim.contextMenus.onShown.addListener(() => {})).not.toThrow();
    });
  });

  // ── 3. No browser, no chrome (test / SSR env) ────────────────────────────

  describe('when neither browser nor chrome is available', () => {
    beforeEach(() => {
      (globalThis as G)['browser'] = undefined;
      (globalThis as G)['chrome'] = undefined;
    });

    it('falls back to a no-op shim that returns resolved Promises', async () => {
      const shim = await loadShim();
      await expect(shim.runtime.sendMessage({})).resolves.toBeUndefined();
      await expect(shim.tabs.query({})).resolves.toEqual([]);
      await expect(shim.downloads.download({ url: '' })).resolves.toBe(0);
      await expect(shim.storage.get()).resolves.toEqual({});
      await expect(shim.storage.set({})).resolves.toBeUndefined();
    });
  });
});
