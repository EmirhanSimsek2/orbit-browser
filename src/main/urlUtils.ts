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

  // No whitespace: check if it looks like a host/domain (including IDN, host:port, query/hash)
  if (!/\s/.test(input)) {
    // localhost or IPv4 with optional port/path/query
    if (/^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?([/?#].*)?$/i.test(input)) {
      try {
        return { kind: 'web', url: new URL(`http://${input}`).toString() };
      } catch {
        // fall through to search
      }
    }

    // host:port (e.g. myserver:8080/api)
    if (/^[\p{L}\p{N}-]+:\d+([/?#].*)?$/u.test(input)) {
      try {
        return { kind: 'web', url: new URL(`http://${input}`).toString() };
      } catch {
        // fall through
      }
    }

    // Domain with dot (supports Unicode/Turkish IDN like çiçek.com.tr and query params like site.com?a=1)
    if (/^[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+(:\d+)?([/?#].*)?$/u.test(input)) {
      try {
        return { kind: 'web', url: new URL(`https://${input}`).toString() };
      } catch {
        // fall through
      }
    }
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
