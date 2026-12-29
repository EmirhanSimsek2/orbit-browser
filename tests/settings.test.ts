import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { setup, tick } from './controllerSetup';
import { stub } from './electronStub';
import { createInitialState, DEFAULT_SETTINGS, sanitizeSettings } from '../src/main/storage';
import { freeDownloadPath, toSafeFilename } from '../src/main/downloadPath';
import { withStartupPage } from '../src/main/startupPage';
import { foldForSearch, matchesSetting } from '../src/renderer/settingsSearch';

test('settings of an older version get the defaults, and broken values are refused', () => {
  const old = sanitizeSettings({ searchEngine: 'bing', siteZoomFactors: { 'a.example': 1.25 } });
  assert.equal(old.searchEngine, 'bing');
  assert.equal(old.startupMode, 'restore');
  assert.equal(old.defaultZoom, 1);
  assert.equal(old.askDownloadLocation, true, 'as before the setting existed');
  assert.equal(old.downloadDirectory, null);
  assert.equal(old.spellcheckEnabled, true);
  assert.deepEqual(old.siteZoomFactors, { 'a.example': 1.25 });

  const broken = sanitizeSettings({
    startupMode: 'x',
    defaultZoom: null,
    downloadDirectory: '../relative',
    spellcheckLanguages: ['tr', 'tr', 'en-US', 5, '../x'],
  });
  assert.equal(broken.startupMode, 'restore');
  assert.equal(broken.defaultZoom, 1);
  assert.equal(broken.downloadDirectory, null);
  assert.deepEqual(broken.spellcheckLanguages, ['tr', 'en-US']);
  assert.equal(sanitizeSettings({ defaultZoom: 99 }).defaultZoom, 3);
});

test('a site can stay at 100% when the default zoom is another one', () => {
  const s = sanitizeSettings({ defaultZoom: 1.25, siteZoomFactors: { 'a.example': 1, 'b.example': 1.25 } });
  assert.deepEqual(s.siteZoomFactors, { 'a.example': 1 });
});

test('the default zoom reaches open pages, and reset goes back to it', () => {
  const { c, open, cleanup } = setup();
  try {
    const own = open('https://own.example/');
    c.setZoom('in', own.tab.id);
    const plain = open('https://plain.example/');
    c.updateSettings({ defaultZoom: 1.5 });
    assert.equal(plain.wc.getZoomFactor(), 1.5);
    assert.equal(own.wc.getZoomFactor(), 1.1, 'a site with its own zoom keeps it');

    c.setZoom('reset', own.tab.id);
    assert.equal(own.wc.getZoomFactor(), 1.5);
    assert.deepEqual(c.getState().settings.siteZoomFactors, {});

    for (let i = 0; i < 3; i++) c.setZoom('out', plain.tab.id);
    assert.equal(plain.wc.getZoomFactor(), 1);
    assert.deepEqual(c.getState().settings.siteZoomFactors, { 'plain.example': 1 });

    c.updateSettings({ siteZoomFactors: {} });
    assert.equal(plain.wc.getZoomFactor(), 1.5, 'removed in the settings');

    const ws = c.createEphemeralWorkspace();
    const priv = open('https://secret.example/', ws.id);
    assert.equal(c.getState().tabs.find((t) => t.id === priv.tab.id)?.zoomFactor, 1.5);
    c.setZoom('in', priv.tab.id);
    c.updateSettings({ defaultZoom: 1 });
    assert.equal(priv.wc.getZoomFactor(), 1.75, 'the zoom of a private page survives, in memory only');
    assert.deepEqual(c.getState().settings.siteZoomFactors, {});
  } finally {
    cleanup();
  }
});

test('starting on a new tab keeps every tab and uses an empty one again', () => {
  const state = createInitialState();
  const ws = state.workspaces[0];
  state.activeWorkspaceId = ws.id;
  state.tabs = state.tabs.map((t) => ({ ...t, url: t.url || 'https://a.example/' }));
  assert.equal(withStartupPage(state), state, 'the default changes nothing');

  state.settings = { ...state.settings, startupMode: 'new-tab' };
  const once = withStartupPage(state);
  assert.equal(once.tabs.length, state.tabs.length + 1);
  assert.deepEqual(once.tabs.slice(0, -1), state.tabs);
  const active = once.tabs.find((t) => t.id === once.workspaces[0].activeTabId);
  assert.equal(active?.url, '');
  assert.equal(active?.workspaceId, ws.id);

  const twice = withStartupPage(once);
  assert.equal(twice.tabs.length, once.tabs.length);
  assert.equal(twice.workspaces[0].activeTabId, active?.id);
});

