import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { ContextMenuParams, WebContents } from 'electron';
import { FiltersEngine } from '@ghostery/adblocker';
import { net, shell, stub } from './electronStub';
import { key, setup, tick } from './controllerSetup';
import { AdblockEngine } from '../src/main/adblockEngine';
import { HistoryStore } from '../src/main/historyStore';
import { showWebPageContextMenu, showWorkspaceContextMenuPopup } from '../src/main/menuFactory';
import { PasswordStore } from '../src/main/passwordStore';
import { createInitialState, sanitizeState, type SanitizeReport } from '../src/main/storage';
import { isRunnableFile } from '../src/main/tabPolicy';
import { resolveUserNavigation } from '../src/main/urlUtils';
import { MAX_SHORTCUTS, MAX_THEME_TEMPLATES } from '../src/shared/themeModel';
import { nextTabIndex } from '../src/renderer/tabListKeys';
import {
  FAST_DOWNLOAD_WINDOW_MS,
  detectDownloadTransitions,
  formatCompactBytes,
  ringDashOffset,
  summarizeActiveDownloads,
} from '../src/renderer/downloadIndicator';
import type { DownloadItemState } from '../src/shared/types';
import { trimIcon } from '../src/shared/text';

test('menu labels show & instead of underlining the next letter', () => {
  const { c, open, cleanup } = setup();
  try {
    const { wc } = open('https://a.example/');
    const params = {
      misspelledWord: 'a&b', dictionarySuggestions: ['R&D'], editFlags: {}, x: 0, y: 0,
    } as unknown as ContextMenuParams;
    showWebPageContextMenu(wc as unknown as WebContents, params, () => undefined, () => undefined);
    assert.equal(stub.menu[0].label, 'R&&D');
    showWorkspaceContextMenuPopup(c.getState().workspaces[0], true, {} as never);
    assert.match(stub.menu[0].label ?? '', / && /);
  } finally {
    cleanup();
  }
});

test('the sound icon follows real sound, not playback', () => {
  const { c, open, cleanup } = setup();
  try {
    const { tab, wc } = open('https://video.example/');
    const audible = () => c.getState().tabs.find((t) => t.id === tab.id)!.audible;
    wc.emit('media-started-playing');
    assert.equal(audible(), false);
    wc.emit('audio-state-changed', { audible: true });
    wc.emit('media-paused'); // one of several players
    assert.equal(audible(), true);
    wc.emit('audio-state-changed', { audible: false });
    assert.equal(audible(), false);
  } finally {
    cleanup();
  }
});

test('Caps Lock on a Turkish keyboard still opens the typed site', () => {
  const urlOf = (input: string) => {
    const intent = resolveUserNavigation(input, 'google');
    return intent.kind === 'web' ? intent.url : intent.kind;
  };
  assert.equal(urlOf('GİTHUB.COM'), 'https://github.com/');
  assert.equal(urlOf('https://GİTHUB.COM/İndex?q=İ'), 'https://github.com/%C4%B0ndex?q=%C4%B0');
  assert.equal(urlOf('İSTANBUL.EDU.TR'), 'https://istanbul.edu.tr/');
  assert.equal(urlOf('çiçek.com.tr'), new URL('https://çiçek.com.tr').href);
  assert.match(urlOf('İstanbul hava'), /google\.com\/search\?q=%C4%B0stanbul/);
});

test('Ctrl+Tab from an Essential enters the tab list at the matching end', () => {
  const { c, open, cleanup } = setup();
  try {
    const { tab: essential } = open('https://mail.example/');
    c.toggleEssentialTab(essential.id);
    const { tab: middle } = open('https://b.example/');
    const { tab: last } = open('https://c.example/');
    const active = () => {
      const { workspaces, activeWorkspaceId } = c.getState();
      return workspaces.find((w) => w.id === activeWorkspaceId)!.activeTabId;
    };
    c.activateTab(essential.id);
    c.handleKeyboardInput(key('Tab', { shift: true }), 'page');
    assert.equal(active(), last.id);
    c.handleKeyboardInput(key('Tab', { shift: true }), 'page');
    assert.equal(active(), middle.id);
    c.activateTab(essential.id);
    c.handleKeyboardInput(key('Tab'), 'page');
    assert.notEqual(active(), essential.id);
    assert.notEqual(active(), last.id);
  } finally {
    cleanup();
  }
});

test('Ctrl+K can be left to web pages; Ctrl+Shift+P always opens the palette', () => {
  const { c, log, cleanup } = setup();
  try {
    assert.equal(c.handleKeyboardInput(key('k'), 'page'), true);
    c.updateSettings({ leaveCtrlKToPages: true });
    assert.equal(c.handleKeyboardInput(key('k'), 'page'), false);
    assert.equal(c.handleKeyboardInput(key('k'), 'shell'), true);
    assert.equal(c.handleKeyboardInput(key('P', { shift: true }), 'page'), true);
    assert.deepEqual(log.shortcuts, Array(3).fill('open-command-palette'));
  } finally {
    cleanup();
  }
});

