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

const AUTH_HOST_PREFIXES = ['auth.', 'login.', 'sso.', 'id.', 'accounts.', 'oauth.'];
const AUTH_PATH_RE = /(^|\/)(oauth2?|authorize|auth|login|signin|sign-in|sso|saml|oidc)(\/|$)/i;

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

/**
 * Determine whether a tab is eligible for automatic hibernation (workspace switch,
 * sleep-inactive-tabs, workspace context sleep, or inactivity timer).
 * Active, Split View, pinned, Essential, empty, sleeping, and media-protected tabs are exempt.
 */
export function isTabEligibleForAutoSleep(
  tab: { id: string; url: string; pinned: boolean; essential?: boolean },
  opts: {
    protectedTabIds: Set<string>;
    hasLiveView: boolean;
    isMediaProtected: boolean;
  }
): boolean {
  if (!tab.url) return false;
  if (tab.pinned || Boolean(tab.essential)) return false;
  if (opts.protectedTabIds.has(tab.id)) return false;
  if (opts.isMediaProtected) return false;
  if (!opts.hasLiveView) return false;
  return true;
}

/**
 * Check if a popup navigation URL looks like a trusted OAuth / SSO / Sign-in popup.
 * Requires disposition === 'new-window' and HTTPS (or http://localhost / 127.0.0.1 for local dev).
 */
export function isTrustedAuthPopupUrl(urlStr: string, disposition: string): boolean {
  if (disposition !== 'new-window') return false;
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol === 'http:') {
      if (host !== 'localhost' && host !== '127.0.0.1') return false;
    } else if (parsed.protocol !== 'https:') {
      return false;
    }

    if (KNOWN_AUTH_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) {
      return true;
    }
    if (AUTH_HOST_PREFIXES.some((prefix) => host.startsWith(prefix))) {
      return true;
    }
    if (AUTH_PATH_RE.test(parsed.pathname)) {
      return true;
    }
  } catch {
    // ignore invalid URLs
  }
  return false;
}
