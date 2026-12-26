/**
 * Minimal browser API shim for Chrome/Firefox compatibility.
 *
 * - Firefox reads the `browser` global and Chromium the `chrome` global. Both are promise-based
 *   under MV3, so one shim fills in whatever optional API a browser lacks.
 * - Test / SSR: falls back to a no-op stub so imports never throw.
 *
 * Only the APIs actually used by this extension are exposed here.
 */

/**
 * Callback signature for runtime.onMessage listeners.
 *
 * Returning `true` tells the browser that the response will be sent
 * asynchronously via `sendResponse`. This is the cross-browser-safe contract:
 * Firefox supports both promise-returning and sendResponse styles; Chrome docs
 * still recommend `sendResponse + return true` for reliable async responses.
 */
export type OnMessageCallback = (
  msg: unknown,
  sender: { tab?: { id?: number } },
  sendResponse: (response: unknown) => void
) => boolean | void;

/** What a storage area's `onChanged` reports for each changed key. */
export type StorageChanges = Record<
  string,
  { readonly oldValue?: unknown; readonly newValue?: unknown }
>;

export interface PortEvent<T> {
  addListener: (callback: T) => void;
  removeListener: (callback: T) => void;
}

export interface NativePort {
  name?: string;
  postMessage: (message: unknown) => void;
  disconnect: () => void;
  onMessage: PortEvent<(message: unknown) => void>;
  onDisconnect: PortEvent<() => void>;
}

export interface DownloadQuery {
  id?: number;
  state?: 'in_progress' | 'complete' | 'interrupted';
  startedAfter?: string;
  limit?: number;
  orderBy?: string[];
}

export interface BrowserDownload {
  id: number;
  url?: string;
  state?: string;
  fileSize?: number;
  filename?: string;
  startTime?: string;
  byExtensionId?: string;
}

interface ScriptTarget {
  tabId: number;
  frameIds: number[];
}

export type ExecuteScriptDetails<Args extends unknown[]> =
  | { target: ScriptTarget; files: string[]; world: 'ISOLATED' }
  | { target: ScriptTarget; func: (...args: Args) => void; args: Args; world: 'MAIN' };

export interface BrowserShim {
  runtime: {
    getURL: (path: string) => string;
    getManifest: () => { version?: string };
    sendMessage: (msg: unknown) => Promise<unknown>;
    connectNative: (application: string) => NativePort;
    openOptionsPage: () => Promise<void>;
    onMessage: {
      addListener: (callback: OnMessageCallback) => void;
    };
    onStartup: {
      addListener: (callback: () => void) => void;
    };
    onInstalled: {
      addListener: (callback: (details: { reason: string }) => void) => void;
    };
  };
  tabs: {
    query: (queryInfo: {
      active?: boolean;
      currentWindow?: boolean;
      url?: string;
    }) => Promise<{ id?: number; url?: string; windowId?: number }[]>;
    connect: (tabId: number, connectInfo: { frameId?: number; name?: string }) => NativePort;
    create: (createProperties: { url: string; active?: boolean }) => Promise<{ id?: number }>;
    update: (tabId: number, updateProperties: { active?: boolean; url?: string }) => Promise<void>;
    sendMessage: (tabId: number, message: unknown) => Promise<unknown>;
    remove: (tabId: number) => Promise<void>;
    onRemoved: PortEvent<(tabId: number) => void>;
    onUpdated: PortEvent<(tabId: number, changeInfo: { url?: string; status?: string }) => void>;
  };
  scripting: {
    executeScript: <Args extends unknown[]>(
      details: ExecuteScriptDetails<Args>
    ) => Promise<unknown[]>;
  };
  downloads: {
    download: (options: { url: string; filename?: string; saveAs?: boolean }) => Promise<number>;
    cancel: (downloadId: number) => Promise<void>;
    search: (query: DownloadQuery) => Promise<BrowserDownload[]>;
    onChanged: PortEvent<(delta: DownloadDelta) => void>;
  };
  storage: {
    get: (keys?: unknown) => Promise<Record<string, unknown>>;
    set: (items: Record<string, unknown>) => Promise<void>;
    remove: (keys: string | string[]) => Promise<void>;
    onChanged: PortEvent<(changes: StorageChanges) => void>;
  };
  sessionStorage: {
    get: (keys?: unknown) => Promise<Record<string, unknown>>;
    set: (items: Record<string, unknown>) => Promise<void>;
    remove: (keys: string | string[]) => Promise<void>;
    onChanged: PortEvent<(changes: StorageChanges) => void>;
  };
  cookies: {
    get: (details: { url: string; name: string }) => Promise<{ value: string } | null>;
  };
  windows: {
    create: (createData: {
      url: string;
      focused?: boolean;
      state?: 'minimized' | 'normal';
      type?: 'popup';
    }) => Promise<{ id?: number; tabs?: { id?: number }[] }>;
    update: (windowId: number, updateInfo: { focused: boolean }) => Promise<void>;
    remove: (windowId: number) => Promise<void>;
  };
  contextMenus: {
    create: (properties: ContextMenuCreateProperties) => void;
    removeAll: () => Promise<void>;
    update: (id: string, properties: { visible: boolean }) => Promise<void>;
    refresh: () => Promise<void>;
    onClicked: { addListener: (callback: ContextMenuClickedCallback) => void };
    onShown: { addListener: (callback: ContextMenuShownCallback) => void };
  };
  action: PromisedApis['action'];
  alarms: PromisedApis['alarms'];
  notifications: PromisedApis['notifications'];
  permissions: PromisedApis['permissions'];
  declarativeNetRequest: PromisedApis['declarativeNetRequest'];
  linkedLogin?: LinkedLoginApis;
}

