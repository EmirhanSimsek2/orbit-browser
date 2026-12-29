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
  resolveDirectNavigationUrl,
  resolveUserNavigation,
  sanitizePageUrl,
  sanitizeStoredTabUrl,
} from '../src/main/urlUtils';
import {
  createInitialState,
  MAX_BOOKMARKS,
  sanitizeSettings,
  sanitizeState,
  StorageEngine,
} from '../src/main/storage';
import { routeKeyboardInput, type ShortcutHandlers } from '../src/main/shortcutRouter';
import { contrastRatio, deriveReadableText, normalizeAppearance } from '../src/shared/themeModel';
import { HistoryStore, MAX_HISTORY_PER_SCOPE } from '../src/main/historyStore';
import {
  buildMergedSuggestions,
  fetchRemoteSearchSuggestions,
  shouldFetchRemoteSuggestions,
} from '../src/main/suggestions';
import {
  buildChromeUserAgent,
  formatAuthPopupWindowTitle,
  getMediaPermissionLabel,
  isTabEligibleForAutoSleep,
  isTrustedAuthPopupUrl,
  migratePermissionEntries,
  resolveMediaPermissionKeys,
  rewriteUserAgentHeader,
  shouldClearWorkspaceDataOnDelete,
} from '../src/main/tabPolicy';
import {
  BookmarkHydrationCache,
  detectRasterMimeFromMagic,
  encodeFaviconBufferWithNativeImage,
  extractBestPngFromIco,
  extractCompactSingleEntryIco,
  FaviconCache,
  FaviconStore,
  isAcceptableFaviconContentType,
  isSafeInlineRasterDataUrl,
  MAX_FAVICON_DATA_URL_LEN,
  readStreamWithByteLimit,
} from '../src/main/faviconService';
import {
  mergeBookmarksWithLimit,
  parseBookmarksContent,
  parseChromiumBookmarksJson,
  parseNetscapeBookmarksHtml,
} from '../src/main/bookmarksImport';
import { AdblockEngine, extractDomainLabel } from '../src/main/adblockEngine';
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

test('Google sign-in hosts get the native User-Agent header, every other request keeps the clean one', () => {
  const ua = { native: 'Chrome/150.0.0.0 Electron/45.8.0', clean: 'Chrome/150.0.0.0' };
  const rewrite = (url: string, sent = ua.clean) =>
    rewriteUserAgentHeader(url, { 'user-agent': sent, Accept: '*/*' }, ua);

  const native = { 'user-agent': ua.native, Accept: '*/*' };
  assert.deepEqual(rewrite('https://accounts.google.com/v3/signin/identifier?x=1'), native);
  assert.deepEqual(rewrite('https://accounts.youtube.com/accounts/SetSID'), native);

  // Exact HTTPS hosts only
  assert.equal(rewrite('https://www.google.com/'), null);
  assert.equal(rewrite('https://accounts.google.com.evil.example/'), null);
  assert.equal(rewrite('https://evil.example/?u=https://accounts.google.com/'), null);
  assert.equal(rewrite('http://accounts.google.com/'), null);
  assert.equal(rewrite('not a url'), null);

  // A redirect from Google back to a site must not leak the native identity
  assert.deepEqual(rewrite('https://app.example/callback', ua.native), {
    'user-agent': ua.clean,
    Accept: '*/*',
  });
});