test('file names from a site cannot leave the folder or replace a file', () => {
  assert.equal(toSafeFilename('..\\..\\a/b.txt'), '.._.._a_b.txt');
  assert.equal(toSafeFilename('a.txt:gizli'), 'a.txt_gizli');
  assert.equal(toSafeFilename('program.exe. . '), 'program.exe');
  assert.equal(toSafeFilename(''), 'download');
  assert.equal(toSafeFilename('  '), 'download');
  assert.ok(toSafeFilename(`${'x'.repeat(400)}.pdf`).endsWith('x.pdf'));
  assert.ok(toSafeFilename(`${'x'.repeat(400)}.pdf`).length < 200);

  const taken = new Set([path.join('dir', 'a.pdf'), path.join('dir', 'a (1).pdf')]);
  assert.equal(freeDownloadPath('dir', 'a.pdf', (f) => taken.has(f)), path.join('dir', 'a (2).pdf'));
  assert.equal(freeDownloadPath('dir', 'b', () => false), path.join('dir', 'b'));
});

/** A download that records how its place on the disk was chosen. */
function download(partition: string, name = 'rapor.pdf') {
  let savePath = '';
  let dialogPath: string | undefined;
  const item = Object.assign(new EventEmitter(), {
    getFilename: () => name,
    getURL: () => `https://files.example/${name}`,
    getSavePath: () => savePath,
    setSavePath: (p: string) => void (savePath = p),
    setSaveDialogOptions: (o: { defaultPath?: string }) => void (dialogPath = o.defaultPath),
    getReceivedBytes: () => 0,
    getTotalBytes: () => 1,
  });
  stub.downloadListeners.get(partition)!({ preventDefault: () => undefined }, item);
  return { savePath, dialogPath };
}

test('downloads ask by default, else go to the folder without replacing a file or another download', () => {
  const { c, open, cleanup } = setup();
  try {
    open('https://files.example/');
    const [partition] = stub.downloadListeners.keys();
    assert.deepEqual(download(partition), { savePath: '', dialogPath: undefined });

    const dir = path.join(stub.userData, 'inen');
    fs.mkdirSync(dir);
    c.setDownloadDirectory(dir);
    assert.deepEqual(download(partition), { savePath: '', dialogPath: path.join(dir, 'rapor.pdf') });

    c.updateSettings({ askDownloadLocation: false });
    fs.writeFileSync(path.join(dir, 'rapor.pdf'), 'eski');
    assert.equal(download(partition).savePath, path.join(dir, 'rapor (1).pdf'));
    assert.equal(download(partition).savePath, path.join(dir, 'rapor (2).pdf'), 'the first one is still running');

    fs.rmSync(dir, { recursive: true });
    assert.equal(download(partition).savePath, path.join(stub.userData, 'rapor.pdf'), 'the folder is gone');
  } finally {
    cleanup();
  }
});

test('a page that starts many downloads gets the save dialog again', () => {
  const { c, open, cleanup } = setup();
  try {
    open('https://files.example/');
    const [partition] = stub.downloadListeners.keys();
    c.updateSettings({ askDownloadLocation: false });
    const silent = Array.from({ length: 14 }, (_, i) => download(partition, `f${i}.bin`)).filter((d) => d.savePath);
    assert.equal(silent.length, 10);
  } finally {
    cleanup();
  }
});

test('O5: save-dialog downloads are capped at 10 per 30 s per partition with one toast, leaving other partitions unaffected', (t) => {
  let now = 1_700_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const { c, open, log, cleanup } = setup();
  try {
    const fire = (partition: string, name: string) => {
      let prevented = false;
      const item = Object.assign(new EventEmitter(), {
        getFilename: () => name,
        getURL: () => `https://files.example/${name}`,
        getSavePath: () => '',
        setSavePath: () => undefined,
        setSaveDialogOptions: () => undefined,
        getReceivedBytes: () => 0,
        getTotalBytes: () => 1,
      });
      stub.downloadListeners.get(partition)!({ preventDefault: () => (prevented = true) }, item);
      return prevented;
    };

    const [ws1, ws2] = c.getState().workspaces;
    open('https://a.example/');
    c.switchWorkspace(ws2.id);
    open('https://b.example/');
    const [part1, part2] = Array.from(stub.downloadListeners.keys());
    assert.notEqual(part1, part2);
    c.switchWorkspace(ws1.id);

    // First 10 save dialogs in partition 1 succeed
    for (let i = 0; i < 10; i++) {
      assert.equal(fire(part1, `a${i}.bin`), false);
    }
    assert.equal(c.getState().downloads.length, 10);
    assert.equal(log.toasts.length, 0);

    // 11th and 12th in partition 1 are prevented before listing, with only one toast per window
    assert.equal(fire(part1, 'a10.bin'), true);
    assert.equal(fire(part1, 'a11.bin'), true);
    assert.equal(c.getState().downloads.length, 10);
    assert.deepEqual(log.toasts, ['This site started too many downloads; additional ones were blocked.']);

    // Partition 2 is not blocked
    assert.equal(fire(part2, 'b0.bin'), false);
    assert.equal(c.getState().downloads.length, 11);

    // After the 30 s window passes, partition 1 can download again
    now += 30_001;
    assert.equal(fire(part1, 'a12.bin'), false);
    assert.equal(c.getState().downloads.length, 12);
  } finally {
    cleanup();
  }
});

