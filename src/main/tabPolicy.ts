import { DEFAULT_UI_LANGUAGE, t } from '../shared/i18n';
import type { UiLanguage } from '../shared/types';
import { formatSiteForPrompt } from './urlUtils';

const KNOWN_AUTH_HOSTS = [
  'accounts.google.com',
  'login.microsoftonline.com',
  'login.live.com',
  'appleid.apple.com',
  'appleid.cdn-apple.com',
  'auth0.com',
  'okta.com',
  'onelogin.com',
  'id.atlassian.com',
  'clerk.accounts.dev',
  'cognito.amazonaws.com',
  'login.salesforce.com',
  'cloudflareaccess.com',
];

const LOCAL_AUTH_PATH_RE = /(^|\/)(oauth2?|authorize|auth|sso|saml2?|oidc)(\/|$)/i;
const STRICT_AUTH_PROTOCOL_PATH_RE = /(^|\/)(oauth2?|saml2?|oidc)(\/|$)/i;
const PARAM_GATED_AUTH_PATH_RE = /(^|\/)(authorize|sso)(\/|$)/i;
const SSO_SUBDOMAIN_PATH_RE = /(^|\/)(saml2?|oidc|oauth2?|authorize|sso)(\/|$)/i;
const OAUTH_QUERY_KEYS = new Set(['client_id', 'redirect_uri', 'response_type', 'samlrequest']);

function hasOAuthQueryParams(parsed: URL): boolean {
  for (const key of parsed.searchParams.keys()) {
    if (OAUTH_QUERY_KEYS.has(key.toLowerCase())) return true;
  }
  return false;
}

/**
 * Build a clean Chromium User-Agent from the running Electron/Chrome version
 * so OAuth/Sign-In pages are never served a stale hardcoded Chrome major version.
 */
export function buildChromeUserAgent(chromeVersion?: string): string {
  const raw = chromeVersion ?? process.versions?.chrome ?? '';
  const match = /^(\d+)/.exec(raw.trim());
  const major = match ? match[1] : '134';
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

/** Google rejects sign-in here when the User-Agent claims to be another browser (e.g. plain Chrome). */
const NATIVE_USER_AGENT_HOSTS = new Set(['accounts.google.com', 'accounts.youtube.com']);

/**
 * Pick the User-Agent header for one request: the native Electron identity on Google sign-in hosts,
 * the clean Chrome one everywhere else. Returns the changed headers, or null to leave them as they are.
 */
export function rewriteUserAgentHeader(
  url: string,
  headers: Record<string, string>,
  userAgents: { native: string; clean: string }
): Record<string, string> | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const key = Object.keys(headers).find((name) => name.toLowerCase() === 'user-agent') ?? 'User-Agent';
  if (parsed.protocol === 'https:' && NATIVE_USER_AGENT_HOSTS.has(parsed.hostname)) {
    return { ...headers, [key]: userAgents.native };
  }
  // A redirect can carry the rewritten header along, so restore it once the request leaves Google
  return headers[key] === userAgents.native ? { ...headers, [key]: userAgents.clean } : null;
}

/**
 * Determine whether a tab is eligible for automatic hibernation (workspace switch,
 * sleep-inactive-tabs, workspace context sleep, or inactivity timer).
 * Active, Split View, pinned, Essential, empty and sleeping tabs are exempt, and so are protected ones:
 * those that play sound, use the camera, microphone or screen, have a popup open, or hold typed text.
 */
export function isTabEligibleForAutoSleep(
  tab: { id: string; url: string; pinned: boolean; essential?: boolean },
  opts: {
    protectedTabIds: Set<string>;
    hasLiveView: boolean;
    isProtected: boolean;
  }
): boolean {
  if (!tab.url) return false;
  if (tab.pinned || Boolean(tab.essential)) return false;
  if (opts.protectedTabIds.has(tab.id)) return false;
  if (opts.isProtected) return false;
  if (!opts.hasLiveView) return false;
  return true;
}

/**
 * Check if a popup navigation URL looks like a genuine OAuth / SAML / OIDC popup.
 * Requires disposition === 'new-window' and HTTPS (or http://localhost / 127.0.0.1 for local dev).
 * Generic /login, /auth, /signin pages and loose host prefixes are intentionally opened in tabs.
 */
export function isTrustedAuthPopupUrl(urlStr: string, disposition: string): boolean {
  if (disposition !== 'new-window') return false;
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    const isLocal = host === 'localhost' || host === '127.0.0.1';

    if (parsed.protocol === 'http:') {
      if (!isLocal) return false;
      return LOCAL_AUTH_PATH_RE.test(parsed.pathname);
    }
    if (parsed.protocol !== 'https:') {
      return false;
    }

    if (KNOWN_AUTH_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) {
      return true;
    }
    if (STRICT_AUTH_PROTOCOL_PATH_RE.test(parsed.pathname)) {
      return true;
    }
    if (PARAM_GATED_AUTH_PATH_RE.test(parsed.pathname) && hasOAuthQueryParams(parsed)) {
      return true;
    }
    if (host.startsWith('sso.') && SSO_SUBDOMAIN_PATH_RE.test(parsed.pathname)) {
      return true;
    }
  } catch {
    // ignore invalid URLs
  }
  return false;
}

/**
 * Build an unspoofable OAuth popup window title that always displays the real origin first.
 */