test('Tab hibernation & OAuth popup policy: exempts Essentials and enforces strict OAuth/SAML popup policy', () => {
  const protectedTabIds = new Set(['tab-active', 'tab-split-right']);
  assert.equal(
    isTabEligibleForAutoSleep(
      { id: 'tab-ess', url: 'https://mail.google.com', pinned: false, essential: true },
      { protectedTabIds, hasLiveView: true, isProtected: false }
    ),
    false
  );
  assert.equal(
    isTabEligibleForAutoSleep(
      { id: 'tab-pin', url: 'https://github.com', pinned: true, essential: false },
      { protectedTabIds, hasLiveView: true, isProtected: false }
    ),
    false
  );
  assert.equal(
    isTabEligibleForAutoSleep(
      { id: 'tab-split-right', url: 'https://docs.rs', pinned: false, essential: false },
      { protectedTabIds, hasLiveView: true, isProtected: false }
    ),
    false
  );
  assert.equal(
    isTabEligibleForAutoSleep(
      { id: 'tab-media', url: 'https://meet.google.com', pinned: false, essential: false },
      { protectedTabIds, hasLiveView: true, isProtected: true }
    ),
    false
  );
  assert.equal(
    isTabEligibleForAutoSleep(
      { id: 'tab-normal', url: 'https://example.com', pinned: false, essential: false },
      { protectedTabIds, hasLiveView: true, isProtected: false }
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

test('Bookmarks limit (Y1): sanitizeState truncates at MAX_BOOKMARKS and mergeBookmarksWithLimit tracks overflow', () => {
  const overLimit = Array.from({ length: MAX_BOOKMARKS + 5 }, (_, i) => ({
    id: `bm-${i}`,
    workspaceId: null,
    title: `Site ${i}`,
    url: `https://site-${i}.example.com/`,
    createdAt: 1000 + i,
  }));

  const state = createInitialState();
  const clean = sanitizeState({ ...state, bookmarks: overLimit });
  assert.ok(clean);
  assert.equal(clean.bookmarks?.length, MAX_BOOKMARKS);

  const existing = [
    { id: 'bm-a', workspaceId: null, title: 'A', url: 'https://a.example.com/', createdAt: 1 },
    { id: 'bm-b', workspaceId: null, title: 'B', url: 'https://b.example.com/', createdAt: 2 },
  ];
  let seq = 0;
  const merged = mergeBookmarksWithLimit(
    existing,
    [
      { title: 'Dup A', url: 'https://a.example.com' },
      { title: 'C', url: 'https://c.example.com/' },
      { title: 'D', url: 'https://d.example.com/' },
      { title: 'E', url: 'https://e.example.com/' },
    ],
    null,
    3,
    () => `bm-new-${++seq}`
  );
  assert.equal(merged.added, 1);
  assert.equal(merged.skipped, 3);
  assert.equal(merged.limitReached, true);
  assert.equal(merged.nextBookmarks.length, 3);
  assert.equal(merged.nextBookmarks[2].url, 'https://c.example.com/');
});

test('URL heuristic & suggestions (Y5, D5): treats numbers/filenames as search and guards ephemeral suggestions', async () => {
  for (const query of ['3.14', '1.2.3', '999.1.1.1', 'v2.0', '12:30', 'node.js', 'index.html']) {
    const res = resolveUserNavigation(query, 'google');
    assert.equal(res.kind, 'web');
    if (res.kind === 'web') {
      assert.match(res.url, /^https:\/\/www\.google\.com\/search\?q=/, `Expected search for "${query}", got ${res.url}`);
    }
    assert.equal(resolveDirectNavigationUrl(query), null);
  }

  for (const [input, expected] of [
    ['192.168.1.1', 'http://192.168.1.1/'],
    ['127.0.0.1:8080/api', 'http://127.0.0.1:8080/api'],
    ['localhost:3000', 'http://localhost:3000/'],
    ['devbox:8080/status', 'http://devbox:8080/status'],
    ['example.com?q=hello&x=1', 'https://example.com/?q=hello&x=1'],
    ['docs.rs', 'https://docs.rs/'],
    ['example.xn--p1ai', 'https://example.xn--p1ai/'],
  ] as const) {
    const res = resolveUserNavigation(input, 'google');
    assert.equal(res.kind, 'web');
    if (res.kind === 'web') {
      assert.equal(res.url, expected);
    }
  }

  let fetchCalls = 0;
  const mockFetcher = async () => {
    fetchCalls++;
    return { ok: true, json: async () => ['q', ['öneri 1']] };
  };
  await fetchRemoteSearchSuggestions('3.14', 'google', mockFetcher);
  await fetchRemoteSearchSuggestions('node.js', 'google', mockFetcher);
  assert.equal(fetchCalls, 2);

  const initial = createInitialState();
  const ws = initial.workspaces[0];
  const merged = buildMergedSuggestions({
    query: 'localhost:3000',
    workspace: ws,
    workspaceTabs: [],
    activeTabId: null,
    historyMatches: [],
    remoteQueries: [],
  });
  const direct = merged.find((m) => m.kind === 'url');
  assert.ok(direct);
  assert.equal(direct.url, 'http://localhost:3000/');

  assert.equal(shouldFetchRemoteSuggestions(true, false), true);
  assert.equal(shouldFetchRemoteSuggestions(true, true), false);
  assert.equal(shouldFetchRemoteSuggestions(false, false), false);
});

test('HistoryStore durability & per-scope quota (O3): quarantines corrupt file, recovers .bak, isolates scope quotas', () => {
  const dir = makeTempDir();
  try {
    const store = new HistoryStore(dir);
    store.recordVisit('ws-a', 'https://alpha.example.com', 'Alpha');
    store.saveImmediate();
    store.recordVisit('ws-a', 'https://beta.example.com', 'Beta');
    store.saveImmediate();

    // Corrupt primary history.json
    fs.writeFileSync(store.filePath, '{ corrupt json', 'utf-8');

    const recovered = new HistoryStore(dir);
    const hits = recovered.query('ws-a', '');
    assert.equal(hits.length, 1);
    assert.equal(hits[0].url, 'https://alpha.example.com/');

    const files = fs.readdirSync(dir);
    assert.ok(files.some((f) => f.startsWith('history.json.corrupt-')));
    const bakRaw = fs.readFileSync(recovered.backupPath, 'utf-8');
    assert.ok(Array.isArray(JSON.parse(bakRaw)));

    // Flooding ws-flood beyond MAX_HISTORY_PER_SCOPE must NOT evict ws-safe
    recovered.recordVisit('ws-safe', 'https://keep.example.com', 'Keep Me');
    for (let i = 0; i < MAX_HISTORY_PER_SCOPE + 25; i++) {
      recovered.recordVisit('ws-flood', `https://flood-${i}.example.com`, `Flood ${i}`);
    }
    assert.equal(recovered.query('ws-safe', '', 5).length, 1);
    assert.equal(recovered.query('ws-safe', '', 5)[0].url, 'https://keep.example.com/');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AdblockEngine eTLD+1 (O5): resolves Turkish and multi-part TLDs accurately for cosmetic entity rules', () => {
  assert.equal(extractDomainLabel('hurriyet.com.tr'), 'hurriyet.com.tr');
  assert.equal(extractDomainLabel('www.hurriyet.com.tr'), 'hurriyet.com.tr');
  assert.equal(extractDomainLabel('www.bbc.co.uk'), 'bbc.co.uk');

  const dir = makeTempDir();
  try {
    const engine = new AdblockEngine(dir);
    const parsed = FiltersEngine.parse(
      ['hurriyet.*##.entity-ad', 'com.*##.com-bad', 'com.tr##.tr-bad'].join('\n')
    );
    engine.setEngineForTesting(parsed);
    const css = engine.getCosmeticCss('https://www.hurriyet.com.tr/gundem', 'www.hurriyet.com.tr');
    assert.match(css, /\.entity-ad/);
    assert.doesNotMatch(css, /\.com-bad/);
    assert.doesNotMatch(css, /\.tr-bad/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('StorageEngine snapshot pruning (D3): quarantines corrupt JSON snapshot files instead of deleting them', () => {
  const dir = makeTempDir();
  try {
    const engine = new StorageEngine(dir);
    const state = engine.loadState();
    const corruptPath = path.join(engine.snapshotsDir, 'snap-broken__hourly.json');
    fs.writeFileSync(corruptPath, '{ broken snapshot', 'utf-8');

    const valid = engine.createSnapshot(state, 'manual');
    assert.ok(valid);
    assert.equal(fs.existsSync(corruptPath), false, 'Corrupt snapshot .json should be moved aside');
    const files = fs.readdirSync(engine.snapshotsDir);
    const quarantined = files.find((f) => f.startsWith('snap-broken__hourly.json.corrupt-'));
    assert.ok(quarantined, 'Corrupt snapshot should be quarantined as .corrupt-<ts>');
    assert.equal(
      fs.readFileSync(path.join(engine.snapshotsDir, quarantined), 'utf-8'),
      '{ broken snapshot'
    );
    assert.ok(fs.existsSync(path.join(engine.snapshotsDir, valid.filename)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Media permission separation (D4): separates camera and microphone keys and labels', () => {
  assert.deepEqual(resolveMediaPermissionKeys(['audio']), ['media:audio']);
  assert.equal(getMediaPermissionLabel(['media:audio']), 'Microphone');
  assert.equal(getMediaPermissionLabel(['media:audio'], 'tr'), 'Mikrofon');
  assert.deepEqual(resolveMediaPermissionKeys(['video']), ['media:video']);
  assert.equal(getMediaPermissionLabel(['media:video']), 'Camera');
  assert.equal(getMediaPermissionLabel(['media:video'], 'tr'), 'Kamera');
  assert.deepEqual(resolveMediaPermissionKeys(['video', 'audio']), ['media:video', 'media:audio']);
  assert.equal(getMediaPermissionLabel(['media:video', 'media:audio']), 'Camera and Microphone');
  assert.equal(getMediaPermissionLabel(['media:video', 'media:audio'], 'tr'), 'Kamera ve Mikrofon');
  assert.deepEqual(resolveMediaPermissionKeys(undefined), ['media:video', 'media:audio']);
});

test('HistoryStore.clearScope scrubs history.json.bak so cleared scope entries do not remain', () => {
  const dir = makeTempDir();
  try {
    const store = new HistoryStore(dir);
    store.recordVisit('ws-a', 'https://secret.example.com', 'Secret A');
    store.recordVisit('ws-b', 'https://keep.example.com', 'Keep B');
    store.saveImmediate();
    // Second save populates history.json.bak with ws-a and ws-b
    store.recordVisit('ws-b', 'https://keep2.example.com', 'Keep B2');
    store.saveImmediate();

    assert.ok(fs.readFileSync(store.backupPath, 'utf-8').includes('ws-a'));

    store.clearScope('ws-a');

    const primaryEntries = JSON.parse(fs.readFileSync(store.filePath, 'utf-8')) as Array<{ scope: string }>;
    const backupEntries = JSON.parse(fs.readFileSync(store.backupPath, 'utf-8')) as Array<{ scope: string }>;
    assert.equal(primaryEntries.some((e) => e.scope === 'ws-a'), false);
    assert.equal(backupEntries.some((e) => e.scope === 'ws-a'), false);
    assert.equal(primaryEntries.some((e) => e.scope === 'ws-b'), true);
    assert.equal(backupEntries.some((e) => e.scope === 'ws-b'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Permissions migration: expands legacy |media to media:video & media:audio without overwriting explicit entries', () => {
  const { entries, migrated } = migratePermissionEntries({
    'persist:ws-1|https://meet.google.com|media': 'allow',
    'persist:ws-2|https://zoom.us|media': 'allow',
    'persist:ws-2|https://zoom.us|media:video': 'deny',
    'persist:ws-1|https://evil.com|openExternal': 'allow',
    'persist:ws-1|https://maps.google.com|geolocation': 'allow',
  });
  assert.equal(migrated, true);
  const map = new Map(entries);
  assert.equal(map.has('persist:ws-1|https://meet.google.com|media'), false);
  assert.equal(map.get('persist:ws-1|https://meet.google.com|media:video'), 'allow');
  assert.equal(map.get('persist:ws-1|https://meet.google.com|media:audio'), 'allow');
  assert.equal(map.get('persist:ws-2|https://zoom.us|media:video'), 'deny');
  assert.equal(map.get('persist:ws-2|https://zoom.us|media:audio'), 'allow');
  assert.equal(map.has('persist:ws-1|https://evil.com|openExternal'), false);
  assert.equal(map.get('persist:ws-1|https://maps.google.com|geolocation'), 'allow');

  const alreadyMigrated = migratePermissionEntries({
    'persist:ws-1|https://meet.google.com|media:video': 'allow',
  });
  assert.equal(alreadyMigrated.migrated, false);
});

test('Workspace deletion guard (Y2-B): never clears persist:shared-default and respects checkbox choice', () => {
  assert.equal(
    shouldClearWorkspaceDataOnDelete({ isolated: false }, 'persist:shared-default', true),
    false
  );
  assert.equal(
    shouldClearWorkspaceDataOnDelete({ isolated: true }, 'persist:shared-default', true),
    false
  );
  assert.equal(
    shouldClearWorkspaceDataOnDelete({ isolated: true }, 'persist:ws-abc', true),
    true
  );
  assert.equal(
    shouldClearWorkspaceDataOnDelete({ isolated: true }, 'persist:ws-abc', false),
    false
  );
  assert.equal(
    shouldClearWorkspaceDataOnDelete({ isolated: true, ephemeral: true }, 'ephemeral-ws-1', false),
    true
  );
});

test('OAuth popup hardening (Y3-C): rejects loose phishing prefixes/paths and prefixes title with real origin', () => {
  assert.equal(isTrustedAuthPopupUrl('https://evil.com/login', 'new-window'), false);
  assert.equal(isTrustedAuthPopupUrl('https://evil.com/auth', 'new-window'), false);
  assert.equal(isTrustedAuthPopupUrl('https://evil.com/signin', 'new-window'), false);
  assert.equal(isTrustedAuthPopupUrl('https://login.evil.com/fake', 'new-window'), false);
  assert.equal(isTrustedAuthPopupUrl('https://id.evil.com/fake', 'new-window'), false);
  assert.equal(isTrustedAuthPopupUrl('https://auth.evil.com/fake', 'new-window'), false);
  assert.equal(isTrustedAuthPopupUrl('https://example.com/authorize', 'new-window'), false);

  assert.equal(isTrustedAuthPopupUrl('https://accounts.google.com/o/oauth2/auth', 'new-window'), true);
  assert.equal(isTrustedAuthPopupUrl('https://sso.company.com/saml', 'new-window'), true);
  assert.equal(isTrustedAuthPopupUrl('https://example.com/oauth/authorize', 'new-window'), true);
  assert.equal(
    isTrustedAuthPopupUrl('https://github.com/login/oauth/authorize?client_id=123', 'new-window'),
    true
  );
  assert.equal(
    isTrustedAuthPopupUrl('https://example.com/authorize?client_id=abc&response_type=code', 'new-window'),
    true
  );
  assert.equal(isTrustedAuthPopupUrl('http://localhost:3000/auth/callback', 'new-window'), true);

  assert.equal(
    formatAuthPopupWindowTitle('https://evil.com/phish', 'Google Sign In'),
    '🔒 https://evil.com — Google Sign In'
  );
  assert.equal(
    formatAuthPopupWindowTitle('http://localhost:3000/auth/callback', 'Dev Login'),
    '⚠ http://localhost:3000 — Dev Login'
  );
});

test('FaviconCache & limits (Y4-C): isolates partitions, enforces LRU cap, byte limit, and safe raster data URLs', async () => {
  const cache = new FaviconCache(2);
  let fetches = 0;
  const okFetcher = async (url: string) => {
    fetches++;
    return {
      ok: true,
      headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'image/png' : null) },
      arrayBuffer: async () => Buffer.from(`img:${url}`).buffer,
    };
  };
  const encode = (buf: Buffer) => `data:image/png;base64,${buf.toString('base64')}`;

  const a1 = await cache.resolveFavicon('persist:ws-1', ['https://site.test/favicon.ico'], okFetcher, encode);
  const a1Cached = await cache.resolveFavicon('persist:ws-1', ['https://site.test/favicon.ico'], okFetcher, encode);
  const a2 = await cache.resolveFavicon('persist:ws-2', ['https://site.test/favicon.ico'], okFetcher, encode);
  assert.equal(a1, a1Cached);
  assert.equal(a1, a2);
  assert.equal(fetches, 2, 'Separate partitions must not share cached favicon fetches');

  cache.clearPartition('persist:ws-1');
  assert.equal(cache.get('persist:ws-1', 'https://site.test/favicon.ico'), undefined);
  assert.notEqual(cache.get('persist:ws-2', 'https://site.test/favicon.ico'), undefined);

  // LRU eviction when exceeding maxEntries=2
  cache.set('persist:ws-2', 'https://one.test/f.ico', 'd1');
  cache.set('persist:ws-2', 'https://two.test/f.ico', 'd2');
  assert.equal(cache.size, 2);
  assert.equal(cache.get('persist:ws-2', 'https://site.test/favicon.ico'), undefined);

  // Byte limit cancels oversized stream
  let cancelled = false;
  const oversizedStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(64));
      controller.enqueue(new Uint8Array(64));
    },
    cancel() {
      cancelled = true;
    },
  });
  const limited = await readStreamWithByteLimit({ body: oversizedStream }, 100);
  assert.equal(limited, null);
  assert.equal(cancelled, true);

  assert.equal(isAcceptableFaviconContentType('image/png'), true);
  assert.equal(isAcceptableFaviconContentType('image/svg+xml'), false);
  assert.equal(isAcceptableFaviconContentType('text/html'), false);

  assert.equal(isSafeInlineRasterDataUrl('data:image/png;base64,AAAA'), true);
  assert.equal(isSafeInlineRasterDataUrl('data:image/svg+xml;base64,AAAA'), false);
  assert.equal(
    isSafeInlineRasterDataUrl('data:image/png;base64,' + 'A'.repeat(MAX_FAVICON_DATA_URL_LEN)),
    false
  );
});

test('App icon: assets/orbit.ico holds a transparent PNG for every Windows icon size', () => {
  const ico = fs.readFileSync(path.resolve(process.cwd(), 'assets/orbit.ico'));
  const sizes: number[] = [];
  for (let i = 0; i < ico.readUInt16LE(4); i++) {
    const at = 6 + i * 16;
    const png = ico.subarray(ico.readUInt32LE(at + 12), ico.readUInt32LE(at + 12) + ico.readUInt32LE(at + 8));
    assert.equal(png.toString('latin1', 1, 4), 'PNG');
    assert.equal(png.readUInt32BE(16), ico[at] || 256, 'directory and PNG agree on the size');
    assert.equal(png[25], 6, 'RGBA, so the background can be transparent');
    sizes.push(png.readUInt32BE(16));
  }
  assert.deepEqual(sizes, [16, 20, 24, 32, 40, 48, 64, 128, 256]);
});

test('Favicon decoding (Y4 ICO/GIF/WebP/SVG): parses real assets/orbit.ico, handles BMP-ICO/GIF/WebP, rejects spoofed SVG', () => {
  const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  // Realistic Electron 45 nativeImage decoder: returns isEmpty()=true for ICO/GIF/WebP, decodes PNG only
  const realisticDecoder = (buf: Buffer) => {
    const isPng = buf.length >= 8 && buf.subarray(0, 8).equals(PNG_MAGIC);
    if (!isPng) {
      return {
        isEmpty: () => true,
        getSize: () => ({ width: 0, height: 0 }),
        resize: () => ({ toPNG: () => Buffer.alloc(0) }),
        toPNG: () => Buffer.alloc(0),
      };
    }
    const w = buf.readUInt32BE(16);
    const h = buf.readUInt32BE(20);
    return {
      isEmpty: () => false,
      getSize: () => ({ width: w, height: h }),
      resize: (opts: { width: number; height: number }) => ({
        toPNG: () => Buffer.from(`png-${opts.width}x${opts.height}`),
      }),
      toPNG: () => buf,
    };
  };

  // 1. Real assets/orbit.ico (256x256 PNG wrapped in ICO container)
  const realIco = fs.readFileSync(path.resolve(process.cwd(), 'assets/orbit.ico'));
  assert.equal(detectRasterMimeFromMagic(realIco), 'image/x-icon');
  const extractedPng = extractBestPngFromIco(realIco);
  assert.ok(extractedPng && extractedPng.subarray(0, 8).equals(PNG_MAGIC));
  const encodedRealIco = encodeFaviconBufferWithNativeImage(realIco, realisticDecoder);
  assert.ok(encodedRealIco && encodedRealIco.startsWith('data:image/png;base64,'));
  assert.ok(encodedRealIco.length <= MAX_FAVICON_DATA_URL_LEN);

  // 2. BMP-only single-entry ICO (no PNG magic)
  const makeBmpIco = (entries: Array<{ w: number; h: number; payloadSize: number; fill: number }>) => {
    const header = Buffer.alloc(6);
    header.writeUInt16LE(0, 0);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(entries.length, 4);
    let offset = 6 + entries.length * 16;
    const dirs: Buffer[] = [];
    const payloads: Buffer[] = [];
    for (const e of entries) {
      const d = Buffer.alloc(16);
      d[0] = e.w >= 256 ? 0 : e.w;
      d[1] = e.h >= 256 ? 0 : e.h;
      d.writeUInt16LE(1, 4);
      d.writeUInt16LE(32, 6);
      d.writeUInt32LE(e.payloadSize, 8);
      d.writeUInt32LE(offset, 12);
      dirs.push(d);
      const p = Buffer.alloc(e.payloadSize, e.fill);
      p.writeUInt32LE(40, 0); // BITMAPINFOHEADER
      payloads.push(p);
      offset += e.payloadSize;
    }
    return Buffer.concat([header, ...dirs, ...payloads]);
  };

  const smallBmpIco = makeBmpIco([{ w: 16, h: 16, payloadSize: 128, fill: 0x11 }]);
  assert.equal(detectRasterMimeFromMagic(smallBmpIco), 'image/x-icon');
  assert.equal(extractBestPngFromIco(smallBmpIco), null);
  const encodedSmallBmpIco = encodeFaviconBufferWithNativeImage(smallBmpIco, realisticDecoder);
  assert.ok(encodedSmallBmpIco && encodedSmallBmpIco.startsWith('data:image/x-icon;base64,'));

  // 3. Oversized multi-entry BMP-only ICO compacts to single fitting entry
  const largeBmpIco = makeBmpIco([
    { w: 16, h: 16, payloadSize: 1024, fill: 0x22 },
    { w: 64, h: 64, payloadSize: 9000, fill: 0x33 },
  ]);
  const compact = extractCompactSingleEntryIco(largeBmpIco, 6000);
  assert.ok(compact && compact.length === 22 + 1024);
  assert.equal(compact.readUInt16LE(4), 1);
  const encodedLargeBmpIco = encodeFaviconBufferWithNativeImage(largeBmpIco, realisticDecoder);
  assert.ok(encodedLargeBmpIco && encodedLargeBmpIco.startsWith('data:image/x-icon;base64,'));
  assert.ok(encodedLargeBmpIco.length <= MAX_FAVICON_DATA_URL_LEN);

  // 4. GIF89a & WebP pass magic validation when nativeImage returns isEmpty()
  const gifBuf = Buffer.concat([Buffer.from('GIF89a', 'ascii'), Buffer.alloc(16)]);
  assert.equal(detectRasterMimeFromMagic(gifBuf), 'image/gif');
  assert.ok(encodeFaviconBufferWithNativeImage(gifBuf, realisticDecoder)?.startsWith('data:image/gif;base64,'));

  const webpBuf = Buffer.alloc(20);
  webpBuf.write('RIFF', 0, 'ascii');
  webpBuf.write('WEBP', 8, 'ascii');
  assert.equal(detectRasterMimeFromMagic(webpBuf), 'image/webp');
  assert.ok(encodeFaviconBufferWithNativeImage(webpBuf, realisticDecoder)?.startsWith('data:image/webp;base64,'));

  // 5. Spoofed SVG / HTML rejected by magic bytes regardless of Content-Type
  const svgBuf = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  assert.equal(detectRasterMimeFromMagic(svgBuf), null);
  assert.equal(encodeFaviconBufferWithNativeImage(svgBuf, realisticDecoder), null);
});

test('FaviconCache negative TTL: retries transient failures after TTL expires', async () => {
  let now = 10_000;
  const cache = new FaviconCache(10, 1000, () => now);
  let calls = 0;
  let shouldFail = true;

  const fetcher = async () => {
    calls++;
    if (shouldFail) return { ok: false };
    const pngBytes = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(16),
    ]);
    return {
      ok: true,
      headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'image/png' : null) },
      arrayBuffer: async () =>
        pngBytes.buffer.slice(pngBytes.byteOffset, pngBytes.byteOffset + pngBytes.byteLength),
    };
  };
  const encode = (buf: Buffer) => `data:image/png;base64,${buf.toString('base64')}`;

  assert.equal(await cache.resolveFavicon('persist:ws-1', ['https://flaky.test/f.png'], fetcher, encode), null);
  assert.equal(calls, 1);

  now += 500;
  assert.equal(await cache.resolveFavicon('persist:ws-1', ['https://flaky.test/f.png'], fetcher, encode), null);
  assert.equal(calls, 1, 'Should serve negative cache entry before TTL expires');

  shouldFail = false;
  now += 600;
  const recovered = await cache.resolveFavicon('persist:ws-1', ['https://flaky.test/f.png'], fetcher, encode);
  assert.ok(recovered && recovered.startsWith('data:image/png;base64,'));
  assert.equal(calls, 2, 'Should retry after negative cache TTL expires');
});

test('FaviconStore & HistoryStore deduplication: keeps data URLs out of history.json and deduplicates by host', () => {
  const dir = makeTempDir();
  try {
    const samplePng = 'data:image/png;base64,AAAA';
    // Seed legacy history.json with embedded favicon data URL
    fs.writeFileSync(
      path.join(dir, 'history.json'),
      JSON.stringify([
        {
          scope: 'ws-1',
          url: 'https://example.com/a',
          title: 'A',
          favicon: samplePng,
          visitCount: 1,
          lastVisitedAt: Date.now(),
        },
      ]),
      'utf-8'
    );
    const history = new HistoryStore(dir);
    history.recordVisit('ws-1', 'https://example.com/b', 'B');
    history.saveImmediate();
    const savedHistoryRaw = fs.readFileSync(history.filePath, 'utf-8');
    assert.equal(savedHistoryRaw.includes('data:image/'), false, 'history.json must not embed data URLs');

    const favStore = new FaviconStore(dir, 2);
    favStore.set('ws-1', 'example.com', samplePng);
    favStore.set('ws-1', 'bad.com', 'data:image/svg+xml;base64,AAAA');
    favStore.set('ws-2', 'other.com', 'data:image/gif;base64,BBBB');
    assert.equal(favStore.size, 2);
    assert.equal(favStore.get('ws-1', 'bad.com'), undefined);
    favStore.saveImmediate();

    const reloaded = new FaviconStore(dir, 2);
    assert.equal(reloaded.get('ws-1', 'example.com'), samplePng);
    assert.equal(reloaded.getForHost(null, 'other.com'), 'data:image/gif;base64,BBBB');

    reloaded.clearScope('ws-1');
    assert.equal(reloaded.get('ws-1', 'example.com'), undefined);
    assert.equal(reloaded.get('ws-2', 'other.com'), 'data:image/gif;base64,BBBB');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FaviconStore isolation & secondary index sync: no cross-isolation leak and stays synced on clear/evict', () => {
  const dir = makeTempDir();
  try {
    const favA = 'data:image/png;base64,AAAA';
    const favB = 'data:image/png;base64,BBBB';
    const favShared = 'data:image/png;base64,CCCC';
    const store = new FaviconStore(dir, 3);
    assert.equal(store.version, 0);

    store.set('ws-a', 'private.example', favA);
    assert.equal(store.version, 1);
    // Same scope gets it
    assert.equal(store.getForHost('ws-a', 'private.example'), favA);
    // Another isolated scope or shared MUST NOT see ws-a's icon
    assert.equal(store.getForHost('ws-b', 'private.example'), undefined);
    assert.equal(store.getForHost('shared', 'private.example'), undefined);
    // Ephemeral (null) may read persistent icon via O(1) hostIndex
    assert.equal(store.getForHost(null, 'private.example'), favA);

    // Shared icon acts as fallback for isolated scopes and ephemeral
    store.set('shared', 'common.example', favShared);
    assert.equal(store.getForHost('ws-a', 'common.example'), favShared);
    assert.equal(store.getForHost('ws-b', 'common.example'), favShared);
    assert.equal(store.getForHost('shared', 'common.example'), favShared);
    assert.equal(store.getForHost(null, 'common.example'), favShared);

    // Clearing ws-a removes it from hostIndex as well
    const verBeforeClear = store.version;
    store.clearScope('ws-a');
    assert.ok(store.version > verBeforeClear);
    assert.equal(store.getForHost(null, 'private.example'), undefined);
    assert.equal(store.getForHost(null, 'common.example'), favShared);

    // Eviction keeps hostIndex in sync (maxEntries=3)
    const now = Date.now();
    store.set('ws-b', 'one.example', favA);
    store.set('ws-b', 'two.example', favB);
    store.set('ws-b', 'three.example', favShared);
    assert.equal(store.size, 3);
    assert.ok(now > 0);
    // common.example (oldest) should have been evicted from both entries and hostIndex
    assert.equal(store.getForHost(null, 'common.example'), undefined);
    assert.equal(store.getForHost(null, 'three.example'), favShared);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('BookmarkHydrationCache benchmark: 10,000 bookmarks + 500 favicons stay fast and memoized', () => {
  const dir = makeTempDir();
  try {
    const store = new FaviconStore(dir, 500);
    for (let i = 0; i < 500; i++) {
      store.set('shared', `host-${i}.example.com`, `data:image/png;base64,AA${i}`);
    }
    const bookmarks = Array.from({ length: 10_000 }, (_, i) => ({
      id: `bm-${i}`,
      workspaceId: null,
      title: `Bookmark ${i}`,
      url:
        i % 2 === 0
          ? `https://host-${i % 500}.example.com/page/${i}`
          : `https://uncached-${i}.example.net/page`,
      createdAt: i,
    }));

    const cache = new BookmarkHydrationCache();
    let bookmarksVersion = 1;

    const coldStart = performance.now();
    const first = cache.getHydrated(bookmarks, bookmarksVersion, 'ws-a', store);
    const coldMs = performance.now() - coldStart;

    assert.equal(first.length, 10_000);
    assert.equal(first[0].favicon, 'data:image/png;base64,AA0');
    assert.equal(first[1].favicon, undefined);
    assert.ok(coldMs < 150, `Cold 10k hydration too slow: ${coldMs.toFixed(2)} ms`);

    const warmStart = performance.now();
    let sameRef = true;
    for (let i = 0; i < 50; i++) {
      const hit = cache.getHydrated(bookmarks, bookmarksVersion, 'ws-a', store);
      if (hit !== first) sameRef = false;
    }
    const warmMs = performance.now() - warmStart;

    assert.equal(sameRef, true, 'Unchanged inputs must return cached array reference');
    assert.ok(warmMs < 5, `50 warm cached calls too slow: ${warmMs.toFixed(2)} ms`);

    // Updating FaviconStore bumps version and invalidates cache
    store.set('ws-a', 'uncached-1.example.net', 'data:image/png;base64,NEW1');
    const afterFav = cache.getHydrated(bookmarks, bookmarksVersion, 'ws-a', store);
    assert.notEqual(afterFav, first);
    assert.equal(afterFav[1].favicon, 'data:image/png;base64,NEW1');

    // Updating bookmarksVersion invalidates cache
    bookmarksVersion++;
    const afterBm = cache.getHydrated(bookmarks, bookmarksVersion, 'ws-a', store);
    assert.notEqual(afterBm, afterFav);

    console.log(
      `[Benchmark] 10k bookmarks / 500 favicons — cold: ${coldMs.toFixed(2)} ms, 50x warm: ${warmMs.toFixed(2)} ms`
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