test('O5: user-started downloads (retry and context-menu save) bypass the save-dialog flood limit once', (t) => {
  let now = 1_700_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const { c, open, cleanup } = setup();
  try {
    const fire = (partition: string, url: string, name: string, chain: string[] = [url]) => {
      let prevented = false;
      const item = Object.assign(new EventEmitter(), {
        getFilename: () => name,
        getURL: () => url,
        getURLChain: () => chain,
        getSavePath: () => '',
        setSavePath: () => undefined,
        setSaveDialogOptions: () => undefined,
        getReceivedBytes: () => 0,
        getTotalBytes: () => 1,
        canResume: () => false,
        cancel: () => undefined,
      });
      stub.downloadListeners.get(partition)!({ preventDefault: () => (prevented = true) }, item);
      return { prevented, item };
    };

    const { wc } = open('https://files.example/');
    const [partition] = Array.from(stub.downloadListeners.keys());

    // Start one download that becomes interrupted
    const initial = fire(partition, 'https://files.example/report.zip', 'report.zip');
    assert.equal(initial.prevented, false);
    initial.item.emit('done', {}, 'interrupted');
    const broken = c.getState().downloads.find((d) => d.url === 'https://files.example/report.zip')!;
    assert.equal(broken.state, 'interrupted');

    // Page floods 12 more downloads, exhausting the 10-per-30s save-dialog limit
    for (let i = 0; i < 12; i++) {
      const res = fire(partition, `https://files.example/flood-${i}.bin`, `flood-${i}.bin`);
      assert.equal(res.prevented, i >= 9);
    }

    // Retry bypasses the save-dialog limit once and stays listed
    c.retryDownload(broken.id);
    assert.equal(stub.startedDownloads.at(-1), 'https://files.example/report.zip');
    const retried = fire(partition, 'https://files.example/report.zip', 'report.zip');
    assert.equal(retried.prevented, false);
    assert.equal(
      c.getState().downloads.some((d) => d.url === 'https://files.example/report.zip' && d.state === 'progressing'),
      true
    );

    // Subsequent page download (even of the same URL) is still refused
    assert.equal(fire(partition, 'https://files.example/report.zip', 'report.zip').prevented, true);
    assert.equal(fire(partition, 'https://files.example/another.bin', 'another.bin').prevented, true);

    // Context-menu "Save Image..." also bypasses the limit once (including across a redirect)
    wc.emit('context-menu', {}, {
      mediaType: 'image',
      srcURL: 'https://files.example/pic.png',
      editFlags: {},
      x: 0,
      y: 0,
    });
    const saveImageItem = stub.menu.find((item) => item.label === 'Save Image...') as
      | { click?: () => void }
      | undefined;
    assert.ok(saveImageItem?.click);
    saveImageItem.click();
    assert.equal(stub.startedDownloads.at(-1), 'https://files.example/pic.png');
    const savedImg = fire(
      partition,
      'https://cdn.example/pic-final.png',
      'pic-final.png',
      ['https://files.example/pic.png', 'https://cdn.example/pic-final.png']
    );
    assert.equal(savedImg.prevented, false);
    assert.equal(
      c.getState().downloads.some((d) => d.url === 'https://cdn.example/pic-final.png' && d.state === 'progressing'),
      true
    );

    // Next page download is still refused
    assert.equal(fire(partition, 'https://files.example/pic.png', 'pic.png').prevented, true);

    // An unused user-started mark expires after its short TTL
    wc.emit('context-menu', {}, {
      mediaType: 'image',
      srcURL: 'https://files.example/stale.png',
      editFlags: {},
      x: 0,
      y: 0,
    });
    const staleItem = stub.menu.find((item) => item.label === 'Save Image...') as
      | { click?: () => void }
      | undefined;
    staleItem!.click!();
    now += 15_001;
    assert.equal(fire(partition, 'https://files.example/stale.png', 'stale.png').prevented, true);
  } finally {
    cleanup();
  }
});

