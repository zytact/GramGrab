import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';

type G = Record<string, unknown>;

async function loadShim() {
  const mod = await import('./browser');
  return mod.browser;
}

function makeChrome() {
  return {
    runtime: {
      lastError: undefined as { message?: string } | undefined,
      getURL: vi.fn((path: string) => `chrome-extension://test/${path}`),
      sendMessage: vi.fn().mockResolvedValue({ ok: true }),
      onMessage: { addListener: vi.fn() },
    },
    tabs: { query: vi.fn().mockResolvedValue([{ id: 1 }]) },
    downloads: { download: vi.fn().mockResolvedValue(1) },
    storage: {
      local: {
        get: vi.fn().mockResolvedValue({}),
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

describe('browser shim', () => {
  let savedBrowser: unknown;
  let savedChrome: unknown;

  beforeEach(() => {
    savedBrowser = (globalThis as G)['browser'];
    savedChrome = (globalThis as G)['chrome'];
    (globalThis as G)['browser'] = undefined;
    vi.resetModules();
  });

  afterEach(() => {
    (globalThis as G)['browser'] = savedBrowser;
    (globalThis as G)['chrome'] = savedChrome;
    vi.resetModules();
  });

  it('maps native browser.storage.local to the shim storage interface', async () => {
    const native = {
      runtime: {
        getURL: vi.fn((path: string) => `moz-extension://test/${path}`),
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

  it('keeps every other API working when Chromium exposes no context menus', async () => {
    const chrome: Partial<ReturnType<typeof makeChrome>> = makeChrome();
    delete chrome.contextMenus;
    (globalThis as G)['chrome'] = chrome;

    const shim = await loadShim();
    await expect(shim.contextMenus.removeAll()).resolves.toBeUndefined();
    await expect(shim.tabs.query({})).resolves.toEqual([{ id: 1 }]);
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
