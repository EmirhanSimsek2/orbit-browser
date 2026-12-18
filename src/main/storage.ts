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
  MAX_THEME_TEMPLATES,
  normalizeAppearance,
} from '../shared/themeModel';
import { sanitizeStoredTabUrl } from './urlUtils';

const DEBOUNCE_MS = 350;
const MAX_WAIT_MS = 2000;
const MAX_RECENT_SNAPSHOTS = 24;
const MAX_DAILY_SNAPSHOTS = 14;
const MAX_CRITICAL_SNAPSHOTS = 15;
const MAX_MANUAL_SNAPSHOTS = 15;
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
const MAX_SHORTCUTS = 50;
const MAX_ADBLOCK_ALLOWLIST = 1000;
const MAX_SITE_ZOOM_FACTORS = 1000;
export const MAX_BOOKMARKS = 10000;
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
  if (/^https:\/\//i.test(trimmed) && trimmed.length <= 2048) {
    return trimmed;
  }
  // Cap inline raster data URLs so state.json & snapshots never bloat or execute SVG
  if (
    /^data:image\/(png|jpeg|webp|x-icon|vnd\.microsoft\.icon|gif|bmp);base64,/i.test(trimmed) &&
    trimmed.length <= 8192
  ) {
    return trimmed;
  }
  return undefined;
}