export interface HeadersReceivedDetails {
  url: string;
  tabId: number;
  responseHeaders?: { name: string; value?: string }[];
}

/**
 * The Chromium APIs behind the linked Instagram login. Present only where the manifest grants
 * them, which is the Chromium build alone.
 */
export interface LinkedLoginApis {
  isAllowedIncognitoAccess: () => Promise<boolean>;
  getAllCookieStores: () => Promise<{ id: string }[]>;
  getAllCookies: (details: {
    domain: string;
    storeId: string;
  }) => Promise<{ name: string; value: string }[]>;
  onHeadersReceived: {
    addListener: (
      callback: (details: HeadersReceivedDetails) => void,
      filter: { urls: string[] },
      extraInfoSpec: string[]
    ) => void;
  };
}

/**
 * The promise-based Chromium globals `LinkedLoginApis` reads. `webRequest` is absent without its
 * permission, which only the Chromium manifest declares.
 */
interface LinkedLoginGlobal {
  extension?: { isAllowedIncognitoAccess: () => Promise<boolean> };
  cookies?: {
    getAllCookieStores: LinkedLoginApis['getAllCookieStores'];
    getAll: LinkedLoginApis['getAllCookies'];
  };
  webRequest?: { onHeadersReceived: LinkedLoginApis['onHeadersReceived'] };
}

function linkedLoginApis({
  extension,
  cookies,
  webRequest,
}: LinkedLoginGlobal): LinkedLoginApis | undefined {
  if (!extension || !cookies || !webRequest) return undefined;
  return {
    isAllowedIncognitoAccess: () => extension.isAllowedIncognitoAccess(),
    getAllCookieStores: () => cookies.getAllCookieStores(),
    getAllCookies: details => cookies.getAll(details),
    onHeadersReceived: webRequest.onHeadersReceived,
  };
}

interface AlarmInfo {
  name: string;
  scheduledTime: number;
  periodInMinutes?: number;
}

/**
 * APIs that are promise-based in both Chromium MV3 and Firefox, so every shim passes them through
 * unchanged and only the stub needs its own version.
 */
interface PromisedApis {
  action: {
    setBadgeText: (details: { text: string }) => Promise<void>;
    setBadgeBackgroundColor: (details: { color: string }) => Promise<void>;
  };
  alarms: {
    create: (
      name: string,
      info: { delayInMinutes?: number; periodInMinutes?: number }
    ) => Promise<void>;
    get: (name: string) => Promise<AlarmInfo | undefined>;
    onAlarm: { addListener: (callback: (alarm: AlarmInfo) => void) => void };
  };
  notifications: {
    create: (
      id: string,
      options: { type: 'basic'; title: string; message: string; iconUrl: string }
    ) => Promise<string>;
    clear: (id: string) => Promise<boolean>;
    onClicked: { addListener: (callback: (id: string) => void) => void };
  };
  permissions: {
    contains: (query: { permissions: string[] }) => Promise<boolean>;
    request: (query: { permissions: string[] }) => Promise<boolean>;
  };
  declarativeNetRequest: {
    updateSessionRules: (update: SessionRuleUpdate) => Promise<void>;
  };
}

export interface SessionRuleUpdate {
  removeRuleIds?: number[];
  addRules?: SessionRule[];
}

/** A session rule that sets request headers, the only kind GramGrab adds. */
interface SessionRule {
  id: number;
  priority?: number;
  action: {
    type: 'modifyHeaders';
    requestHeaders: { header: string; operation: 'set'; value: string }[];
  };
  condition: {
    urlFilter?: string;
    requestDomains: string[];
    initiatorDomains?: string[];
    requestMethods?: 'post'[];
    resourceTypes?: string[];
    tabIds: number[];
  };
}

