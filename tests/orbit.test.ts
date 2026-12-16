import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Input } from 'electron';
import {
  extractHostname,
  isAllowedExternalScheme,
  isSafeExternalProtocol,
  resolveUserNavigation,
  sanitizePageUrl,
  sanitizeStoredTabUrl,
} from '../src/main/urlUtils';
import {
  createInitialState,
  sanitizeSettings,
  sanitizeState,
  StorageEngine,
} from '../src/main/storage';
import { routeKeyboardInput, type ShortcutHandlers } from '../src/main/shortcutRouter';
import { contrastRatio, deriveReadableText, normalizeAppearance } from '../src/shared/themeModel';
import { HistoryStore } from '../src/main/historyStore';
import { buildMergedSuggestions, fetchRemoteSearchSuggestions } from '../src/main/suggestions';
import {
  buildChromeUserAgent,
  isTabEligibleForAutoSleep,
  isTrustedAuthPopupUrl,
} from '../src/main/tabPolicy';
import {
  parseBookmarksContent,
  parseChromiumBookmarksJson,
  parseNetscapeBookmarksHtml,
} from '../src/main/bookmarksImport';
import { AdblockEngine } from '../src/main/adblockEngine';
import { FiltersEngine } from '@ghostery/adblocker';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-test-'));
}

