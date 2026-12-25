import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  BookmarkItem,
  BrowserSettings,
  ClosedTabItem,
  PersistedBrowserState,
  PersistedTab,
  RitimPaletteId,
  SavedThemeTemplate,
  SearchEngineId,
  SnapshotMeta,
  TabFolder,
  Workspace,
  WorkspaceShortcut,
} from '../shared/types';
import {
  createDefaultAppearance,
  DEFAULT_SHORTCUTS,
  isValidHex,
  LUCIDE_WORKSPACE_ICONS,
  MAX_SHORTCUTS,
  MAX_THEME_TEMPLATES,
  normalizeAppearance,
} from '../shared/themeModel';
import { trimIcon } from '../shared/text';
import { MAX_SPLIT_RATIO, MIN_SPLIT_RATIO } from '../shared/splitView';
import {
  bookmarkUrlKey,
  sanitizeStoredTabUrl,
  stripTitleCredentials,
  stripUrlCredentials,
} from './urlUtils';

const DEBOUNCE_MS = 350;
const MAX_WAIT_MS = 2000;
const MAX_RECENT_SNAPSHOTS = 24;
const MAX_DAILY_SNAPSHOTS = 14;
const MAX_CRITICAL_SNAPSHOTS = 15;
const MAX_MANUAL_SNAPSHOTS = 15;
const MAX_PRE_SANITIZE_COPIES = 3;
const SAVE_RETRY_DELAYS_MS = [2000, 5000, 15000, 30000]; // the last one repeats
const READ_RETRY_DELAYS_MS = [20, 40, 80, 160, 300];
const CRITICAL_PROTECTED_REASONS = new Set([
  'before-delete-workspace',
  'before-restore',
  'before-import',
]);
const PROTECTED_REASONS = new Set([
  'manual',
  ...CRITICAL_PROTECTED_REASONS,
]);

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{2,48}$/;
const MAX_WORKSPACES = 200;
const MAX_FOLDERS = 1000;
const MAX_TABS = 5000;
const MAX_ADBLOCK_ALLOWLIST = 1000;
const MAX_SITE_ZOOM_FACTORS = 1000;
export const MAX_BOOKMARKS = 10000;
/** Far above any real backup; a wrong file must not freeze the app while it is parsed. */
const MAX_IMPORT_BYTES = 64 * 1024 * 1024;
const MAX_CLOSED_TABS = 40;
const VALID_SEARCH_ENGINES = new Set<SearchEngineId>(['google', 'duckduckgo', 'bing', 'perplexity']);
const DEFAULT_MIGRATION_PALETTES: RitimPaletteId[] = [
  'youtube',
  'forest',
  'ocean',
  'lavender',
  'amber',
  'vscode',
  'night',
];
const DEFAULT_MIGRATION_ICONS = ['home', 'briefcase', 'book-open', 'compass', 'layers', 'code-2'];
const LUCIDE_ICON_SET = new Set<string>(LUCIDE_WORKSPACE_ICONS.map((i) => i.id));

export const DEFAULT_SETTINGS: BrowserSettings = {
  sidebarWidth: 248,
  sidebarCollapsed: false,
  sidebarAutoHide: false,
  autoSleepMinutes: 15,
  sleepOnWorkspaceSwitch: false,
  searchEngine: 'google',
  searchSuggestionsEnabled: true,
  adBlockerEnabled: true,
  leaveCtrlKToPages: false,
  savePasswords: true,
  adBlockAllowlist: [],
  siteZoomFactors: {},
};

export function createId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(5).toString('hex')}`;
}

function clampNum(val: unknown, min: number, max: number, fallback: number): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function sanitizeSafeId(raw: unknown, prefix: string, used: Set<string>): string {
  if (typeof raw === 'string' && SAFE_ID_RE.test(raw) && !used.has(raw)) {
    used.add(raw);
    return raw;
  }
  let candidate = createId(prefix);
  while (used.has(candidate)) {
    candidate = createId(prefix);
  }
  used.add(candidate);
  return candidate;
}

function sanitizeFavicon(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  // Remote icons are dropped: the renderer CSP only allows data URLs, and FaviconStore supplies those.
  // Cap inline raster data URLs so state.json & snapshots never bloat or execute SVG
  if (
    /^data:image\/(png|jpeg|webp|x-icon|vnd\.microsoft\.icon|gif|bmp);base64,/i.test(trimmed) &&
    trimmed.length <= 8192
  ) {
    return trimmed;
  }
  return undefined;
}

function sanitizeShortcuts(raw: unknown, report?: SanitizeReport): WorkspaceShortcut[] {
  if (!Array.isArray(raw)) {
    return DEFAULT_SHORTCUTS.map((s) => ({ ...s }));
  }
  if (raw.length > MAX_SHORTCUTS) {
    console.warn(`[StorageEngine] Shortcuts array truncated from ${raw.length} to ${MAX_SHORTCUTS}`);
    noteDropped(report);
  }
  const out: WorkspaceShortcut[] = [];
  for (const item of raw) {
    if (out.length >= MAX_SHORTCUTS) break;
    if (!item || typeof item !== 'object') continue;
    const s = item as Partial<WorkspaceShortcut>;
    if (typeof s.url !== 'string') continue;
    const cleanUrl = sanitizeStoredTabUrl(s.url);
    if (!cleanUrl) continue;
    out.push({
      id: typeof s.id === 'string' && SAFE_ID_RE.test(s.id) ? s.id : createId('sc'),
      title: typeof s.title === 'string' && s.title.trim() ? s.title.trim().slice(0, 32) : 'Bağlantı',
      url: cleanUrl,
    });
  }
  return out;
}

function sanitizeBookmarks(
  raw: unknown,
  wsIdSet: Set<string>,
  wsIdRemap: Map<string, string>,
  report?: SanitizeReport
): BookmarkItem[] {
  if (!Array.isArray(raw)) return [];
  const out: BookmarkItem[] = [];
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_BOOKMARKS) {
      console.warn(`[StorageEngine] Bookmarks truncated to ${MAX_BOOKMARKS}`);
      noteDropped(report);
      break;
    }
    const b = (item && typeof item === 'object' ? item : {}) as Partial<BookmarkItem>;
    const cleanUrl = sanitizeStoredTabUrl(b.url);
    if (!cleanUrl) {
      noteDropped(report);
      continue;
    }

    let workspaceId: string | null = null;
    if (typeof b.workspaceId === 'string' && b.workspaceId) {
      const mapped = wsIdRemap.get(b.workspaceId) ?? b.workspaceId;
      if (wsIdSet.has(mapped)) {
        workspaceId = mapped;
      }
    }

    const dedupeKey = `${workspaceId ?? '*'}|${bookmarkUrlKey(cleanUrl)}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    out.push({
      id: sanitizeSafeId(b.id, 'bm', seenIds),
      workspaceId,
      folder:
        typeof b.folder === 'string' && b.folder.trim() ? b.folder.trim().slice(0, 64) : undefined,
      title:
        typeof b.title === 'string' && b.title.trim()
          ? b.title.trim().slice(0, 200)
          : cleanUrl,
      url: cleanUrl,
      favicon: sanitizeFavicon(b.favicon),
      createdAt:
        typeof b.createdAt === 'number' && Number.isFinite(b.createdAt) ? b.createdAt : Date.now(),
    });
  }
  return out;
}