export interface DownloadDelta {
  id: number;
  state?: { current?: string };
}

export interface ContextMenuCreateProperties {
  id: string;
  title: string;
  contexts?: ('page' | 'link')[];
  parentId?: string;
  visible?: boolean;
}
export type ContextMenuClickedCallback = (info: {
  menuItemId: string;
  pageUrl?: string;
  linkUrl?: string;
}) => void;
export type ContextMenuShownCallback = (info: { pageUrl?: string; linkUrl?: string }) => void;

interface NativeBrowserGlobal extends Partial<PromisedApis>, Omit<LinkedLoginGlobal, 'cookies'> {
  runtime: {
    getURL: (path: string) => string;
    getManifest: () => { version?: string };
    sendMessage: (msg: unknown) => Promise<unknown>;
    connectNative?: (application: string) => NativePort;
    openOptionsPage: () => Promise<void>;
    onMessage: { addListener: (callback: OnMessageCallback) => void };
    onStartup?: { addListener: (callback: () => void) => void };
    onInstalled?: BrowserShim['runtime']['onInstalled'];
  };
  tabs: {
    query: (queryInfo: unknown) => Promise<{ id?: number; url?: string; windowId?: number }[]>;
    connect?: (tabId: number, connectInfo: { frameId?: number; name?: string }) => NativePort;
    create: (createProperties: { url: string; active?: boolean }) => Promise<{ id?: number }>;
    update: (
      tabId: number,
      updateProperties: { active?: boolean; url?: string }
    ) => Promise<unknown>;
    sendMessage: (tabId: number, message: unknown) => Promise<unknown>;
    remove: (tabId: number) => Promise<void>;
    onRemoved?: PortEvent<(tabId: number) => void>;
    onUpdated?: PortEvent<(tabId: number, changeInfo: { url?: string; status?: string }) => void>;
  };
  scripting?: {
    executeScript: <Args extends unknown[]>(
      details: ExecuteScriptDetails<Args>
    ) => Promise<unknown[]>;
  };
  downloads: {
    download: (options: { url: string; filename?: string; saveAs?: boolean }) => Promise<number>;
    cancel?: (downloadId: number) => Promise<void>;
    search: (query: DownloadQuery) => Promise<BrowserDownload[]>;
    onChanged: PortEvent<(delta: DownloadDelta) => void>;
  };
  storage: {
    local: {
      get: (keys?: unknown) => Promise<Record<string, unknown>>;
      set: (items: Record<string, unknown>) => Promise<void>;
      remove: (keys: string | string[]) => Promise<void>;
      onChanged: PortEvent<(changes: StorageChanges) => void>;
    };
    session?: {
      get: (keys?: unknown) => Promise<Record<string, unknown>>;
      set: (items: Record<string, unknown>) => Promise<void>;
      remove: (keys: string | string[]) => Promise<void>;
      onChanged: PortEvent<(changes: StorageChanges) => void>;
    };
  };
  cookies: LinkedLoginGlobal['cookies'] & {
    get: (details: { url: string; name: string }) => Promise<{ value: string } | null>;
  };
  windows: {
    create: (createData: unknown) => Promise<{ id?: number; tabs?: { id?: number }[] }>;
    update: (windowId: number, updateInfo: { focused: boolean }) => Promise<unknown>;
    remove: (windowId: number) => Promise<void>;
  };
}

interface FirefoxGlobal extends NativeBrowserGlobal {
  contextMenus: {
    create: (properties: ContextMenuCreateProperties) => void;
    removeAll: () => Promise<void>;
    update: (id: string, properties: { visible: boolean }) => Promise<void>;
    refresh: () => Promise<void>;
    onClicked: { addListener: (callback: ContextMenuClickedCallback) => void };
    onShown: { addListener: (callback: ContextMenuShownCallback) => void };
  };
}

/**
 * Chromium's `chrome` global. Under MV3 it returns promises like Firefox's `browser`, except that
 * `contextMenus.removeAll` and `update` do so only from Chromium 123, and GramGrab supports 111.
 * Chromium has no `contextMenus.refresh` or `onShown`.
 */
interface ChromiumGlobal extends NativeBrowserGlobal {
  runtime: NativeBrowserGlobal['runtime'] & { lastError?: { message?: string } };
  contextMenus?: {
    create: (properties: ContextMenuCreateProperties) => void;
    removeAll: (callback: () => void) => void;
    update: (id: string, properties: { visible: boolean }, callback: () => void) => void;
    onClicked: { addListener: (callback: ContextMenuClickedCallback) => void };
  };
}

