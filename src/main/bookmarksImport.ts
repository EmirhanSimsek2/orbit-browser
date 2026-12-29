import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_UI_LANGUAGE, t } from '../shared/i18n';
import { bookmarkUrlKey, sanitizePageUrl } from './urlUtils';
import type { BookmarkItem, UiLanguage } from '../shared/types';

/** Larger files are refused before reading; real bookmark exports stay far below this. */
export const MAX_BOOKMARK_FILE_BYTES = 32 * 1024 * 1024;

export interface ImportedBookmark {
  title: string;
  url: string;
  folder?: string;
  createdAt?: number;
}

export interface DetectedBookmarkSource {
  id: 'chrome' | 'edge' | 'brave';
  label: string;
  /** One file per browser profile that has bookmarks, the default profile first. */
  filePaths: string[];
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** Decodes in a single pass, so text produced by one entity is never decoded a second time. */
function decodeHtmlEntities(input: string): string {
  return input.replace(
    /&(?:#(\d{1,8})|#x([0-9a-f]{1,8})|(amp|lt|gt|quot|apos|nbsp));/gi,
    (_match, dec?: string, hex?: string, name?: string) => {
      if (name) return NAMED_ENTITIES[name.toLowerCase()];
      const code = dec ? parseInt(dec, 10) : parseInt(hex ?? '', 16);
      if (code === 0xa0) return ' ';
      const isValid = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
      return isValid ? String.fromCodePoint(code) : '\ufffd';
    }
  );
}

function stripTags(input: string): string {
  return input.replace(/<[^<>]*>/g, '');
}

const CHROMIUM_EPOCH_OFFSET_MS = 11_644_473_600_000; // 1601-01-01 to 1970-01-01

/** Falls back to now when the source has no usable date (missing, zero, or in the future). */
function importedTimestamp(ms: number): number {
  const now = Date.now();
  return Number.isFinite(ms) && ms > 0 && ms <= now ? Math.round(ms) : now;
}

/**
 * Parse Chromium-family `Bookmarks` JSON (Chrome, Edge, Brave, Vivaldi).
 */
export function parseChromiumBookmarksJson(
  rawJson: string,
  lang: UiLanguage = DEFAULT_UI_LANGUAGE
): ImportedBookmark[] {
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
    [t(lang, 'bookmarks.rootBar'), roots.bookmark_bar],
    [t(lang, 'bookmarks.rootOther'), roots.other],
    [t(lang, 'bookmarks.rootSynced'), roots.synced],
  ];

  // Explicit stack instead of recursion: a deeply nested file must not overflow the call stack
  const stack: Array<{ node: unknown; folder?: string }> = [];
  const pushChildren = (children: unknown[], folder?: string) => {
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push({ node: children[i], folder });
    }
  };

