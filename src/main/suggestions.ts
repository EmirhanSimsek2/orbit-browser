import { DEFAULT_UI_LANGUAGE, t } from '../shared/i18n';
import type { BookmarkItem, SearchEngineId, SuggestionItem, Tab, UiLanguage, Workspace } from '../shared/types';
import type { HistoryEntry } from './historyStore';
import { bookmarkUrlKey, foldForSearch, resolveDirectNavigationUrl } from './urlUtils';

const SUGGEST_TIMEOUT_MS = 1400;

export type SuggestFetcher = (url: string, signal: AbortSignal) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

/**
 * Determine whether live search suggestions may be sent to the remote search engine.
 * Always disabled inside ephemeral/incognito workspaces.
 */
export function shouldFetchRemoteSuggestions(
  searchSuggestionsEnabled: boolean,
  isEphemeral?: boolean
): boolean {
  return Boolean(searchSuggestionsEnabled) && !Boolean(isEphemeral);
}

// These never start an ordinary search phrase, even when whitespace follows the colon
const ADDRESS_SCHEME_RE = /^(https?|ftps?|sftp|file|mailto|tel|sms|javascript|vbscript):/i;
// `word:value` without a space is treated as a scheme unless the word is a search operator
const SEARCH_OPERATOR_RE =
  /^(site|(all)?in(url|title|text|anchor)|inbody|filetype|ext|related|cache|define|before|after|source|author|lang|language|loc|location):/i;

/**
 * True when the text may be an address, a local path or contain credentials, so it must stay on
 * this machine. Errs on the side of "private": the cost is only a missing suggestion list.
 */
