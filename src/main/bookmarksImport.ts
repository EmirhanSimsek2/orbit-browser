import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sanitizePageUrl } from './urlUtils';
import type { BookmarkItem } from '../shared/types';

export interface ImportedBookmark {
  title: string;
  url: string;
  folder?: string;
  createdAt?: number;
}

export interface DetectedBookmarkSource {
  id: 'chrome' | 'edge' | 'brave';
  label: string;
  filePath: string;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&nbsp;/gi, ' ');
}

function stripTags(input: string): string {
  return input.replace(/<[^>]*>/g, '');
}

/**
 * Parse Chromium-family `Bookmarks` JSON (Chrome, Edge, Brave, Vivaldi).
 */
export function parseChromiumBookmarksJson(rawJson: string): ImportedBookmark[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object') return [];
  const roots = (parsed as { roots?: Record<string, unknown> }).roots;
  if (!roots || typeof roots !== 'object') return [];

  const results: ImportedBookmark[] = [];
  const rootEntries: Array<[string, unknown]> = [
    ['Yer İmleri Çubuğu', roots.bookmark_bar],
    ['Diğer Yer İmleri', roots.other],
    ['Eşitlenenler', roots.synced],
  ];

  const walk = (node: unknown, currentFolder?: string) => {
    if (!node || typeof node !== 'object') return;
    const obj = node as {
      type?: unknown;
      name?: unknown;
      url?: unknown;
      date_added?: unknown;
      children?: unknown;
    };

    if (obj.type === 'url' && typeof obj.url === 'string') {
      const safeUrl = sanitizePageUrl(obj.url);
      if (!safeUrl) return;
      const title =
        typeof obj.name === 'string' && obj.name.trim()
          ? obj.name.trim().slice(0, 200)
          : safeUrl;
      results.push({
        title,
        url: safeUrl,
        folder: currentFolder ? currentFolder.slice(0, 64) : undefined,
        createdAt: Date.now(),
      });
      return;
    }

    if (Array.isArray(obj.children)) {
      const nextFolder =
        typeof obj.name === 'string' && obj.name.trim()
          ? obj.name.trim().slice(0, 64)
          : currentFolder;
      for (const child of obj.children) {
        walk(child, nextFolder);
      }
    }
  };

  for (const [fallbackName, rootNode] of rootEntries) {
    if (!rootNode || typeof rootNode !== 'object') continue;
    const rootObj = rootNode as { children?: unknown };
    if (Array.isArray(rootObj.children)) {
      for (const child of rootObj.children) {
        walk(child, fallbackName);
      }
    }
  }

  return results;
}

/**
 * Parse Netscape Bookmark File Format HTML (exported by Chrome, Edge, Firefox, Safari).
 */
export function parseNetscapeBookmarksHtml(rawHtml: string): ImportedBookmark[] {
  const results: ImportedBookmark[] = [];
  const folderStack: string[] = [];
  let pendingFolder: string | null = null;

  const tokenRe =
    /<(h3)\b[^>]*>([\s\S]*?)<\/h3>|<(a)\b([^>]*)>([\s\S]*?)<\/a>|<(dl)\b[^>]*>|<(\/dl)>/gi;

  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(rawHtml)) !== null) {
    if (match[1]) {
      const name = decodeHtmlEntities(stripTags(match[2] || '')).trim().slice(0, 64);
      pendingFolder = name || null;
    } else if (match[5] !== undefined && match[6] === undefined && match[3]) {
      // <a ...>title</a>
      const attrs = match[4] || '';
      const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
      const rawHref = decodeHtmlEntities(hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? '');
      const safeUrl = sanitizePageUrl(rawHref);
      if (!safeUrl) continue;
      const title =
        decodeHtmlEntities(stripTags(match[5] || '')).trim().slice(0, 200) || safeUrl;
      const currentFolder = folderStack[folderStack.length - 1];
      results.push({
        title,
        url: safeUrl,
        folder: currentFolder,
        createdAt: Date.now(),
      });
    } else if (match[6]) {
      // <dl>
      if (pendingFolder) {
        folderStack.push(pendingFolder);
        pendingFolder = null;
      } else {
        folderStack.push('');
      }
    } else if (match[7]) {
      // </dl>
      folderStack.pop();
    }
  }

  return results;
}

/**
 * Auto-detect JSON vs Netscape HTML bookmark content and deduplicate by normalized URL.
 */
export function parseBookmarksContent(content: string): ImportedBookmark[] {
  const trimmed = content.trim();
  if (!trimmed) return [];
  const raw = trimmed.startsWith('{')
    ? parseChromiumBookmarksJson(trimmed)
    : parseNetscapeBookmarksHtml(trimmed);

  const seen = new Set<string>();
  const deduped: ImportedBookmark[] = [];
  for (const item of raw) {
    const key = item.url.replace(/\/+$/, '').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(item);
  }
  return deduped;
}

/**
 * Merge imported bookmarks into existing list while enforcing maxBookmarks.
 * Duplicates, invalid URLs, and items exceeding maxBookmarks are counted in `skipped`.
 */
export function mergeBookmarksWithLimit(
  existing: BookmarkItem[],
  items: ImportedBookmark[],
  workspaceId: string | null,
  maxBookmarks: number,
  createBookmarkId: () => string
): { nextBookmarks: BookmarkItem[]; added: number; skipped: number; limitReached: boolean } {
  const nextBookmarks = [...existing];
  const existingKeys = new Set(
    existing.map((b) => b.url.replace(/\/+$/, '').toLowerCase())
  );
  let added = 0;
  let skipped = 0;
  let limitReached = false;

  for (const item of items) {
    const safeUrl = sanitizePageUrl(item.url);
    if (!safeUrl) {
      skipped++;
      continue;
    }
    const key = safeUrl.replace(/\/+$/, '').toLowerCase();
    if (existingKeys.has(key)) {
      skipped++;
      continue;
    }
    if (nextBookmarks.length >= maxBookmarks) {
      skipped++;
      limitReached = true;
      continue;
    }
    existingKeys.add(key);
    nextBookmarks.push({
      id: createBookmarkId(),
      workspaceId,
      folder: item.folder?.trim().slice(0, 64) || undefined,
      title: item.title.trim().slice(0, 200) || safeUrl,
      url: safeUrl,
      createdAt: item.createdAt ?? Date.now(),
    });
    added++;
  }

  return { nextBookmarks, added, skipped, limitReached };
}

/**
 * Locate existing Chrome / Edge / Brave bookmark files on the local Windows machine.
 */
export function getDetectedBrowserBookmarkPaths(): DetectedBookmarkSource[] {
  const localAppData =
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');

  const candidates: DetectedBookmarkSource[] = [
    {
      id: 'chrome',
      label: 'Google Chrome',
      filePath: path.join(localAppData, 'Google', 'Chrome', 'User Data', 'Default', 'Bookmarks'),
    },
    {
      id: 'edge',
      label: 'Microsoft Edge',
      filePath: path.join(localAppData, 'Microsoft', 'Edge', 'User Data', 'Default', 'Bookmarks'),
    },
    {
      id: 'brave',
      label: 'Brave Browser',
      filePath: path.join(
        localAppData,
        'BraveSoftware',
        'Brave-Browser',
        'User Data',
        'Default',
        'Bookmarks'
      ),
    },
  ];

  return candidates.filter((c) => {
    try {
      return fs.existsSync(c.filePath) && fs.statSync(c.filePath).isFile();
    } catch {
      return false;
    }
  });
}