function sanitizeClosedTabs(
  raw: unknown,
  allowFile: boolean,
  report?: SanitizeReport
): ClosedTabItem[] {
  if (!Array.isArray(raw)) return [];
  const out: ClosedTabItem[] = [];
  const seenIds = new Set<string>();
  const sliceStart = Math.max(0, raw.length - MAX_CLOSED_TABS);
  for (let i = sliceStart; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const c = item as Partial<ClosedTabItem>;
    if (typeof c.url !== 'string') continue;
    const storedUrl = sanitizeStoredTabUrl(c.url, { allowFile });
    if (!storedUrl) continue;
    const { url: cleanUrl, title } = scrubCredentials(storedUrl, c.title, report);
    const id = sanitizeSafeId(c.id, 'closed', seenIds);
    const workspaceId =
      typeof c.workspaceId === 'string' && SAFE_ID_RE.test(c.workspaceId)
        ? c.workspaceId
        : '';
    out.push({
      id,
      workspaceId,
      title: title || cleanUrl,
      url: cleanUrl,
      favicon: sanitizeFavicon(c.favicon),
      pinned: Boolean(c.pinned),
      closedAt: typeof c.closedAt === 'number' && Number.isFinite(c.closedAt) ? c.closedAt : Date.now(),
    });
  }
  return out;
}

function sanitizeThemeTemplates(raw: unknown, report?: SanitizeReport): SavedThemeTemplate[] {
  if (!Array.isArray(raw)) return [];
  const out: SavedThemeTemplate[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_THEME_TEMPLATES) {
      noteDropped(report);
      break;
    }
    if (!item || typeof item !== 'object') continue;
    const o = item as Partial<SavedThemeTemplate>;
    const name = typeof o.name === 'string' ? o.name.trim().slice(0, 40) : '';
    if (!name) continue;
    const id = sanitizeSafeId(o.id, 'tpl', seen);
    out.push({
      id,
      name,
      appearance: normalizeAppearance(o.appearance),
      createdAt: typeof o.createdAt === 'number' && Number.isFinite(o.createdAt) ? o.createdAt : Date.now(),
    });
  }
  return out;
}

export function sanitizeSettings(raw: unknown): BrowserSettings {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_SETTINGS,
      adBlockAllowlist: [],
      siteZoomFactors: {},
    };
  }
  const s = raw as Record<string, unknown>;
  const searchEngine: SearchEngineId =
    typeof s.searchEngine === 'string' && VALID_SEARCH_ENGINES.has(s.searchEngine as SearchEngineId)
      ? (s.searchEngine as SearchEngineId)
      : DEFAULT_SETTINGS.searchEngine;

  const adBlockAllowlist: string[] = Array.isArray(s.adBlockAllowlist)
    ? Array.from(
        new Set(
          s.adBlockAllowlist
            .filter((h): h is string => typeof h === 'string')
            .map((h) => h.trim().toLowerCase())
            .filter((h) => Boolean(h) && h.length <= 253 && !/\s/.test(h))
        )
      ).slice(0, MAX_ADBLOCK_ALLOWLIST)
    : [];

  const siteZoomFactors: Record<string, number> = {};
  if (s.siteZoomFactors && typeof s.siteZoomFactors === 'object' && !Array.isArray(s.siteZoomFactors)) {
    const entries = Object.entries(s.siteZoomFactors as Record<string, unknown>).slice(
      0,
      MAX_SITE_ZOOM_FACTORS
    );
    for (const [host, factor] of entries) {
      const cleanHost = host.trim().toLowerCase();
      if (!cleanHost || cleanHost.length > 253 || /\s/.test(cleanHost)) continue;
      const n = clampNum(factor, 0.5, 3.0, 1.0);
      if (Math.abs(n - 1.0) >= 0.01) {
        siteZoomFactors[cleanHost] = Math.round(n * 100) / 100;
      }
    }
  }

  return {
    sidebarWidth: Math.round(clampNum(s.sidebarWidth, 200, 420, DEFAULT_SETTINGS.sidebarWidth)),
    sidebarCollapsed: typeof s.sidebarCollapsed === 'boolean' ? s.sidebarCollapsed : DEFAULT_SETTINGS.sidebarCollapsed,
    sidebarAutoHide: typeof s.sidebarAutoHide === 'boolean' ? s.sidebarAutoHide : DEFAULT_SETTINGS.sidebarAutoHide,
    autoSleepMinutes: Math.round(clampNum(s.autoSleepMinutes, 0, 1440, DEFAULT_SETTINGS.autoSleepMinutes)),
    sleepOnWorkspaceSwitch:
      typeof s.sleepOnWorkspaceSwitch === 'boolean'
        ? s.sleepOnWorkspaceSwitch
        : DEFAULT_SETTINGS.sleepOnWorkspaceSwitch,
    searchEngine,
    searchSuggestionsEnabled:
      typeof s.searchSuggestionsEnabled === 'boolean'
        ? s.searchSuggestionsEnabled
        : DEFAULT_SETTINGS.searchSuggestionsEnabled,
    adBlockerEnabled:
      typeof s.adBlockerEnabled === 'boolean' ? s.adBlockerEnabled : DEFAULT_SETTINGS.adBlockerEnabled,
    leaveCtrlKToPages:
      typeof s.leaveCtrlKToPages === 'boolean' ? s.leaveCtrlKToPages : DEFAULT_SETTINGS.leaveCtrlKToPages,
    savePasswords: typeof s.savePasswords === 'boolean' ? s.savePasswords : DEFAULT_SETTINGS.savePasswords,
    adBlockAllowlist,
    siteZoomFactors,
  };
}