test('only the folder picker can name a download folder; the shell and a backup cannot', () => {
  const { c, cleanup } = setup();
  try {
    const dir = path.resolve(stub.userData, 'secilen');
    const evil = path.resolve(stub.userData, 'baska');
    c.updateSettings({ downloadDirectory: evil });
    assert.equal(c.getState().settings.downloadDirectory, null);

    c.setDownloadDirectory(dir);
    const backup = createInitialState();
    backup.settings = { ...backup.settings, downloadDirectory: evil, askDownloadLocation: false, searchEngine: 'bing' };
    c.replaceState(backup);
    const { settings } = c.getState();
    assert.equal(settings.searchEngine, 'bing');
    assert.equal(settings.downloadDirectory, dir);
    assert.equal(settings.askDownloadLocation, true);

    c.updateSettings({ downloadDirectory: null });
    assert.equal(c.getState().settings.downloadDirectory, null);
  } finally {
    cleanup();
  }
});

test('the spell checker follows the settings in every session', () => {
  const { c, open, cleanup } = setup();
  try {
    open('https://a.example/');
    const [partition] = stub.spellcheck.keys();
    const now = () => stub.spellcheck.get(partition);
    assert.deepEqual(now(), { enabled: true, languages: ['tr'] });
    c.updateSettings({ spellcheckLanguages: ['en-US', 'tr', 'xx'] });
    assert.deepEqual(now(), { enabled: true, languages: ['en-US', 'tr'] }, 'an unknown language would throw');
    c.updateSettings({ spellcheckEnabled: false });
    assert.equal(now()?.enabled, false);
    c.updateSettings({ spellcheckEnabled: true, spellcheckLanguages: [] });
    assert.deepEqual(now(), { enabled: true, languages: ['tr'] });
  } finally {
    cleanup();
  }
});

test('remembered site permissions are listed per workspace and can be forgotten one by one', async () => {
  const { c, open, cleanup } = setup();
  try {
    const { wc } = open('https://meet.example/');
    const wsId = c.getState().activeWorkspaceId;
    const other = c.getState().workspaces.find((w) => w.id !== wsId)!;
    const [partition] = stub.permissionRequests.keys();
    const ask = async (permission: string, answer: number) => {
      stub.dialogAnswers.push(answer);
      stub.permissionRequests.get(partition)!(wc, permission, () => undefined, {
        requestingUrl: 'https://meet.example/', mediaTypes: ['video'], isMainFrame: true,
      });
      await tick();
      await tick();
    };
    await ask('media', 0);
    await ask('geolocation', 1);

    const list = c.getSitePermissions(wsId);
    assert.deepEqual(
      list.map(({ origin, label, allowed }) => ({ origin, label, allowed })),
      [
        { origin: 'https://meet.example', label: 'Camera', allowed: true },
        { origin: 'https://meet.example', label: 'Location', allowed: false },
      ]
    );
    assert.deepEqual(c.getSitePermissions(other.id), []);

    c.removeSitePermission(other.id, list[0].id);
    assert.equal(c.getSitePermissions(wsId).length, 2, 'the id belongs to another session');

    const reloads = wc.reloads;
    c.removeSitePermission(wsId, list[0].id);
    assert.deepEqual(c.getSitePermissions(wsId).map((p) => p.label), ['Location']);
    assert.equal(wc.reloads, reloads + 1, 'a running camera stops');
    const saved = fs.readFileSync(path.join(stub.userData, 'permissions.json'), 'utf8');
    assert.equal(saved.includes('media:video'), false);
    assert.equal(saved.includes('geolocation'), true);
  } finally {
    cleanup();
  }
});

test('resetting the settings asks first and keeps the lists of sites', async () => {
  const { c, open, cleanup } = setup();
  try {
    const { tab } = open('https://a.example/');
    c.setZoom('in', tab.id);
    c.toggleAdblockSite('b.example');
    c.updateSettings({ searchEngine: 'bing', startupMode: 'new-tab', autoSleepMinutes: 0 });
    const tabs = c.getState().tabs.length;

    assert.equal(await c.confirmAndResetSettings(), false, 'cancelled');
    assert.equal(c.getState().settings.searchEngine, 'bing');

    stub.dialogAnswers.push(0);
    assert.equal(await c.confirmAndResetSettings(), true);
    assert.deepEqual(c.getState().settings, {
      ...DEFAULT_SETTINGS,
      adBlockAllowlist: ['b.example'],
      siteZoomFactors: { 'a.example': 1.1 },
    });
    assert.equal(c.getState().tabs.length, tabs);
  } finally {
    cleanup();
  }
});

test('the settings search ignores case and Turkish marks, and needs every word', () => {
  assert.equal(foldForSearch('ŞİFRE Iğdır'), 'sifre igdir');
  assert.equal(matchesSetting('SIFRE', ['Şifreler']), true);
  assert.equal(matchesSetting('kenar gizle', ['Kenar çubuğunu otomatik gizle']), true);
  assert.equal(matchesSetting('kenar zoom', ['Kenar çubuğunu otomatik gizle', undefined]), false);
  assert.equal(matchesSetting('', ['x']), true);
});
