import type { BookmarkItem, SearchEngineId, SuggestionItem, Tab, Workspace } from '../shared/types';
import type { HistoryEntry } from './historyStore';
import { resolveDirectNavigationUrl } from './urlUtils';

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

function looksLikeExplicitUrl(raw: string): boolean {
  const s = raw.trim();
  if (!s || /\s/.test(s)) return false;
  if (/^(https?|file|mailto|tel):/i.test(s)) return true;
  return resolveDirectNavigationUrl(s) !== null;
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
 * Never sends direct URLs or private 1-char typing to search engines.
 */
export async function fetchRemoteSearchSuggestions(
  rawQuery: string,
  engine: SearchEngineId,
  fetcher: SuggestFetcher
): Promise<string[]> {
  const query = rawQuery.trim();
  if (query.length < 2 || query.length > 160 || looksLikeExplicitUrl(query)) {
    return [];
  }

  const endpoint = buildSuggestEndpoint(query, engine);
  if (!endpoint) {
    return [];
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SUGGEST_TIMEOUT_MS);

  try {
    const res = await fetcher(endpoint, controller.signal);
    if (!res.ok) return [];
    const data = await res.json();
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
}): SuggestionItem[] {
  const {
    query,
    workspace,
    workspaceTabs,
    activeTabId,
    bookmarks = [],
    historyMatches,
    remoteQueries,
  } = params;
  const trimmed = query.trim();
  const lower = trimmed.toLocaleLowerCase('tr');
  const results: SuggestionItem[] = [];
  const seenUrls = new Set<string>();
  const seenQueries = new Set<string>();

  const normUrlKey = (u: string) => u.replace(/\/+$/, '').toLocaleLowerCase('tr');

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
        subtitle: 'Adrese git',
        url: directUrl,
      });
      seenUrls.add(normUrlKey(directUrl));
    }
  }

  // 2. Open tabs in current workspace (skip current empty new tab)
  if (lower) {
    for (const tab of workspaceTabs) {
      if (!tab.url || tab.id === activeTabId) continue;
      if (
        tab.title.toLocaleLowerCase('tr').includes(lower) ||
        tab.url.toLocaleLowerCase('tr').includes(lower)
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
        seenUrls.add(normUrlKey(tab.url));
        if (results.length >= 3) break;
      }
    }
  }

  // 3. Workspace shortcuts matching query (or shown as quick picks when input is empty)
  for (const sc of workspace.shortcuts) {
    const key = normUrlKey(sc.url);
    if (seenUrls.has(key)) continue;
    const matches =
      !lower ||
      sc.title.toLocaleLowerCase('tr').includes(lower) ||
      sc.url.toLocaleLowerCase('tr').includes(lower);
    if (matches) {
      results.push({
        id: `sc:${sc.id}`,
        kind: 'shortcut',
        title: sc.title,
        subtitle: sc.url.replace(/^https?:\/\//, ''),
        url: sc.url,
      });
      seenUrls.add(key);
      if (!lower && results.length >= 4) break;
    }
  }

  // 4. Bookmarks matching query (global or scoped to current workspace)
  if (lower) {
    for (const bm of bookmarks) {
      if (bm.workspaceId !== null && bm.workspaceId !== workspace.id) continue;
      const key = normUrlKey(bm.url);
      if (seenUrls.has(key)) continue;
      const matches =
        bm.title.toLocaleLowerCase('tr').includes(lower) ||
        bm.url.toLocaleLowerCase('tr').includes(lower) ||
        (bm.folder ? bm.folder.toLocaleLowerCase('tr').includes(lower) : false);
      if (matches) {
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
    const key = normUrlKey(h.url);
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
  if (lower) {
    seenQueries.add(lower);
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