export function createInitialState(): PersistedBrowserState {
  const now = Date.now();
  const ws1Id = createId('ws');
  const ws2Id = createId('ws');
  const ws3Id = createId('ws');

  const t1Id = createId('tab');
  const t2Id = createId('tab');
  const t3Id = createId('tab');

  const workspaces: Workspace[] = [
    {
      id: ws1Id,
      name: 'Kişisel',
      iconType: 'lucide',
      icon: 'home',
      isolated: true,
      appearance: createDefaultAppearance('youtube', 'dark'),
      shortcuts: DEFAULT_SHORTCUTS.map((s) => ({ ...s })),
      activeTabId: t1Id,
      createdAt: now,
    },
    {
      id: ws2Id,
      name: 'İş & Projeler',
      iconType: 'lucide',
      icon: 'briefcase',
      isolated: true,
      appearance: createDefaultAppearance('forest', 'dark'),
      shortcuts: [
        { id: 'sc-gh-2', title: 'GitHub', url: 'https://github.com' },
        { id: 'sc-gm-2', title: 'Gmail', url: 'https://mail.google.com' },
        { id: 'sc-ln-2', title: 'Linear', url: 'https://linear.app' },
      ],
      activeTabId: t2Id,
      createdAt: now + 1,
    },
    {
      id: ws3Id,
      name: 'Araştırma',
      iconType: 'lucide',
      icon: 'book-open',
      isolated: true,
      appearance: createDefaultAppearance('ocean', 'dark'),
      shortcuts: [
        { id: 'sc-wk-3', title: 'Wikipedia', url: 'https://tr.wikipedia.org' },
        { id: 'sc-sc-3', title: 'Google Scholar', url: 'https://scholar.google.com' },
        { id: 'sc-mdn-3', title: 'MDN Docs', url: 'https://developer.mozilla.org' },
      ],
      activeTabId: t3Id,
      createdAt: now + 2,
    },
  ];

  const tabs: PersistedTab[] = [
    {
      id: t1Id,
      workspaceId: ws1Id,
      title: 'Yeni Sekme',
      url: '',
      pinned: false,
      muted: false,
      lastActiveAt: now,
    },
    {
      id: t2Id,
      workspaceId: ws2Id,
      title: 'Yeni Sekme',
      url: '',
      pinned: false,
      muted: false,
      lastActiveAt: now,
    },
    {
      id: t3Id,
      workspaceId: ws3Id,
      title: 'Yeni Sekme',
      url: '',
      pinned: false,
      muted: false,
      lastActiveAt: now,
    },
  ];

  return {
    version: 2,
    updatedAt: now,
    activeWorkspaceId: ws1Id,
    workspaces,
    folders: [],
    tabs,
    bookmarks: [],
    closedTabs: [],
    themeTemplates: [],
    settings: sanitizeSettings(DEFAULT_SETTINGS),
  };
}

/** Counts user content that sanitizing could not keep, so the caller can preserve the raw file. */
export interface SanitizeReport {
  dropped: number;
  /** Set when a stored address contained `user:pass@`, so the files on disk must be rewritten. */
  hadCredentials?: boolean;
}

export interface SanitizeOptions {
  /** Keep file: URLs of tabs and closed tabs. Only for the user's own state files, never for imports. */
  allowFileUrls?: boolean;
  report?: SanitizeReport;
}

function noteDropped(report?: SanitizeReport): void {
  if (report) report.dropped++;
}

/** Address and title of a stored tab without `user:pass@` (older versions saved it). */
function scrubCredentials(
  storedUrl: string,
  rawTitle: unknown,
  report?: SanitizeReport
): { url: string; title: string } {
  const storedTitle = typeof rawTitle === 'string' ? rawTitle.trim() : '';
  const url = stripUrlCredentials(storedUrl);
  const title = stripTitleCredentials(storedTitle);
  if (report && (url !== storedUrl || title !== storedTitle)) report.hadCredentials = true;
  return { url, title: title.slice(0, 200) };
}

// Page-internal addresses that cannot be reopened anyway; clearing them loses nothing
const UNRESTORABLE_URL_RE = /^(about|blob|data|javascript|chrome|chrome-error|devtools|orbit):/i;

