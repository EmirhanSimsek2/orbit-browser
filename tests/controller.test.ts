import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BaseWindow as ElectronWindow, Input } from 'electron';
import { BaseWindow, dialog, stub, type StubWebContents } from './electronStub';
import { key, setup, tick } from './controllerSetup';
import { AdblockEngine } from '../src/main/adblockEngine';
import { BrowserController, resolveHistoryLimit } from '../src/main/browserController';
import { MAX_HISTORY_PER_SCOPE } from '../src/main/historyStore';
import { SessionPolicy } from '../src/main/sessionPolicy';
import { createInitialState, StorageEngine } from '../src/main/storage';
import { formatAuthPopupWindowTitle, isRunnableFile, SlidingWindowLimiter } from '../src/main/tabPolicy';
import { formatExternalUrlForPrompt, formatSiteForPrompt, isPrivateHost } from '../src/main/urlUtils';
import { visibleAuthRequests } from '../src/renderer/components/AuthDialog';
import { groupHistoryByDay } from '../src/renderer/components/SidebarDrawers';
import { PAGE_IPC } from '../src/shared/ipc';
import type { AuthPromptRequest, BookmarkItem, ScreenShareRequest, Tab } from '../src/shared/types';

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

test('a page with typed text is not put to sleep unasked, until the text is gone', async () => {
  const { c, open, cleanup } = setup();
  try {
    const { tab, wc } = open('https://form.example/');
    const live = () => c.getState().tabs.find((t) => t.id === tab.id)!;
    const typed = (edited: boolean) =>
      wc.ipc.emit(PAGE_IPC.EDITED, { sender: wc, senderFrame: { ...wc.mainFrame, parent: null } }, edited);
    typed(true);
    open('https://other.example/');

    assert.equal(c.sleepInactiveTabs(), 0);
    assert.equal(wc.destroyed, false);

    c.sleepTab(tab.id); // the user is asked, and a dismissed question keeps the page
    assert.equal(stub.dialogs.length, 1);
    assert.equal(live().sleeping, false);

    assert.equal(c.confirmQuit(), false);
    assert.match(stub.dialogs[1].detail ?? '', /form\.example/);
    stub.dialogAnswers = [0];
    assert.equal(c.confirmQuit(), true);

    typed(false); // sent or deleted
    assert.equal(c.confirmQuit(), true);
    assert.equal(stub.dialogs.length, 3);
    assert.equal(c.sleepInactiveTabs(), 1);
    assert.equal(live().sleeping, true);
  } finally {
    cleanup();
  }
});

test('text typed into an iframe protects the page until it is left; shortcuts do not count', () => {
  const { c, open, cleanup } = setup();
  try {
    const { wc } = open('https://form.example/');
    const press = (input: Input) => wc.emit('before-input-event', { preventDefault: () => undefined }, input);
    wc.focusedFrame = { url: 'https://editor.example/' };
    open('https://other.example/');
    press(key('c'));
    press(key('Enter', { control: false }));
    assert.equal(c.confirmQuit(), true);
    press(key('a', { control: false }));
    assert.equal(c.confirmQuit(), false);
    wc.commit('https://form.example/sent');
    assert.equal(c.confirmQuit(), true);
  } finally {
    cleanup();
  }
});