test('the mouse back button does nothing to a page behind an overlay', () => {
  const { c, open, cleanup } = setup();
  try {
    const { wc } = open('https://a.example/');
    let backs = 0;
    Object.assign(wc.navigationHistory, { canGoBack: () => true, goBack: () => void backs++ });
    c.setOverlayOpen(true);
    c.handleMouseNavigation('back');
    assert.equal(backs, 0);
    c.setOverlayOpen(false);
    c.handleMouseNavigation('back');
    assert.equal(backs, 1);
  } finally {
    cleanup();
  }
});

test('downloads: a file that cannot be opened is reported, an interrupted one can be continued or restarted', async (t) => {
  const { c, open, log, cleanup } = setup();
  try {
    open('https://files.example/');
    let resumable = true;
    let resumed = 0;
    const start = (url = 'https://files.example/a.zip') => {
      const item = Object.assign(new EventEmitter(), {
        getFilename: () => 'a.zip', getSavePath: () => 'C:\\x\\a.zip', getURL: () => url,
        getTotalBytes: () => 10, getReceivedBytes: () => 1, cancel: () => undefined,
        canResume: () => resumable, resume: () => void resumed++,
      });
      [...stub.downloadListeners.values()][0]({}, item);
      return { item, id: c.getState().downloads.find((d) => d.url === url && d.state === 'progressing')!.id };
    };

    const done = start();
    done.item.emit('done', {}, 'completed');
    t.mock.method(shell, 'openPath', async () => 'not found');
    await c.openDownload(done.id);
    assert.match(log.toasts.at(-1) ?? '', /Could not open file/);

    const broken = start('https://files.example/b.zip');
    broken.item.emit('updated', {}, 'interrupted');
    c.retryDownload(broken.id);
    assert.equal(resumed, 1);
    resumable = false;
    broken.item.emit('done', {}, 'interrupted');
    c.retryDownload(broken.id);
    assert.deepEqual(stub.startedDownloads, ['https://files.example/b.zip']);
    assert.equal(c.getState().downloads.some((d) => d.id === broken.id), false);

    const blob = start('blob:https://files.example/1');
    blob.item.emit('done', {}, 'interrupted');
    c.retryDownload(blob.id);
    assert.match(log.toasts.at(-1) ?? '', /cannot be resumed/);
  } finally {
    cleanup();
  }
});

test('more file types that Windows runs are recognised, documents are not', () => {
  for (const name of ['a.xll', 'a.settingcontent-ms', 'a.MSIXBUNDLE', 'a.appinstaller', 'a.rdp', 'a.py', 'a.diagcab']) {
    assert.equal(isRunnableFile(name), true, name);
  }
  for (const name of ['a.pdf', 'a.docx', 'a.zip', 'a.png', 'a.txt']) assert.equal(isRunnableFile(name), false, name);
});

test('filter lists: read only when used, and a failed first download is repeated soon', async (t) => {
  const deserialize = t.mock.method(FiltersEngine, 'deserialize');
  const { c, storage, cleanup } = setup();
  try {
    const dir = storage.dataDir;
    fs.writeFileSync(path.join(dir, 'adblock-engine.bin'), FiltersEngine.parse('||ads.example^').serialize());
    const engine = new AdblockEngine(dir);
    assert.equal(deserialize.mock.callCount(), 0);
    assert.equal(engine.shouldBlock({ url: 'https://ads.example/x.js', resourceType: 'script' }), true);
    engine.shouldBlock({ url: 'https://ads.example/y.js', resourceType: 'script' });
    assert.equal(deserialize.mock.callCount(), 1);

    fs.unlinkSync(path.join(dir, 'adblock-engine.bin'));
    const fetches = t.mock.method(net, 'fetch', async () => Promise.reject(new Error('offline')));
    t.mock.method(console, 'warn', () => undefined);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    c.updateSettings({ adBlockerEnabled: false });
    c.updateSettings({ adBlockerEnabled: true });
    for (let i = 0; i < 5; i++) await tick();
    const first = fetches.mock.callCount();
    t.mock.timers.tick(60_000);
    for (let i = 0; i < 5; i++) await tick();
    assert.ok(fetches.mock.callCount() > first, 'tried again after a minute');
  } finally {
    cleanup();
  }
});

