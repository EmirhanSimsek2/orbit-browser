import { BlockList, isIP } from 'node:net';
import type { SearchEngineId } from '../shared/types';

export type NavigationIntent =
  | { kind: 'newtab' }
  | { kind: 'web'; url: string }
  | { kind: 'external'; url: string }
  | { kind: 'blocked'; reason: string };

const EXTERNAL_SAFE_PROTOCOLS = new Set(['mailto:', 'tel:']);

export const ALLOWED_EXTERNAL_SCHEMES = new Set([
  'mailto:',
  'tel:',
  'sms:',
  'zoommtg:',
  'zoomus:',
  'slack:',
  'discord:',
  'vscode:',
  'spotify:',
  'tg:',
  'whatsapp:',
  'msteams:',
  'notion:',
  'figma:',
  'obsidian:',
  'github-desktop:',
  'steam:',
]);

/** Validate page-originated URLs (window.open, link context menu, etc.): ONLY http/https allowed. */
export function sanitizePageUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/** Remove `user:pass@` from a web address. Credentials are used to load a page, never kept. */
export function stripUrlCredentials(url: string): string {
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol) || (!parsed.username && !parsed.password)) return url;
    parsed.username = '';
    parsed.password = '';
    return parsed.toString();
  } catch {
    return url;
  }
}

/** The same for a stored title: a page without a title is listed under its address. */
export function stripTitleCredentials(title: string): string {
  return title.replace(/^(https?:\/\/)[^/?#\s]*@/i, '$1');
}

/** Check if a URL is a safe external OS handoff (mailto:, tel:). */
export function isSafeExternalProtocol(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return EXTERNAL_SAFE_PROTOCOLS.has(parsed.protocol.toLowerCase());
  } catch {
    return false;
  }
}

/** Check if a URL uses an allowlisted external application scheme. */
export function isAllowedExternalScheme(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return ALLOWED_EXTERNAL_SCHEMES.has(parsed.protocol.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Validate stored/imported tab URLs (allow empty newtab, http, https only — blocks file:// or javascript: injection).
 * `allowFile` is only for the user's own state files, where a file: tab was typed by the user.
 */
export function sanitizeStoredTabUrl(raw: unknown, opts: { allowFile?: boolean } = {}): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'orbit://newtab') return '';
  if (opts.allowFile && /^file:/i.test(trimmed)) {
    try {
      return new URL(trimmed).toString();
    } catch {
      return '';
    }
  }
  return sanitizePageUrl(trimmed) ?? '';
}

export { bookmarkUrlKey } from '../shared/urlKey';

/** Case-insensitive search form that also treats the Turkish I, İ, ı and i as one letter. */
export function foldForSearch(s: string): string {
  return s.normalize('NFC').replace(/[Iİı]/g, 'i').toLowerCase();
}

/** Extract clean lowercase hostname from a URL if valid. */
export function extractHostname(urlStr: string): string | null {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    return host || null;
  } catch {
    return null;
  }
}

const PRIVATE_ADDRESSES = new BlockList(); // its IPv4 ranges also match IPv4-mapped IPv6 addresses
for (const [net, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16],
] as const) {
  PRIVATE_ADDRESSES.addSubnet(net, prefix, 'ipv4');
}
PRIVATE_ADDRESSES.addAddress('::', 'ipv6');
PRIVATE_ADDRESSES.addAddress('::1', 'ipv6');
PRIVATE_ADDRESSES.addSubnet('fc00::', 7, 'ipv6');
PRIVATE_ADDRESSES.addSubnet('fe80::', 10, 'ipv6');

/**
 * True for a host on this computer or the local network, judged by its name or address alone.
 * Expects `URL.hostname`, which already turns forms like `2130706433` into `127.0.0.1`.
 */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const family = isIP(host);
  if (family) return PRIVATE_ADDRESSES.check(host, family === 6 ? 'ipv6' : 'ipv4');
  return !host.includes('.') || host.endsWith('.localhost') || host.endsWith('.local');
}

/**
 * A site (host or origin) for a native dialog or window title. Windows cuts the end of a long name,
 * which is the part that says who owns the site, so a long one loses its start instead. 24 characters
 * leave room for wide letters in the narrowest dialog.
 */