export function sanitizeState(raw: unknown, opts: SanitizeOptions = {}): PersistedBrowserState | null {
  const { report } = opts;
  const allowFile = Boolean(opts.allowFileUrls);
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.workspaces) || obj.workspaces.length === 0) return null;

  const usedWsIds = new Set<string>();
  const wsIdRemap = new Map<string, string>();
  const ephemeralWsIds = new Set<unknown>();
  const workspaces: Workspace[] = [];

  if (obj.workspaces.length > MAX_WORKSPACES) {
    console.warn(`[StorageEngine] Workspaces truncated from ${obj.workspaces.length} to ${MAX_WORKSPACES}`);
    noteDropped(report);
  }
  for (let idx = 0; idx < obj.workspaces.length && workspaces.length < MAX_WORKSPACES; idx++) {
    const w = obj.workspaces[idx] as Record<string, unknown> | null;
    if (!w || typeof w !== 'object') {
      noteDropped(report);
      continue;
    }
    // Ephemeral/incognito workspaces are RAM-only and must never persist across restarts
    if (w.ephemeral === true) {
      ephemeralWsIds.add(w.id);
      continue;
    }
    const rawId = typeof w.id === 'string' ? w.id : '';
    const safeId = sanitizeSafeId(rawId, 'ws', usedWsIds);
    if (rawId && !wsIdRemap.has(rawId)) {
      wsIdRemap.set(rawId, safeId);
    }

    const name =
      typeof w.name === 'string' && w.name.trim() ? w.name.trim().slice(0, 48) : `Workspace ${idx + 1}`;
    const isolated = typeof w.isolated === 'boolean' ? w.isolated : true;

    let iconType: 'lucide' | 'emoji' = 'lucide';
    let icon = DEFAULT_MIGRATION_ICONS[idx % DEFAULT_MIGRATION_ICONS.length];

    if (w.iconType === 'lucide' && typeof w.icon === 'string' && LUCIDE_ICON_SET.has(w.icon)) {
      iconType = 'lucide';
      icon = w.icon;
    } else if (w.iconType === 'emoji' && typeof w.icon === 'string' && w.icon.trim()) {
      iconType = 'emoji';
      icon = trimIcon(w.icon) || icon;
    } else if (typeof w.icon === 'string' && LUCIDE_ICON_SET.has(w.icon)) {
      iconType = 'lucide';
      icon = w.icon;
    }

    const appearance = w.appearance
      ? normalizeAppearance(w.appearance)
      : createDefaultAppearance(
          DEFAULT_MIGRATION_PALETTES[idx % DEFAULT_MIGRATION_PALETTES.length],
          'dark'
        );

    workspaces.push({
      id: safeId,
      name,
      iconType,
      icon,
      iconColor: isValidHex(w.iconColor) ? w.iconColor.toLowerCase() : null,
      isolated,
      appearance,
      shortcuts: sanitizeShortcuts(w.shortcuts, report),
      activeTabId: typeof w.activeTabId === 'string' ? w.activeTabId : null,
      splitTabIds:
        Array.isArray(w.splitTabIds) &&
        w.splitTabIds.length === 2 &&
        typeof w.splitTabIds[0] === 'string' &&
        typeof w.splitTabIds[1] === 'string'
          ? [w.splitTabIds[0], w.splitTabIds[1]]
          : null,
      splitRatio: clampNum(w.splitRatio, MIN_SPLIT_RATIO, MAX_SPLIT_RATIO, 0.5),
      createdAt: typeof w.createdAt === 'number' && Number.isFinite(w.createdAt) ? w.createdAt : Date.now(),
    });
  }

  if (workspaces.length === 0) return null;

  const wsIdSet = new Set(workspaces.map((w) => w.id));
  const rawActiveWs = typeof obj.activeWorkspaceId === 'string' ? obj.activeWorkspaceId : '';
  const mappedActiveWs = wsIdRemap.get(rawActiveWs) ?? rawActiveWs;
  const activeWorkspaceId = wsIdSet.has(mappedActiveWs) ? mappedActiveWs : workspaces[0].id;

  const usedFolderIds = new Set<string>();
  const folderIdRemap = new Map<string, string>();
  const rawFolders = Array.isArray(obj.folders) ? obj.folders : [];
  if (rawFolders.length > MAX_FOLDERS) {
    console.warn(`[StorageEngine] Folders truncated from ${rawFolders.length} to ${MAX_FOLDERS}`);
    noteDropped(report);
  }
  const folders: TabFolder[] = [];
  for (const item of rawFolders) {
    if (folders.length >= MAX_FOLDERS) break;
    const f = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const rawWsId = typeof f.workspaceId === 'string' ? f.workspaceId : '';
    const mappedWsId = wsIdRemap.get(rawWsId) ?? rawWsId;
    if (!wsIdSet.has(mappedWsId)) {
      if (!ephemeralWsIds.has(f.workspaceId)) noteDropped(report);
      continue;
    }
    const rawFId = typeof f.id === 'string' ? f.id : '';
    const safeFId = sanitizeSafeId(rawFId, 'fld', usedFolderIds);
    if (rawFId && !folderIdRemap.has(rawFId)) folderIdRemap.set(rawFId, safeFId);
    folders.push({
      id: safeFId,
      workspaceId: mappedWsId,
      name: typeof f.name === 'string' && f.name.trim() ? f.name.trim().slice(0, 36) : 'Klasör',
      collapsed: Boolean(f.collapsed),
    });
  }
  const folderById = new Map(folders.map((f) => [f.id, f]));

  const usedTabIds = new Set<string>();
  const tabIdRemap = new Map<string, string>();
  const rawTabs = Array.isArray(obj.tabs) ? obj.tabs : [];
  if (rawTabs.length > MAX_TABS) {
    console.warn(`[StorageEngine] Tabs truncated from ${rawTabs.length} to ${MAX_TABS}`);
    noteDropped(report);
  }
  const tabs: PersistedTab[] = [];

  for (const item of rawTabs) {
    if (tabs.length >= MAX_TABS) break;
    const t = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const rawWsId = typeof t.workspaceId === 'string' ? t.workspaceId : '';
    const mappedWsId = wsIdRemap.get(rawWsId) ?? rawWsId;
    if (!wsIdSet.has(mappedWsId)) {
      if (!ephemeralWsIds.has(t.workspaceId)) noteDropped(report);
      continue;
    }

    const rawTabId = typeof t.id === 'string' ? t.id : '';
    const safeTabId = sanitizeSafeId(rawTabId, 'tab', usedTabIds);
    if (rawTabId && !tabIdRemap.has(rawTabId)) {
      tabIdRemap.set(rawTabId, safeTabId);
    }

    const { url: cleanUrl, title: cleanTitle } = scrubCredentials(
      sanitizeStoredTabUrl(t.url, { allowFile }),
      t.title,
      report
    );
    if (!cleanUrl && typeof t.url === 'string' && t.url.trim() && !UNRESTORABLE_URL_RE.test(t.url.trim())) {
      noteDropped(report);
    }
    const title = cleanTitle || cleanUrl || 'Yeni Sekme';

    const isEssential = Boolean(t.essential);
    const rawFolderId = typeof t.folderId === 'string' ? t.folderId : null;
    const mappedFolderId = rawFolderId ? folderIdRemap.get(rawFolderId) ?? rawFolderId : null;
    const validFolder =
      !isEssential &&
      !Boolean(t.pinned) &&
      mappedFolderId &&
      folderById.get(mappedFolderId)?.workspaceId === mappedWsId
        ? mappedFolderId
        : null;

    tabs.push({
      id: safeTabId,
      workspaceId: mappedWsId,
      title,
      url: cleanUrl,
      favicon: sanitizeFavicon(t.favicon),
      pinned: isEssential ? false : Boolean(t.pinned),
      essential: isEssential,
      folderId: validFolder,
      muted: Boolean(t.muted),
      lastActiveAt:
        typeof t.lastActiveAt === 'number' && Number.isFinite(t.lastActiveAt)
          ? t.lastActiveAt
          : Date.now(),
    });
  }

  const allTabIds = new Set(tabs.map((t) => t.id));
  const essentialIds = new Set(tabs.filter((t) => t.essential).map((t) => t.id));

  for (const ws of workspaces) {
    const wsTabs = tabs.filter((t) => t.workspaceId === ws.id && !t.essential);
    if (wsTabs.length === 0) {
      const freshId = sanitizeSafeId(null, 'tab', usedTabIds);
      tabs.push({
        id: freshId,
        workspaceId: ws.id,
        title: 'Yeni Sekme',
        url: '',
        pinned: false,
        essential: false,
        folderId: null,
        muted: false,
        lastActiveAt: Date.now(),
      });
      allTabIds.add(freshId);
      ws.activeTabId = freshId;
    } else {
      const remappedActive = ws.activeTabId ? tabIdRemap.get(ws.activeTabId) ?? ws.activeTabId : null;
      const validActive =
        remappedActive &&
        (wsTabs.some((t) => t.id === remappedActive) || essentialIds.has(remappedActive));
      ws.activeTabId = validActive ? remappedActive : wsTabs[0].id;
    }

    if (ws.splitTabIds) {
      const a = tabIdRemap.get(ws.splitTabIds[0]) ?? ws.splitTabIds[0];
      const b = tabIdRemap.get(ws.splitTabIds[1]) ?? ws.splitTabIds[1];
      ws.splitTabIds = a !== b && allTabIds.has(a) && allTabIds.has(b) ? [a, b] : null;
    }
  }

  return {
    version: 2,
    updatedAt:
      typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)
        ? obj.updatedAt
        : Date.now(),
    activeWorkspaceId,
    workspaces,
    folders,
    tabs,
    bookmarks: sanitizeBookmarks(obj.bookmarks, wsIdSet, wsIdRemap, report),
    closedTabs: sanitizeClosedTabs(obj.closedTabs, allowFile, report),
    themeTemplates: sanitizeThemeTemplates(obj.themeTemplates, report),
    settings: sanitizeSettings(obj.settings),
  };
}

function sleepSync(ms: number): void {
  try {
    const buf = new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(buf, 0, 0, ms);
  } catch {
    // SharedArrayBuffer unavailable in restricted environments; retry immediately without busy-waiting
  }
}

function isTransientLockError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
}

export type FileReadResult =
  | { status: 'ok'; raw: string }
  | { status: 'missing' }
  | { status: 'unreadable'; error: unknown };

/**
 * Read a text file, waiting briefly for antivirus/backup locks to clear.
 * `unreadable` says nothing about the content, so callers must not treat the file as corrupt.
 */