export function formatAuthPopupWindowTitle(
  urlStr: string,
  pageTitle?: string,
  lang: UiLanguage = DEFAULT_UI_LANGUAGE
): string {
  let originLabel = t(lang, 'common.unknownAddress');
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol === 'https:') {
      originLabel = `🔒 ${formatSiteForPrompt(parsed.origin)}`;
    } else if (parsed.protocol === 'http:') {
      originLabel = `⚠ ${formatSiteForPrompt(parsed.origin)}`;
    }
  } catch {
    // keep fallback
  }
  const cleanTitle = (pageTitle || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80);
  if (cleanTitle && !cleanTitle.startsWith(originLabel)) {
    return `${originLabel} — ${cleanTitle}`;
  }
  return originLabel;
}

/**
 * Guard workspace deletion session cleanup so `persist:shared-default` is NEVER cleared.
 */
export function shouldClearWorkspaceDataOnDelete(
  ws: { isolated: boolean; ephemeral?: boolean },
  partition: string,
  userRequestedClear: boolean
): boolean {
  if (partition === 'persist:shared-default') return false;
  if (ws.ephemeral) return true;
  return Boolean(ws.isolated && userRequestedClear);
}

/**
 * Migrate legacy `<partition>|<origin>|media` entries in permissions.json to
 * separate `media:video` and `media:audio` keys without overwriting explicit newer decisions.
 */
export function migratePermissionEntries(
  raw: Record<string, unknown>
): { entries: Array<[string, 'allow' | 'deny']>; migrated: boolean } {
  const map = new Map<string, 'allow' | 'deny'>();
  const legacyMedia: Array<[string, 'allow' | 'deny']> = [];

  for (const [key, val] of Object.entries(raw)) {
    if (val !== 'allow' && val !== 'deny') continue;
    if (key.endsWith('|openExternal')) continue;
    if (key.endsWith('|media')) {
      legacyMedia.push([key, val]);
      continue;
    }
    map.set(key, val);
  }

  let migrated = false;
  for (const [key, val] of legacyMedia) {
    migrated = true;
    const prefix = key.slice(0, -'|media'.length);
    const videoKey = `${prefix}|media:video`;
    const audioKey = `${prefix}|media:audio`;
    if (!map.has(videoKey)) {
      map.set(videoKey, val);
    }
    if (!map.has(audioKey)) {
      map.set(audioKey, val);
    }
  }

  return { entries: Array.from(map.entries()), migrated };
}

/**
 * Counts events per key inside a sliding time window. Used to stop a page from opening
 * an unlimited number of tabs (Electron has no built-in popup blocker).
 */
export class SlidingWindowLimiter {
  private events = new Map<string, number[]>();

  constructor(
    private readonly maxEvents: number,
    private readonly windowMs: number
  ) {}

  tryAcquire(key: string, now = Date.now()): boolean {
    const recent = (this.events.get(key) ?? []).filter((t) => now - t < this.windowMs);
    const allowed = recent.length < this.maxEvents;
    if (allowed) recent.push(now);
    this.events.set(key, recent);
    return allowed;
  }

  clear(key: string): void {
    this.events.delete(key);
  }
}

/** File types that run code, change the system or mount a disk when Windows opens them. */
const RUNNABLE_EXTENSIONS = new Set([
  'exe', 'msi', 'msix', 'appx', 'bat', 'cmd', 'com', 'scr', 'pif', 'cpl',
  'ps1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'hta', 'lnk', 'url', 'reg', 'jar',
  'msc', 'chm', 'scf', 'application', 'appref-ms', 'msp', 'mst',
  'msixbundle', 'appxbundle', 'appinstaller', 'ps1xml', 'psm1', 'psd1', 'ps2', 'sct', 'wsc', 'ws', 'py', 'pyw',
  'xll', 'settingcontent-ms', 'library-ms', 'search-ms', 'searchconnector-ms', 'website', 'diagcab', 'inf',
  'rdp', 'gadget', 'theme', 'themepack', 'deskthemepack', 'xbap', 'job', 'msu', 'cab',
  'iso', 'img', 'vhd', 'vhdx',
]);

/** Windows ignores letter case and trailing dots or spaces in a file name, so this does too. */
export function isRunnableFile(fileName: string): boolean {
  const extension = /\.([^.\\/]+)$/.exec(fileName.replace(/[.\s]+$/, ''))?.[1] ?? '';
  return RUNNABLE_EXTENSIONS.has(extension.trim().toLowerCase());
}

export type MediaTypeKind = 'video' | 'audio';

/**
 * Resolve Electron media permission request `mediaTypes` into separate
 * camera (`media:video`) and microphone (`media:audio`) permission keys.
 */
export function resolveMediaPermissionKeys(
  mediaTypes?: ReadonlyArray<string>
): Array<'media:video' | 'media:audio'> {
  const out: Array<'media:video' | 'media:audio'> = [];
  if (Array.isArray(mediaTypes)) {
    if (mediaTypes.includes('video')) out.push('media:video');
    if (mediaTypes.includes('audio')) out.push('media:audio');
  }
  return out.length > 0 ? out : ['media:video', 'media:audio'];
}

export function getMediaPermissionLabel(
  keys: ReadonlyArray<'media:video' | 'media:audio'>,
  lang: UiLanguage = DEFAULT_UI_LANGUAGE
): string {
  const hasVideo = keys.includes('media:video');
  const hasAudio = keys.includes('media:audio');
  const both = `${t(lang, 'media.camera')} ${t(lang, 'media.conjunction')} ${t(lang, 'media.microphone')}`;
  if (hasVideo && hasAudio) return both;
  if (hasVideo) return t(lang, 'media.camera');
  if (hasAudio) return t(lang, 'media.microphone');
  return both;
}