test('running downloads are named before quitting', () => {
  const { c, open, cleanup } = setup();
  try {
    open('https://files.example/');
    const item = Object.assign(new EventEmitter(), {
      getFilename: () => 'a.zip', getSavePath: () => '', getURL: () => 'https://files.example/a.zip',
      getTotalBytes: () => 10, getReceivedBytes: () => 1, cancel: () => undefined,
    });
    [...stub.downloadListeners.values()][0]({}, item);
    assert.equal(c.confirmQuit(), false);
    assert.match(stub.dialogs[0].detail ?? '', /1 active download/);
    item.emit('done', {}, 'completed');
    assert.equal(c.confirmQuit(), true);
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
    assert.ok(log.toasts.some((m) => m.includes('too many tabs')));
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
    assert.ok(log.toasts.some((m) => m.includes('safety backup')));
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

// --- Privacy and security limits ---

const viewOf = (wc: StubWebContents) => stub.views.find((v) => v.webContents === wc)!;
const liveTab = (c: BrowserController, id: string) => c.getState().tabs.find((t) => t.id === id)!;
const isolated = (c: BrowserController) =>
  c.createWorkspace({
    name: 'İzole', iconType: 'emoji', icon: '🔒', isolated: true,
    appearance: c.getState().workspaces[0].appearance,
  });

test('a visible page may open an empty window to fill; a background page may not', () => {
  const { open, cleanup } = setup();
  try {
    const { wc } = open('https://shop.example/');
    const ask = () =>
      wc.windowOpenHandler?.({ url: 'about:blank', disposition: 'foreground-tab' }) as {
        action: string;
        overrideBrowserWindowOptions?: { webPreferences?: Record<string, unknown> };
      };
    const answer = ask();
    assert.equal(answer.action, 'allow');
    assert.deepEqual(answer.overrideBrowserWindowOptions?.webPreferences, {
      partition: stub.views[stub.views.length - 1].options?.webPreferences?.partition,
      sandbox: true, contextIsolation: true, nodeIntegration: false,
    });
    open('https://other.example/');
    assert.equal(ask().action, 'deny');
  } finally {
    cleanup();
  }
});

test('a form posted to a new tab keeps its data and referrer; one with files is refused', () => {
  const { c, open, log, cleanup } = setup();
  try {
    const { wc } = open('https://shop.example/');
    const post = (data: unknown[]) =>
      wc.windowOpenHandler?.({
        url: 'https://pay.example/start', disposition: 'foreground-tab',
        referrer: { url: 'https://shop.example/', policy: 'origin' },
        postBody: { contentType: 'application/x-www-form-urlencoded', data },
      });
    const data = [{ type: 'rawData', bytes: Buffer.from('a=1') }];
    post(data);
    const paid = stub.views[stub.views.length - 1].webContents;
    assert.deepEqual(paid.loadOptions, [{
      httpReferrer: { url: 'https://shop.example/', policy: 'origin' },
      postData: data, extraHeaders: 'content-type: application/x-www-form-urlencoded',
    }]);

    const before = c.getState().tabs.length;
    open('https://shop.example/');
    post([{ type: 'file', filePath: 'C:\\secret.txt' }]);
    assert.equal(c.getState().tabs.length, before + 1);
    assert.match(log.toasts.at(-1) ?? '', /form with files/);
  } finally {
    cleanup();
  }
});

test('a link of an Essential opens in the active workspace unless that has another session', () => {
  const { c, open, log, cleanup } = setup();
  try {
    const sharedWorkspace = () =>
      c.createWorkspace({
        name: 'Ortak', iconType: 'emoji', icon: '🌍', isolated: false,
        appearance: c.getState().workspaces[0].appearance,
      });
    const home = sharedWorkspace();
    const shared = sharedWorkspace();
    const { tab, wc } = open('https://mail.example/', home.id);
    c.toggleEssentialTab(tab.id);
    const follow = () => wc.windowOpenHandler?.({ url: 'https://news.example/', disposition: 'foreground-tab' });
    const newest = () => c.getState().tabs.at(-1)!;

    c.switchWorkspace(shared.id);
    c.activateTab(tab.id);
    follow();
    assert.equal(newest().workspaceId, shared.id);
    assert.equal(c.getState().activeWorkspaceId, shared.id);
    assert.equal(c.duplicateTab(tab.id)?.workspaceId, shared.id);
    assert.equal(log.toasts.length, 0);

    const other = isolated(c);
    c.switchWorkspace(other.id);
    c.activateTab(tab.id);
    follow();
    assert.equal(newest().workspaceId, home.id);
    assert.match(log.toasts.at(-1) ?? '', /Essential/);
  } finally {
    cleanup();
  }
});

test('sharing the screen asks every time, accepts only an offered source and shows on the tab', async () => {
  const { c, open, log, cleanup } = setup();
  try {
    const { tab, wc } = open('https://meet.example/');
    const [handler] = stub.displayMediaHandlers.values();
    const ask = (over: object = {}) =>
      new Promise((resolve) =>
        handler({
          frame: { wc, parent: null }, securityOrigin: 'https://meet.example/',
          videoRequested: true, audioRequested: true, userGesture: true, ...over,
        }, resolve)
      );
    const sources = () => log.shares.at(-1)!;

    let answer = ask();
    await tick();
    assert.equal(sources().host, 'meet.example');
    assert.deepEqual(sources().sources.map((s) => s.kind), ['screen', 'window']);
    assert.equal(await ask(), null); // one question at a time
    c.answerScreenShare('wrong-id', { sourceId: 'screen:0:0', systemAudio: true });
    c.answerScreenShare(sources().requestId, { sourceId: 'window:7:0', systemAudio: false });
    assert.equal(((await answer) as { video: { id: string } }).video.id, 'window:7:0');
    assert.deepEqual(liveTab(c, tab.id).mediaGrants, [{ kind: 'screen', origin: 'https://meet.example' }]);

    answer = ask();
    await tick();
    c.answerScreenShare(sources().requestId, { sourceId: 'window:999:0', systemAudio: true });
    assert.equal(await answer, null);

    answer = ask();
    await tick();
    wc.commit('https://meet.example/left');
    assert.equal(await answer, null);
    assert.deepEqual(log.cancelledShares, [sources().requestId]);

    assert.equal(await ask({ userGesture: false }), null);
    c.setOverlayOpen(true);
    assert.equal(await ask(), null);
    assert.equal(log.shares.length, 3);
  } finally {
    cleanup();
  }
});

test('sign-in popups count against the limit of pages a site may open', () => {
  const { open, log, cleanup } = setup();
  try {
    const { wc } = open('https://popup.example/');
    const answers = Array.from({ length: 10 }, (_, i) =>
      wc.windowOpenHandler?.({
        url: `https://accounts.google.com/o/oauth2/auth?n=${i}`,
        disposition: 'new-window',
      }) as { action: string }
    );
    assert.equal(answers.filter((a) => a.action === 'allow').length, 6);
    assert.equal(answers[9].action, 'deny');
    assert.ok(log.toasts.some((m) => m.includes('too many tabs')));
  } finally {
    cleanup();
  }
});

test('clearing a session closes its pages first, then reloads the visible one', async () => {
  const { c, log, open, cleanup } = setup();
  try {
    const ws = isolated(c);
    const other = c.getState().workspaces[0];
    const outside = open('https://outside.example/', other.id);
    const background = open('https://background.example/', ws.id);
    const active = open('https://active.example/', ws.id);
    background.wc.closesSlowly = true;
    active.wc.closesSlowly = true;

    let openGate = () => {};
    stub.clearGate = new Promise((resolve) => (openGate = resolve));
    stub.dialogAnswers = [0];
    const done = c.clearWorkspaceSession(ws.id);
    await new Promise((resolve) => setTimeout(resolve, 30));

    assert.match(stub.dialogs[0].detail ?? '', /will reload/);
    assert.deepEqual(stub.timeline.slice(-1), [`cleared persist:ws-${ws.id}`]);
    assert.equal(stub.timeline.filter((e) => e.startsWith('closed')).length, 2);

    // Nothing may load in the session while it is being cleared
    const views = stub.views.length;
    c.activateTab(background.tab.id);
    c.navigate('https://elsewhere.example/', active.tab.id);
    c.activateTab(active.tab.id);
    assert.equal(stub.views.length, views);
    assert.equal(log.toasts.length, 0);

    openGate();
    await done;
    assert.deepEqual(stub.clearedAuthCaches, [`persist:ws-${ws.id}`]);
    assert.equal(outside.wc.destroyed, false);
    assert.equal(stub.views.length, views + 1);
    assert.deepEqual(stub.views[views].webContents.loadedUrls, ['https://elsewhere.example/']);
    assert.equal(liveTab(c, background.tab.id).sleeping, true);
    assert.deepEqual(log.toasts, ['Session and cookies cleared.']);
  } finally {
    cleanup();
  }
});

test('a session that could not be cleared is reported, never announced as cleared', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { c, log, cleanup } = setup();
  try {
    const ws = isolated(c);
    stub.failClearCache = true;

    stub.dialogAnswers = [0];
    await c.clearWorkspaceSession(ws.id);
    assert.match(log.toasts.at(-1) ?? '', /Could not clear all/);

    stub.dialogAnswers = [0]; // Sil ve Geç
    assert.equal(await c.updateWorkspaceWithPrompt({ id: ws.id, isolated: false }), null);
    assert.equal(c.getState().workspaces.find((w) => w.id === ws.id)?.isolated, true);
    assert.match(log.toasts.at(-1) ?? '', /stayed isolated/);

    const showMessageBox = t.mock.method(dialog, 'showMessageBox', async () => ({
      response: 0, checkboxChecked: true,
    }));
    assert.equal(await c.confirmAndDeleteWorkspace(ws.id), true);
    showMessageBox.mock.restore();
    assert.match(log.toasts.at(-1) ?? '', /some session data could not be cleared/);
    assert.equal(log.toasts.some((m) => /Session and cookies cleared|session data deleted/.test(m)), false);
  } finally {
    cleanup();
  }
});

test('deleting a workspace with its data waits for an Essential page that used its session', async () => {
  const { c, open, cleanup } = setup();
  try {
    const ws = isolated(c);
    const { tab, wc } = open('https://essential.example/', ws.id);
    c.toggleEssentialTab(tab.id);
    wc.closesSlowly = true;
    c.deleteWorkspace(ws.id, true);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(stub.timeline, [
      'closed https://essential.example/',
      `cleared persist:ws-${ws.id}`,
    ]);
  } finally {
    cleanup();
  }
});

test('credentials in an address are used for the load only', async () => {
  const { c, open, cleanup } = setup();
  try {
    const { tab, wc } = open('https://user:s3cret@login.example/a');
    assert.deepEqual(wc.loadedUrls, ['https://user:s3cret@login.example/a']);
    assert.equal(liveTab(c, tab.id).url, 'https://login.example/a');

    wc.url = 'https://user:s3cret@login.example/a#b';
    wc.emit('did-navigate-in-page', {}, wc.url, true);
    wc.emit('did-stop-loading');
    assert.equal(liveTab(c, tab.id).url, 'https://login.example/a#b');
    wc.emit('did-fail-load', {}, -105, 'x', 'https://user:s3cret@down.example/', true);
    assert.equal(liveTab(c, tab.id).error?.url, 'https://down.example/');

    // A tab without a page loads the address it was given, not the one it shows
    const empty = c.createTab(undefined, '', true);
    c.navigate('user:s3cret@typed.example', empty.id);
    assert.deepEqual(stub.views.at(-1)?.webContents.loadedUrls, ['https://user:s3cret@typed.example/']);
    assert.equal(liveTab(c, empty.id).url, 'https://typed.example/');

    const background = c.createTab(undefined, 'https://user:s3cret@back.example/', false);
    assert.deepEqual(stub.views.at(-1)?.webContents.loadedUrls, ['https://user:s3cret@back.example/']);
    assert.equal(background.url, 'https://back.example/');

    c.closeTab(tab.id);
    await tick();
    const kept = JSON.stringify([c.getState().tabs, c.getClosedTabs(), c.getHistory(), c.toPersistedState()]);
    assert.ok(kept.includes('login.example'));
    assert.equal(kept.includes('s3cret'), false);
  } finally {
    cleanup();
  }
});

test('clearing history also removes it from state.json.bak', async () => {
  const { c, storage, open, cleanup } = setup();
  try {
    const { tab } = open('https://forgotten.example/');
    c.closeTab(tab.id);
    await tick();
    c.retrySave();
    c.toggleBookmark({ url: 'https://other.example/', title: 'x' });
    assert.ok(fs.readFileSync(storage.backupPath, 'utf-8').includes('forgotten.example'));

    stub.dialogAnswers = [0];
    await c.confirmAndClearWorkspaceHistory();
    for (const file of [storage.statePath, storage.backupPath]) {
      assert.equal(fs.readFileSync(file, 'utf-8').includes('forgotten.example'), false, file);
    }
  } finally {
    cleanup();
  }
});

test('a snapshot is deleted only after a yes', async () => {
  const { c, storage, cleanup } = setup();
  try {
    const snap = storage.createSnapshot(c.toPersistedState(), 'manual')!;
    const exists = () => storage.listSnapshots().some((s) => s.filename === snap.filename);
    stub.dialogAnswers = [1];
    assert.deepEqual(await c.confirmAndDeleteSnapshot(snap.filename), { ok: false });
    assert.equal(exists(), true);
    stub.dialogAnswers = [0];
    assert.deepEqual(await c.confirmAndDeleteSnapshot(snap.filename), { ok: true });
    assert.equal(exists(), false);

    const asked = stub.dialogs.length;
    assert.equal((await c.confirmAndDeleteSnapshot('../state.json')).ok, false);
    assert.equal(stub.dialogs.length, asked);
  } finally {
    cleanup();
  }
});

test('Essentials cannot be opened or split inside a private workspace', () => {
  const { c, log, open, cleanup } = setup();
  try {
    const { tab } = open('https://essential.example/');
    c.toggleEssentialTab(tab.id);
    const priv = c.createEphemeralWorkspace();
    const own = c.createTab(priv.id, 'https://private.example/', true);
    const active = () => c.getState().workspaces.find((w) => w.id === priv.id)!;

    c.activateTab(tab.id);
    c.openSplitView(own.id, tab.id);
    c.openSplitView(tab.id);
    assert.equal(active().activeTabId, own.id);
    assert.equal(active().splitTabIds ?? null, null);
    assert.equal(log.toasts.filter((m) => m.includes('cannot be opened in a private workspace')).length, 3);
  } finally {
    cleanup();
  }
});

test('a password prompt names its page and server and waits for its own tab', () => {
  const { c, log, open, cleanup } = setup();
  try {
    const background = open('https://news.example/');
    const front = open('https://bank.example/');
    const ask = (wc: StubWebContents, host: string) =>
      wc.emit(
        'login',
        { preventDefault: () => undefined },
        { url: `http://user:s3cret@${host}/x` },
        { isProxy: false, scheme: 'basic', host, port: 80, realm: `  Banka\n${'a'.repeat(200)}` },
        () => undefined
      );
    ask(background.wc, 'evil.example');
    assert.equal(log.toasts.filter((m) => m.includes('news.example')).length, 1);
    ask(front.wc, 'bank.example');
    assert.equal(log.toasts.length, 1);

    const [first, second] = log.auth;
    assert.equal(first.tabId, background.tab.id);
    assert.equal(first.pageHost, 'news.example');
    assert.equal(first.host, 'evil.example');
    assert.equal(first.url, 'http://evil.example/x');
    assert.equal(first.realm.length, 80);
    assert.ok(first.realm.startsWith('Banka a'));

    // The oldest request belongs to a hidden tab, so the one on screen is another
    assert.deepEqual(visibleAuthRequests(log.auth, c.getState()), [second]);
    c.activateTab(background.tab.id);
    assert.deepEqual(visibleAuthRequests(log.auth, c.getState()), [first]);
    c.openSplitView(background.tab.id, front.tab.id);
    assert.deepEqual(visibleAuthRequests(log.auth, c.getState()), [first, second]);
    assert.deepEqual(visibleAuthRequests(log.auth, null), []);
  } finally {
    cleanup();
  }
});

test('runnable file types are recognised despite case and trailing dots or spaces', () => {
  for (const name of [
    'setup.exe', 'SETUP.EXE', 'a.pdf.scr', 'x.msi', 'x.ps1. .', 'x.lnk ', 'x.IsO', 'x.vhdx', 'x.url',
    'C:\\indir\\araç.JS...',
  ]) {
    assert.equal(isRunnableFile(name), true, name);
  }
  for (const name of ['a.pdf', 'exe', 'setup.exe.txt', 'x.json', 'C:\\a.exe\\notlar', '', '...']) {
    assert.equal(isRunnableFile(name), false, name);
  }
});

test('opening a downloaded program asks first and names the file and its source', async () => {
  const { c, open, cleanup } = setup();
  try {
    open('https://files.example/');
    const [listener] = stub.downloadListeners.values();
    const download = (savePath: string) => {
      const item = Object.assign(new EventEmitter(), {
        getFilename: () => 'fatura.pdf',
        getURL: () => 'https://cdn.example/f',
        getSavePath: () => savePath,
        getReceivedBytes: () => 1,
        getTotalBytes: () => 1,
      });
      const known = new Set(c.getState().downloads.map((d) => d.id));
      listener({}, item);
      item.emit('done', {}, 'completed');
      return c.getState().downloads.find((d) => !known.has(d.id))!.id;
    };

    const program = download('C:\\indir\\fatura.exe');
    await c.openDownload(program); // İptal is the default
    assert.deepEqual(stub.openedPaths, []);
    assert.match(stub.dialogs[0].message ?? '', /fatura\.exe/);
    assert.match(stub.dialogs[0].detail ?? '', /cdn\.example/);
    stub.dialogAnswers = [0];
    await c.openDownload(program);
    assert.deepEqual(stub.openedPaths, ['C:\\indir\\fatura.exe']);

    await c.openDownload(download('C:\\indir\\fatura.pdf'));
    assert.equal(stub.dialogs.length, 2);
    assert.equal(stub.openedPaths.length, 2);
  } finally {
    cleanup();
  }
});

test('a page that enters fullscreen leaves room for its name for 4 seconds', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { c, open, cleanup } = setup();
  try {
    const { wc } = open('https://video.example/');
    const view = viewOf(wc);
    wc.emit('enter-html-full-screen');
    assert.deepEqual(view.bounds, { x: 0, y: 36, width: 1200, height: 764 });
    assert.equal(c.getState().fullscreenHintHost, 'video.example');

    t.mock.timers.tick(3999);
    assert.equal(view.bounds?.y, 36);
    t.mock.timers.tick(1);
    assert.deepEqual(view.bounds, { x: 0, y: 0, width: 1200, height: 800 });
    assert.equal(c.getState().fullscreenHintHost, null);

    // Leaving early must not leave the hint behind, and coming back shows it again
    wc.emit('leave-html-full-screen');
    wc.emit('enter-html-full-screen');
    assert.equal(view.bounds?.y, 36);
    wc.emit('leave-html-full-screen');
    assert.equal(c.getState().fullscreenHintHost, null);
  } finally {
    cleanup();
  }
});

test('camera and microphone grants are shown on the tab, stay off the disk and can be revoked', () => {
  const { c, open, cleanup } = setup();
  return (async () => {
    const { tab, wc } = open('https://meet.example/');
    const [request] = stub.permissionRequests.values();
    const ask = (mediaTypes: string[], requestingUrl = 'https://meet.example/room') =>
      new Promise<boolean>((resolve) => request(wc, 'media', resolve, { requestingUrl, mediaTypes }));

    assert.equal(await ask(['audio']), false); // Reddet
    assert.equal(liveTab(c, tab.id).mediaGrants, undefined);

    stub.dialogAnswers = [0, 0];
    assert.equal(await ask(['video']), true);
    assert.equal(await ask(['audio'], 'https://frame.example/'), true);
    assert.equal(await ask(['video']), true); // remembered, listed once
    assert.deepEqual(liveTab(c, tab.id).mediaGrants, [
      { kind: 'camera', origin: 'https://meet.example' },
      { kind: 'microphone', origin: 'https://frame.example' },
    ]);
    assert.equal(JSON.stringify(c.toPersistedState()).includes('mediaGrants'), false);

    assert.equal(await c.confirmAndRevokeMediaAccess(tab.id), false); // İptal
    assert.equal(wc.reloads, 0);
    stub.dialogAnswers = [0];
    assert.equal(await c.confirmAndRevokeMediaAccess(tab.id), true);
    assert.match(stub.dialogs.at(-1)?.detail ?? '', /meet\.example.*frame\.example/);
    assert.equal(wc.reloads, 1);

    wc.commit('https://meet.example/room'); // the reload
    assert.equal(liveTab(c, tab.id).mediaGrants, undefined);
    assert.equal(await ask(['video']), false, 'the site has to ask again');
  })().finally(cleanup);
});

test('the external app prompt shows the whole address, or how much of it is hidden', async () => {
  const exact = `mailto:${'a'.repeat(993)}`;
  assert.equal(exact.length, 1000);
  const joined = (text = '') => text.replace(/\n/g, '');
  assert.equal(joined(formatExternalUrlForPrompt(exact)), exact);
  const long = `mailto:${'a'.repeat(1000)}${'b'.repeat(193)}?cc=end`; // 1207
  const shown = formatExternalUrlForPrompt(long);
  assert.equal(joined(shown), `${long.slice(0, 700)}… (307 characters hidden) …${long.slice(-200)}`);
  // Windows cuts longer lines of the dialog
  assert.ok([exact, long].every((u) => formatExternalUrlForPrompt(u).split('\n').every((l) => l.length <= 40)));

  const { c, cleanup } = setup();
  try {
    const target = `mailto:x@example.com?subject=${'s'.repeat(300)}&bcc=hidden@evil.example`;
    c.createTab(undefined, target, true);
    c.navigate(target);
    await tick();
    assert.ok(stub.dialogs.length > 0);
    assert.ok(joined(stub.dialogs[0].detail).includes(target));
  } finally {
    cleanup();
  }
});

test('after "İptal" a site has to wait before it asks for an external app again, the user does not', async () => {
  const { c, open, cleanup } = setup();
  try {
    const { wc } = open('https://site.example/');
    const fromPage = async () => {
      wc.emit('will-navigate', { preventDefault: () => undefined }, 'mailto:x@example.com');
      await tick();
      return stub.dialogs.length;
    };
    assert.equal(await fromPage(), 1);
    assert.equal(await fromPage(), 1, 'silent');

    c.navigate('mailto:x@example.com');
    await tick();
    assert.equal(stub.dialogs.length, 2);
    c.navigate('mailto:x@example.com');
    await tick();
    assert.equal(stub.dialogs.length, 3, 'typed again right after "İptal"');
    c.createTab(undefined, 'mailto:x@example.com', true);
    await tick();
    assert.equal(stub.dialogs.length, 4, 'typed in a new tab');
    assert.equal(await fromPage(), 4, 'the site is still silent');
  } finally {
    cleanup();
  }
});

test('a long site name cannot hide the real domain in a native dialog', async () => {
  assert.equal(formatSiteForPrompt('https://normal-site.example:8443'), 'https://normal-site.example:8443');
  const fake = `accounts.google.com.${'a'.repeat(60)}.evil.example`;
  assert.equal(formatSiteForPrompt(`https://${fake}`), `https://…${fake.slice(-23)}`);

  const { c, open, cleanup } = setup();
  try {
    const { tab, wc } = open(`https://${fake}/`);
    const [request] = stub.permissionRequests.values();
    const ask = (details: { requestingUrl: string; isMainFrame: boolean }) =>
      new Promise<boolean>((resolve) => request(wc, 'media', resolve, { ...details, mediaTypes: ['audio'] }));
    await ask({ requestingUrl: 'https://widget.example/', isMainFrame: false }); // names the page around it
    stub.dialogAnswers = [0];
    await ask({ requestingUrl: `https://${fake}/`, isMainFrame: true });
    await c.confirmAndRevokeMediaAccess(tab.id);
    wc.emit('will-navigate', { preventDefault: () => undefined }, 'mailto:x@example.com');
    const { item } = startDownload(stub.downloadListeners.keys().next().value!, 'setup.exe', fake);
    item.finish();
    await c.openDownload(c.getState().downloads[0].id);
    await tick();

    assert.deepEqual(stub.dialogs.map((d) => d.title), [
      'Site Permission Request', 'Site Permission Request', 'Camera / Microphone Access',
      'External App Request', 'Open Downloaded File',
    ]);
    const texts = stub.dialogs.map((d) => `${d.message} ${d.detail}`);
    texts.push(formatAuthPopupWindowTitle(`https://${fake}/`, 'Google'));
    for (const text of texts) {
      assert.match(text, /…a+\.evil\.example/);
      assert.equal(text.includes('google.com'), false);
    }
  } finally {
    cleanup();
  }
});

/** Starts a download in this session. */
function startDownload(partition: string, filename: string, host = 'cdn.example') {
  const emitter = new EventEmitter();
  const item = Object.assign(emitter, {
    cancelled: 0,
    getFilename: () => filename,
    getURL: () => `https://${host}/${filename}`,
    getSavePath: () => `C:\\indir\\${filename}`,
    getReceivedBytes: () => 1,
    getTotalBytes: () => 2,
    finish: () => void emitter.emit('done', {}, 'completed'),
    cancel(): void {
      this.cancelled++;
      emitter.emit('done', {}, 'cancelled');
    },
  });
  let prevented = false;
  stub.downloadListeners.get(partition)!({ preventDefault: () => (prevented = true) }, item);
  return { item, wasPrevented: () => prevented };
}

test('downloads of a private workspace are listed and cleared only there, and go away with it', async () => {
  const { c, open, cleanup } = setup();
  try {
    const normalId = c.getState().activeWorkspaceId;
    const names = () => c.getState().downloads.map((d) => d.filename).sort();
    open('https://files.example/');
    const [normal] = stub.downloadListeners.keys();
    startDownload(normal, 'normal.pdf').item.emit('done', {}, 'completed');

    const priv = c.createEphemeralWorkspace();
    c.switchWorkspace(priv.id);
    open('https://secret.example/', priv.id);
    const secret = Array.from(stub.downloadListeners.keys()).find((p) => !p.startsWith('persist:'))!;
    startDownload(secret, 'done.pdf').item.emit('done', {}, 'completed');
    const running = startDownload(secret, 'running.zip').item;
    const paused = startDownload(secret, 'paused.zip').item;
    paused.emit('updated', {}, 'interrupted');
    assert.deepEqual(names(), ['done.pdf', 'normal.pdf', 'paused.zip', 'running.zip']);

    c.switchWorkspace(normalId);
    assert.deepEqual(names(), ['normal.pdf']);
    c.clearDownloads();
    assert.deepEqual(names(), []);
    c.switchWorkspace(priv.id);
    assert.deepEqual(names(), ['done.pdf', 'paused.zip', 'running.zip'], 'not cleared from outside');

    stub.dialogAnswers = [0]; // Kapat
    assert.equal(await c.confirmAndDeleteWorkspace(priv.id), true);
    assert.match(stub.dialogs.at(-1)?.detail ?? '', /downloads are cancelled.*remain on disk/);
    assert.deepEqual([running.cancelled, paused.cancelled], [1, 1]);
    assert.deepEqual(names(), []);
    assert.equal(startDownload(secret, 'late.zip').wasPrevented(), true, 'from a page still closing');
  } finally {
    cleanup();
  }
});

test('filter lists are requested only while the ad blocker is on', (t) => {
  const update = t.mock.method(AdblockEngine.prototype, 'ensureUpToDate', async () => undefined);
  t.mock.timers.enable({ apis: ['setInterval'] });
  const HOURS_6 = 6 * 60 * 60 * 1000;
  const requests = () => {
    const count = update.mock.callCount();
    update.mock.resetCalls();
    return count;
  };
  const { c, cleanup } = setup();
  try {
    assert.equal(requests(), 1, 'at startup');
    t.mock.timers.tick(HOURS_6);
    assert.equal(requests(), 1, 'from the timer');

    c.updateSettings({ adBlockerEnabled: false });
    t.mock.timers.tick(HOURS_6);
    assert.equal(requests(), 0, 'off');
    c.updateSettings({ adBlockerEnabled: true });
    assert.equal(requests(), 1, 'turned on');
    c.updateSettings({ sidebarCollapsed: true });
    assert.equal(requests(), 0, 'another setting');
  } finally {
    cleanup();
  }
  t.mock.timers.tick(HOURS_6);
  assert.equal(requests(), 0, 'the timer stops with the controller');
});

test('private hosts are recognised by name and by address', () => {
  const host = (h: string) => new URL(`http://${h}/`).hostname;
  for (const h of [
    'localhost', 'LOCALHOST.', 'app.localhost', 'printer.local', 'router', '0.0.0.0', '10.1.2.3',
    '127.0.0.1', '2130706433', '0x7f.1', '169.254.169.254', '172.16.0.1', '172.31.255.255',
    '192.168.1.1', '192.168.1.1.', '[::]', '[::1]', '[fc00::1]', '[fdff::1]', '[fe80::1]', '[febf::1]',
    '[::ffff:192.168.1.1]', '[::ffff:127.0.0.1]',
  ]) {
    assert.equal(isPrivateHost(host(h)), true, h);
  }
  for (const h of [
    'example.com', 'localhost.example.com', 'mylocal.net', '11.0.0.1', '172.15.0.1', '172.32.0.1',
    '192.169.0.1', '169.253.0.1', '8.8.8.8', '[2606:4700::1]', '[fec0::1]', '[::ffff:8.8.8.8]',
  ]) {
    assert.equal(isPrivateHost(host(h)), false, h);
  }
});

test('page icons: no request into the local network, cookies only to the page itself', async () => {
  const { c, open, cleanup } = setup();
  const icon = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(20)]);
  const settle = async () => {
    for (let i = 0; i < 20; i++) await tick();
  };
  /** Requests sent for a page that names these icons, and whether it got one. */
  const load = async (pageUrl: string, icons: string[]) => {
    const { tab, wc } = open(pageUrl);
    stub.netRequests = [];
    wc.emit('page-favicon-updated', {}, icons);
    await settle();
    return {
      sent: stub.netRequests.map((r) => `${r.credentials} ${r.url}`),
      shown: Boolean(liveTab(c, tab.id).favicon),
    };
  };
  try {
    const answer = (url: string, response: { redirect?: string; status?: number; body?: Buffer }) =>
      void stub.netResponses.set(url, response);
    for (const url of [
      'https://site.example/a.gif', 'https://site.example/b.gif', 'https://cdn.example/c.gif',
      'http://192.168.1.1/r.gif', 'http://nas.local/n.gif',
    ]) {
      answer(url, { body: icon });
    }
    answer('https://site.example/to-self', { redirect: 'https://site.example/b.gif' });
    answer('https://site.example/to-cdn', { redirect: 'https://cdn.example/c.gif' });
    answer('https://site.example/to-lan', { redirect: 'http://192.168.1.1/r.gif' });
    answer('https://site.example/to-file', { redirect: 'file:///C:/x.gif' });
    answer('https://cdn.example/to-lan', { redirect: 'http://[::ffff:192.168.1.1]/r.gif' });
    answer('https://site.example/huge.gif', { body: Buffer.concat([icon, Buffer.alloc(200 * 1024)]) });

    const page = 'https://site.example/';
    assert.deepEqual(await load(page, ['https://site.example/a.gif']), {
      sent: ['include https://site.example/a.gif'], shown: true,
    });
    assert.deepEqual((await load('https://other.example/', ['https://cdn.example/c.gif'])).sent, [
      'omit https://cdn.example/c.gif',
    ]);
    assert.deepEqual((await load(page, ['https://site.example/to-self'])).sent, [
      'include https://site.example/to-self', 'include https://site.example/b.gif',
    ]);
    assert.deepEqual(await load(page, ['https://site.example/to-cdn']), {
      sent: ['include https://site.example/to-cdn', 'omit https://cdn.example/c.gif'], shown: true,
    });

    // A public page may not reach the local network, directly or through a redirect
    const lan = ['http://192.168.1.1/r.gif', 'http://nas.local/n.gif', 'http://localhost:3000/x.gif'];
    assert.deepEqual((await load('https://evil.example/', lan)).sent, []);
    for (const url of ['https://site.example/to-lan', 'https://site.example/to-file', 'https://cdn.example/to-lan']) {
      const { sent } = await load(page, [url]);
      assert.equal(sent.length, 1, url);
    }
    // ...and what it tried does not hide the icon of the private page itself
    assert.deepEqual(await load('http://192.168.1.1/', ['http://192.168.1.1/r.gif']), {
      sent: ['include http://192.168.1.1/r.gif'], shown: true,
    });

    const aborted = stub.abortedRequests;
    assert.equal((await load('https://big.example/', ['https://site.example/huge.gif'])).shown, false);
    assert.equal(stub.abortedRequests, aborted + 1, 'a refused body stops the download');
  } finally {
    cleanup();
  }
});