function sanitizeShortcuts(raw: unknown): WorkspaceShortcut[] {
  if (!Array.isArray(raw)) {
    return DEFAULT_SHORTCUTS.map((s) => ({ ...s }));
  }
  if (raw.length > MAX_SHORTCUTS) {
    console.warn(`[StorageEngine] Shortcuts array truncated from ${raw.length} to ${MAX_SHORTCUTS}`);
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
  wsIdRemap: Map<string, string>
): BookmarkItem[] {
  if (!Array.isArray(raw)) return [];
  const out: BookmarkItem[] = [];
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_BOOKMARKS) {
      console.warn(`[StorageEngine] Bookmarks truncated to ${MAX_BOOKMARKS}`);
      break;
    }
    if (!item || typeof item !== 'object') continue;
    const b = item as Partial<BookmarkItem>;
    if (typeof b.url !== 'string') continue;
    const cleanUrl = sanitizeStoredTabUrl(b.url);
    if (!cleanUrl) continue;

    let workspaceId: string | null = null;
    if (typeof b.workspaceId === 'string' && b.workspaceId) {
      const mapped = wsIdRemap.get(b.workspaceId) ?? b.workspaceId;
      if (wsIdSet.has(mapped)) {
        workspaceId = mapped;
      }
    }

    const dedupeKey = `${workspaceId ?? '*'}|${cleanUrl.replace(/\/+$/, '').toLowerCase()}`;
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

function sanitizeClosedTabs(raw: unknown): ClosedTabItem[] {
  if (!Array.isArray(raw)) return [];
  const out: ClosedTabItem[] = [];
  const seenIds = new Set<string>();
  const sliceStart = Math.max(0, raw.length - MAX_CLOSED_TABS);
  for (let i = sliceStart; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const c = item as Partial<ClosedTabItem>;
    if (typeof c.url !== 'string') continue;
    const cleanUrl = sanitizeStoredTabUrl(c.url);
    if (!cleanUrl) continue;
    const id = sanitizeSafeId(c.id, 'closed', seenIds);
    const workspaceId =
      typeof c.workspaceId === 'string' && SAFE_ID_RE.test(c.workspaceId)
        ? c.workspaceId
        : '';
    out.push({
      id,
      workspaceId,
      title: typeof c.title === 'string' && c.title.trim() ? c.title.trim().slice(0, 200) : cleanUrl,
      url: cleanUrl,
      favicon: sanitizeFavicon(c.favicon),
      pinned: Boolean(c.pinned),
      closedAt: typeof c.closedAt === 'number' && Number.isFinite(c.closedAt) ? c.closedAt : Date.now(),
    });
  }
  return out;
}

function sanitizeThemeTemplates(raw: unknown): SavedThemeTemplate[] {
  if (!Array.isArray(raw)) return [];
  const out: SavedThemeTemplate[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_THEME_TEMPLATES) break;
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

export function sanitizeState(raw: unknown): PersistedBrowserState | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.workspaces) || obj.workspaces.length === 0) return null;

  const usedWsIds = new Set<string>();
  const wsIdRemap = new Map<string, string>();
  const workspaces: Workspace[] = [];

  if (obj.workspaces.length > MAX_WORKSPACES) {
    console.warn(`[StorageEngine] Workspaces truncated from ${obj.workspaces.length} to ${MAX_WORKSPACES}`);
  }
  for (let idx = 0; idx < obj.workspaces.length && workspaces.length < MAX_WORKSPACES; idx++) {
    const w = obj.workspaces[idx] as Record<string, unknown> | null;
    if (!w || typeof w !== 'object') continue;
    // Ephemeral/incognito workspaces are RAM-only and must never persist across restarts
    if (w.ephemeral === true) continue;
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
      icon = w.icon.trim().slice(0, 8);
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
      shortcuts: sanitizeShortcuts(w.shortcuts),
      activeTabId: typeof w.activeTabId === 'string' ? w.activeTabId : null,
      splitTabIds:
        Array.isArray(w.splitTabIds) &&
        w.splitTabIds.length === 2 &&
        typeof w.splitTabIds[0] === 'string' &&
        typeof w.splitTabIds[1] === 'string'
          ? [w.splitTabIds[0], w.splitTabIds[1]]
          : null,
      splitRatio: clampNum(w.splitRatio, 0.25, 0.75, 0.5),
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
  }
  const folders: TabFolder[] = [];
  for (const item of rawFolders) {
    if (folders.length >= MAX_FOLDERS) break;
    if (!item || typeof item !== 'object') continue;
    const f = item as Record<string, unknown>;
    const rawWsId = typeof f.workspaceId === 'string' ? f.workspaceId : '';
    const mappedWsId = wsIdRemap.get(rawWsId) ?? rawWsId;
    if (!wsIdSet.has(mappedWsId)) continue;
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
  }
  const tabs: PersistedTab[] = [];

  for (const item of rawTabs) {
    if (tabs.length >= MAX_TABS) break;
    if (!item || typeof item !== 'object') continue;
    const t = item as Record<string, unknown>;
    const rawWsId = typeof t.workspaceId === 'string' ? t.workspaceId : '';
    const mappedWsId = wsIdRemap.get(rawWsId) ?? rawWsId;
    if (!wsIdSet.has(mappedWsId)) continue;

    const rawTabId = typeof t.id === 'string' ? t.id : '';
    const safeTabId = sanitizeSafeId(rawTabId, 'tab', usedTabIds);
    if (rawTabId && !tabIdRemap.has(rawTabId)) {
      tabIdRemap.set(rawTabId, safeTabId);
    }

    const cleanUrl = sanitizeStoredTabUrl(t.url);
    const title =
      typeof t.title === 'string' && t.title.trim()
        ? t.title.trim().slice(0, 200)
        : cleanUrl
          ? cleanUrl
          : 'Yeni Sekme';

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
    bookmarks: sanitizeBookmarks(obj.bookmarks, wsIdSet, wsIdRemap),
    closedTabs: sanitizeClosedTabs(obj.closedTabs),
    themeTemplates: sanitizeThemeTemplates(obj.themeTemplates),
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

export function writeFileAtomicSync(destPath: string, content: string): void {
  const tmpPath = `${destPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeSync(fd, content, 0, 'utf-8');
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
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'EPERM' && code !== 'EBUSY') {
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
  private onSaveError?: (message: string) => void;
  private lastError: string | null = null;
  private lastWrittenStateRaw: string | null = null;

  constructor(dataDir: string, onSaveError?: (message: string) => void) {
    this.dataDir = dataDir;
    this.statePath = path.join(this.dataDir, 'state.json');
    this.backupPath = path.join(this.dataDir, 'state.json.bak');
    this.snapshotsDir = path.join(this.dataDir, 'snapshots');
    this.onSaveError = onSaveError;
    this.ensureDirs();
  }

  getLastSaveError(): string | null {
    return this.lastError;
  }

  private ensureDirs(): void {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.snapshotsDir, { recursive: true });
  }

  private tryReadJson(filePath: string): PersistedBrowserState | null {
    return this.tryReadJsonWithRaw(filePath).state;
  }

  private tryReadJsonWithRaw(filePath: string): { state: PersistedBrowserState | null; raw: string | null } {
    try {
      if (!fs.existsSync(filePath)) return { state: null, raw: null };
      const raw = fs.readFileSync(filePath, 'utf-8');
      if (!raw.trim()) return { state: null, raw: null };
      const parsed = JSON.parse(raw);
      const state = sanitizeState(parsed);
      return { state, raw: state ? raw : null };
    } catch {
      return { state: null, raw: null };
    }
  }

  private quarantineCorruptFile(filePath: string): void {
    try {
      if (!fs.existsSync(filePath)) return;
      const quarantinePath = `${filePath}.corrupt-${Date.now()}`;
      fs.renameSync(filePath, quarantinePath);
    } catch (err) {
      console.error('[StorageEngine] Failed to quarantine corrupt file:', err);
    }
  }

  loadState(): PersistedBrowserState {
    this.ensureDirs();

    // 1. Try canonical state.json
    const primary = this.tryReadJsonWithRaw(this.statePath);
    if (primary.state) {
      this.lastWrittenStateRaw = primary.raw;
      this.ensureStartupSnapshot(primary.state);
      return primary.state;
    }

    // IMPORTANT: If state.json existed but was corrupt, move it aside FIRST so it NEVER overwrites .bak!
    if (fs.existsSync(this.statePath)) {
      this.quarantineCorruptFile(this.statePath);
    }

    // 2. Fallback to state.json.bak
    const fallback = this.tryReadJson(this.backupPath);
    if (fallback) {
      this.saveStateImmediate(fallback, false);
      return fallback;
    }

    // 3. Fallback to newest valid snapshot
    const snapshots = this.listSnapshots();
    for (const snap of snapshots) {
      const recovered = this.tryReadJson(path.join(this.snapshotsDir, snap.filename));
      if (recovered) {
        this.saveStateImmediate(recovered, false);
        return recovered;
      }
    }

    // 4. Brand new installation
    const initial = createInitialState();
    this.saveStateImmediate(initial, false);
    this.createSnapshot(initial, 'initial');
    return initial;
  }

  private ensureStartupSnapshot(state: PersistedBrowserState): void {
    const snapshots = this.listSnapshots();
    const newest = snapshots[0];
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
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.maxWaitTimer) {
      clearTimeout(this.maxWaitTimer);
      this.maxWaitTimer = null;
    }
    if (this.pendingState) {
      const toSave = this.pendingState;
      this.pendingState = null;
      this.saveStateImmediate(toSave);
    }
  }

  saveStateImmediate(state: PersistedBrowserState, copyPreviousToBak = true): boolean {
    this.ensureDirs();
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.maxWaitTimer) {
      clearTimeout(this.maxWaitTimer);
      this.maxWaitTimer = null;
    }
    this.pendingState = null;
    this.dirtySinceLastSnapshot = true;

    const payload: PersistedBrowserState = {
      ...state,
      version: 2,
      updatedAt: Date.now(),
    };
    const serialized = JSON.stringify(payload, null, 2);

    try {
      // Copy previous valid state.json -> .bak (reuse cached raw string to avoid redundant disk read+parse)
      if (copyPreviousToBak && fs.existsSync(this.statePath)) {
        if (this.lastWrittenStateRaw !== null) {
          writeFileAtomicSync(this.backupPath, this.lastWrittenStateRaw);
        } else {
          try {
            const prevRaw = fs.readFileSync(this.statePath, 'utf-8');
            JSON.parse(prevRaw);
            writeFileAtomicSync(this.backupPath, prevRaw);
          } catch {
            // Do not overwrite good .bak with unreadable state.json
          }
        }
      }

      writeFileAtomicSync(this.statePath, serialized);
      this.lastWrittenStateRaw = serialized;
      this.lastError = null;
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = `Kaydetme hatası: ${msg}`;
      console.error('[StorageEngine] Failed to save state atomically:', err);
      this.onSaveError?.(this.lastError);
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
    const all = this.listSnapshots();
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
      const dayKey = new Date(s.timestamp).toISOString().slice(0, 10);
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
        this.quarantineCorruptFile(fullPath);
        this.snapshotCache.delete(filename);
      }
    }
  }

  listSnapshots(): SnapshotMeta[] {
    this.ensureDirs();
    let files: string[] = [];
    try {
      files = fs.readdirSync(this.snapshotsDir).filter((f) => f.endsWith('.json'));
    } catch {
      return [];
    }

    const activeFiles = new Set(files);
    for (const key of this.snapshotCache.keys()) {
      if (!activeFiles.has(key)) this.snapshotCache.delete(key);
    }

    const metas: SnapshotMeta[] = [];
    for (const filename of files) {
      const fullPath = path.join(this.snapshotsDir, filename);
      try {
        const stat = fs.statSync(fullPath);
        const cacheKey = `${stat.mtimeMs}:${stat.size}`;
        const cached = this.snapshotCache.get(filename);
        if (cached && cached.key === cacheKey) {
          metas.push(cached.meta);
          continue;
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
        metas.push(meta);
      } catch {
        // skip unreadable
      }
    }

    return metas.sort((a, b) => b.timestamp - a.timestamp);
  }

  readSnapshot(filename: string): PersistedBrowserState | null {
    const safeName = path.basename(filename);
    return this.tryReadJson(path.join(this.snapshotsDir, safeName));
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
    return this.tryReadJson(srcPath);
  }

  dispose(): void {
    this.stopPeriodicSnapshots();
    this.flushPendingSave();
  }
}
