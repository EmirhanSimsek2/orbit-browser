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

/** Validate stored/imported tab URLs (allow empty newtab, http, https only — blocks file:// or javascript: injection). */
export function sanitizeStoredTabUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'orbit://newtab') return '';
  return sanitizePageUrl(trimmed) ?? '';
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

/**
 * Resolve bare user input (without explicit scheme) into a direct http/https URL if it
 * genuinely looks like localhost, valid 4-octet IPv4, host:port, or a domain name.
 * Returns null for numbers like `3.14`, invalid IPs like `999.1.1.1`, times like `12:30`,
 * and bare common filenames like `node.js` or `index.html`.
 */
export function resolveDirectNavigationUrl(raw: string): string | null {
  const input = raw.trim();
  if (!input || /\s/.test(input)) return null;

  const match = /^([^/?#:]+)(?::(\d+))?([/?#].*)?$/.exec(input);
  if (!match) return null;

  const host = match[1];
  const portStr = match[2];
  const rest = match[3] || '';

  if (portStr !== undefined) {
    const port = Number(portStr);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  }

  if (host.toLowerCase() === 'localhost' || isValidIpv4(host)) {
    try {
      return new URL(`http://${input}`).toString();
    } catch {
      return null;
    }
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
      try {
        return new URL(`http://${input}`).toString();
      } catch {
        return null;
      }
    }
    return null;
  }

  const labels = host.split('.');
  const labelRe = /^[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?$/u;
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

  try {
    return new URL(`https://${input}`).toString();
  } catch {
    return null;
  }
}

/**
 * Normalize user-typed address bar input:
 * - Supports explicit http/https/file (user-typed only) and external mailto:/tel:
 * - Supports localhost, IPv4, host:port (e.g., devbox:3000)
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
      return { kind: 'web', url: new URL(input).toString() };
    } catch {
      return { kind: 'blocked', reason: 'Geçersiz adres biçimi.' };
    }
  }

  const directUrl = resolveDirectNavigationUrl(input);
  if (directUrl) {
    return { kind: 'web', url: directUrl };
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
