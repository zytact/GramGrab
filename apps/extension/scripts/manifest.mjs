import packageJson from '../../../package.json' with { type: 'json' };
import { CHROMIUM_PUBLIC_KEY, FIREFOX_EXTENSION_ID, latestReleaseAssetUrl } from './release.mjs';

const permissionDocumentation = [
  { permission: 'downloads', reason: 'Save media files and debug exports to disk' },
  {
    permission: 'storage',
    reason: 'Persist download history, workspace handoff state, and your Watches on this device',
  },
  {
    permission: 'cookies',
    reason:
      'Read the Instagram CSRF token right before a request that sends it back, and copy the Instagram cookies of an Incognito window when you link a second login',
  },
  {
    permission: 'activeTab',
    reason: 'Temporarily access the current tab when GramGrab is invoked',
  },
  {
    permission: 'scripting',
    reason: 'Inject the one-shot WhatsApp capture controller and its one-request page-world reader',
  },
  {
    permission: 'tabs',
    reason: 'Read and manage tabs for URL detection and the GramGrab workspace',
  },
  { permission: 'contextMenus', reason: 'Add GramGrab actions to page and link context menus' },
  { permission: 'nativeMessaging', reason: 'Expose GramGrab operations to the local CLI bridge' },
  {
    permission: 'alarms',
    reason: 'Wake GramGrab to run your Watch checks while the browser is open',
  },
  {
    permission: 'declarativeNetRequestWithHostAccess',
    reason:
      "Mark GramGrab's own Instagram requests as coming from instagram.com, which Instagram requires, and send the linked second login's cookies with requests made for that login",
  },
];

/** Chromium only: keep a linked second Instagram login's cookies current (Beta). */
const chromiumPermissionDocumentation = [
  {
    permission: 'webRequest',
    reason:
      'Keep the stored cookies of the linked login current with what Instagram sets on its requests',
  },
];

/** Asked for only when a person first chooses to be notified by a Watch. */
const optionalPermissionDocumentation = [
  { permission: 'notifications', reason: 'Tell you what a Watch check found, if you ask it to' },
];

const hostPermissionDocumentation = [
  { permission: 'https://*.instagram.com/*', reason: 'Fetch media metadata from Instagram' },
  {
    permission: 'https://*.fbcdn.net/*',
    reason: "Load media previews and videos from Instagram's CDN",
  },
];

export const manifestPermissionDocumentation = [
  ...permissionDocumentation,
  ...chromiumPermissionDocumentation,
  ...optionalPermissionDocumentation,
  ...hostPermissionDocumentation,
];

/**
 * @param {string} value
 * @returns {'chromium' | 'firefox'}
 */
export function parseBrowserTarget(value) {
  if (value === 'chromium' || value === 'firefox') return value;
  throw new Error(`Unsupported browser target: ${value}`);
}

/**
 * Build the MV3 manifest for a supported browser target.
 *
 * @param {'chromium' | 'firefox'} browser
 */
export function createManifest(browser) {
  const background =
    browser === 'chromium'
      ? { service_worker: 'js/background.js', type: 'module' }
      : { scripts: ['js/background.js'], type: 'module' };

  const browserSettings =
    browser === 'firefox'
      ? {
          browser_specific_settings: {
            gecko: {
              id: FIREFOX_EXTENSION_ID,
              strict_min_version: '115.0',
              data_collection_permissions: { required: ['none'] },
              update_url: latestReleaseAssetUrl('updates.json'),
            },
          },
        }
      : {
          key: CHROMIUM_PUBLIC_KEY,
          minimum_chrome_version: '111',
          update_url: latestReleaseAssetUrl('updates.xml'),
        };

  return {
    manifest_version: 3,
    name: 'GramGrab',
    version: packageJson.version,
    description:
      'Download Instagram media, follow accounts with Watches, and capture WhatsApp Web Statuses from your browser session.',
    icons: {
      16: 'icons/icon-16.png',
      48: 'icons/icon-48.png',
      96: 'icons/icon-96.png',
    },
    action: {
      default_popup: 'popup.html',
      default_icon: {
        16: 'icons/icon-16.png',
        48: 'icons/icon-48.png',
      },
      default_title: 'GramGrab',
    },
    options_ui: { page: 'options.html', open_in_tab: true },
    permissions: [
      ...permissionDocumentation,
      ...(browser === 'chromium' ? chromiumPermissionDocumentation : []),
    ].map(({ permission }) => permission),
    optional_permissions: optionalPermissionDocumentation.map(({ permission }) => permission),
    host_permissions: hostPermissionDocumentation.map(({ permission }) => permission),
    background,
    ...browserSettings,
  };
}