export function formatSiteForPrompt(site: string): string {
  const scheme = /^https?:\/\//.exec(site)?.[0] ?? '';
  const host = site.slice(scheme.length);
  return host.length <= 24 ? site : `${scheme}…${host.slice(-23)}`;
}

/**
 * An external address for the confirm dialog: complete, or with the size of the hidden part.
 * Windows cuts a line without spaces at the dialog's width ("..."), so it is split into lines that
 * fit even when they hold only the widest letters.
 */
export function formatExternalUrlForPrompt(url: string): string {
  const lines = (text: string) => (text.match(/.{1,40}/gsu) ?? []).join('\n');
  if (url.length <= 1000) return lines(url);
  return `${lines(url.slice(0, 700))}\n… (${url.length - 900} karakter gizlendi) …\n${lines(url.slice(-200))}`;
}

const NON_TLD_FILE_EXTENSIONS = new Set([
  'js', 'mjs', 'cjs', 'ts', 'mts', 'cts', 'jsx', 'tsx',
  'json', 'html', 'htm', 'css', 'scss', 'sass', 'less',
  'txt', 'pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg',
  'mp3', 'mp4', 'wav', 'avi', 'mkv',
  'exe', 'msi', 'dll', 'dmg', 'iso', 'tar', 'gz', 'rar', '7z',
  'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'log',
  'csv', 'tsv', 'xml', 'sql', 'db', 'sqlite', 'env', 'bak', 'tmp',
  'cpp', 'hpp', 'vue', 'svelte', 'php', 'rb', 'kt', 'swift',
  'docx', 'xlsx', 'pptx',
]);

function isValidIpv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  return parts.every((seg) => /^(0|[1-9]\d{0,2})$/.test(seg) && Number(seg) <= 255);
}

// `scheme:text@host` with one of these is an address of that scheme, not `user:pass@host`
const NON_USERNAME_SCHEMES = new Set([
  ...ALLOWED_EXTERNAL_SCHEMES,
  'http:', 'https:', 'file:', 'ftp:', 'ftps:', 'sftp:', 'ssh:', 'javascript:', 'vbscript:', 'data:',
  'sip:', 'sips:', 'xmpp:', 'acct:', 'skype:',
]);

function toUrlOrNull(url: string): string | null {
  try {
    return new URL(url).toString();
  } catch {
    return null;
  }
}

/**
 * With Caps Lock on, a Turkish Q keyboard types `GİTHUB.COM`. Domain rules turn `İ` into `i` plus a combining dot,
 * which names another site, so read it as the plain `i` it stands for. Only the host is changed.
 */