test('URL security: page-originated URLs allow only http/https and block file:// & javascript:', () => {
  assert.equal(sanitizePageUrl('https://example.com/path?a=1'), 'https://example.com/path?a=1');
  assert.equal(sanitizePageUrl('http://localhost:3000'), 'http://localhost:3000/');
  assert.equal(sanitizePageUrl('file:///C:/Windows/win.ini'), null);
  assert.equal(sanitizePageUrl('javascript:alert(1)'), null);
  assert.equal(sanitizePageUrl('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(sanitizePageUrl('mailto:test@example.com'), null);
  assert.equal(isSafeExternalProtocol('mailto:test@example.com'), true);
  assert.equal(isSafeExternalProtocol('tel:+905551112233'), true);
  assert.equal(isSafeExternalProtocol('file:///C:/secret.txt'), false);
});

test('URL normalization: Turkish IDN, host:port, query strings, external protocols, search fallback', () => {
  const idn = resolveUserNavigation('çiçek.com.tr', 'google');
  assert.equal(idn.kind, 'web');
  if (idn.kind === 'web') assert.match(idn.url, /^https:\/\/xn--/);

  const withQuery = resolveUserNavigation('example.com?q=hello&x=1', 'google');
  assert.equal(withQuery.kind, 'web');
  if (withQuery.kind === 'web') assert.equal(withQuery.url, 'https://example.com/?q=hello&x=1');

  const hostPort = resolveUserNavigation('devbox:8080/status', 'google');
  assert.equal(hostPort.kind, 'web');
  if (hostPort.kind === 'web') assert.equal(hostPort.url, 'http://devbox:8080/status');

  const mailto = resolveUserNavigation('mailto:info@example.com', 'google');
  assert.equal(mailto.kind, 'external');

  const jsBlocked = resolveUserNavigation('javascript:alert(1)', 'google');
  assert.equal(jsBlocked.kind, 'blocked');

  const search = resolveUserNavigation('orbit tarayıcı', 'duckduckgo');
  assert.equal(search.kind, 'web');
  if (search.kind === 'web') assert.match(search.url, /^https:\/\/duckduckgo\.com\/\?q=/);

  assert.equal(sanitizeStoredTabUrl('file:///C:/Windows/win.ini'), '');
  assert.equal(extractHostname('https://Sub.Example.COM/a'), 'sub.example.com');
});

test('Storage durability: corrupt state.json is quarantined and .bak is preserved cleanly', () => {
  const dir = makeTempDir();
  try {
    const engine = new StorageEngine(dir);
    const initial = engine.loadState();
    initial.workspaces[0].name = 'Kurtarılacak Alan';
    engine.saveStateImmediate(initial);

    // Save a second time so .bak holds valid previous state
    initial.workspaces[0].name = 'En Güncel Alan';
    engine.saveStateImmediate(initial);

    // Corrupt primary state.json
    fs.writeFileSync(engine.statePath, '{ broken json !!!', 'utf-8');

    const engine2 = new StorageEngine(dir);
    const recovered = engine2.loadState();

    // Must recover from .bak, NOT reset to fresh defaults
    assert.equal(recovered.workspaces[0].name, 'Kurtarılacak Alan');

    // Corrupt file must have been moved aside to state.json.corrupt-*
    const files = fs.readdirSync(dir);
    assert.ok(files.some((f) => f.startsWith('state.json.corrupt-')));

    // .bak must STILL be valid JSON (never overwritten with corrupt content)
    const bakRaw = fs.readFileSync(engine2.backupPath, 'utf-8');
    assert.doesNotThrow(() => JSON.parse(bakRaw));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Storage durability: tiered retention protects before-delete snapshots during routine bursts', () => {
  const dir = makeTempDir();
  try {
    const engine = new StorageEngine(dir);
    const state = engine.loadState();

    const protectedSnap = engine.createSnapshot(state, 'before-delete-workspace');
    assert.ok(protectedSnap);
    assert.equal(protectedSnap.pinned, true);

    // Burst 20 manual snapshots + 26 hourly snapshots; separate quotas must keep before-delete safe!
    for (let i = 0; i < 20; i++) {
      engine.createSnapshot(state, 'manual');
    }
    for (let i = 0; i < 26; i++) {
      engine.createSnapshot(state, 'hourly');
    }

    const list = engine.listSnapshots();
    assert.ok(
      list.some((s) => s.filename === protectedSnap.filename),
      'Critical before-delete snapshot must survive both manual and hourly bursts'
    );
    assert.equal(
      list.filter((s) => s.reason === 'manual').length,
      15,
      'Manual snapshots keep their own dedicated 15-item quota'
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Storage sanitization: strips file:// URLs, oversized data favicons, and deduplicates unsafe IDs', () => {
  const crafted = {
    version: 2,
    activeWorkspaceId: '../../evil',
    workspaces: [
      { id: '../../evil', name: 'Bad ID', isolated: true },
      { id: '../../evil', name: 'Duplicate ID', isolated: true },
    ],
    tabs: [
      {
        id: 'dup',
        workspaceId: '../../evil',
        title: 'Evil File',
        url: 'file:///C:/Windows/System32/cmd.exe',
        favicon: 'data:image/png;base64,' + 'A'.repeat(20_000),
      },
      {
        id: 'dup',
        workspaceId: '../../evil',
        title: 'Good Tab',
        url: 'https://github.com',
      },
    ],
    settings: {
      sidebarWidth: 99999,
      autoSleepMinutes: -50,
      searchEngine: 'invalid-engine',
    },
  };

  const clean = sanitizeState(crafted);
  assert.ok(clean);
  assert.equal(clean.workspaces.length, 2);
  assert.notEqual(clean.workspaces[0].id, clean.workspaces[1].id);
  assert.match(clean.workspaces[0].id, /^[a-zA-Z0-9_-]{2,48}$/);

  const evilTab = clean.tabs.find((t) => t.title === 'Evil File');
  assert.ok(evilTab);
  assert.equal(evilTab.url, '');
  assert.equal(evilTab.favicon, undefined);

  assert.equal(clean.settings.sidebarWidth, 420);
  assert.equal(clean.settings.autoSleepMinutes, 0);
  assert.equal(clean.settings.searchEngine, 'google');
});

test('Shortcut router: Turkish Q compatibility, no Ctrl+B hijack, no Ctrl+W auto-repeat', () => {
  let closeCalls = 0;
  let sidebarCalls = 0;
  let wsSwitches = 0;
  let paletteCalls = 0;
  const zooms: Array<'in' | 'out' | 'reset'> = [];

  const handlers: ShortcutHandlers = {
    newTab: () => {},
    closeActiveTab: () => closeCalls++,
    reopenClosedTab: () => {},
    focusAddress: () => {},
    openCommandPalette: () => paletteCalls++,
    openFind: () => {},
    openHistory: () => {},
    openDownloads: () => {},
    openBookmarks: () => {},
    toggleBookmark: () => {},
    newEphemeralWorkspace: () => {},
    reloadActiveTab: () => {},
    printPage: () => {},
    toggleSidebar: () => sidebarCalls++,
    switchWorkspaceByIndex: () => wsSwitches++,
    cycleTab: () => {},
    goBack: () => {},
    goForward: () => {},
    zoom: (action) => zooms.push(action),
    toggleDevTools: () => {},
  };

  const makeKey = (partial: Partial<Input>): Input =>
    ({
      type: 'keyDown',
      key: '',
      code: '',
      isAutoRepeat: false,
      isComposing: false,
      shift: false,
      control: false,
      alt: false,
      meta: false,
      location: 0,
      modifiers: [],
      ...partial,
    }) as Input;

  // Ctrl+B must NOT be intercepted on web pages (Google Docs / Notion bold)
  assert.equal(routeKeyboardInput(makeKey({ control: true, key: 'b' }), 'page', handlers), false);

  // Turkish Q friendly sidebar toggles: Alt+S and Ctrl+Shift+B (plus Ctrl+\ on US)
  assert.equal(routeKeyboardInput(makeKey({ alt: true, key: 's' }), 'page', handlers), true);
  assert.equal(routeKeyboardInput(makeKey({ control: true, shift: true, key: 'B' }), 'page', handlers), true);
  assert.equal(routeKeyboardInput(makeKey({ control: true, key: '\\' }), 'page', handlers), true);
  assert.equal(sidebarCalls, 3);

  // Turkish Q Zoom: Shift+'+' (Shift+4), Shift+'=' (Shift+0), NumpadAdd, and '-'
  assert.equal(routeKeyboardInput(makeKey({ control: true, shift: true, key: '+' }), 'page', handlers), true);
  assert.equal(routeKeyboardInput(makeKey({ control: true, shift: true, key: '=' }), 'page', handlers), true);
  assert.equal(routeKeyboardInput(makeKey({ control: true, code: 'NumpadAdd', key: '+' }), 'page', handlers), true);
  assert.equal(routeKeyboardInput(makeKey({ control: true, key: '-' }), 'page', handlers), true);
  assert.equal(routeKeyboardInput(makeKey({ control: true, key: '0' }), 'page', handlers), true);
  assert.deepEqual(zooms, ['in', 'in', 'in', 'out', 'reset']);

  // Held Ctrl+W auto-repeat must NOT close extra tabs
  routeKeyboardInput(makeKey({ control: true, key: 'w', isAutoRepeat: false }), 'page', handlers);
  routeKeyboardInput(makeKey({ control: true, key: 'w', isAutoRepeat: true }), 'page', handlers);
  assert.equal(closeCalls, 1);

  // Ctrl+K opens Command Palette
  assert.equal(routeKeyboardInput(makeKey({ control: true, key: 'k' }), 'page', handlers), true);
  assert.equal(paletteCalls, 1);

  // Ctrl+1 does not steal from page, Alt+1 works everywhere
  assert.equal(routeKeyboardInput(makeKey({ control: true, key: '1' }), 'page', handlers), false);
  assert.equal(routeKeyboardInput(makeKey({ alt: true, key: '1' }), 'page', handlers), true);
  assert.equal(wsSwitches, 1);
});

test('Theme model: WCAG AA contrast derivation and appearance clamping', () => {
  // Mismatched dark background + light cream card must still yield >= 4.5 contrast
  const derived = deriveReadableText('#0f0f0f', '#faf7f3');
  assert.ok(derived && derived.paper);
  assert.ok(contrastRatio(derived.paper, derived.ink) >= 4.5);

  const norm = normalizeAppearance({
    palette: 'nonexistent',
    mode: 'bogus',
    customTheme: {
      enabled: true,
      ambientOpacity: 999,
      glassOpacity: 5,
      bg: 'not-a-hex',
      stops: [{ color: '#10b981', x: 500, y: -20 }],
    },
  });
  assert.equal(norm.palette, 'youtube');
  assert.equal(norm.mode, 'dark');
  assert.equal(norm.customTheme.ambientOpacity, 100);
  assert.equal(norm.customTheme.glassOpacity, 25);
  assert.equal(norm.customTheme.bg, null);
  assert.equal(norm.customTheme.stops[0].x, 100);
  assert.equal(norm.customTheme.stops[0].y, 0);
});

test('HistoryStore: isolates history per workspace scope and ranks prefix/frecency matches', () => {
  const dir = makeTempDir();
  try {
    const store = new HistoryStore(dir);
    store.recordVisit('ws-personal', 'https://www.youtube.com/watch?v=1', 'YouTube Video');
    store.recordVisit('ws-personal', 'https://www.youtube.com', 'YouTube');
    store.recordVisit('ws-personal', 'https://www.youtube.com', 'YouTube');
    store.recordVisit('ws-work', 'https://internal.company.com', 'Work Portal');

    const personalHits = store.query('ws-personal', 'you');
    assert.equal(personalHits.length, 2);
    assert.ok(personalHits.every((h) => h.scope === 'ws-personal'));

    // Work history must NEVER leak into personal scope
    assert.equal(store.query('ws-personal', 'company').length, 0);
    assert.equal(store.query('ws-work', 'company').length, 1);

    store.clearScope('ws-personal');
    assert.equal(store.query('ws-personal', '').length, 0);
    assert.equal(store.query('ws-work', '').length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Suggestions: skips remote fetch for explicit URLs and merges tabs, history, and search cleanly', async () => {
  let fetched = false;
  const mockFetcher = async () => {
    fetched = true;
    return { ok: true, json: async () => ['öneri', ['öneri sistemi', 'öneri örnekleri']] };
  };

  // Explicit URL must NOT trigger remote search engine request
  const urlRes = await fetchRemoteSearchSuggestions('https://example.com', 'google', mockFetcher);
  assert.deepEqual(urlRes, []);
  assert.equal(fetched, false);

  // Normal search phrase fetches and parses OpenSearch response
  const searchRes = await fetchRemoteSearchSuggestions('öneri', 'google', mockFetcher);
  assert.equal(fetched, true);
  assert.deepEqual(searchRes, ['öneri sistemi', 'öneri örnekleri']);

  const initial = createInitialState();
  const ws = initial.workspaces[0];
  const merged = buildMergedSuggestions({
    query: 'you',
    workspace: ws,
    workspaceTabs: [
      {
        id: 'tab-yt',
        workspaceId: ws.id,
        title: 'YouTube',
        url: 'https://www.youtube.com',
        pinned: false,
        muted: false,
        lastActiveAt: Date.now(),
        sleeping: false,
        loading: false,
        canGoBack: false,
        canGoForward: false,
        audible: false,
        zoomFactor: 1,
      },
    ],
    activeTabId: 'tab-other',
    historyMatches: [
      {
        scope: ws.id,
        url: 'https://www.youtube.com',
        title: 'YouTube',
        visitCount: 5,
        lastVisitedAt: Date.now(),
      },
      {
        scope: ws.id,
        url: 'https://www.youtube.com/feed/subscriptions',
        title: 'Abonelikler - YouTube',
        visitCount: 2,
        lastVisitedAt: Date.now(),
      },
    ],
    remoteQueries: ['youtube studio', 'youtube music'],
  });

  // Open tab appears first, duplicate history URL is deduped, second history + search suggestions follow
  assert.equal(merged[0].kind, 'tab');
  assert.ok(merged.some((m) => m.kind === 'history' && m.url?.includes('subscriptions')));
  assert.ok(merged.some((m) => m.kind === 'search' && m.query === 'youtube studio'));
});

test('Storage sanitization: validates Essentials, Tab Folders, Split View pairs/ratios, and Auto-Hide', () => {
  const raw = {
    version: 2,
    activeWorkspaceId: 'ws-a',
    workspaces: [
      {
        id: 'ws-a',
        name: 'İş',
        isolated: true,
        activeTabId: 'tab-ess',
        splitTabIds: ['tab-1', 'tab-2'],
        splitRatio: 0.99, // out of 0.25..0.75 range
      },
    ],
    folders: [
      { id: 'fld-1', workspaceId: 'ws-a', name: 'Dokümanlar', collapsed: true },
      { id: 'fld-orphan', workspaceId: 'ws-missing', name: 'Orphan', collapsed: false },
    ],
    tabs: [
      {
        id: 'tab-ess',
        workspaceId: 'ws-a',
        title: 'Spotify',
        url: 'https://open.spotify.com',
        essential: true,
        pinned: true, // essential cannot also be pinned
        folderId: 'fld-1', // essential cannot be in a folder
      },
      {
        id: 'tab-1',
        workspaceId: 'ws-a',
        title: 'Docs',
        url: 'https://developer.mozilla.org',
        folderId: 'fld-1',
      },
      {
        id: 'tab-2',
        workspaceId: 'ws-a',
        title: 'GitHub',
        url: 'https://github.com',
        folderId: 'fld-missing',
      },
    ],
    settings: {
      sidebarAutoHide: true,
    },
  };

  const clean = sanitizeState(raw);
  assert.ok(clean);
  assert.equal(clean.folders.length, 1);
  assert.equal(clean.folders[0].name, 'Dokümanlar');
  assert.equal(clean.settings.sidebarAutoHide, true);
  assert.equal(clean.workspaces[0].splitRatio, 0.75);
  assert.deepEqual(clean.workspaces[0].splitTabIds, ['tab-1', 'tab-2']);
  assert.equal(clean.workspaces[0].activeTabId, 'tab-ess');

  const ess = clean.tabs.find((t) => t.id === 'tab-ess');
  assert.ok(ess);
  assert.equal(ess.essential, true);
  assert.equal(ess.pinned, false);
  assert.equal(ess.folderId, null);

  const t1 = clean.tabs.find((t) => t.id === 'tab-1');
  const t2 = clean.tabs.find((t) => t.id === 'tab-2');
  assert.equal(t1?.folderId, 'fld-1');
  assert.equal(t2?.folderId, null);
});

test('User-Agent & external scheme policy: dynamic Chrome major UA and allowlisted schemes', () => {
  assert.match(buildChromeUserAgent('138.0.7204.49'), /Chrome\/138\.0\.0\.0/);
  assert.match(buildChromeUserAgent(''), /Chrome\/134\.0\.0\.0/);

  assert.equal(isAllowedExternalScheme('mailto:user@example.com'), true);
  assert.equal(isAllowedExternalScheme('slack://open'), true);
  assert.equal(isAllowedExternalScheme('ms-msdt:/id'), false);
  assert.equal(isAllowedExternalScheme('file:///C:/Windows/win.ini'), false);
  assert.equal(isAllowedExternalScheme('javascript:alert(1)'), false);
});

test('Tab hibernation & OAuth popup policy: exempts Essentials and allows generic HTTPS SSO popups', () => {
  const protectedTabIds = new Set(['tab-active', 'tab-split-right']);
  assert.equal(
    isTabEligibleForAutoSleep(
      { id: 'tab-ess', url: 'https://mail.google.com', pinned: false, essential: true },
      { protectedTabIds, hasLiveView: true, isMediaProtected: false }
    ),
    false
  );
  assert.equal(
    isTabEligibleForAutoSleep(
      { id: 'tab-pin', url: 'https://github.com', pinned: true, essential: false },
      { protectedTabIds, hasLiveView: true, isMediaProtected: false }
    ),
    false
  );
  assert.equal(
    isTabEligibleForAutoSleep(
      { id: 'tab-split-right', url: 'https://docs.rs', pinned: false, essential: false },
      { protectedTabIds, hasLiveView: true, isMediaProtected: false }
    ),
    false
  );
  assert.equal(
    isTabEligibleForAutoSleep(
      { id: 'tab-media', url: 'https://meet.google.com', pinned: false, essential: false },
      { protectedTabIds, hasLiveView: true, isMediaProtected: true }
    ),
    false
  );
  assert.equal(
    isTabEligibleForAutoSleep(
      { id: 'tab-normal', url: 'https://example.com', pinned: false, essential: false },
      { protectedTabIds, hasLiveView: true, isMediaProtected: false }
    ),
    true
  );

  assert.equal(isTrustedAuthPopupUrl('https://accounts.google.com/o/oauth2/auth', 'new-window'), true);
  assert.equal(isTrustedAuthPopupUrl('https://sso.company.com/saml', 'new-window'), true);
  assert.equal(isTrustedAuthPopupUrl('https://example.com/oauth/authorize', 'new-window'), true);
  assert.equal(isTrustedAuthPopupUrl('http://localhost:3000/auth/callback', 'new-window'), true);
  assert.equal(isTrustedAuthPopupUrl('http://evil.com/oauth/authorize', 'new-window'), false);
  assert.equal(isTrustedAuthPopupUrl('https://example.com/article', 'new-window'), false);
  assert.equal(isTrustedAuthPopupUrl('https://accounts.google.com/o/oauth2/auth', 'foreground-tab'), false);
});

test('Storage scale & closedTabs: preserves >500 tabs / >30 workspaces / >120 folders and sanitizes closedTabs', () => {
  const workspaces = Array.from({ length: 35 }, (_, i) => ({
    id: `ws-${i}`,
    name: `Alan ${i}`,
    isolated: true,
    activeTabId: `tab-${i}-0`,
  }));
  const folders = Array.from({ length: 130 }, (_, i) => ({
    id: `fld-${i}`,
    workspaceId: `ws-${i % 35}`,
    name: `Klasör ${i}`,
    collapsed: false,
  }));
  const tabs = Array.from({ length: 650 }, (_, i) => ({
    id: `tab-${i}`,
    workspaceId: `ws-${i % 35}`,
    title: `Sekme ${i}`,
    url: `https://example.com/${i}`,
  }));

  const clean = sanitizeState({
    version: 2,
    activeWorkspaceId: 'ws-0',
    workspaces,
    folders,
    tabs,
    closedTabs: [
      { id: 'c1', workspaceId: 'ws-0', title: 'Bad', url: 'file:///C:/secret.txt', closedAt: 100 },
      { id: 'c2', workspaceId: 'ws-0', title: 'Good', url: 'https://orbit.dev', pinned: true, closedAt: 200 },
    ],
  });

  assert.ok(clean);
  assert.equal(clean.workspaces.length, 35);
  assert.equal(clean.folders.length, 130);
  assert.equal(clean.tabs.length, 650);
  assert.equal(clean.closedTabs?.length, 1);
  assert.equal(clean.closedTabs?.[0].url, 'https://orbit.dev/');
  assert.equal(clean.closedTabs?.[0].pinned, true);

  const validSettings = sanitizeSettings({
    sidebarWidth: 999,
    autoSleepMinutes: -10,
    searchEngine: 'bogus',
    adBlockAllowlist: ['  Example.COM ', 'bad host', 'example.com'],
  });
  assert.equal(validSettings.sidebarWidth, 420);
  assert.equal(validSettings.autoSleepMinutes, 0);
  assert.equal(validSettings.searchEngine, 'google');
  assert.deepEqual(validSettings.adBlockAllowlist, ['example.com']);
});

test('Shortcut router & suggestions privacy: hard reload, print, history/downloads, Perplexity privacy', async () => {
  const reloads: Array<boolean> = [];
  let prints = 0;
  let histories = 0;
  let downloads = 0;

  const handlers: ShortcutHandlers = {
    newTab: () => {},
    closeActiveTab: () => {},
    reopenClosedTab: () => {},
    focusAddress: () => {},
    openCommandPalette: () => {},
    openFind: () => {},
    openHistory: () => histories++,
    openDownloads: () => downloads++,
    openBookmarks: () => {},
    toggleBookmark: () => {},
    newEphemeralWorkspace: () => {},
    reloadActiveTab: (ignoreCache) => reloads.push(Boolean(ignoreCache)),
    printPage: () => prints++,
    toggleSidebar: () => {},
    switchWorkspaceByIndex: () => {},
    cycleTab: () => {},
    goBack: () => {},
    goForward: () => {},
    zoom: () => {},
    toggleDevTools: () => {},
  };

  const makeKey = (partial: Partial<Input>): Input =>
    ({
      type: 'keyDown',
      key: '',
      code: '',
      isAutoRepeat: false,
      isComposing: false,
      shift: false,
      control: false,
      alt: false,
      meta: false,
      location: 0,
      modifiers: [],
      ...partial,
    }) as Input;

  assert.equal(routeKeyboardInput(makeKey({ control: true, key: 'r' }), 'page', handlers), true);
  assert.equal(routeKeyboardInput(makeKey({ control: true, shift: true, key: 'R' }), 'page', handlers), true);
  assert.equal(routeKeyboardInput(makeKey({ key: 'F5' }), 'page', handlers), true);
  assert.equal(routeKeyboardInput(makeKey({ control: true, key: 'F5' }), 'page', handlers), true);
  assert.deepEqual(reloads, [false, true, false, true]);

  assert.equal(routeKeyboardInput(makeKey({ control: true, key: 'p' }), 'page', handlers), true);
  assert.equal(routeKeyboardInput(makeKey({ control: true, key: 'h' }), 'page', handlers), true);
  assert.equal(routeKeyboardInput(makeKey({ control: true, key: 'j' }), 'page', handlers), true);
  assert.equal(prints, 1);
  assert.equal(histories, 1);
  assert.equal(downloads, 1);

  let fetchedForPerplexity = false;
  const pplxRes = await fetchRemoteSearchSuggestions('yapay zeka', 'perplexity', async () => {
    fetchedForPerplexity = true;
    return { ok: true, json: async () => [] };
  });
  assert.deepEqual(pplxRes, []);
  assert.equal(fetchedForPerplexity, false);
});

test('Bookmarks import: parses Chromium JSON & Netscape HTML securely and deduplicates URLs', () => {
  const chromeJson = JSON.stringify({
    roots: {
      bookmark_bar: {
        children: [
          { type: 'url', name: 'GitHub', url: 'https://github.com/' },
          { type: 'url', name: 'Bad JS', url: 'javascript:alert(1)' },
          {
            type: 'folder',
            name: 'Geliştirme',
            children: [
              { type: 'url', name: 'MDN', url: 'https://developer.mozilla.org/en-US/' },
              { type: 'url', name: 'Local File', url: 'file:///C:/Windows/win.ini' },
            ],
          },
        ],
      },
    },
  });

  const parsedJson = parseChromiumBookmarksJson(chromeJson);
  assert.equal(parsedJson.length, 2);
  assert.equal(parsedJson[0].title, 'GitHub');
  assert.equal(parsedJson[1].folder, 'Geliştirme');

  const html = `
    <DL><p>
      <DT><H3>Okuma &amp; Araştırma</H3>
      <DL><p>
        <DT><A HREF="https://news.ycombinator.com">Hacker&#39;s News</A>
        <DT><A HREF="https://news.ycombinator.com/">Duplicate</A>
        <DT><A HREF="javascript:void(0)">Evil</A>
      </DL><p>
    </DL><p>
  `;
  const parsedHtml = parseNetscapeBookmarksHtml(html);
  assert.equal(parsedHtml.length, 2);
  assert.equal(parsedHtml[0].folder, 'Okuma & Araştırma');
  assert.equal(parsedHtml[0].title, "Hacker's News");

  const deduped = parseBookmarksContent(html);
  assert.equal(deduped.length, 1);
});

test('Bookmarks & ephemeral sanitization: keeps valid bookmarks and strips ephemeral workspaces', () => {
  const raw = {
    version: 2,
    activeWorkspaceId: 'ws-ephem',
    workspaces: [
      { id: 'ws-main', name: 'Ana', isolated: true, activeTabId: 't1' },
      { id: 'ws-ephem', name: 'Gizli', isolated: true, ephemeral: true, activeTabId: 't2' },
    ],
    tabs: [
      { id: 't1', workspaceId: 'ws-main', title: 'Ana', url: 'https://example.com' },
      { id: 't2', workspaceId: 'ws-ephem', title: 'Gizli', url: 'https://secret.example.com' },
    ],
    bookmarks: [
      { id: 'b1', workspaceId: null, title: 'Docs', url: 'https://docs.rs' },
      { id: 'b2', workspaceId: null, title: 'Dup', url: 'https://docs.rs/' },
      { id: 'b3', workspaceId: 'ws-main', title: 'Evil', url: 'file:///C:/secret.txt' },
    ],
  };

  const clean = sanitizeState(raw);
  assert.ok(clean);
  assert.equal(clean.workspaces.length, 1);
  assert.equal(clean.workspaces[0].id, 'ws-main');
  assert.equal(clean.tabs.length, 1);
  assert.equal(clean.bookmarks?.length, 1);
  assert.equal(clean.bookmarks?.[0].url, 'https://docs.rs/');
});

test('Bookmarks suggestions & new shortcuts: Ctrl+D, Ctrl+Shift+O, Ctrl+Shift+N', () => {
  const initial = createInitialState();
  const ws = initial.workspaces[0];
  const otherWs = initial.workspaces[1];

  const merged = buildMergedSuggestions({
    query: 'rust',
    workspace: ws,
    workspaceTabs: [],
    activeTabId: null,
    bookmarks: [
      {
        id: 'bm-1',
        workspaceId: null,
        folder: 'Dil',
        title: 'Rust Lang',
        url: 'https://www.rust-lang.org/',
        createdAt: 1,
      },
      {
        id: 'bm-2',
        workspaceId: otherWs.id,
        title: 'Rust Private Other WS',
        url: 'https://play.rust-lang.org/',
        createdAt: 2,
      },
    ],
    historyMatches: [],
    remoteQueries: [],
  });

  assert.equal(merged.length, 1);
  assert.equal(merged[0].kind, 'bookmark');
  assert.equal(merged[0].title, 'Rust Lang');

  let bmToggles = 0;
  let bmOpens = 0;
  let ephemeralOpens = 0;
  const handlers: ShortcutHandlers = {
    newTab: () => {},
    closeActiveTab: () => {},
    reopenClosedTab: () => {},
    focusAddress: () => {},
    openCommandPalette: () => {},
    openFind: () => {},
    openHistory: () => {},
    openDownloads: () => {},
    openBookmarks: () => bmOpens++,
    toggleBookmark: () => bmToggles++,
    newEphemeralWorkspace: () => ephemeralOpens++,
    reloadActiveTab: () => {},
    printPage: () => {},
    toggleSidebar: () => {},
    switchWorkspaceByIndex: () => {},
    cycleTab: () => {},
    goBack: () => {},
    goForward: () => {},
    zoom: () => {},
    toggleDevTools: () => {},
  };

  const mk = (partial: Partial<Input>): Input =>
    ({
      type: 'keyDown',
      key: '',
      code: '',
      isAutoRepeat: false,
      isComposing: false,
      shift: false,
      control: false,
      alt: false,
      meta: false,
      location: 0,
      modifiers: [],
      ...partial,
    }) as Input;

  assert.equal(routeKeyboardInput(mk({ control: true, key: 'd' }), 'page', handlers), true);
  assert.equal(routeKeyboardInput(mk({ control: true, shift: true, key: 'O' }), 'page', handlers), true);
  assert.equal(routeKeyboardInput(mk({ control: true, shift: true, key: 'N' }), 'page', handlers), true);
  assert.equal(routeKeyboardInput(mk({ control: true, shift: true, key: 'N', isAutoRepeat: true }), 'page', handlers), true);
  assert.equal(bmToggles, 1);
  assert.equal(bmOpens, 1);
  assert.equal(ephemeralOpens, 1);
});

test('AdblockEngine: uses fallback list offline, never blocks mainFrame, and applies EasyList rules', () => {
  const dir = makeTempDir();
  try {
    const engine = new AdblockEngine(dir);
    assert.equal(engine.isEasyListLoaded(), false);
    assert.equal(
      engine.shouldBlock({
        url: 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js',
        sourceUrl: 'https://example.com/',
        resourceType: 'script',
      }),
      true
    );
    assert.equal(
      engine.shouldBlock({
        url: 'https://doubleclick.net/',
        sourceUrl: '',
        resourceType: 'mainFrame',
      }),
      false
    );

    const parsed = FiltersEngine.parse('||tracker.example.net^$third-party\nexample.com##.ad-banner');
    engine.setEngineForTesting(parsed);
    assert.equal(engine.isEasyListLoaded(), true);
    assert.equal(
      engine.shouldBlock({
        url: 'https://tracker.example.net/pixel.js',
        sourceUrl: 'https://example.com/',
        resourceType: 'script',
      }),
      true
    );
    assert.equal(
      engine.shouldBlock({
        url: 'https://cdn.example.com/app.js',
        sourceUrl: 'https://example.com/',
        resourceType: 'script',
      }),
      false
    );
    const css = engine.getCosmeticCss('https://example.com/news', 'example.com');
    assert.match(css, /\.ad-banner/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