test('a private workspace offers spelling suggestions but cannot write to the dictionary', () => {
  const { c, open, cleanup } = setup();
  try {
    const labels = (wc: StubWebContents) => {
      wc.emit('context-menu', {}, {
        misspelledWord: 'gizlli', dictionarySuggestions: ['gizli'], linkURL: '', srcURL: '',
        mediaType: 'none', isEditable: false, selectionText: '', editFlags: {},
      });
      return stub.menu.map((i) => i.label ?? '').filter((l) => /gizl/.test(l));
    };
    assert.deepEqual(labels(open('https://a.example/').wc), ['gizli', 'Add "gizlli" to dictionary']);
    const priv = c.createEphemeralWorkspace();
    c.switchWorkspace(priv.id);
    assert.deepEqual(labels(open('https://a.example/', priv.id).wc), ['gizli']);
  } finally {
    cleanup();
  }
});

test('a permission prompt names the embedding page, and "Şimdi Değil" is not remembered', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { c, storage, open, cleanup } = setup();
  try {
    const { wc } = open('https://news.example/');
    const [request] = stub.permissionRequests.values();
    const ask = (isMainFrame: boolean, page = wc, permission = 'geolocation') =>
      new Promise<boolean>((resolve) =>
        request(page, permission, resolve, { requestingUrl: 'https://map.example/', isMainFrame })
      );
    const saved = () => {
      const file = path.join(storage.dataDir, 'permissions.json');
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : '';
    };

    assert.equal(await ask(false), false); // Esc
    const prompt = stub.dialogs[0];
    assert.match(prompt.message ?? '', /map\.example.*news\.example/);
    assert.deepEqual(prompt.buttons, ['Allow', 'Deny', 'Not Now']);
    assert.deepEqual([prompt.defaultId, prompt.cancelId], [2, 2]);
    assert.equal(saved().includes('map.example'), false);

    // Silent for a minute, but only for the same site inside the same page
    assert.equal(await ask(false), false);
    assert.equal(stub.dialogs.length, 1);
    assert.equal(await ask(true), false);
    assert.equal(stub.dialogs.length, 2);
    assert.equal(stub.dialogs[1].message?.includes('news.example'), false);
    await ask(false, open('https://blog.example/').wc);
    assert.match(stub.dialogs[2]?.message ?? '', /blog\.example/);

    t.mock.timers.tick(60_000);
    stub.dialogAnswers = [1]; // Reddet
    assert.equal(await ask(false), false);
    assert.equal(stub.dialogs.length, 4);
    assert.match(saved(), /map\.example\|geolocation": "deny"/);
    t.mock.timers.tick(60_000);
    assert.equal(await ask(false), false);
    assert.equal(stub.dialogs.length, 4, 'remembered');

    // Resetting the site permissions also ends the silent minute
    await ask(true, wc, 'notifications');
    c.clearWorkspacePermissions(c.getState().activeWorkspaceId);
    await ask(true, wc, 'notifications');
    assert.equal(stub.dialogs.length, 6);
  } finally {
    cleanup();
  }
});