function fixTurkishCapitalI(address: string): string {
  const parts = /^((?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^/?#]*@)?)([^/?#]*)(.*)$/is.exec(address);
  return parts ? parts[1] + parts[2].replace(/İ|i\u0307/g, 'i') + parts[3] : address;
}

/**
 * Resolve bare user input (without explicit scheme) into a direct http/https URL if it
 * genuinely looks like localhost, an IP address, host:port, user:pass@host, or a domain name.
 * Returns null for numbers like `3.14`, invalid IPs like `999.1.1.1`, times like `12:30`,
 * and bare common filenames like `node.js` or `index.html`.
 */
export function resolveDirectNavigationUrl(raw: string): string | null {
  const input = fixTurkishCapitalI(raw.trim());
  if (!input || /\s/.test(input)) return null;

  const withCredentials = /^([^/?#:@]+:)([^/?#]*)@([^/?#@]+(?:[/?#].*)?)$/.exec(input);
  if (withCredentials) {
    const [, user, password, target] = withCredentials;
    if (NON_USERNAME_SCHEMES.has(user.toLowerCase())) return null;
    const resolved = resolveDirectNavigationUrl(target);
    return resolved && toUrlOrNull(resolved.replace('://', () => `://${user}${password}@`));
  }

  const match = /^(\[[0-9a-f:.]+\]|[^/?#:]+)(?::(\d+))?([/?#].*)?$/i.exec(input);
  if (!match) return null;

  const host = match[1].replace(/\.$/, ''); // "example.com." is the fully qualified form
  const portStr = match[2];
  const rest = match[3] || '';

  if (portStr !== undefined) {
    const port = Number(portStr);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  }

  if (host.toLowerCase() === 'localhost' || host.startsWith('[') || isValidIpv4(host)) {
    return toUrlOrNull(`http://${input}`);
  }

  // Reject pure numeric/dotted inputs that are NOT valid 4-octet IPv4 (e.g. 3.14, 1.2.3, 999.1.1.1)
  if (/^\d+(?:\.\d+)*$/.test(host)) {
    return null;
  }

  // Single-label host: require explicit port and at least one letter (e.g. devbox:8080/status, not 12:30)
  if (!host.includes('.')) {
    if (
      portStr !== undefined &&
      /^(?=[\p{L}\p{N}-]*\p{L})[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?$/u.test(host)
    ) {
      return toUrlOrNull(`http://${input}`);
    }
    return null;
  }

  const labels = host.split('.');
  // Underscores are legal in DNS names (e.g. my_app.example.com); the TLD check below excludes them
  const labelRe = /^[\p{L}\p{N}_](?:[\p{L}\p{N}_-]*[\p{L}\p{N}_])?$/u;
  if (!labels.every((l) => labelRe.test(l))) {
    return null;
  }

  const tld = labels[labels.length - 1].toLowerCase();
  const isValidTld = /^\p{L}{2,}$/u.test(tld) || /^xn--[a-z0-9]{2,}(?:-[a-z0-9]+)*$/i.test(tld);
  if (!isValidTld) {
    return null;
  }

  // Bare filenames like node.js / index.html / package.json go to search
  if (portStr === undefined && !rest && NON_TLD_FILE_EXTENSIONS.has(tld)) {
    return null;
  }

  // Local names have no public certificate and port 80 is plain HTTP by definition
  const isPlainHttp = tld === 'localhost' || tld === 'local' || Number(portStr) === 80;
  return toUrlOrNull(`${isPlainHttp ? 'http' : 'https'}://${input}`);
}

/**
 * Normalize user-typed address bar input:
 * - Supports explicit http/https/file (user-typed only) and external mailto:/tel:
 * - Supports localhost, IPv4, [IPv6], host:port (e.g., devbox:3000), user:pass@host
 * - Supports internationalized domains including Turkish chars (e.g., çiçek.com.tr, example.com?q=1)
 * - Blocks dangerous javascript:/vbscript:/data: top-level execution
 * - Falls back to selected search engine
 */
export function resolveUserNavigation(
  raw: string,
  searchEngine: SearchEngineId
): NavigationIntent {
  const input = raw.trim();
  if (!input || input === 'orbit://newtab' || input === 'about:blank') {
    return { kind: 'newtab' };
  }

  // Block dangerous script/data schemes typed or pasted
  if (/^(javascript|vbscript|data):/i.test(input)) {
    return { kind: 'blocked', reason: 'Güvenlik nedeniyle bu protokol engellendi.' };
  }

  // External safe schemes (mailto:, tel:)
  if (isSafeExternalProtocol(input)) {
    return { kind: 'external', url: input };
  }

  // Explicit http / https / file (allowed when explicitly typed by the user)
  if (/^(https?|file):\/\//i.test(input)) {
    try {
      return { kind: 'web', url: new URL(fixTurkishCapitalI(input)).toString() };
    } catch {
      return { kind: 'blocked', reason: 'Geçersiz adres biçimi.' };
    }
  }

  const directUrl = resolveDirectNavigationUrl(input);
  if (directUrl) {
    return { kind: 'web', url: directUrl };
  }

  // Never hand credentials or another protocol's address to the search engine
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input) || /^[^\s:@/]+:\S*@[^\s@]+$/.test(input)) {
    return { kind: 'blocked', reason: 'Bu adres açılamıyor. Gizlilik için arama motoruna da gönderilmedi.' };
  }

  return { kind: 'web', url: buildSearchUrl(input, searchEngine) };
}

export function buildSearchUrl(query: string, searchEngine: SearchEngineId): string {
  const q = encodeURIComponent(query);
  switch (searchEngine) {
    case 'duckduckgo':
      return `https://duckduckgo.com/?q=${q}`;
    case 'bing':
      return `https://www.bing.com/search?q=${q}`;
    case 'perplexity':
      return `https://www.perplexity.ai/search?q=${q}`;
    case 'google':
    default:
      return `https://www.google.com/search?q=${q}`;
  }
}