/** The promise-based APIs a browser global provides, with stubs for any it lacks. */
function promisedApis(global: Partial<PromisedApis>): PromisedApis {
  return {
    action: global.action ?? noopPromisedApis.action,
    alarms: global.alarms ?? noopPromisedApis.alarms,
    notifications: global.notifications ?? noopPromisedApis.notifications,
    permissions: global.permissions ?? noopPromisedApis.permissions,
    declarativeNetRequest: global.declarativeNetRequest ?? noopPromisedApis.declarativeNetRequest,
  };
}

function isFirefoxGlobal(value: unknown): value is FirefoxGlobal {
  const storage = (value as { storage?: { local?: unknown } } | undefined)?.storage;
  return typeof storage?.local === 'object' && storage.local !== null;
}

function nativeRuntime(native: NativeBrowserGlobal): BrowserShim['runtime'] {
  return {
    ...native.runtime,
    connectNative: application => native.runtime.connectNative?.(application) ?? noopNativePort,
    onStartup: native.runtime.onStartup ?? noopRuntimeStartup,
    onInstalled: native.runtime.onInstalled ?? noopRuntimeStartup,
  };
}

function nativeTabs(native: NativeBrowserGlobal): BrowserShim['tabs'] {
  return {
    query: queryInfo => native.tabs.query(queryInfo),
    connect: (tabId, connectInfo) => native.tabs.connect?.(tabId, connectInfo) ?? noopNativePort,
    create: createProperties => native.tabs.create(createProperties),
    update: async (tabId, updateProperties) => {
      await native.tabs.update(tabId, updateProperties);
    },
    sendMessage: (tabId, message) => native.tabs.sendMessage(tabId, message),
    remove: tabId => native.tabs.remove(tabId),
    onRemoved: native.tabs.onRemoved ?? noopTabRemoved,
    onUpdated: native.tabs.onUpdated ?? noopTabUpdated,
  };
}

function nativeDownloads(native: NativeBrowserGlobal): BrowserShim['downloads'] {
  return {
    ...native.downloads,
    cancel:
      native.downloads.cancel ??
      (() => Promise.reject(new Error('The downloads cancel API is unavailable.'))),
  };
}

function firefoxContextMenus(native: FirefoxGlobal): BrowserShim['contextMenus'] {
  return {
    ...noopContextMenus,
    ...native.contextMenus,
    onClicked: native.contextMenus?.onClicked ?? noopContextMenus.onClicked,
    onShown: native.contextMenus?.onShown ?? noopContextMenus.onShown,
  };
}

function chromiumContextMenus({
  runtime,
  contextMenus,
}: ChromiumGlobal): BrowserShim['contextMenus'] {
  if (!contextMenus) return noopContextMenus;
  const settled = (invoke: (callback: () => void) => void) =>
    new Promise<void>((resolve, reject) =>
      invoke(() => {
        if (runtime.lastError) reject(new Error(runtime.lastError.message ?? 'chrome lastError'));
        else resolve();
      })
    );
  return {
    ...noopContextMenus,
    create: properties => contextMenus.create(properties),
    removeAll: () => settled(callback => contextMenus.removeAll(callback)),
    update: (id, properties) => settled(callback => contextMenus.update(id, properties, callback)),
    onClicked: contextMenus.onClicked,
  };
}

function buildNativeShim(
  native: NativeBrowserGlobal,
  contextMenus: BrowserShim['contextMenus']
): BrowserShim {
  return {
    runtime: nativeRuntime(native),
    tabs: nativeTabs(native),
    scripting: native.scripting ?? noopScripting,
    downloads: nativeDownloads(native),
    storage: native.storage.local,
    sessionStorage: native.storage.session ?? unavailableSessionStorage,
    cookies: native.cookies ?? noopCookies,
    windows: {
      create: createData => native.windows.create(createData),
      update: async (windowId, updateInfo) => {
        await native.windows.update(windowId, updateInfo);
      },
      remove: windowId => native.windows.remove(windowId),
    },
    contextMenus,
    ...promisedApis(native),
    linkedLogin: linkedLoginApis(native),
  };
}

const noopTabRemoved: BrowserShim['tabs']['onRemoved'] = {
  addListener: () => {},
  removeListener: () => {},
};

const noopTabUpdated: BrowserShim['tabs']['onUpdated'] = {
  addListener: () => {},
  removeListener: () => {},
};

const noopScripting: BrowserShim['scripting'] = {
  executeScript: () => Promise.reject(new Error('The scripting API is unavailable.')),
};