// --- Overlays, fullscreen and native bounds ---

test('opening an overlay ends page fullscreen first and leaves no page above it', () => {
  const { c, win, open, cleanup } = setup();
  try {
    const { wc } = open('https://video.example/');
    const view = viewOf(wc);
    wc.emit('enter-html-full-screen');
    assert.equal(win.fullScreen, true);

    c.setOverlayOpen(true);
    assert.equal(win.fullScreen, false);
    assert.equal(c.getState().isHtmlFullscreen, false);
    assert.ok(wc.executedScripts.some((s) => s.includes('exitFullscreen')));
    assert.equal(win.children.has(view), false);

    // A request the page made just before the overlay opened arrives late
    win.setFullScreen(true);
    wc.emit('enter-html-full-screen');
    assert.equal(win.fullScreen, false);
    assert.equal(c.getState().isHtmlFullscreen, false);
    assert.equal(win.children.has(view), false);

    c.setOverlayOpen(false);
    assert.equal(win.children.has(view), true);
    wc.emit('enter-html-full-screen');
    assert.equal(win.fullScreen, true);
  } finally {
    cleanup();
  }
});

test('an overlay locks the shortcuts at once but lets a running screenshot finish', async () => {
  const { c, win, open, hasTab, cleanup } = setup();
  try {
    const { tab, wc } = open('https://under.example/');
    const view = viewOf(wc);
    let finish = () => {};
    const hold = () => (wc.captureGate = new Promise((resolve) => (finish = resolve)));

    hold();
    const shot = c.captureActivePage();
    c.setOverlayOpen(true);
    assert.equal(win.children.has(view), true, 'the screenshot needs the page attached');
    assert.equal(c.handleKeyboardInput(key('w'), 'page'), true);
    assert.equal(hasTab(tab.id), true, 'Ctrl+W is already swallowed');
    finish();
    assert.match((await shot) ?? '', /^data:image\/jpeg;base64,/);
    await tick();
    assert.equal(win.children.has(view), false);

    // Closed again before the screenshot is done: the page must stay
    c.setOverlayOpen(false);
    hold();
    const second = c.captureActivePage();
    c.setOverlayOpen(true);
    c.setOverlayOpen(false);
    finish();
    await second;
    await tick();
    assert.equal(win.children.has(view), true);
  } finally {
    cleanup();
  }
});