export function readFileWithRetrySync(
  filePath: string,
  retryDelaysMs: readonly number[] = READ_RETRY_DELAYS_MS
): FileReadResult {
  for (let attempt = 0; ; attempt++) {
    try {
      return { status: 'ok', raw: fs.readFileSync(filePath, 'utf-8') };
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { status: 'missing' };
      if (!isTransientLockError(error) || attempt >= retryDelaysMs.length) {
        return { status: 'unreadable', error };
      }
      sleepSync(retryDelaysMs[attempt]);
    }
  }
}

/** `<file>.<label>-<timestamp>`, with a suffix when that name is already taken. */
export function asidePath(filePath: string, label: string): string {
  const base = `${filePath}.${label}-${Date.now()}`;
  let candidate = base;
  for (let n = 1; fs.existsSync(candidate); n++) candidate = `${base}-${n}`;
  return candidate;
}

export function writeFileAtomicSync(destPath: string, content: string | Uint8Array): void {
  const tmpPath = `${destPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  const fd = fs.openSync(tmpPath, 'w');
  try {
    // Unlike writeSync, writeFileSync loops until every byte is written. Bytes have no encoding.
    fs.writeFileSync(fd, content, typeof content === 'string' ? 'utf-8' : undefined);
    fs.fsyncSync(fd);
  } catch (err) {
    try {
      fs.closeSync(fd);
    } catch {
      // ignore close failure
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
  fs.closeSync(fd);

  // Retry transient Windows EPERM / EBUSY locks (e.g. Windows Defender scanning)
  const maxAttempts = 4;
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      fs.renameSync(tmpPath, destPath);
      return;
    } catch (err) {
      lastErr = err;
      if (!isTransientLockError(err)) {
        break;
      }
      sleepSync(15 * (attempt + 1));
    }
  }

  try {
    fs.unlinkSync(tmpPath);
  } catch {
    // ignore cleanup failure
  }
  throw lastErr;
}

// Names produced by writeFileAtomicSync (and the adblock cache): <file>.<pid>.<ms>[.<random>].tmp
const ORPHAN_TMP_RE = /\.\d+\.\d{13}(\.[a-z0-9]{0,4})?\.tmp$/;

/** Remove temp files left by a crash between write and rename. Run at startup, before any writer. */
function sweepOrphanedTempFiles(dir: string): void {
  try {
    for (const name of fs.readdirSync(dir)) {
      if (ORPHAN_TMP_RE.test(name)) fs.rmSync(path.join(dir, name), { force: true });
    }
  } catch (err) {
    console.warn('[StorageEngine] Could not sweep temp files:', err);
  }
}

const SNAPSHOT_NAME_RE =
  /^snap-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-[0-9a-f]+__([a-zA-Z0-9_-]+)\.json$/;

type SnapshotIndexEntry = Pick<SnapshotMeta, 'filename' | 'timestamp' | 'reason'>;

type StateFileRead =
  | {
      status: 'ok';
      state: PersistedBrowserState;
      raw: string;
      lossy: boolean;
      newerVersion: boolean;
      hadCredentials: boolean;
    }
  | { status: 'missing' | 'corrupt' | 'unreadable' };

export class StorageEngine {
  readonly dataDir: string;
  readonly statePath: string;
  readonly backupPath: string;
  readonly snapshotsDir: string;

  private saveTimer: NodeJS.Timeout | null = null;
  private maxWaitTimer: NodeJS.Timeout | null = null;
  private pendingState: PersistedBrowserState | null = null;
  private periodicTimer: NodeJS.Timeout | null = null;
  private dirtySinceLastSnapshot = false;
  private lastSnapshotAt = 0;
  private snapshotCache = new Map<string, { key: string; meta: SnapshotMeta }>();
  private corruptSnapshots = new Set<string>();
  private onSaveError?: (message: string) => void;
  private onSaveStatusChanged?: () => void;
  private lastError: string | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private failedSaves = 0;
  private lastWrittenStateRaw: string | null = null;
  /** Serialized state on disk without `updatedAt`, used to skip saves that change nothing. */
  private lastSavedBody: string | null = null;
  /** Files whose content is not safe elsewhere yet; they must be set aside before being overwritten. */
  private unpreserved = new Set<string>();
  private startupNotice: string | null = null;
  /** .bak still holds data the user cleared, so it must get the content of state.json. */
  private backupSyncPending = false;
  private failedBackupSyncs = 0;

  /**
   * `onSaveError` fires once per failure streak; `onSaveStatusChanged` fires whenever
   * `getLastSaveError()` switches between null and an error.
   */
  constructor(
    dataDir: string,
    onSaveError?: (message: string) => void,
    onSaveStatusChanged?: () => void
  ) {
    this.dataDir = dataDir;
    this.statePath = path.join(this.dataDir, 'state.json');
    this.backupPath = path.join(this.dataDir, 'state.json.bak');
    this.snapshotsDir = path.join(this.dataDir, 'snapshots');
    this.onSaveError = onSaveError;
    this.onSaveStatusChanged = onSaveStatusChanged;
    this.ensureDirs();
  }

  getLastSaveError(): string | null {
    return this.lastError;
  }

  /** Turkish message for the user when startup had to recover or could not keep everything. */
  getStartupNotice(): string | null {
    return this.startupNotice;
  }

  clearStartupNotice(): void {
    this.startupNotice = null;
  }

  private ensureDirs(): void {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.snapshotsDir, { recursive: true });
  }

  private readStateFile(filePath: string, allowFileUrls: boolean): StateFileRead {
    const file = readFileWithRetrySync(filePath);
    if (file.status === 'unreadable') {
      console.error(`[StorageEngine] Could not read ${filePath}:`, file.error);
    }
    if (file.status !== 'ok') return { status: file.status };
    try {
      const parsed = JSON.parse(file.raw);
      const report: SanitizeReport = { dropped: 0 };
      const state = sanitizeState(parsed, { allowFileUrls, report });
      if (!state) return { status: 'corrupt' };
      return {
        status: 'ok',
        state,
        raw: file.raw,
        lossy: report.dropped > 0,
        newerVersion: typeof parsed.version === 'number' && parsed.version > 2,
        hadCredentials: Boolean(report.hadCredentials),
      };
    } catch {
      return { status: 'corrupt' };
    }
  }

  private quarantineCorruptFile(filePath: string): boolean {
    try {
      if (!fs.existsSync(filePath)) return true;
      fs.renameSync(filePath, asidePath(filePath, 'corrupt'));
      return true;
    } catch (err) {
      console.error('[StorageEngine] Failed to quarantine corrupt file:', err);
      return false;
    }
  }

  /**
   * Set a file aside before its first overwrite when startup could not read or quarantine it.
   * Throws while the content cannot be preserved, so the caller must not overwrite the file.
   */
  private preserveBeforeOverwrite(filePath: string): void {
    if (!this.unpreserved.has(filePath)) return;
    if (fs.existsSync(filePath)) {
      const target = asidePath(filePath, 'recovered');
      let original: Buffer | null = null;
      try {
        original = fs.readFileSync(filePath);
      } catch {
        // still unreadable: moving the file keeps its content without reading it
      }
      if (original) writeFileAtomicSync(target, original);
      else fs.renameSync(filePath, target);
    }
    this.unpreserved.delete(filePath);
  }

  /** Keep the raw file when sanitizing could not carry everything over (newest 3 copies). */
  private keepPreSanitizeCopy(sourcePath: string, raw: string): void {
    const prefix = `${path.basename(this.statePath)}.pre-sanitize-`;
    try {
      const listCopies = () =>
        fs
          .readdirSync(this.dataDir)
          .filter((f) => f.startsWith(prefix) && !f.endsWith('.tmp'))
          .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
      const newest = listCopies()[0];
      // The same file is seen again when nothing was saved since the last launch
      if (newest && fs.readFileSync(path.join(this.dataDir, newest), 'utf-8') === raw) return;
      writeFileAtomicSync(asidePath(this.statePath, 'pre-sanitize'), raw);
      for (const old of listCopies().slice(MAX_PRE_SANITIZE_COPIES)) {
        fs.rmSync(path.join(this.dataDir, old), { force: true });
      }
    } catch (err) {
      console.error('[StorageEngine] Failed to keep the original state file:', err);
      this.unpreserved.add(sourcePath); // try again before the first overwrite
    }
  }

  /** Read state.json or .bak; anything that cannot be used is kept, never silently replaced. */
  private loadOwnFile(filePath: string): StateFileRead {
    const result = this.readStateFile(filePath, true);
    if (result.status === 'unreadable') {
      this.unpreserved.add(filePath);
    } else if (result.status === 'corrupt') {
      // Move it aside FIRST so a corrupt state.json never overwrites .bak
      if (!this.quarantineCorruptFile(filePath)) this.unpreserved.add(filePath);
    } else if (result.status === 'ok' && (result.lossy || result.newerVersion)) {
      this.keepPreSanitizeCopy(filePath, result.raw);
      this.startupNotice = result.newerVersion
        ? 'Kayıtlar daha yeni bir Orbit sürümüne ait. Orijinal dosyanın kopyası veri klasöründe saklandı.'
        : 'Bazı kayıtlar okunamadı ve atlandı. Orijinal dosyanın kopyası veri klasöründe saklandı.';
    }
    if (result.status === 'ok' && result.hadCredentials) this.backupSyncPending = true;
    return result;
  }

  loadState(): PersistedBrowserState {
    this.ensureDirs();
    sweepOrphanedTempFiles(this.dataDir);
    sweepOrphanedTempFiles(this.snapshotsDir);
    this.startupNotice = null;

    // 1. Try canonical state.json
    const primary = this.loadOwnFile(this.statePath);
    if (primary.status === 'ok') {
      this.lastWrittenStateRaw = primary.raw;
      if (!primary.lossy && !primary.newerVersion && !primary.hadCredentials) {
        this.lastSavedBody = this.serializeBody(primary.state);
      }
      this.ensureStartupSnapshot(primary.state);
      return primary.state;
    }

    // While state.json is only locked it may hold newer data than any fallback, so recover in
    // memory and leave the file alone; the first real save sets it aside (preserveBeforeOverwrite).
    const isLocked = primary.status === 'unreadable';
    const lockedPrefix = 'Kayıt dosyası şu anda okunamıyor (başka bir program kilitlemiş olabilir). ';
    const lockedSuffix = ' Orijinal dosya korunuyor.';
    const recover = (state: PersistedBrowserState, source: string): PersistedBrowserState => {
      if (!isLocked) this.saveStateImmediate(state, false);
      this.startupNotice = isLocked
        ? `${lockedPrefix}Düzeniniz ${source} açıldı.${lockedSuffix}`
        : `Kayıt dosyası okunamadı. Düzeniniz ${source} geri yüklendi.`;
      return state;
    };

    // 2. Fallback to state.json.bak
    const backup = this.loadOwnFile(this.backupPath);
    if (backup.status === 'ok') {
      return recover(backup.state, 'son yedekten');
    }

    // 3. Fallback to newest valid snapshot
    const snapshots = this.indexSnapshots();
    for (const snap of snapshots) {
      const recovered = this.readSnapshot(snap.filename);
      if (recovered) {
        const date = new Date(snap.timestamp).toLocaleString('tr-TR');
        return recover(recovered, `${date} tarihli anlık yedekten`);
      }
    }

    // 4. Brand new installation, or nothing usable is left
    const initial = createInitialState();
    if (isLocked) {
      this.startupNotice = `${lockedPrefix}Orbit varsayılan düzenle açıldı.${lockedSuffix}`;
      return initial;
    }
    if (primary.status !== 'missing' || backup.status !== 'missing' || snapshots.length > 0) {
      this.startupNotice =
        'Kayıtlar ve yedekler okunamadı. Orbit varsayılan düzenle açıldı; eski dosyalar silinmedi.';
    }
    this.saveStateImmediate(initial, false);
    this.createSnapshot(initial, 'initial');
    return initial;
  }

  private ensureStartupSnapshot(state: PersistedBrowserState): void {
    const newest = this.indexSnapshots()[0];
    if (newest) {
      this.lastSnapshotAt = newest.timestamp;
    }
    const thirtyMins = 30 * 60 * 1000;
    if (!newest || Date.now() - newest.timestamp > thirtyMins) {
      this.createSnapshot(state, 'startup');
    }
  }

  startPeriodicSnapshots(getState: () => PersistedBrowserState, intervalMs = 60 * 60 * 1000): void {
    this.stopPeriodicSnapshots();
    this.periodicTimer = setInterval(() => {
      if (!this.dirtySinceLastSnapshot) return;
      const state = getState();
      this.createSnapshot(state, 'hourly');
    }, intervalMs);
  }

  stopPeriodicSnapshots(): void {
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = null;
    }
  }

  scheduleSave(state: PersistedBrowserState): void {
    this.pendingState = state;
    this.dirtySinceLastSnapshot = true;

    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
    }
    this.saveTimer = setTimeout(() => {
      this.flushPendingSave();
    }, DEBOUNCE_MS);

    if (!this.maxWaitTimer) {
      this.maxWaitTimer = setTimeout(() => {
        this.flushPendingSave();
      }, MAX_WAIT_MS);
    }
  }

  flushPendingSave(): void {
    if (this.pendingState) {
      this.saveStateImmediate(this.pendingState);
    } else {
      this.clearSaveTimers();
      this.syncBackupIfPending();
    }
  }

  private clearSaveTimers(): void {
    for (const timer of [this.saveTimer, this.maxWaitTimer, this.retryTimer]) {
      if (timer) clearTimeout(timer);
    }
    this.saveTimer = null;
    this.maxWaitTimer = null;
    this.retryTimer = null;
  }

  private serializeBody(state: PersistedBrowserState): string {
    const { updatedAt: _updatedAt, ...content } = state;
    return JSON.stringify({ ...content, version: 2 });
  }

  private setLastError(message: string | null): void {
    const changed = (message === null) !== (this.lastError === null);
    this.lastError = message;
    if (changed) this.onSaveStatusChanged?.();
  }

  /** Copy the previous valid state.json to .bak (the cached raw string avoids a disk read and parse). */
  private refreshBackup(): void {
    if (!fs.existsSync(this.statePath)) return;
    try {
      const prevRaw = this.lastWrittenStateRaw ?? fs.readFileSync(this.statePath, 'utf-8');
      // Do not overwrite good .bak with unreadable state.json
      if (this.lastWrittenStateRaw === null) JSON.parse(prevRaw);
      this.preserveBeforeOverwrite(this.backupPath);
      writeFileAtomicSync(this.backupPath, prevRaw);
    } catch (err) {
      // A locked .bak must not keep the newest state off the disk
      console.error('[StorageEngine] Failed to refresh state.json.bak:', err);
    }
  }

  /** Give .bak the content of the saved state.json. A failed attempt stays pending and is retried. */
  private syncBackupIfPending(): void {
    if (!this.backupSyncPending || this.lastWrittenStateRaw === null) return;
    try {
      this.preserveBeforeOverwrite(this.backupPath);
      writeFileAtomicSync(this.backupPath, this.lastWrittenStateRaw);
      this.backupSyncPending = false;
      this.failedBackupSyncs = 0;
    } catch (err) {
      console.error('[StorageEngine] Failed to remove cleared data from state.json.bak:', err);
      const delay =
        SAVE_RETRY_DELAYS_MS[Math.min(this.failedBackupSyncs, SAVE_RETRY_DELAYS_MS.length - 1)];
      this.failedBackupSyncs++;
      this.retryTimer = setTimeout(() => this.flushPendingSave(), delay);
    }
  }

  /**
   * Returns true when `state` is on disk. On failure it stays pending and is retried with backoff.
   * `syncBackup`: the user cleared data, so .bak must get the new content too, not the previous one.
   */
  saveStateImmediate(
    state: PersistedBrowserState,
    copyPreviousToBak = true,
    syncBackup = false
  ): boolean {
    this.clearSaveTimers();
    this.pendingState = null;
    if (syncBackup) this.backupSyncPending = true;

    try {
      const body = this.serializeBody(state);
      // Rewriting identical content would only replace .bak with a copy of state.json
      if (body !== this.lastSavedBody || !fs.existsSync(this.statePath)) {
        this.dirtySinceLastSnapshot = true;
        this.ensureDirs();
        const serialized = `{"updatedAt":${Date.now()},${body.slice(1)}`;
        this.preserveBeforeOverwrite(this.statePath);
        // While a sync is pending .bak keeps its old content until state.json is safely written
        if (copyPreviousToBak && !this.backupSyncPending) this.refreshBackup();
        writeFileAtomicSync(this.statePath, serialized);
        this.lastWrittenStateRaw = serialized;
        this.lastSavedBody = body;
      }
      this.syncBackupIfPending();
      this.failedSaves = 0;
      this.setLastError(null);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[StorageEngine] Failed to save state atomically:', err);

      this.pendingState = state;
      const delay = SAVE_RETRY_DELAYS_MS[Math.min(this.failedSaves, SAVE_RETRY_DELAYS_MS.length - 1)];
      this.failedSaves++;
      this.retryTimer = setTimeout(() => this.flushPendingSave(), delay);

      const isNewStreak = this.lastError === null;
      this.setLastError(`Kaydetme hatası: ${msg}`);
      if (isNewStreak) this.onSaveError?.(`Kaydetme hatası: ${msg}`);
      return false;
    }
  }

  createSnapshot(state: PersistedBrowserState, reason = 'manual'): SnapshotMeta | null {
    try {
      this.ensureDirs();
      const timestamp = Date.now();
      const safeReason = reason.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 32) || 'manual';
      const d = new Date(timestamp);
      const stamp = [
        d.getFullYear(),
        String(d.getMonth() + 1).padStart(2, '0'),
        String(d.getDate()).padStart(2, '0'),
        '-',
        String(d.getHours()).padStart(2, '0'),
        String(d.getMinutes()).padStart(2, '0'),
        String(d.getSeconds()).padStart(2, '0'),
      ].join('');

      const id = `${stamp}-${crypto.randomBytes(2).toString('hex')}`;
      const filename = `snap-${id}__${safeReason}.json`;
      const filePath = path.join(this.snapshotsDir, filename);

      const payload = {
        ...state,
        version: 2,
        updatedAt: timestamp,
        _snapshotMeta: {
          id,
          timestamp,
          reason: safeReason,
        },
      };
      const serialized = JSON.stringify(payload, null, 2);
      writeFileAtomicSync(filePath, serialized);

      const meta: SnapshotMeta = {
        id,
        filename,
        timestamp,
        reason: safeReason,
        workspaceCount: state.workspaces.length,
        tabCount: state.tabs.length,
        sizeBytes: Buffer.byteLength(serialized, 'utf-8'),
        pinned: PROTECTED_REASONS.has(safeReason),
      };

      try {
        const stat = fs.statSync(filePath);
        this.snapshotCache.set(filename, { key: `${stat.mtimeMs}:${stat.size}`, meta });
      } catch {
        // non-fatal
      }

      this.dirtySinceLastSnapshot = false;
      this.lastSnapshotAt = timestamp;
      this.pruneSnapshots();
      return meta;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[StorageEngine] Failed to create snapshot:', err);
      this.onSaveError?.(`Snapshot oluşturulamadı: ${msg}`);
      return null;
    }
  }

  /**
   * Tiered retention with separate quotas so bursts never wipe critical recovery points:
   * - Critical safety snapshots (before-delete-workspace, before-restore, before-import): dedicated 15
   * - Manual user snapshots: dedicated 15
   * - Routine snapshots (startup/hourly): newest 24 + 1 per calendar day for up to 14 older days
   */
  private pruneSnapshots(): void {
    const all = this.indexSnapshots();
    const keep = new Set<string>();

    // 1. Critical safety snapshots (never evicted by manual or routine bursts)
    const criticalList = all.filter((s) => CRITICAL_PROTECTED_REASONS.has(s.reason));
    for (const s of criticalList.slice(0, MAX_CRITICAL_SNAPSHOTS)) {
      keep.add(s.filename);
    }

    // 2. Manual snapshots (dedicated quota)
    const manualList = all.filter((s) => s.reason === 'manual');
    for (const s of manualList.slice(0, MAX_MANUAL_SNAPSHOTS)) {
      keep.add(s.filename);
    }

    // 3. Routine snapshots: newest 24 + 1 per day up to 14 older days
    const routine = all.filter((s) => !PROTECTED_REASONS.has(s.reason));
    for (const s of routine.slice(0, MAX_RECENT_SNAPSHOTS)) {
      keep.add(s.filename);
    }

    const seenDays = new Set<string>();
    let dailyKept = 0;
    for (const s of routine.slice(MAX_RECENT_SNAPSHOTS)) {
      if (dailyKept >= MAX_DAILY_SNAPSHOTS) break;
      const dayKey = new Date(s.timestamp).toDateString(); // the user's day, not the UTC one
      if (!seenDays.has(dayKey)) {
        seenDays.add(dayKey);
        keep.add(s.filename);
        dailyKept++;
      }
    }

    for (const snap of all) {
      if (keep.has(snap.filename)) continue;
      try {
        fs.unlinkSync(path.join(this.snapshotsDir, snap.filename));
        this.snapshotCache.delete(snap.filename);
      } catch {
        // ignore
      }
    }

    // Remove unreadable/corrupt snapshot JSON files while skipping temporarily locked valid files
    const validFiles = new Set(all.map((s) => s.filename));
    let dirFiles: string[] = [];
    try {
      dirFiles = fs.readdirSync(this.snapshotsDir).filter((f) => f.endsWith('.json'));
    } catch {
      return;
    }
    for (const filename of dirFiles) {
      if (validFiles.has(filename)) continue;
      const fullPath = path.join(this.snapshotsDir, filename);
      let raw: string;
      try {
        raw = fs.readFileSync(fullPath, 'utf-8');
      } catch {
        // Skip OS/antivirus lock errors (e.g. EPERM/EBUSY) so valid files are never deleted
        continue;
      }
      let isCorrupt = !raw.trim();
      if (!isCorrupt) {
        try {
          JSON.parse(raw);
        } catch (err) {
          if (err instanceof SyntaxError) {
            isCorrupt = true;
          }
        }
      }
      if (isCorrupt) {
        if (this.quarantineCorruptFile(fullPath)) this.corruptSnapshots.delete(filename);
        this.snapshotCache.delete(filename);
      }
    }
  }

  private snapshotFiles(): string[] {
    this.ensureDirs();
    try {
      return fs.readdirSync(this.snapshotsDir).filter((f) => f.endsWith('.json'));
    } catch {
      return [];
    }
  }

  /**
   * Newest-first snapshot list for startup and pruning. Uses the file name, so retained snapshots
   * are not parsed; only files with an unknown name are opened. Known-corrupt and empty files are left out.
   */
  private indexSnapshots(): SnapshotIndexEntry[] {
    const entries: SnapshotIndexEntry[] = [];
    for (const filename of this.snapshotFiles()) {
      if (this.corruptSnapshots.has(filename)) continue;
      const cached = this.snapshotCache.get(filename)?.meta;
      if (cached) {
        entries.push(cached);
        continue;
      }
      const match = SNAPSHOT_NAME_RE.exec(filename);
      if (!match) {
        const meta = this.readSnapshotMeta(filename);
        if (meta) entries.push(meta);
        continue;
      }
      try {
        const stat = fs.statSync(path.join(this.snapshotsDir, filename));
        if (stat.size === 0) continue;
        const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
        const named = new Date(year, month - 1, day, hour, minute, second).getTime();
        // The name has 1 s resolution; the file time orders snapshots taken within the same second
        const withinSecond = stat.mtimeMs >= named && stat.mtimeMs < named + 1000;
        entries.push({ filename, timestamp: withinSecond ? stat.mtimeMs : named, reason: match[7] });
      } catch {
        // skip a file that disappeared or cannot be inspected
      }
    }
    return entries.sort((a, b) => b.timestamp - a.timestamp);
  }

  listSnapshots(): SnapshotMeta[] {
    const files = this.snapshotFiles();

    const activeFiles = new Set(files);
    for (const key of this.snapshotCache.keys()) {
      if (!activeFiles.has(key)) this.snapshotCache.delete(key);
    }

    return files
      .map((filename) => this.readSnapshotMeta(filename))
      .filter((meta): meta is SnapshotMeta => meta !== null)
      .sort((a, b) => b.timestamp - a.timestamp);
  }

  private readSnapshotMeta(filename: string): SnapshotMeta | null {
    const fullPath = path.join(this.snapshotsDir, filename);
    try {
      const stat = fs.statSync(fullPath);
      const cacheKey = `${stat.mtimeMs}:${stat.size}`;
      const cached = this.snapshotCache.get(filename);
      if (cached && cached.key === cacheKey) {
        return cached.meta;
      }

      const raw = JSON.parse(fs.readFileSync(fullPath, 'utf-8'));
      const reasonFromName = filename.includes('__')
        ? filename.split('__')[1].replace(/\.json$/, '')
        : 'snapshot';
      const reason = raw?._snapshotMeta?.reason || reasonFromName;
      const meta: SnapshotMeta = {
        id: raw?._snapshotMeta?.id || filename.replace(/\.json$/, ''),
        filename,
        timestamp: raw?._snapshotMeta?.timestamp || raw?.updatedAt || stat.mtimeMs,
        reason,
        workspaceCount: Array.isArray(raw?.workspaces) ? raw.workspaces.length : 0,
        tabCount: Array.isArray(raw?.tabs) ? raw.tabs.length : 0,
        sizeBytes: stat.size,
        pinned: PROTECTED_REASONS.has(reason),
      };
      this.snapshotCache.set(filename, { key: cacheKey, meta });
      return meta;
    } catch (err) {
      // The next pruning run quarantines files that are really corrupt; a locked file is only skipped
      if (err instanceof SyntaxError) this.corruptSnapshots.add(filename);
      return null;
    }
  }

  readSnapshot(filename: string): PersistedBrowserState | null {
    const safeName = path.basename(filename);
    const result = this.readStateFile(path.join(this.snapshotsDir, safeName), true);
    if (result.status === 'corrupt') this.corruptSnapshots.add(safeName);
    return result.status === 'ok' ? result.state : null;
  }

  /** Permanently delete one snapshot. The name must be exactly one that createSnapshot() produces. */
  deleteSnapshot(filename: string): boolean {
    if (typeof filename !== 'string' || path.basename(filename) !== filename) return false;
    if (!SNAPSHOT_NAME_RE.test(filename)) return false;
    try {
      fs.rmSync(path.join(this.snapshotsDir, filename), { force: true });
    } catch (err) {
      console.error('[StorageEngine] Failed to delete snapshot:', err);
      return false;
    }
    this.snapshotCache.delete(filename);
    this.corruptSnapshots.delete(filename);
    return true;
  }

  exportToFile(state: PersistedBrowserState, destPath: string): void {
    const payload = {
      ...state,
      exportedAt: Date.now(),
      app: 'Orbit Browser',
    };
    writeFileAtomicSync(destPath, JSON.stringify(payload, null, 2));
  }

  importFromFile(srcPath: string): PersistedBrowserState | null {
    try {
      if (fs.statSync(srcPath).size > MAX_IMPORT_BYTES) return null;
    } catch {
      return null;
    }
    const result = this.readStateFile(srcPath, false);
    return result.status === 'ok' ? result.state : null;
  }

  dispose(): void {
    this.stopPeriodicSnapshots();
    this.flushPendingSave(); // final attempt, also for a save that was waiting for its retry
    this.clearSaveTimers();
  }
}
