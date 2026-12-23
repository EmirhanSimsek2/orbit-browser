import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BaseWindow as ElectronWindow, Input } from 'electron';
import { BaseWindow, stub, type StubWebContents } from './electronStub';
import { BrowserController } from '../src/main/browserController';
import { createInitialState, StorageEngine } from '../src/main/storage';
import { SlidingWindowLimiter } from '../src/main/tabPolicy';
import type { BookmarkItem, Tab } from '../src/shared/types';

const tick = () => new Promise((resolve) => setImmediate(resolve));

function setup() {
  stub.reset();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-controller-'));
  stub.userData = dataDir;
  const storage = new StorageEngine(dataDir);
  const log = {
    toasts: [] as string[],
    shortcuts: [] as string[],
    bookmarks: [] as BookmarkItem[][],
    shellFocus: 0,
  };
  const c = new BrowserController(
    new BaseWindow() as unknown as ElectronWindow,
    storage,
    createInitialState(),
    {
      onStateBroadcast: () => undefined,
      onBookmarksChanged: (b) => void log.bookmarks.push(b),
      onFocusShell: () => void log.shellFocus++,
      onShortcut: (a) => void log.shortcuts.push(a),
      onToast: (m) => void log.toasts.push(m),
      onFindResult: () => undefined,
      onFullscreenChanged: () => undefined,
      onAuthRequired: () => undefined,
      onAuthCancelled: () => undefined,
    }
  );
  const open = (url: string, wsId?: string): { tab: Tab; wc: StubWebContents } => {
    const tab = c.createTab(wsId, url, true);
    return { tab, wc: stub.views[stub.views.length - 1].webContents };
  };
  const hasTab = (id: string) => c.getState().tabs.some((t) => t.id === id);
  const cleanup = () => {
    c.dispose();
    fs.rmSync(dataDir, { recursive: true, force: true });
  };
  return { c, storage, log, open, hasTab, cleanup };
}

function key(k: string, mods: Partial<Input> = {}): Input {
  return {
    type: 'keyDown', key: k, code: '', control: true, shift: false, alt: false, meta: false,
    ...mods,
  } as Input;
}