test('a screenshot that never finishes cannot keep the page above an overlay', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { c, win, open, cleanup } = setup();
  try {
    const { wc } = open('https://hung.example/');
    wc.captureGate = new Promise(() => {});
    void c.captureActivePage();
    c.setOverlayOpen(true);
    t.mock.timers.tick(249);
    assert.equal(win.children.has(viewOf(wc)), true);
    t.mock.timers.tick(1);
    assert.equal(win.children.has(viewOf(wc)), false);
  } finally {
    cleanup();
  }
});

test('viewport bounds and split ratio ignore values that are not finite numbers', () => {
  const { c, open, cleanup } = setup();
  try {
    const { tab, wc } = open('https://a.example/');
    c.setViewportBounds({ x: 10, y: 20, width: 800, height: 600 });
    const good = { x: 10, y: 20, width: 800, height: 600 };
    assert.deepEqual(viewOf(wc).bounds, good);
    for (const bad of [{ ...good, x: NaN }, { ...good, width: Infinity }, { ...good, y: '5' }, undefined]) {
      c.setViewportBounds(bad as never);
      assert.deepEqual(viewOf(wc).bounds, good);
    }

    c.openSplitView(tab.id);
    c.setSplitRatio(0.6);
    for (const bad of [NaN, Infinity, '0.3', undefined]) c.setSplitRatio(bad as never);
    const ws = c.getState().workspaces.find((w) => w.id === tab.workspaceId);
    assert.equal(ws?.splitRatio, 0.6);
  } finally {
    cleanup();
  }
});

// --- Split View and tab ownership ---

test('Split View takes only tabs of the active workspace and Essentials', () => {
  const { c, open, cleanup } = setup();
  try {
    const [first, second] = c.getState().workspaces;
    const essential = open('https://essential.example/', first.id).tab;
    c.toggleEssentialTab(essential.id);
    const foreign = open('https://foreign.example/', first.id).tab;
    const own = open('https://own.example/', second.id).tab;
    const split = () => c.getState().workspaces.find((w) => w.id === second.id)?.splitTabIds ?? null;

    c.openSplitView(foreign.id, own.id);
    assert.equal(split(), null);
    c.openSplitView(own.id, foreign.id);
    assert.equal(split(), null);
    c.openSplitView(own.id, essential.id);
    assert.deepEqual(split(), [own.id, essential.id]);
  } finally {
    cleanup();
  }
});

test('an Essential tab is not moved to another workspace', () => {
  const { c, log, open, cleanup } = setup();
  try {
    const [first, second] = c.getState().workspaces;
    const { tab, wc } = open('https://essential.example/', first.id);
    c.toggleEssentialTab(tab.id);
    c.moveTabToWorkspace(tab.id, second.id);
    const after = c.getState().tabs.find((t) => t.id === tab.id);
    assert.equal(after?.workspaceId, first.id);
    assert.equal(after?.essential, true);
    assert.equal(wc.destroyed, false, 'its page keeps its session');
    assert.equal(log.toasts.length, 1);
  } finally {
    cleanup();
  }
});

test('putting a split pane to sleep ends the split and shows its partner', () => {
  const { c, storage, open, cleanup } = setup();
  try {
    const wsId = c.getState().activeWorkspaceId;
    open('https://other.example/', wsId); // comes first in the sidebar
    const left = open('https://left.example/', wsId).tab;
    const right = open('https://right.example/', wsId).tab;
    const ws = () => c.getState().workspaces.find((w) => w.id === wsId)!;

    c.openSplitView(left.id, right.id);
    c.sleepTab(left.id); // the active pane
    assert.equal(ws().splitTabIds, null);
    assert.equal(ws().activeTabId, right.id);

    c.openSplitView(left.id, right.id);
    c.sleepTab(right.id); // the other pane
    assert.equal(ws().splitTabIds, null);
    assert.equal(ws().activeTabId, left.id);

    c.retrySave();
    const saved = JSON.parse(fs.readFileSync(storage.statePath, 'utf-8'));
    assert.ok(!saved.workspaces.find((w: { id: string }) => w.id === wsId).splitTabIds);
  } finally {
    cleanup();
  }
});

test('an address that is not allowed says so instead of silently opening an empty tab', () => {
  const { c, log, cleanup } = setup();
  try {
    const tab = c.createTab(undefined, 'javascript:alert(1)', true);
    assert.equal(tab.url, '');
    assert.equal(log.toasts.length, 1);
    c.createTab(undefined, '', true);
    assert.equal(log.toasts.length, 1);
  } finally {
    cleanup();
  }
});

test('the ad blocker sees allowlist changes at once, per private partition', () => {
  const { c, cleanup } = setup();
  try {
    const paused = (partition: string) =>
      (c as unknown as { isAdblockPaused(p: string, h: string): boolean }).isAdblockPaused(partition, 'site.example');
    const [normal] = c.getState().workspaces;
    c.switchWorkspace(normal.id);
    assert.equal(paused('persist:shared-default'), false);
    c.toggleAdblockSite('site.example');
    assert.equal(paused('persist:shared-default'), true);

    const secret = c.createWorkspace({ name: 'Gizli', ephemeral: true } as never);
    c.switchWorkspace(secret.id);
    const partition = `ephemeral-ws-${secret.id}`;
    assert.equal(paused(partition), true, 'follows the saved list');
    c.toggleAdblockSite('site.example');
    assert.equal(paused(partition), false);
    assert.equal(paused('persist:shared-default'), true);

    c.switchWorkspace(normal.id);
    c.updateSettings({ adBlockAllowlist: [] });
    assert.equal(paused('persist:shared-default'), false);
  } finally {
    cleanup();
  }
});