  for (const [fallbackName, rootNode] of rootEntries) {
    if (!rootNode || typeof rootNode !== 'object') continue;
    const rootChildren = (rootNode as { children?: unknown }).children;
    if (Array.isArray(rootChildren)) pushChildren(rootChildren, fallbackName);

    for (let next = stack.pop(); next; next = stack.pop()) {
      const { node, folder } = next;
      if (!node || typeof node !== 'object') continue;
      const obj = node as {
        type?: unknown;
        name?: unknown;
        url?: unknown;
        date_added?: unknown;
        children?: unknown;
      };
      const name = typeof obj.name === 'string' ? obj.name.trim() : '';

      if (obj.type === 'url' && typeof obj.url === 'string') {
        const safeUrl = sanitizePageUrl(obj.url);
        if (!safeUrl) continue;
        results.push({
          title: name.slice(0, 200) || safeUrl,
          url: safeUrl,
          folder: folder ? folder.slice(0, 64) : undefined,
          // Microseconds since 1601
          createdAt: importedTimestamp(Number(obj.date_added) / 1000 - CHROMIUM_EPOCH_OFFSET_MS),
        });
      } else if (Array.isArray(obj.children)) {
        pushChildren(obj.children, name.slice(0, 64) || folder);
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

  // One forward scan over tags, so unclosed elements cannot cause repeated rescans of the file.
  // An unclosed <a>/<h3> ends at the next structural tag instead of swallowing the entries after it.
  let open: { tag: 'a' | 'h3'; attrs: string; textStart: number } | null = null;
  const closeOpen = (textEnd: number) => {
    if (!open) return;
    const { tag, attrs, textStart } = open;
    open = null;
    const text = decodeHtmlEntities(stripTags(rawHtml.slice(textStart, textEnd))).trim();
    if (tag === 'h3') {
      pendingFolder = text.slice(0, 64) || null;
      return;
    }
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    const rawHref = decodeHtmlEntities(hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? '');
    const safeUrl = sanitizePageUrl(rawHref);
    if (!safeUrl) return;
    const addDate = /(?:^|\s)add_date\s*=\s*["']?(\d+)/i.exec(attrs)?.[1];
    results.push({
      title: text.slice(0, 200) || safeUrl,
      url: safeUrl,
      folder: folderStack[folderStack.length - 1],
      createdAt: importedTimestamp(Number(addDate) * 1000), // unix seconds
    });
  };

  const tagRe = /<(\/?)(h3|a|dl)\b/iy;
  for (let lt = rawHtml.indexOf('<'); lt !== -1; lt = rawHtml.indexOf('<', lt + 1)) {
    tagRe.lastIndex = lt;
    const match = tagRe.exec(rawHtml);
    if (!match) continue;
    const attrsStart = lt + match[0].length;
    const gt = rawHtml.indexOf('>', attrsStart);
    if (gt === -1) {
      closeOpen(lt); // no complete tag is left
      break;
    }
    const isClosing = match[1] === '/';
    const tag = match[2].toLowerCase() as 'h3' | 'a' | 'dl';

    if (tag === 'dl') {
      closeOpen(lt);
      if (isClosing) {
        folderStack.pop();
      } else {
        folderStack.push(pendingFolder ?? '');
        pendingFolder = null;
      }
    } else if (!isClosing) {
      closeOpen(lt);
      open = { tag, attrs: rawHtml.slice(attrsStart, gt), textStart: gt + 1 };
    } else if (open?.tag === tag) {
      closeOpen(lt);
    }
    lt = gt;
  }
  closeOpen(rawHtml.length);

  return results;
}

/**
 * Auto-detect JSON vs Netscape HTML bookmark content and deduplicate by normalized URL.
 * `duplicates` counts the entries dropped by that deduplication.
 */
export function parseBookmarksContentWithStats(
  content: string,
  lang: UiLanguage = DEFAULT_UI_LANGUAGE
): {
  items: ImportedBookmark[];
  duplicates: number;
} {
  const trimmed = content.trim();
  if (!trimmed) return { items: [], duplicates: 0 };
  const raw = trimmed.startsWith('{')
    ? parseChromiumBookmarksJson(trimmed, lang)
    : parseNetscapeBookmarksHtml(trimmed);

  const seen = new Set<string>();
  const deduped: ImportedBookmark[] = [];
  for (const item of raw) {
    const key = bookmarkUrlKey(item.url);
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(item);
  }
  return { items: deduped, duplicates: raw.length - deduped.length };
}

export function parseBookmarksContent(
  content: string,
  lang: UiLanguage = DEFAULT_UI_LANGUAGE
): ImportedBookmark[] {
  return parseBookmarksContentWithStats(content, lang).items;
}

/** Reads the bookmark files of one source. `tooLarge` counts the files that were refused unread. */
export function readBookmarkFiles(
  filePaths: readonly string[],
  lang: UiLanguage = DEFAULT_UI_LANGUAGE
): {
  items: ImportedBookmark[];
  duplicates: number;
  tooLarge: number;
} {
  const items: ImportedBookmark[] = [];
  let duplicates = 0;
  let tooLarge = 0;
  for (const filePath of filePaths) {
    if (fs.statSync(filePath).size > MAX_BOOKMARK_FILE_BYTES) {
      tooLarge++;
      continue;
    }
    const parsed = parseBookmarksContentWithStats(fs.readFileSync(filePath, 'utf-8'), lang);
    items.push(...parsed.items);
    duplicates += parsed.duplicates;
  }
  return { items, duplicates, tooLarge };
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
  const existingKeys = new Set(existing.map((b) => bookmarkUrlKey(b.url)));
  let added = 0;
  let skipped = 0;
  let limitReached = false;

  for (const item of items) {
    const safeUrl = sanitizePageUrl(item.url);
    if (!safeUrl) {
      skipped++;
      continue;
    }
    const key = bookmarkUrlKey(safeUrl);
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

const CHROMIUM_USER_DATA_DIRS: Array<{ id: DetectedBookmarkSource['id']; label: string; dir: string[] }> = [
  { id: 'chrome', label: 'Google Chrome', dir: ['Google', 'Chrome', 'User Data'] },
  { id: 'edge', label: 'Microsoft Edge', dir: ['Microsoft', 'Edge', 'User Data'] },
  { id: 'brave', label: 'Brave Browser', dir: ['BraveSoftware', 'Brave-Browser', 'User Data'] },
];

/** Chromium's own profile folders; "Guest Profile" and "System Profile" hold no user bookmarks. */
const PROFILE_DIR_RE = /^(?:Default|Profile \d+)$/;

function findProfileBookmarkFiles(userDataDir: string): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(userDataDir);
  } catch {
    return []; // not installed
  }
  return names
    .filter((name) => PROFILE_DIR_RE.test(name))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true })) // "Default" sorts before "Profile 1"
    .map((name) => path.join(userDataDir, name, 'Bookmarks'))
    .filter((file) => {
      try {
        return fs.statSync(file).isFile();
      } catch {
        return false;
      }
    });
}

/**
 * Locate existing Chrome / Edge / Brave bookmark files, in every profile, on the local Windows machine.
 */
export function getDetectedBrowserBookmarkPaths(): DetectedBookmarkSource[] {
  const localAppData =
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return CHROMIUM_USER_DATA_DIRS.map(({ id, label, dir }) => ({
    id,
    label,
    filePaths: findProfileBookmarkFiles(path.join(localAppData, ...dir)),
  })).filter((source) => source.filePaths.length > 0);
}