test('a broken password or history file is explained to the user', (t) => {
  t.mock.method(console, 'error', () => undefined);
  const { storage, cleanup } = setup();
  try {
    const dir = path.join(storage.dataDir, 'other');
    fs.mkdirSync(dir);
    assert.equal(new PasswordStore(dir).notice, null);
    assert.equal(new HistoryStore(dir).notice, null);
    fs.writeFileSync(path.join(dir, 'passwords.json'), '{broken');
    fs.writeFileSync(path.join(dir, 'history.json'), '{broken');
    assert.match(new PasswordStore(dir).notice ?? '', /passwords.*set aside/);
    assert.match(new HistoryStore(dir).notice ?? '', /history.*set aside/);
  } finally {
    cleanup();
  }
});

test('a history save that fails is reported once', (t) => {
  t.mock.method(console, 'error', () => undefined);
  const { storage, cleanup } = setup();
  try {
    const dir = path.join(storage.dataDir, 'blocked');
    fs.mkdirSync(path.join(dir, 'history.json', 'x'), { recursive: true }); // a folder in the file's place
    let reports = 0;
    const history = new HistoryStore(dir, () => void reports++);
    history.recordVisit('shared', 'https://a.example/', 'A');
    history.saveImmediate();
    history.saveImmediate();
    assert.equal(reports, 1);
  } finally {
    cleanup();
  }
});

test('import limits: templates and shortcuts over the limit count as dropped', () => {
  const state = createInitialState();
  const count = (change: (s: typeof state) => void) => {
    const copy = structuredClone(state);
    change(copy);
    const report: SanitizeReport = { dropped: 0 };
    sanitizeState(copy, { report });
    return report.dropped;
  };
  const { appearance } = state.workspaces[0];
  assert.equal(count(() => undefined), 0);
  assert.equal(count((s) => {
    s.themeTemplates = Array.from({ length: MAX_THEME_TEMPLATES + 1 }, (_, i) => ({ id: `t${i}`, name: `T${i}`, appearance, createdAt: 1 }));
  }), 1);
  assert.equal(count((s) => {
    s.workspaces[0].shortcuts = Array.from({ length: MAX_SHORTCUTS + 1 }, (_, i) => ({ id: `s${i}`, title: 'x', url: `https://a.example/${i}` }));
  }), 1);
});

test('a workspace icon keeps whole emoji, and the names of built-in icons are not cut', () => {
  assert.equal(trimIcon(' 👨‍👩‍👧‍👦 '), '👨‍👩‍👧‍👦');
  assert.equal(trimIcon('👨‍👩‍👧‍👦👨‍👩‍👧‍👦'), '👨‍👩‍👧‍👦');
  assert.equal(trimIcon('abcdefghij'), 'abcdefgh');
  assert.equal(trimIcon('   '), '');
  const { c, cleanup } = setup();
  try {
    const { appearance } = c.getState().workspaces[0];
    const make = (iconType: 'lucide' | 'emoji', icon: string) =>
      c.createWorkspace({ name: 'X', iconType, icon, isolated: true, appearance }).icon;
    assert.equal(make('lucide', 'graduation-cap'), 'graduation-cap');
    assert.equal(make('emoji', '👨‍👩‍👧‍👦'), '👨‍👩‍👧‍👦');
  } finally {
    cleanup();
  }
});

test('arrow keys, Home and End move through a tab list', () => {
  assert.equal(nextTabIndex('ArrowDown', 2, 3), 0);
  assert.equal(nextTabIndex('ArrowUp', 0, 3), 2);
  assert.equal(nextTabIndex('Home', 2, 3), 0);
  assert.equal(nextTabIndex('End', 0, 3), 2);
  assert.equal(nextTabIndex('a', 0, 3), null);
  assert.equal(nextTabIndex('ArrowDown', -1, 3), null);
});

test('a folder can be renamed, an empty name is ignored', () => {
  const { c, cleanup } = setup();
  try {
    const folder = c.createFolder(c.getState().activeWorkspaceId, 'Eski');
    const name = () => c.getState().folders.find((f) => f.id === folder?.id)?.name;
    c.updateFolder(folder!.id, { name: '  Yeni  ' });
    assert.equal(name(), 'Yeni');
    c.updateFolder(folder!.id, { name: '   ' });
    assert.equal(name(), 'Yeni');
  } finally {
    cleanup();
  }
});

test('a huge import file is refused before it is read', () => {
  const { storage, cleanup } = setup();
  try {
    const file = path.join(storage.dataDir, 'huge.json');
    fs.writeFileSync(file, '');
    fs.truncateSync(file, 65 * 1024 * 1024);
    assert.equal(storage.importFromFile(file), null);
    assert.equal(storage.importFromFile(path.join(storage.dataDir, 'missing.json')), null);
  } finally {
    cleanup();
  }
});