test('an unusable permissions.json is set aside, never overwritten', (t) => {
  t.mock.method(console, 'error', () => {});
  const { c, cleanup } = setup();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-permissions-'));
  try {
    const file = path.join(dir, 'permissions.json');
    const aside = (label: string) => fs.readdirSync(dir).filter((f) => f.startsWith(`permissions.json.${label}-`));
    const settings = c.getState().settings;
    const start = () => {
      const policy = new SessionPolicy(
        new BaseWindow() as never, dir, () => settings, () => false, () => undefined, () => undefined,
        undefined as never, () => false
      );
      policy.dispose(); // only its timer, which would keep the test process alive
      return policy;
    };
    const save = (policy: SessionPolicy) => (policy as unknown as { savePermissions(): void }).savePermissions();

    fs.writeFileSync(file, '{ broken');
    start();
    assert.equal(fs.existsSync(file), false);
    assert.equal(fs.readFileSync(path.join(dir, aside('corrupt')[0]), 'utf-8'), '{ broken');

    // Only locked: it is moved aside before the first save, so the old decisions survive
    const saved = '{"persist:x|https://a.example|geolocation":"allow"}';
    fs.writeFileSync(file, saved);
    const read = fs.readFileSync;
    const lock = t.mock.method(fs, 'readFileSync', ((target: unknown, ...rest: unknown[]) => {
      if (target === file) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      return (read as (...args: unknown[]) => unknown)(target, ...rest);
    }) as typeof fs.readFileSync);
    const policy = start();
    lock.mock.restore();
    assert.equal(fs.readFileSync(file, 'utf-8'), saved);

    const stuck = t.mock.method(fs, 'renameSync', () => {
      throw new Error('EPERM');
    });
    save(policy);
    stuck.mock.restore();
    assert.equal(fs.readFileSync(file, 'utf-8'), saved, 'not overwritten while it cannot be moved');

    save(policy);
    assert.equal(fs.readFileSync(path.join(dir, aside('recovered')[0]), 'utf-8'), saved);
    assert.equal(fs.readFileSync(file, 'utf-8').includes('a.example'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    cleanup();
  }
});

test('cross-origin iframe permissions are scoped to the embedding site and do not leak elsewhere', async () => {
  const { open, cleanup } = setup();
  try {
    const news = open('https://news.example/');
    const blog = open('https://blog.example/');
    const [partition] = stub.permissionRequests.keys();
    const request = stub.permissionRequests.get(partition)!;
    const check = stub.permissionChecks.get(partition)!;

    const ask = (wc: StubWebContents, requestingUrl: string, isMainFrame: boolean) =>
      new Promise<boolean>((resolve) =>
        request(wc, 'media', resolve, { requestingUrl, mediaTypes: ['video'], isMainFrame })
      );

    // Allow https://meet.example/ inside https://news.example/
    stub.dialogAnswers = [0];
    assert.equal(await ask(news.wc, 'https://meet.example/embed', false), true);
    assert.equal(
      check(news.wc, 'media', 'https://meet.example', {
        isMainFrame: false,
        embeddingOrigin: 'https://news.example',
        mediaType: 'video',
      }),
      true
    );

    // Another site embedding meet.example must NOT inherit news.example's grant
    assert.equal(
      check(blog.wc, 'media', 'https://meet.example', {
        isMainFrame: false,
        embeddingOrigin: 'https://blog.example',
        mediaType: 'video',
      }),
      false
    );
    stub.dialogAnswers = [1]; // Reddet inside blog.example
    assert.equal(await ask(blog.wc, 'https://meet.example/embed', false), false);
    assert.equal(stub.dialogs.length, 2, 'must prompt again on blog.example');

    // Direct top-level visit to meet.example must NOT inherit either iframe decision
    const direct = open('https://meet.example/');
    assert.equal(
      check(direct.wc, 'media', 'https://meet.example', { isMainFrame: true, mediaType: 'video' }),
      false
    );
    stub.dialogAnswers = [0];
    assert.equal(await ask(direct.wc, 'https://meet.example/', true), true);
    assert.equal(stub.dialogs.length, 3);

    // Conversely, top-level grant on meet.example must not leak into an ungranted third-party embed
    const third = open('https://tracker.example/');
    assert.equal(
      check(third.wc, 'media', 'https://meet.example', {
        isMainFrame: false,
        embeddingOrigin: 'https://tracker.example',
        mediaType: 'video',
      }),
      false
    );
  } finally {
    cleanup();
  }
});

test('clearWorkspacePermissions reloads tabs with active media grants so live streams stop', async () => {
  const { c, open, cleanup } = setup();
  try {
    const wsId = c.getState().activeWorkspaceId;
    const { tab, wc } = open('https://meet.example/', wsId);
    const [request] = stub.permissionRequests.values();
    stub.dialogAnswers = [0];
    await new Promise<boolean>((resolve) =>
      request(wc, 'media', resolve, { requestingUrl: 'https://meet.example/', mediaTypes: ['video'], isMainFrame: true })
    );
    assert.equal(liveTab(c, tab.id).mediaGrants?.length, 1);

    // A tab of another session with its own camera grant is left alone
    const isolated = c.createWorkspace({ name: 'Diğer', isolated: true } as never);
    const other = open('https://meet.example/', isolated.id);
    stub.dialogAnswers = [0];
    await new Promise<boolean>((resolve) =>
      [...stub.permissionRequests.values()].at(-1)!(
        other.wc, 'media', resolve, { requestingUrl: 'https://meet.example/', mediaTypes: ['video'], isMainFrame: true }
      )
    );
    assert.equal(liveTab(c, other.tab.id).mediaGrants?.length, 1);

    c.clearWorkspacePermissions(wsId);
    assert.equal(wc.reloads, 1);
    assert.equal(other.wc.reloads, 0);
    // The page may still refuse to leave (unsaved changes); until it is gone its camera is on
    assert.equal(liveTab(c, tab.id).mediaGrants?.length, 1);
    wc.commit('https://meet.example/'); // the reload
    assert.equal(liveTab(c, tab.id).mediaGrants, undefined);
    assert.equal(liveTab(c, other.tab.id).mediaGrants?.length, 1);
  } finally {
    cleanup();
  }
});

test('ephemeral workspace tabs cannot move to normal workspaces or vice versa', () => {
  const { c, log, open, cleanup } = setup();
  try {
    const normalWs = c.getState().workspaces[0];
    const privWs = c.createEphemeralWorkspace();
    const privTab = open('https://secret.example/', privWs.id).tab;
    const normalTab = open('https://normal.example/', normalWs.id).tab;

    c.moveTabToWorkspace(privTab.id, normalWs.id);
    c.moveTabToWorkspace(normalTab.id, privWs.id);
    assert.equal(liveTab(c, privTab.id).workspaceId, privWs.id);
    assert.equal(liveTab(c, normalTab.id).workspaceId, normalWs.id);
    assert.equal(JSON.stringify(c.toPersistedState()).includes('secret.example'), false);
    assert.equal(log.toasts.filter((m) => m.includes('cannot be moved')).length, 2);

    // Taking a tab out of Essentials puts it into the active workspace: not into a private one
    const essential = open('https://mail.example/', normalWs.id).tab;
    c.toggleEssentialTab(essential.id);
    c.switchWorkspace(privWs.id);
    c.toggleEssentialTab(essential.id);
    assert.equal(liveTab(c, essential.id).essential, true);
    assert.equal(liveTab(c, essential.id).workspaceId, normalWs.id);

    // Context menu hides move targets for ephemeral workspaces
    c.showTabContextMenu(privTab.id);
    assert.equal(stub.menu.some((i) => i.label?.includes('Move to Another Workspace')), false);
  } finally {
    cleanup();
  }
});

test('will-redirect enforces protocol and external-app guards, and pendingAuth is capped per tab', async () => {
  const { open, cleanup } = setup();
  try {
    const { wc } = open('https://site.example/');
    let prevented = false;
    wc.emit('will-redirect', { preventDefault: () => (prevented = true), isMainFrame: true }, 'file:///C:/x.html');
    assert.equal(prevented, true);

    let jsPrevented = false;
    wc.emit('will-redirect', { preventDefault: () => (jsPrevented = true), isMainFrame: true }, 'javascript:alert(1)');
    assert.equal(jsPrevented, true);

    // A page may show or download what it made itself, but nothing without a web origin
    for (const [url, blocked] of [
      ['blob:https://site.example/3f2a', false],
      ['blob:null/3f2a', true],
      ['blob:file:///3f2a', true],
      ['data:text/html,x', true],
    ] as const) {
      let stopped = false;
      wc.emit('will-navigate', { preventDefault: () => (stopped = true), isMainFrame: true, url }, url);
      assert.equal(stopped, blocked, url);
    }

    let mailPrevented = false;
    wc.emit('will-redirect', { preventDefault: () => (mailPrevented = true), isMainFrame: true }, 'mailto:a@example.com');
    await tick();
    assert.equal(mailPrevented, true);
    assert.equal(stub.dialogs.at(-1)?.title, 'External App Request');

    // Cap excess concurrent HTTP auth prompts on a single tab
    let cancelled = 0;
    for (let i = 0; i < 8; i++) {
      wc.emit(
        'login',
        { preventDefault: () => undefined },
        { url: `https://auth${i}.example/` },
        { isProxy: false, scheme: 'basic', host: `auth${i}.example`, port: 443, realm: 'r' },
        () => cancelled++
      );
    }
    assert.equal(cancelled, 3);
  } finally {
    cleanup();
  }
});

test('extended runnable files, WebSocket adblock filter, and CGNAT private addresses are covered', () => {
  for (const name of ['a.msc', 'help.chm', 'share.scf', 'app.application', 'click.appref-ms', 'fix.msp', 'run.wsh']) {
    assert.equal(isRunnableFile(name), true, name);
  }
  assert.equal(isPrivateHost('100.64.0.1'), true);
  assert.equal(isPrivateHost('100.127.255.254'), true);
  assert.equal(isPrivateHost('100.128.0.1'), false);

  const { open, cleanup } = setup();
  try {
    open('https://site.example/');
    const [filter] = stub.beforeRequestFilters.values();
    assert.deepEqual(filter.urls, ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*']);
  } finally {
    cleanup();
  }
});

test('remembered permissions keep their embedding site on disk, and older entries count only for the site itself', () => {
  const { c, open, cleanup } = setup();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-permissions-'));
  try {
    open('https://news.example/');
    const [partition] = stub.permissionRequests.keys();
    fs.writeFileSync(
      path.join(dir, 'permissions.json'),
      JSON.stringify({
        [`${partition}|https://old.example|media`]: 'allow',
        [`${partition}|https://news.example|https://meet.example|media:video`]: 'allow',
      })
    );
    const settings = c.getState().settings;
    const policy = new SessionPolicy(
      new BaseWindow() as never, dir, () => settings, () => false, () => undefined, () => undefined,
        undefined as never, () => false
    );
    policy.dispose();
    policy.ensurePartitionConfigured(partition);
    const check = stub.permissionChecks.get(partition)!;
    const allowed = (origin: string, embeddingOrigin?: string) =>
      check(null, 'media', origin, { isMainFrame: !embeddingOrigin, embeddingOrigin, mediaType: 'video' });

    assert.equal(allowed('https://meet.example', 'https://news.example'), true);
    assert.equal(allowed('https://meet.example', 'https://blog.example'), false);
    assert.equal(allowed('https://meet.example'), false);
    assert.equal(allowed('https://old.example'), true);
    assert.equal(allowed('https://old.example', 'https://news.example'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    cleanup();
  }
});

test('pages enable touchpad pinch-to-zoom, respond to zoom-changed, and reset visual zoom on Ctrl+0', async () => {
  const { c, open, cleanup } = setup();
  try {
    const left = open('https://left.example/');
    assert.deepEqual(left.wc.visualZoomLimits, [1, 4]);

    // Ctrl + wheel / legacy touchpad zoom-changed updates page zoom and persists per host
    left.wc.emit('zoom-changed', {}, 'in');
    assert.equal(left.wc.getZoomFactor(), 1.1);
    assert.equal(c.getState().settings.siteZoomFactors['left.example'], 1.1);

    left.wc.emit('zoom-changed', {}, 'out');
    assert.equal(left.wc.getZoomFactor(), 1.0);
    assert.equal(c.getState().settings.siteZoomFactors['left.example'], undefined);

    // Split View: zoom-changed on the non-active visible pane zooms that pane, not the active one
    const right = open('https://right.example/');
    c.openSplitView(left.tab.id, right.tab.id);
    left.wc.emit('zoom-changed', {}, 'in');
    assert.equal(left.wc.getZoomFactor(), 1.1);
    assert.equal(right.wc.getZoomFactor(), 1.0);

    // Detached views (overlay open) ignore zoom-changed
    c.setOverlayOpen(true);
    left.wc.emit('zoom-changed', {}, 'in');
    assert.equal(left.wc.getZoomFactor(), 1.1);
    c.setOverlayOpen(false);

    // Ctrl+0 / reset clamps visual zoom back to 1x and immediately restores (1, 4)
    left.wc.visualZoomCalls = [];
    c.setZoom('reset', left.tab.id);
    await tick();
    assert.equal(left.wc.getZoomFactor(), 1.0);
    assert.deepEqual(left.wc.visualZoomCalls, [
      [1, 1],
      [1, 4],
    ]);
    assert.deepEqual(left.wc.visualZoomLimits, [1, 4]);

    // Ephemeral workspace zoom-changed never persists to settings
    const priv = c.createEphemeralWorkspace();
    const privTab = c.createTab(priv.id, 'https://secret.example/', true);
    const privWc = stub.views[stub.views.length - 1].webContents;
    assert.deepEqual(privWc.visualZoomLimits, [1, 4]);
    privWc.emit('zoom-changed', {}, 'in');
    assert.equal(privWc.getZoomFactor(), 1.1);
    assert.equal(c.getState().tabs.find((t) => t.id === privTab.id)?.zoomFactor, 1.1);
    assert.equal(c.getState().settings.siteZoomFactors['secret.example'], undefined);
  } finally {
    cleanup();
  }
});

test('shell UI unlocks pinch-to-zoom on overlays and new tab pages, and locks at 1x when a page is attached', async () => {
  const { c, log, open, cleanup } = setup();
  try {
    // Initial empty tab (no attached page view): shell unlocks (1, 4)
    c.syncShellVisualZoom();
    await tick();
    assert.deepEqual(log.shellVisualZoom.at(-1), [1, 4]);

    // Attaching a webpage locks shell visual zoom at (1, 1)
    log.shellVisualZoom.length = 0;
    open('https://site.example/');
    await tick();
    assert.deepEqual(log.shellVisualZoom, [[1, 1]]);

    // Opening Settings / an overlay detaches views and unlocks shell visual zoom (1, 4)
    log.shellVisualZoom.length = 0;
    c.setOverlayOpen(true);
    await tick();
    assert.deepEqual(log.shellVisualZoom, [[1, 4]]);

    // Ctrl+0 inside an overlay resets shell visual scale back to 1x and keeps (1, 4)
    log.shellVisualZoom.length = 0;
    assert.equal(c.handleKeyboardInput(key('0', { code: 'Digit0' }), 'shell'), true);
    await tick();
    assert.deepEqual(log.shellVisualZoom, [
      [1, 1],
      [1, 4],
    ]);

    // Closing the overlay reattaches the page and locks shell back to (1, 1)
    log.shellVisualZoom.length = 0;
    c.setOverlayOpen(false);
    await tick();
    assert.deepEqual(log.shellVisualZoom, [[1, 1]]);

    // Opening and closing an overlay from a New Tab Page resets scale cleanly and keeps (1, 4)
    c.createTab(undefined, '', true);
    await tick();
    assert.deepEqual(log.shellVisualZoom.at(-1), [1, 4]);

    log.shellVisualZoom.length = 0;
    c.setOverlayOpen(true);
    await tick();
    assert.deepEqual(log.shellVisualZoom, [
      [1, 1],
      [1, 4],
    ]);

    log.shellVisualZoom.length = 0;
    c.setOverlayOpen(false);
    await tick();
    assert.deepEqual(log.shellVisualZoom, [
      [1, 1],
      [1, 4],
    ]);
  } finally {
    cleanup();
  }
});

test('O2: changing a tab session with typed text asks first (move, essentials, workspace isolation) and stays silent within one session', async () => {
  const { c, open, cleanup } = setup();
  try {
    const appearance = c.getState().workspaces[0].appearance;
    const shared1 = c.createWorkspace({
      name: 'Ortak 1', iconType: 'emoji', icon: '📁', isolated: false, appearance,
    });
    const shared2 = c.createWorkspace({
      name: 'Ortak 2', iconType: 'emoji', icon: '📂', isolated: false, appearance,
    });
    const iso = isolated(c);
    const markTyped = (wc: StubWebContents, edited = true) =>
      wc.ipc.emit(PAGE_IPC.EDITED, { sender: wc, senderFrame: { ...wc.mainFrame, parent: null } }, edited);

    // 1. Moving within the same session (shared1 -> shared2) never asks
    c.switchWorkspace(shared1.id);
    const { tab: tMove, wc: wcMove } = open('https://move.example/');
    markTyped(wcMove, true);
    c.moveTabToWorkspace(tMove.id, shared2.id);
    assert.equal(stub.dialogs.length, 0);
    assert.equal(c.getState().tabs.find((t) => t.id === tMove.id)?.workspaceId, shared2.id);

    // Moving across sessions (shared2 -> iso) asks; default/Esc ("Kal") keeps everything intact
    c.moveTabToWorkspace(tMove.id, iso.id);
    assert.equal(stub.dialogs.length, 1);
    assert.equal(stub.dialogs[0].defaultId, 1);
    assert.equal(stub.dialogs[0].cancelId, 1);
    assert.equal(c.getState().tabs.find((t) => t.id === tMove.id)?.workspaceId, shared2.id);
    assert.equal(wcMove.destroyed, false);

    // Confirming move proceeds and rebinds
    stub.dialogAnswers = [0];
    c.moveTabToWorkspace(tMove.id, iso.id);
    assert.equal(c.getState().tabs.find((t) => t.id === tMove.id)?.workspaceId, iso.id);
    assert.equal(wcMove.destroyed, true);

    // 2. Taking an Essential out into a different session asks before toggling tab.essential
    c.switchWorkspace(shared1.id);
    const { tab: tEss, wc: wcEss } = open('https://ess.example/');
    markTyped(wcEss, true);
    c.toggleEssentialTab(tEss.id); // adding to Essentials does not change session
    assert.equal(stub.dialogs.length, 2);
    assert.equal(c.getState().tabs.find((t) => t.id === tEss.id)?.essential, true);

    // Taking out into shared2 (same session) does not ask
    c.switchWorkspace(shared2.id);
    c.toggleEssentialTab(tEss.id);
    assert.equal(stub.dialogs.length, 2);
    assert.equal(c.getState().tabs.find((t) => t.id === tEss.id)?.essential, false);
    assert.equal(wcEss.destroyed, false);

    // Add back to Essentials (now owned by shared2), switch to isolated workspace, try taking out
    c.toggleEssentialTab(tEss.id);
    c.switchWorkspace(iso.id);
    c.toggleEssentialTab(tEss.id); // default "Kal" cancels and keeps essential = true
    assert.equal(stub.dialogs.length, 3);
    assert.equal(stub.dialogs[2].defaultId, 1);
    assert.equal(stub.dialogs[2].cancelId, 1);
    assert.equal(c.getState().tabs.find((t) => t.id === tEss.id)?.essential, true);
    assert.equal(c.getState().tabs.find((t) => t.id === tEss.id)?.workspaceId, shared2.id);
    assert.equal(wcEss.destroyed, false);

    // Confirming takes it out and rebinds
    stub.dialogAnswers = [0];
    c.toggleEssentialTab(tEss.id);
    assert.equal(c.getState().tabs.find((t) => t.id === tEss.id)?.essential, false);
    assert.equal(c.getState().tabs.find((t) => t.id === tEss.id)?.workspaceId, iso.id);
    assert.equal(wcEss.destroyed, true);

    // 3. Workspace shared <-> isolated switch names up to 5 edited tabs in one dialog
    c.switchWorkspace(shared1.id);
    const editedWcs: StubWebContents[] = [];
    for (let i = 1; i <= 6; i++) {
      const { wc } = open(`https://form-${i}.example/`);
      markTyped(wc, true);
      editedWcs.push(wc);
    }
    // Non-isolation update does not ask
    assert.ok(await c.updateWorkspaceWithPrompt({ id: shared1.id, name: 'Yeniden' }));
    assert.equal(stub.dialogs.length, 4);

    // shared -> isolated: default "Kal" cancels, lists 5 tabs + overflow line
    assert.equal(await c.updateWorkspaceWithPrompt({ id: shared1.id, isolated: true }), null);
    assert.equal(stub.dialogs.length, 5);
    assert.equal(stub.dialogs[4].defaultId, 1);
    assert.equal(stub.dialogs[4].cancelId, 1);
    assert.match(stub.dialogs[4].detail ?? '', /form-1\.example/);
    assert.match(stub.dialogs[4].detail ?? '', /form-5\.example/);
    assert.doesNotMatch(stub.dialogs[4].detail ?? '', /form-6\.example/);
    assert.match(stub.dialogs[4].detail ?? '', /and 1 more tab\b/);
    assert.equal(c.getState().workspaces.find((w) => w.id === shared1.id)?.isolated, false);
    assert.equal(editedWcs[0].destroyed, false);

    // Confirming shared -> isolated switches isolation
    stub.dialogAnswers = [0];
    assert.equal((await c.updateWorkspaceWithPrompt({ id: shared1.id, isolated: true }))?.isolated, true);
    assert.equal(editedWcs[0].destroyed, true);

    // isolated -> shared: adds edited tab names to existing dialog, default/Esc = Kal (index 2)
    const { wc: isoEdited } = open('https://iso-draft.example/');
    markTyped(isoEdited, true);
    assert.equal(await c.updateWorkspaceWithPrompt({ id: shared1.id, isolated: false }), null);
    const isoDialog = stub.dialogs.at(-1)!;
    assert.deepEqual(isoDialog.buttons, ['Delete & Switch', 'Keep & Switch', 'Stay']);
    assert.equal(isoDialog.defaultId, 2);
    assert.equal(isoDialog.cancelId, 2);
    assert.match(isoDialog.detail ?? '', /iso-draft\.example/);
    assert.equal(c.getState().workspaces.find((w) => w.id === shared1.id)?.isolated, true);
    assert.equal(isoEdited.destroyed, false);

    // Confirming "Sakla ve Geç" (1) switches back to shared
    stub.dialogAnswers = [1];
    assert.equal((await c.updateWorkspaceWithPrompt({ id: shared1.id, isolated: false }))?.isolated, false);
    assert.equal(isoEdited.destroyed, true);
  } finally {
    cleanup();
  }
});

test('O3: popup window handles will-prevent-unload with stay/leave dialog parented to the popup', () => {
  const { open, cleanup } = setup();
  try {
    const { wc } = open('https://app.example/');
    const popupWc = new (wc.constructor as new () => StubWebContents)();
    popupWc.session = wc.session;
    popupWc.commit('https://auth.example/login');
    popupWc.title = 'Giriş';
    popupWc.hasUnsavedChanges = true;
    const childWin = {
      webContents: popupWc,
      setMenuBarVisibility: () => undefined,
      setTitle: () => undefined,
      isDestroyed: () => popupWc.destroyed,
      on: () => undefined,
      once: () => undefined,
    };
    wc.emit('did-create-window', childWin);

    // Default / "Sayfada Kal" keeps the popup open
    popupWc.close({ waitForBeforeUnload: true });
    assert.equal(stub.dialogs.length, 1);
    assert.equal(stub.dialogs[0].parent, childWin);
    assert.equal(stub.dialogs[0].title, 'Leave this page?');
    assert.match(stub.dialogs[0].message ?? '', /Giriş/);
    assert.equal(stub.dialogs[0].defaultId, 1);
    assert.equal(stub.dialogs[0].cancelId, 1);
    assert.equal(popupWc.destroyed, false);

    // "Ayrıl" calls event.preventDefault() and lets the popup close
    stub.dialogAnswers = [0];
    popupWc.close({ waitForBeforeUnload: true });
    assert.equal(stub.dialogs.length, 2);
    assert.equal(popupWc.destroyed, true);
  } finally {
    cleanup();
  }
});

test('O7: getHistory validates limit, serves more than 60 entries, and groups history by local day around midnight', () => {
  assert.equal(resolveHistoryLimit(undefined), 60);
  assert.equal(resolveHistoryLimit(1), 1);
  assert.equal(resolveHistoryLimit(75), 75);
  assert.equal(resolveHistoryLimit(MAX_HISTORY_PER_SCOPE), MAX_HISTORY_PER_SCOPE);
  assert.equal(resolveHistoryLimit(MAX_HISTORY_PER_SCOPE + 500), MAX_HISTORY_PER_SCOPE);
  for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '25', null, {}]) {
    assert.equal(resolveHistoryLimit(bad), 60, String(bad));
  }

  const { c, open, cleanup } = setup();
  try {
    const wsId = c.getState().activeWorkspaceId;
    const { wc } = open('https://page-0.example/');
    for (let i = 1; i < 75; i++) {
      wc.commit(`https://page-${i}.example/`);
    }
    assert.equal(c.getHistory('', wsId).length, 60, 'default limit is 60');
    assert.equal(c.getHistory('', wsId, 26).length, 26);
    assert.equal(c.getHistory('', wsId, 76).length, 75, 'can fetch past 60 entries');
    assert.equal(c.getHistory('', wsId, 0).length, 60, 'invalid limit 0 falls back to default 60');
    assert.equal(c.getHistory('', wsId, -5).length, 60, 'negative limit falls back to default 60');
    assert.equal(c.getHistory('', wsId, 1.5).length, 60, 'non-integer limit falls back to default 60');
  } finally {
    cleanup();
  }

  // Local-time midnight boundaries
  const now = new Date(2026, 5, 15, 0, 0, 1).getTime(); // 2026-06-15 00:00:01 local
  const make = (url: string, d: Date) => ({ url, title: url, visitCount: 1, lastVisitedAt: d.getTime() });
  const groups = groupHistoryByDay(
    [
      make('https://today-a.example', new Date(2026, 5, 15, 0, 0, 0)),
      make('https://yesterday-a.example', new Date(2026, 5, 14, 23, 59, 59)),
      make('https://yesterday-b.example', new Date(2026, 5, 14, 0, 0, 0)),
      make('https://older.example', new Date(2026, 5, 13, 23, 59, 59)),
      make('https://last-year.example', new Date(2025, 11, 31, 23, 59, 59)),
    ],
    now
  );
  assert.deepEqual(
    groups.map((g) => ({ label: g.label, urls: g.items.map((i) => i.url) })),
    [
      { label: 'Today', urls: ['https://today-a.example'] },
      { label: 'Yesterday', urls: ['https://yesterday-a.example', 'https://yesterday-b.example'] },
      {
        label: new Date(2026, 5, 13).toLocaleDateString('en-US', { day: 'numeric', month: 'long' }),
        urls: ['https://older.example'],
      },
      {
        label: new Date(2025, 11, 31).toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric' }),
        urls: ['https://last-year.example'],
      },
    ]
  );

  // Midnight across New Year
  const newYear = new Date(2026, 0, 1, 0, 0, 5).getTime();
  const nyGroups = groupHistoryByDay([make('https://ny.example', new Date(2025, 11, 31, 23, 59, 55))], newYear);
  assert.equal(nyGroups[0].label, 'Yesterday');
});

test('O8: crashing a tab saves navigation history so reload restores Back, unless the saved active entry does not match tab.url', async () => {
  const { c, open, cleanup } = setup();
  try {
    const { tab, wc } = open('https://first.example/');
    wc.commit('https://second.example/');
    assert.equal(c.getState().tabs.find((t) => t.id === tab.id)?.canGoBack, true);

    // Renderer crashes
    wc.emit('render-process-gone', {}, { reason: 'crashed' });
    assert.equal(wc.destroyed, true);
    assert.equal(c.getState().tabs.find((t) => t.id === tab.id)?.error?.kind, 'crashed');

    // Reloading the crashed tab restores the saved navigation history via ensureViewForTab(tab, true)
    const viewsBefore = stub.views.length;
    c.reload(tab.id);
    await tick();
    assert.equal(stub.views.length, viewsBefore + 1);
    const restoredWc = stub.views.at(-1)!.webContents;
    assert.equal(restoredWc.restoredHistories.length, 1);
    assert.equal(restoredWc.loadedUrls.length, 0);
    assert.equal(c.getState().tabs.find((t) => t.id === tab.id)?.canGoBack, true);

    // Going back actually lands on the first page
    c.goBack(tab.id);
    assert.equal(c.getState().tabs.find((t) => t.id === tab.id)?.url, 'https://first.example/');

    // If a crash's saved active entry does not match tab.url, reload falls back to loadUrlInTab
    restoredWc.commit('https://third.example/');
    restoredWc.historyEntries[restoredWc.historyIndex].url = 'https://stale.example/';
    restoredWc.emit('render-process-gone', {}, { reason: 'oom' });
    assert.equal(c.getState().tabs.find((t) => t.id === tab.id)?.error?.kind, 'crashed');

    c.reload(tab.id);
    await tick();
    const freshWc = stub.views.at(-1)!.webContents;
    assert.equal(freshWc.restoredHistories.length, 0);
    assert.deepEqual(freshWc.loadedUrls, ['https://third.example/']);
  } finally {
    cleanup();
  }
});