const noopContextMenus: BrowserShim['contextMenus'] = {
  create: () => {},
  removeAll: () => Promise.resolve(),
  update: () => Promise.resolve(),
  refresh: () => Promise.resolve(),
  onClicked: { addListener: () => {} },
  onShown: { addListener: () => {} },
};

const noopNativePort: NativePort = {
  postMessage: () => {},
  disconnect: () => {},
  onMessage: { addListener: () => {}, removeListener: () => {} },
  onDisconnect: { addListener: () => {}, removeListener: () => {} },
};

const noopRuntimeStartup = { addListener: () => {} };

const noopPromisedApis: PromisedApis = {
  action: {
    setBadgeText: () => Promise.resolve(),
    setBadgeBackgroundColor: () => Promise.resolve(),
  },
  alarms: {
    create: () => Promise.resolve(),
    get: () => Promise.resolve(undefined),
    onAlarm: { addListener: () => {} },
  },
  notifications: {
    create: () => Promise.reject(new Error('Notifications are unavailable.')),
    clear: () => Promise.resolve(false),
    onClicked: { addListener: () => {} },
  },
  permissions: {
    contains: () => Promise.resolve(false),
    request: () => Promise.resolve(false),
  },
  declarativeNetRequest: { updateSessionRules: () => Promise.resolve() },
};

const noopCookies: BrowserShim['cookies'] = {
  get: () => Promise.resolve(null),
};

const unavailableSessionStorage: BrowserShim['sessionStorage'] = {
  get: () => Promise.reject(new Error('Session storage is unavailable.')),
  set: () => Promise.reject(new Error('Session storage is unavailable.')),
  remove: () => Promise.reject(new Error('Session storage is unavailable.')),
  onChanged: { addListener: () => {}, removeListener: () => {} },
};

const noopStorage: BrowserShim['storage'] = {
  get: () => Promise.resolve({}),
  set: () => Promise.resolve(),
  remove: () => Promise.resolve(),
  onChanged: { addListener: () => {}, removeListener: () => {} },
};

const noopShim: BrowserShim = {
  runtime: {
    getURL: path => path,
    getManifest: () => ({}),
    sendMessage: () => Promise.resolve(undefined),
    connectNative: () => noopNativePort,
    openOptionsPage: () => Promise.resolve(),
    onMessage: { addListener: () => {} },
    onStartup: noopRuntimeStartup,
    onInstalled: noopRuntimeStartup,
  },
  tabs: {
    query: () => Promise.resolve([]),
    connect: () => noopNativePort,
    create: () => Promise.resolve({}),
    update: () => Promise.resolve(),
    sendMessage: () => Promise.resolve(undefined),
    remove: () => Promise.resolve(),
    onRemoved: noopTabRemoved,
    onUpdated: noopTabUpdated,
  },
  scripting: {
    executeScript: () => Promise.reject(new Error('The scripting API is unavailable.')),
  },
  downloads: {
    download: () => Promise.resolve(0),
    cancel: () => Promise.resolve(),
    search: () => Promise.resolve([]),
    onChanged: { addListener: () => {}, removeListener: () => {} },
  },
  storage: noopStorage,
  sessionStorage: noopStorage,
  cookies: noopCookies,
  windows: {
    create: () => Promise.resolve({}),
    update: () => Promise.resolve(),
    remove: () => Promise.resolve(),
  },
  contextMenus: noopContextMenus,
  ...noopPromisedApis,
};

/**
 * Resolve the active browser implementation on every property access.
 * Using a Proxy here means callers always see the current globalThis.browser /
 * globalThis.chrome, which lets tests reassign global.browser without
 * needing to reload the module.
 */
function getActiveBrowser(): BrowserShim {
  const nativeBrowser = globalThis.browser;
  const chrome = globalThis.chrome as ChromiumGlobal | undefined;
  if (isFirefoxGlobal(nativeBrowser)) {
    return buildNativeShim(nativeBrowser, firefoxContextMenus(nativeBrowser));
  }
  if (nativeBrowser) {
    const partialBrowser = nativeBrowser as Partial<BrowserShim>;
    return {
      ...noopShim,
      ...partialBrowser,
      runtime: { ...noopShim.runtime, ...partialBrowser.runtime },
      contextMenus: partialBrowser.contextMenus ?? noopContextMenus,
    };
  }
  return chrome ? buildNativeShim(chrome, chromiumContextMenus(chrome)) : noopShim;
}

export const browser: BrowserShim = new Proxy({} as BrowserShim, {
  get(_target, prop: string) {
    return (getActiveBrowser() as unknown as Record<string, unknown>)[prop];
  },
});