test('download indicator summarizes active progress and detects fresh completions without false triggers', () => {
  const mk = (overrides: Partial<DownloadItemState>): DownloadItemState => ({
    id: 'dl-1',
    filename: 'report.pdf',
    url: 'https://example.com/report.pdf',
    savePath: 'C:\\Downloads\\report.pdf',
    receivedBytes: 0,
    totalBytes: 1000,
    state: 'progressing',
    startedAt: 100_000,
    ...overrides,
  });

  // Idle when no active downloads
  assert.deepEqual(summarizeActiveDownloads([mk({ state: 'completed', receivedBytes: 1000 })]), {
    activeCount: 0,
    progress: null,
    percent: null,
    receivedBytes: 0,
    totalBytes: 0,
    primaryFilename: null,
  });

  // Aggregate determinate progress across multiple downloads
  const multi = summarizeActiveDownloads([
    mk({ id: 'dl-2', filename: 'second.zip', receivedBytes: 500, totalBytes: 1000 }),
    mk({ id: 'dl-1', filename: 'first.zip', receivedBytes: 1000, totalBytes: 3000 }),
  ]);
  assert.equal(multi.activeCount, 2);
  assert.equal(multi.percent, 38);
  assert.equal(multi.primaryFilename, 'second.zip');

  // Unknown totalBytes turns aggregate progress indeterminate while keeping receivedBytes
  const unknown = summarizeActiveDownloads([
    mk({ id: 'dl-1', receivedBytes: 2048, totalBytes: 4096 }),
    mk({ id: 'dl-2', receivedBytes: 1024, totalBytes: 0 }),
  ]);
  assert.equal(unknown.activeCount, 2);
  assert.equal(unknown.progress, null);
  assert.equal(unknown.percent, null);
  assert.equal(unknown.receivedBytes, 3072);

  // Initial mount never fires notifications for pre-existing completed items
  const initial = detectDownloadTransitions(
    [mk({ id: 'old', state: 'completed', startedAt: 99_500 })],
    new Map(),
    true,
    100_000
  );
  assert.equal(initial.started.length, 0);
  assert.equal(initial.completed.length, 0);

  // Progressing -> completed transition and fast completion within window both notify
  const step1 = detectDownloadTransitions(
    [mk({ id: 'a', state: 'progressing', startedAt: 100_000 })],
    initial.nextSeen,
    false,
    100_500
  );
  assert.deepEqual(step1.started.map((d) => d.id), ['a']);

  const step2 = detectDownloadTransitions(
    [
      mk({ id: 'a', state: 'completed', startedAt: 100_000 }),
      mk({ id: 'fast', filename: 'tiny.png', state: 'completed', startedAt: 101_000 }),
      mk({ id: 'stale', state: 'completed', startedAt: 101_500 - FAST_DOWNLOAD_WINDOW_MS - 1 }),
    ],
    step1.nextSeen,
    false,
    101_500
  );
  assert.deepEqual(step2.completed.map((d) => d.id), ['a', 'fast']);

  // Switching workspaces hides and then re-exposes an already-seen download without re-triggering
  const away = detectDownloadTransitions([], step2.nextSeen, false, 102_000);
  const back = detectDownloadTransitions(
    [mk({ id: 'fast', filename: 'tiny.png', state: 'completed', startedAt: 101_000 })],
    away.nextSeen,
    false,
    102_500
  );
  assert.equal(back.completed.length, 0);

  // Interrupted emits once; cancelled does not emit
  const failStart = detectDownloadTransitions(
    [
      mk({ id: 'err', state: 'progressing', startedAt: 103_000 }),
      mk({ id: 'can', state: 'progressing', startedAt: 103_000 }),
    ],
    back.nextSeen,
    false,
    103_100
  );
  const failEnd = detectDownloadTransitions(
    [
      mk({ id: 'err', state: 'interrupted', startedAt: 103_000 }),
      mk({ id: 'can', state: 'cancelled', startedAt: 103_000 }),
    ],
    failStart.nextSeen,
    false,
    103_500
  );
  assert.deepEqual(failEnd.interrupted.map((d) => d.id), ['err']);
  assert.equal(failEnd.completed.length, 0);

  // Ring geometry and compact byte formatting
  const half = ringDashOffset(0.5, 10);
  assert.ok(Math.abs(half.dashOffset - half.circumference / 2) < 1e-9);
  assert.equal(ringDashOffset(1.5, 10).dashOffset, 0);
  assert.equal(ringDashOffset(Number.NaN, 10).dashOffset, half.circumference);
  assert.equal(formatCompactBytes(512), '512 B');
  assert.equal(formatCompactBytes(2048), '2.0 KB');
  assert.equal(formatCompactBytes(15 * 1024), '15 KB');
  assert.equal(formatCompactBytes(2.5 * 1024 * 1024), '2.5 MB');
  assert.equal(formatCompactBytes(1.5 * 1024 * 1024 * 1024), '1.5 GB');
});