function looksLikePrivateAddress(raw: string): boolean {
  const s = raw.trim();
  if (/[a-z][a-z0-9+.-]*:\/\//i.test(s)) return true; // scheme:// anywhere, also with whitespace
  if (ADDRESS_SCHEME_RE.test(s)) return true;
  if (/^[^\s:]*\p{L}[^\s:]*:\S/u.test(s) && !SEARCH_OPERATOR_RE.test(s)) return true; // scheme:text or a half-typed user:pass
  if (/[^\s:]:\S*@\S/.test(s)) return true; // user:pass@host
  if (/\[[0-9a-f.]*:[0-9a-f.]*:[0-9a-f:.]*\]/i.test(s)) return true; // [IPv6]
  if (/(^|[\s"'])([a-z]:[\\/]|\\\\[^\s\\])/i.test(s)) return true; // C:\dir, C:/dir, \\server\share

  // A lone host is an address; inside a phrase ("github.com electron") only one with a path or query is
  const words = s.split(/\s+/);
  return words.some((word) => {
    const url = resolveDirectNavigationUrl(word);
    if (!url) return false;
    if (words.length === 1) return true;
    const { pathname, search, hash } = new URL(url);
    return pathname !== '/' || Boolean(search || hash);
  });
}

function buildSuggestEndpoint(query: string, engine: SearchEngineId): string | null {
  const q = encodeURIComponent(query);
  switch (engine) {
    case 'duckduckgo':
      return `https://duckduckgo.com/ac/?q=${q}&type=list`;
    case 'perplexity':
      // Perplexity has no public OpenSearch suggest endpoint; avoid leaking queries to another provider
      return null;
    case 'bing':
      return `https://api.bing.com/osjson.aspx?query=${q}`;
    case 'google':
    default:
      return `https://suggestqueries.google.com/complete/search?client=firefox&hl=tr&q=${q}`;
  }
}

/**
 * Fetches live autocomplete search suggestions via main-process network stack (keeps renderer CSP strict).
 * Never sends addresses, credentials, local paths or private 1-char typing to search engines.
 * Aborting `signal` cancels the request and resolves to an empty list.
 */
export async function fetchRemoteSearchSuggestions(
  rawQuery: string,
  engine: SearchEngineId,
  fetcher: SuggestFetcher,
  signal?: AbortSignal
): Promise<string[]> {
  const query = rawQuery.trim();
  if (query.length < 2 || query.length > 160 || looksLikePrivateAddress(query)) {
    return [];
  }

  const endpoint = buildSuggestEndpoint(query, engine);
  if (!endpoint || signal?.aborted) {
    return [];
  }

  const controller = new AbortController();
  const abort = () => controller.abort();
  const timeout = setTimeout(abort, SUGGEST_TIMEOUT_MS);
  signal?.addEventListener('abort', abort, { once: true });

  try {
    const res = await fetcher(endpoint, controller.signal);
    if (!res.ok) return [];
    const data = await res.json();
    if (controller.signal.aborted) return [];
    // Firefox/OpenSearch suggest format: [query, ["suggestion1", "suggestion2", ...]]
    if (Array.isArray(data) && Array.isArray(data[1])) {
      return data[1]
        .filter((s): s is string => typeof s === 'string' && Boolean(s.trim()))
        .map((s) => s.trim())
        .slice(0, 6);
    }
    return [];
  } catch {
    return [];
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

export function buildMergedSuggestions(params: {
  query: string;
  workspace: Workspace;
  workspaceTabs: Tab[];
  activeTabId: string | null;
  bookmarks?: BookmarkItem[];
  historyMatches: HistoryEntry[];
  remoteQueries: string[];
  lang?: UiLanguage;
}): SuggestionItem[] {
  const {
    query,
    workspace,
    workspaceTabs,
    activeTabId,
    bookmarks = [],
    historyMatches,
    remoteQueries,
    lang = DEFAULT_UI_LANGUAGE,
  } = params;
  const trimmed = query.trim();
  const needle = foldForSearch(trimmed);
  const results: SuggestionItem[] = [];
  const seenUrls = new Set<string>();
  const seenQueries = new Set<string>();

  // 1. Direct URL hint if user typed a domain/URL
  if (trimmed && !/^(file|mailto|tel):/i.test(trimmed)) {
    const directUrl = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : resolveDirectNavigationUrl(trimmed);
    if (directUrl) {
      results.push({
        id: 'direct-url',
        kind: 'url',
        title: trimmed,
        subtitle: t(lang, 'suggest.goToUrl'),
        url: directUrl,
      });
      seenUrls.add(bookmarkUrlKey(directUrl));
    }
  }

  // 2. Open tabs in current workspace (skip current empty new tab)
  if (needle) {
    for (const tab of workspaceTabs) {
      if (!tab.url || tab.id === activeTabId) continue;
      if (
        foldForSearch(tab.title).includes(needle) ||
        foldForSearch(tab.url).includes(needle)
      ) {
        results.push({
          id: `tab:${tab.id}`,
          kind: 'tab',
          title: tab.title,
          subtitle: tab.url.replace(/^https?:\/\//, ''),
          url: tab.url,
          tabId: tab.id,
          favicon: tab.favicon,
        });
        seenUrls.add(bookmarkUrlKey(tab.url));
        if (results.length >= 3) break;
      }
    }
  }

  // 3. Workspace shortcuts matching query (or shown as quick picks when input is empty)
  for (const sc of workspace.shortcuts) {
    const key = bookmarkUrlKey(sc.url);
    if (seenUrls.has(key)) continue;
    const matches =
      !needle ||
      foldForSearch(sc.title).includes(needle) ||
      foldForSearch(sc.url).includes(needle);
    if (matches) {
      results.push({
        id: `sc:${sc.id}`,
        kind: 'shortcut',
        title: sc.title,
        subtitle: sc.url.replace(/^https?:\/\//, ''),
        url: sc.url,
      });
      seenUrls.add(key);
      if (!needle && results.length >= 4) break;
    }
  }

  // 4. Bookmarks matching query (global or scoped to current workspace)
  if (needle) {
    for (const bm of bookmarks) {
      if (bm.workspaceId !== null && bm.workspaceId !== workspace.id) continue;
      const matches =
        foldForSearch(bm.title).includes(needle) ||
        foldForSearch(bm.url).includes(needle) ||
        (bm.folder ? foldForSearch(bm.folder).includes(needle) : false);
      if (matches) {
        const key = bookmarkUrlKey(bm.url);
        if (seenUrls.has(key)) continue;
        const cleanHost = bm.url.replace(/^https?:\/\//, '');
        results.push({
          id: `bm:${bm.id}`,
          kind: 'bookmark',
          title: bm.title,
          subtitle: bm.folder ? `${bm.folder} · ${cleanHost}` : cleanHost,
          url: bm.url,
          favicon: bm.favicon,
        });
        seenUrls.add(key);
        if (results.length >= 6) break;
      }
    }
  }

  // 5. Browsing history (frecency-sorted for this workspace scope)
  for (const h of historyMatches) {
    const key = bookmarkUrlKey(h.url);
    if (seenUrls.has(key)) continue;
    results.push({
      id: `hist:${key}`,
      kind: 'history',
      title: h.title,
      subtitle: h.url.replace(/^https?:\/\//, ''),
      url: h.url,
      favicon: h.favicon,
    });
    seenUrls.add(key);
    if (results.length >= 6) break;
  }

  // 5. Live remote search suggestions
  // Compared with Turkish casing, not foldForSearch: "ılık" and "ilik" are different queries
  if (trimmed) {
    seenQueries.add(trimmed.toLocaleLowerCase('tr'));
  }
  for (const rq of remoteQueries) {
    const rk = rq.toLocaleLowerCase('tr');
    if (seenQueries.has(rk)) continue;
    seenQueries.add(rk);
    results.push({
      id: `search:${rk}`,
      kind: 'search',
      title: rq,
      query: rq,
    });
    if (results.length >= 9) break;
  }

  return results.slice(0, 9);
}