test('a tab session sends the native User-Agent to Google sign-in only', () => {
  const { open, cleanup } = setup();
  try {
    open('https://accounts.google.com/');
    const [listener] = stub.beforeSendHeaders.values();
    const send = (url: string) => {
      let result: { requestHeaders?: Record<string, string> } = {};
      listener({ url, requestHeaders: { 'User-Agent': 'clean' } }, (r) => (result = r));
      return result.requestHeaders?.['User-Agent'];
    };
    assert.match(send('https://accounts.google.com/signin') ?? '', /Electron\//);
    assert.equal(send('https://example.com/'), undefined);
  } finally {
    cleanup();
  }
});

test('closing a tab with unsaved changes asks first and keeps it when the user stays', async () => {
  const { c, open, hasTab, cleanup } = setup();
  try {
    const { tab, wc } = open('https://form.example/');
    wc.hasUnsavedChanges = true;

    stub.dialogAnswers = [1]; // Sayfada Kal
    c.closeTab(tab.id);
    await tick();
    assert.equal(stub.dialogs.length, 1);
    assert.equal(hasTab(tab.id), true);
    assert.equal(wc.destroyed, false);

    stub.dialogAnswers = [0]; // Ayrıl
    c.closeTab(tab.id);
    await tick();
    assert.equal(hasTab(tab.id), false);
    assert.equal(c.getClosedTabs().filter((t) => t.url === 'https://form.example/').length, 1);
  } finally {
    cleanup();
  }
});

test('a page that closes itself removes its tab, and one without unsaved changes closes silently', async () => {
  const { c, open, hasTab, cleanup } = setup();
  try {
    const a = open('https://a.example/');
    a.wc.close();
    await tick();
    assert.equal(hasTab(a.tab.id), false);

    const b = open('https://b.example/');
    c.closeTab(b.tab.id);
    await tick();
    assert.equal(hasTab(b.tab.id), false);
    assert.equal(stub.dialogs.length, 0);
  } finally {
    cleanup();
  }
});

test('iframe navigations never reach history or the tab URL', () => {
  const { c, open, cleanup } = setup();
  try {
    const { tab, wc } = open('https://site.example/');
    wc.emit('did-navigate-in-page', {}, 'https://ads.example/frame#1', false);
    assert.equal(c.getState().tabs.find((t) => t.id === tab.id)?.url, 'https://site.example/');
    assert.equal(c.getHistory('ads.example').length, 0);
    wc.url = 'https://site.example/#ok';
    wc.emit('did-navigate-in-page', {}, wc.url, true);
    assert.equal(c.getState().tabs.find((t) => t.id === tab.id)?.url, 'https://site.example/#ok');
  } finally {
    cleanup();
  }
});

test('the favicon of the previous site is dropped when the host changes', () => {
  const { c, open, cleanup } = setup();
  try {
    const { tab, wc } = open('https://one.example/');
    const live = c.getState().tabs.find((t) => t.id === tab.id)!;
    live.favicon = 'data:image/png;base64,AAAA';
    wc.commit('https://one.example/page');
    assert.equal(live.favicon, 'data:image/png;base64,AAAA');
    wc.commit('https://two.example/');
    assert.equal(live.favicon, undefined);
  } finally {
    cleanup();
  }
});

test('a page cannot open unlimited tabs, and a background page cannot steal the screen', () => {
  const limiter = new SlidingWindowLimiter(2, 1000);
  assert.deepEqual(
    [0, 1, 2, 1001].map((t) => limiter.tryAcquire('a', t)),
    [true, true, false, true]
  );

  const { c, log, open, cleanup } = setup();
  try {
    const { wc: background } = open('https://popup.example/');
    const { tab: visible } = open('https://visible.example/');
    const before = c.getState().tabs.length;
    for (let i = 0; i < 20; i++) {
      background.windowOpenHandler?.({
        url: `https://spam.example/${i}`,
        disposition: 'foreground-tab',
      });
    }
    assert.equal(c.getState().tabs.length, before + 6);
    assert.ok(log.toasts.some((m) => m.includes('çok fazla sekme')));
    const state = c.getState();
    const ws = state.workspaces.find((w) => w.id === state.activeWorkspaceId);
    assert.equal(ws?.activeTabId, visible.id);
  } finally {
    cleanup();
  }
});

test('a workspace is not deleted when its safety snapshot cannot be written', () => {
  const { c, storage, log, cleanup } = setup();
  try {
    const target = c.getState().workspaces[1].id;
    storage.createSnapshot = () => null;
    assert.equal(c.deleteWorkspace(target), false);
    assert.ok(c.getState().workspaces.some((w) => w.id === target));
    assert.ok(log.toasts.some((m) => m.includes('yedeği alınamadı')));
  } finally {
    cleanup();
  }
});

test('clearing cookies keeps history; clearing history needs a yes and also drops closed tabs', async () => {
  const { c, open, cleanup } = setup();
  try {
    const wsId = c.getState().activeWorkspaceId;
    const { tab } = open('https://kept.example/');
    c.closeTab(tab.id);
    await tick();

    stub.dialogAnswers = [0];
    await c.clearWorkspaceSession(wsId);
    assert.equal(stub.clearedPartitions.length, 1);
    assert.equal(c.getHistory('kept.example').length, 1);

    stub.dialogAnswers = [1];
    assert.equal(await c.confirmAndClearWorkspaceHistory(wsId), false);
    assert.equal(c.getHistory('kept.example').length, 1);

    stub.dialogAnswers = [0];
    assert.equal(await c.confirmAndClearWorkspaceHistory(wsId), true);
    assert.equal(c.getHistory('kept.example').length, 0);
    assert.equal(c.getClosedTabs().some((t) => t.url.includes('kept.example')), false);
  } finally {
    cleanup();
  }
});

test('a chosen closed tab reopens in its own workspace', async () => {
  const { c, open, cleanup } = setup();
  try {
    const [first, second] = c.getState().workspaces;
    c.switchWorkspace(first.id);
    const a = open('https://first.example/', first.id);
    c.closeTab(a.tab.id);
    await tick();
    const b = open('https://later.example/', first.id);
    c.closeTab(b.tab.id);
    await tick();
    c.switchWorkspace(second.id);

    const item = c.getClosedTabs().find((t) => t.url === 'https://first.example/');
    const reopened = c.reopenClosedTab(item?.id);
    assert.equal(reopened?.url, 'https://first.example/');
    assert.equal(reopened?.workspaceId, first.id);
    assert.equal(c.reopenClosedTab('missing-id'), null);
  } finally {
    cleanup();
  }
});

test('switching an isolated workspace to the shared session asks about its private data', async () => {
  const { c, cleanup } = setup();
  try {
    const appearance = c.getState().workspaces[0].appearance;
    const ws = c.createWorkspace({
      name: 'İzole', iconType: 'emoji', icon: '🔒', isolated: true, appearance,
    });
    stub.dialogAnswers = [2]; // İptal
    assert.equal(await c.updateWorkspaceWithPrompt({ id: ws.id, isolated: false }), null);
    assert.equal(c.getState().workspaces.find((w) => w.id === ws.id)?.isolated, true);

    stub.dialogAnswers = [0]; // Sil ve Geç
    const updated = await c.updateWorkspaceWithPrompt({ id: ws.id, isolated: false });
    assert.equal(updated?.isolated, false);
    assert.deepEqual(stub.clearedPartitions, [`persist:ws-${ws.id}`]);
  } finally {
    cleanup();
  }
});

test('adblock changes in a private workspace stay in memory only', () => {
  const { c, cleanup } = setup();
  try {
    c.createEphemeralWorkspace();
    c.toggleAdblockSite('secret.example');
    assert.ok(c.getState().settings.adBlockAllowlist.includes('secret.example'));
    assert.equal(JSON.stringify(c.toPersistedState()).includes('secret.example'), false);
    c.toggleAdblockSite('secret.example');
    assert.equal(c.getState().settings.adBlockAllowlist.includes('secret.example'), false);
  } finally {
    cleanup();
  }
});

test('restoring a backup keeps private workspaces open', () => {
  const { c, open, hasTab, cleanup } = setup();
  try {
    const backup = structuredClone(c.toPersistedState());
    const priv = c.createEphemeralWorkspace();
    const { tab, wc } = open('https://private.example/', priv.id);
    c.replaceState(backup);
    assert.ok(c.getState().workspaces.some((w) => w.id === priv.id));
    assert.equal(hasTab(tab.id), true);
    assert.equal(wc.destroyed, false);
  } finally {
    cleanup();
  }
});

test('putting an Essential tab to sleep falls back to a tab of the active workspace', () => {
  const { c, open, cleanup } = setup();
  try {
    const [first, second] = c.getState().workspaces;
    c.switchWorkspace(first.id);
    const { tab } = open('https://essential.example/', first.id);
    c.toggleEssentialTab(tab.id);
    c.switchWorkspace(second.id);
    c.createTab(second.id, 'https://second.example/', true);
    c.activateTab(tab.id);
    c.sleepTab(tab.id);
    const state = c.getState();
    const activeId = state.workspaces.find((w) => w.id === state.activeWorkspaceId)?.activeTabId;
    const active = state.tabs.find((t) => t.id === activeId);
    assert.notEqual(active?.id, tab.id);
    assert.ok(active?.essential || active?.workspaceId === state.activeWorkspaceId);
  } finally {
    cleanup();
  }
});

test('saving a theme template over the limit is refused, not silently dropped', () => {
  const { c, cleanup } = setup();
  try {
    const appearance = c.getState().workspaces[0].appearance;
    let last: { ok: boolean; error?: string } = { ok: true };
    for (let i = 0; i < 60 && last.ok; i++) last = c.saveThemeTemplate(`Şablon ${i}`, appearance);
    assert.equal(last.ok, false);
    assert.ok(last.error);
    const templates = c.getState().themeTemplates;
    assert.ok(templates.some((t) => t.name === 'Şablon 0'));
    assert.equal(c.saveThemeTemplate('Şablon 0', appearance).ok, true); // updating still works
    assert.equal(c.getState().themeTemplates.length, templates.length);
  } finally {
    cleanup();
  }
});

test('bookmarks are sent on their own channel and only when they change', () => {
  const { c, log, cleanup } = setup();
  try {
    assert.equal('bookmarks' in c.getState(), false);
    c.getBookmarks();
    log.bookmarks.length = 0;
    c.retrySave();
    assert.equal(log.bookmarks.length, 0);
    c.toggleBookmark({ url: 'https://x.example/AbC', title: 'X' });
    c.toggleBookmark({ url: 'https://X.example/aBc', title: 'Y' });
    c.retrySave();
    assert.equal(log.bookmarks.length, 2);
    assert.equal(
      log.bookmarks[1].filter((b) => b.url.toLowerCase().includes('x.example/abc')).length,
      2 // the path is case-sensitive, so these are different pages
    );
  } finally {
    cleanup();
  }
});

test('while an overlay is open, tab shortcuts are swallowed and the keyboard belongs to the shell', () => {
  const { c, log, open, hasTab, cleanup } = setup();
  try {
    const { tab, wc } = open('https://under.example/');
    c.setOverlayOpen(true);
    assert.equal(log.shellFocus, 1);
    assert.equal(c.handleKeyboardInput(key('w'), 'shell'), true);
    assert.equal(hasTab(tab.id), true);

    const focusedBefore = wc.focused;
    c.setOverlayOpen(false);
    assert.equal(wc.focused, focusedBefore + 1);
    c.handleKeyboardInput(key('f'), 'page');
    assert.deepEqual(log.shortcuts, ['open-find']);
    assert.equal(log.shellFocus, 2);

    // A palette command that opens a sidebar field keeps the keyboard in the shell
    c.setOverlayOpen(true);
    const focused = wc.focused;
    c.setOverlayOpen(false, true);
    assert.equal(wc.focused, focused);
  } finally {
    cleanup();
  }
});

test('find starts a new session for new text and continues it when stepping', () => {
  const { c, open, cleanup } = setup();
  try {
    const { wc } = open('https://find.example/');
    c.findInPage('abc', true, true);
    c.findInPage('abc', false, false);
    assert.deepEqual(wc.findCalls.map((f) => f.options), [
      { forward: true, findNext: true },
      { forward: false, findNext: false },
    ]);
  } finally {
    cleanup();
  }
});
