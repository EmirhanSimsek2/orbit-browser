import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Input } from 'electron';
import type { PersistedBrowserState, Tab } from '../src/shared/types';
import {
  bookmarkUrlKey,
  foldForSearch,
  resolveDirectNavigationUrl,
  resolveUserNavigation,
  sanitizeStoredTabUrl,
  stripUrlCredentials,
} from '../src/main/urlUtils';
import {
  createInitialState,
  sanitizeState,
  StorageEngine,
} from '../src/main/storage';
import { routeKeyboardInput, type ShortcutHandlers } from '../src/main/shortcutRouter';
import { HistoryStore, MAX_HISTORY_PER_SCOPE } from '../src/main/historyStore';
import { buildMergedSuggestions, fetchRemoteSearchSuggestions } from '../src/main/suggestions';
import {
  getDetectedBrowserBookmarkPaths,
  MAX_BOOKMARK_FILE_BYTES,
  mergeBookmarksWithLimit,
  parseBookmarksContent,
  parseBookmarksContentWithStats,
  parseChromiumBookmarksJson,
  parseNetscapeBookmarksHtml,
  readBookmarkFiles,
} from '../src/main/bookmarksImport';
import { MAX_SHORTCUTS } from '../src/shared/themeModel';
import { resolveActiveSplitPair } from '../src/shared/splitView';
import { writeFileAtomicSync } from '../src/main/fileUtils';
import { checkShortcutUrl } from '../src/renderer/shortcutInput';
import { matchesSearch } from '../src/shared/text';
import { filterBookmarks } from '../src/renderer/components/SidebarDrawers';
import { filterPaletteCommands } from '../src/renderer/components/CommandOmnibar';
import { filterPasswordEntries } from '../src/renderer/components/PasswordSettings';

/** Fresh temp dir, removed after the test. */
function tempDir(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-data-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fsError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: simulated`), { code });
}

/** Make reads of the given files fail with `code` until the returned function is called. */
function lockReads(t: TestContext, files: string[], code = 'EBUSY'): { release: () => void; attempts: () => number } {
  const original = fs.readFileSync;
  let attempts = 0;
  const mock = t.mock.method(fs, 'readFileSync', ((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    if (files.includes(String(file))) {
      attempts++;
      throw fsError(code);
    }
    return (original as (...args: unknown[]) => unknown)(file, ...rest);
  }) as typeof fs.readFileSync);
  return { release: () => mock.mock.restore(), attempts: () => attempts };
}

/** Make every atomic write fail at its rename step until the returned function is called. */
function failRenames(t: TestContext, code = 'ENOSPC'): () => void {
  const mock = t.mock.method(fs, 'renameSync', () => {
    throw fsError(code);
  });
  return () => mock.mock.restore();
}

function silenceErrors(t: TestContext) {
  return t.mock.method(console, 'error', () => {});
}

function withName(state: PersistedBrowserState, name: string): PersistedBrowserState {
  return { ...state, workspaces: state.workspaces.map((w, i) => (i === 0 ? { ...w, name } : w)) };
}

function readState(file: string): PersistedBrowserState {
  return JSON.parse(fs.readFileSync(file, 'utf-8')) as PersistedBrowserState;
}

/** Profile whose .bak holds "Eski" and state.json holds "Yeni". */
function seedProfile(dir: string): { statePath: string; backupPath: string } {
  const engine = new StorageEngine(dir);
  const state = engine.loadState();
  engine.saveStateImmediate(withName(state, 'Eski'));
  engine.saveStateImmediate(withName(state, 'Yeni'));
  engine.dispose();
  return { statePath: engine.statePath, backupPath: engine.backupPath };
}

const filesStartingWith = (dir: string, prefix: string) =>
  fs.readdirSync(dir).filter((f) => f.startsWith(prefix));

// ---------------------------------------------------------------------------
// Shortcuts
// ---------------------------------------------------------------------------

test('Zoom shortcuts follow the typed character on Turkish Q and US layouts', () => {
  const zooms: string[] = [];
  const handlers = { zoom: (action: string) => zooms.push(action) } as unknown as ShortcutHandlers;
  const press = (key: string, code: string, shift = false) => {
    zooms.length = 0;
    const handled = routeKeyboardInput(
      { type: 'keyDown', key, code, shift, control: true, alt: false, meta: false } as Input,
      'page',
      handlers
    );
    return handled ? zooms[0] : null;
  };

  // Turkish Q: the physical Equal key types '-', the physical Minus key types '*'
  assert.equal(press('-', 'Equal'), 'out');
  assert.equal(press('_', 'Equal', true), 'out');
  assert.equal(press('*', 'Minus'), null);
  assert.equal(press('?', 'Minus', true), null);
  assert.equal(press('+', 'Digit4', true), 'in');
  assert.equal(press('=', 'Digit0', true), 'in');
  assert.equal(press('0', 'Digit0'), 'reset');

  // US
  assert.equal(press('=', 'Equal'), 'in');
  assert.equal(press('+', 'Equal', true), 'in');
  assert.equal(press('-', 'Minus'), 'out');
  assert.equal(press('_', 'Minus', true), 'out');

  // Numpad
  assert.equal(press('+', 'NumpadAdd'), 'in');
  assert.equal(press('-', 'NumpadSubtract'), 'out');
  assert.equal(press('0', 'Numpad0'), 'reset');
});

// ---------------------------------------------------------------------------
// URLs and suggestions
// ---------------------------------------------------------------------------

async function isSentToSearchEngine(query: string): Promise<boolean> {
  let sent = false;
  await fetchRemoteSearchSuggestions(query, 'google', async () => {
    sent = true;
    return { ok: true, json: async () => [query, []] };
  });
  return sent;
}

test('Suggestions privacy: addresses, credentials and local paths never reach the search engine', async () => {
  for (const query of [
    'user:pass@host',
    'user:pass@example.com',
    'user:pa', // half-typed credentials
    'user_name:secret',
    'kullanıcı:şifre',
    'giriş user:pass@host',
    'https://a.com/x y?token=1',
    'bak https://a.com/reset?token=1',
    'https:',
    '[::1]:3000/?token=',
    'http://[::1]:3000/?token=1',
    '[2001:db8::1]',
    'C:\\dir\\file',
    'C:/dir/my file.txt',
    '\\\\sunucu\\paylaşım',
    'ftp://example.com/a b',
    'mailto: ali@example.com',
    'otpauth:totp',
    'myapp:open?token=1',
    'site:https://a.com/?token=1',
    'example.com/reset?token=1',
    'example.com/x y?token=1',
    'app.localhost:3000',
    'example.com',
  ]) {
    assert.equal(await isSentToSearchEngine(query), false, `must stay local: ${query}`);
  }
});

test('Suggestions privacy: ordinary queries still get suggestions', async () => {
  for (const query of [
    'c++ nedir',
    'saat 12:30',
    '12:30',
    'python: liste sıralama',
    'site:github.com electron',
    'filetype:pdf fizik',
    'github.com electron',
    'node.js',
    'and/or farkı',
    'x: y [1:2]',
    '@kullanıcı kimdir',
  ]) {
    assert.equal(await isSentToSearchEngine(query), true, `must be suggested: ${query}`);
  }
});

test('Suggestions: aborting the caller signal cancels the request', async () => {
  const controller = new AbortController();
  let innerSignal: AbortSignal | undefined;
  const pending = fetchRemoteSearchSuggestions(
    'orbit',
    'google',
    (_url, signal) =>
      new Promise((_resolve, reject) => {
        innerSignal = signal;
        signal.addEventListener('abort', () => reject(new Error('aborted')));
      }),
    controller.signal
  );
  controller.abort();
  assert.deepEqual(await pending, []);
  assert.equal(innerSignal?.aborted, true);

  let called = false;
  await fetchRemoteSearchSuggestions(
    'orbit',
    'google',
    async () => {
      called = true;
      return { ok: true, json: async () => [] };
    },
    controller.signal
  );
  assert.equal(called, false, 'an already aborted signal must not start a request');
});

test('Address bar: credentials, IPv6, local names, port 80, trailing dot and underscores navigate directly', () => {
  for (const [input, expected] of [
    ['user:pass@example.com', 'https://user:pass@example.com/'],
    ['user:pass@example.com/a?b=1', 'https://user:pass@example.com/a?b=1'],
    ['user:p$&ss@localhost:3000', 'http://user:p$&ss@localhost:3000/'],
    ['[::1]', 'http://[::1]/'],
    ['[::1]:3000/?token=1', 'http://[::1]:3000/?token=1'],
    ['app.localhost:3000', 'http://app.localhost:3000/'],
    ['yazici.local', 'http://yazici.local/'],
    ['example.com:80/a', 'http://example.com/a'],
    ['example.com:8443', 'https://example.com:8443/'],
    ['example.com.', 'https://example.com./'],
    ['my_app.example.com', 'https://my_app.example.com/'],
    ['_dmarc.example.com', 'https://_dmarc.example.com/'],
  ] as const) {
    assert.deepEqual(resolveUserNavigation(input, 'google'), { kind: 'web', url: expected });
  }

  for (const input of [
    '[1]', '[a:b]', '[::1]:99999', 'example.my_tld', 'example.com..', 'node.js.', '3.14.',
    'mailto:a@example.com', 'sip:a@example.com', 'ali@example.com', 'npm:react@18.2.0',
  ]) {
    assert.equal(resolveDirectNavigationUrl(input), null, input);
  }
  assert.equal(resolveUserNavigation('mailto:a@example.com', 'google').kind, 'external');
  assert.equal(resolveUserNavigation('data:x@example.com', 'google').kind, 'blocked');
});

test('Search folding: Turkish I variants match each other in history and suggestions', (t) => {
  assert.equal(foldForSearch('IŞIK'), foldForSearch('ışık'));
  assert.equal(foldForSearch('İstanbul'), foldForSearch('istanbul'));
  assert.equal(foldForSearch('IBM'), 'ibm');
  assert.equal(foldForSearch('S\u0327ifre'), 'sifre');
  assert.equal(foldForSearch('ÂÎÛĞÇÖÜ'), 'aiugcou');
  assert.equal(matchesSearch('sifre kasa', ['Şifre', 'Kasası']), true);

  const store = new HistoryStore(tempDir(t));
  store.recordVisit('ws', 'https://docs.example.com/a', 'Introduction');
  store.recordVisit('ws', 'https://www.ibm.com/', 'Ana sayfa');
  store.recordVisit('ws', 'https://lamba.example.com/', 'IŞIK');
  store.dispose();
  const titles = (q: string) => store.query('ws', q).map((e) => e.title);
  assert.deepEqual(titles('introduction'), ['Introduction']);
  assert.deepEqual(titles('IBM'), ['Ana sayfa']);
  assert.deepEqual(titles('ışık'), ['IŞIK']);

  // Bookmark drawer, command palette and password list share Turkish-folded every-word matching
  const bookmarks = [
    { id: '1', url: 'https://instagram.com', title: 'Instagram', workspaceId: null, createdAt: 1 },
    { id: '2', url: 'https://vault.example', title: 'Şifre Kasası', folder: 'Güvenlik', workspaceId: 'ws', createdAt: 2 },
    { id: '3', url: 'https://other.example', title: 'Other', workspaceId: 'other', createdAt: 3 },
  ];
  assert.deepEqual(filterBookmarks(bookmarks, 'ws', 'instagram').map((b) => b.id), ['1']);
  assert.deepEqual(filterBookmarks(bookmarks, 'ws', 'sifre').map((b) => b.id), ['2']);
  assert.deepEqual(filterBookmarks(bookmarks, 'ws', 'guvenlik kasa').map((b) => b.id), ['2']);

  const commands = [
    { id: 'ig', label: 'Instagram Aç', run: () => {} },
    { id: 'pw', label: 'Şifre Yöneticisi', keywords: 'parola', run: () => {} },
  ];
  assert.deepEqual(filterPaletteCommands(commands, 'instagram').map((c) => c.id), ['ig']);
  assert.deepEqual(filterPaletteCommands(commands, 'sifre').map((c) => c.id), ['pw']);
  assert.deepEqual(filterPaletteCommands(commands, 'yonetici parola').map((c) => c.id), ['pw']);

  const passwords = [
    { id: 'p1', origin: 'https://Instagram.com', username: 'Ali', createdAt: 1, updatedAt: 1 },
    { id: 'p2', origin: 'https://example.com', username: 'ŞifreHesabı', createdAt: 2, updatedAt: 2 },
  ];
  assert.deepEqual(filterPasswordEntries(passwords, 'instagram').map((p) => p.id), ['p1']);
  assert.deepEqual(filterPasswordEntries(passwords, 'sifre').map((p) => p.id), ['p2']);
  assert.deepEqual(filterPasswordEntries(passwords, 'instagram ali').map((p) => p.id), ['p1']);

  const workspace = { ...createInitialState().workspaces[0], shortcuts: [] };
  const suggest = (query: string, remoteQueries: string[] = []) =>
    buildMergedSuggestions({
      query,
      workspace,
      workspaceTabs: [
        { id: 't1', workspaceId: workspace.id, title: 'Introduction', url: 'https://a.com/' } as Tab,
      ],
      activeTabId: null,
      bookmarks: [
        { id: 'b1', workspaceId: null, title: 'IŞIK', url: 'https://b.com/', createdAt: 1 },
      ],
      historyMatches: [],
      remoteQueries,
    });
  assert.equal(suggest('introduction')[0].kind, 'tab');
  assert.equal(suggest('ışık')[0].kind, 'bookmark');
  // Different words must not be merged into one suggestion
  assert.equal(suggest('su', ['ılık', 'ilik']).length, 2);
});

test('Bookmark identity: host ignores case, path and query do not', () => {
  assert.equal(bookmarkUrlKey('HTTPS://Example.COM/Path/'), 'https://example.com/Path');
  assert.equal(bookmarkUrlKey('https://example.com'), bookmarkUrlKey('https://example.com/'));
  assert.notEqual(bookmarkUrlKey('https://youtu.be/AbC'), bookmarkUrlKey('https://youtu.be/abc'));
  assert.notEqual(bookmarkUrlKey('https://a.com/?q=X'), bookmarkUrlKey('https://a.com/?q=x'));
  assert.notEqual(bookmarkUrlKey('https://a.com/?next=/'), bookmarkUrlKey('https://a.com/?next='));

  const bookmarks = ['https://youtu.be/AbC', 'https://youtu.be/abc', 'https://YOUTU.be/abc/'].map(
    (url, i) => ({ id: `bm-${i}`, workspaceId: null, title: 'Video', url, createdAt: 1 })
  );
  const clean = sanitizeState({ ...createInitialState(), bookmarks });
  assert.deepEqual(clean?.bookmarks?.map((b) => b.url), ['https://youtu.be/AbC', 'https://youtu.be/abc']);

  const merged = mergeBookmarksWithLimit(
    [bookmarks[0]],
    [{ title: 'b', url: 'https://youtu.be/abc' }, { title: 'dup', url: 'https://youtu.be/AbC/' }],
    null,
    10,
    () => 'bm-new'
  );
  assert.equal(merged.added, 1);
  assert.equal(merged.skipped, 1);

  const suggestions = buildMergedSuggestions({
    query: 'video',
    workspace: { ...createInitialState().workspaces[0], shortcuts: [] },
    workspaceTabs: [],
    activeTabId: null,
    bookmarks,
    historyMatches: [],
    remoteQueries: [],
  });
  assert.equal(suggestions.length, 2);
});

// ---------------------------------------------------------------------------
// StorageEngine
// ---------------------------------------------------------------------------

test('Storage: a short lock on state.json is waited out', (t) => {
  const dir = tempDir(t);
  const { statePath } = seedProfile(dir);
  const original = fs.readFileSync;
  let failures = 2;
  t.mock.method(fs, 'readFileSync', ((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    if (file === statePath && failures-- > 0) throw fsError('EBUSY');
    return (original as (...args: unknown[]) => unknown)(file, ...rest);
  }) as typeof fs.readFileSync);

  const engine = new StorageEngine(dir);
  assert.equal(engine.loadState().workspaces[0].name, 'Yeni');
  assert.equal(engine.getStartupNotice(), null);
});

for (const code of ['EBUSY', 'EPERM', 'EACCES']) {
  test(`Storage: a locked state.json (${code}) is neither quarantined nor overwritten`, (t) => {
    const dir = tempDir(t);
    silenceErrors(t);
    const { statePath } = seedProfile(dir);
    const before = fs.readFileSync(statePath, 'utf-8');

    const lock = lockReads(t, [statePath], code);
    const engine = new StorageEngine(dir);
    const state = engine.loadState();
    lock.release();

    assert.ok(lock.attempts() > 1, 'the read must be retried');
    assert.equal(state.workspaces[0].name, 'Eski', 'falls back to .bak in memory');
    assert.equal(fs.readFileSync(statePath, 'utf-8'), before, 'state.json must be untouched');
    assert.deepEqual(filesStartingWith(dir, 'state.json.corrupt-'), []);
    assert.match(engine.getStartupNotice() ?? '', /yedek/);
    engine.clearStartupNotice();
    assert.equal(engine.getStartupNotice(), null);

    // The first save sets the original aside before replacing it
    assert.equal(engine.saveStateImmediate(withName(state, 'Oturum')), true);
    const [recovered] = filesStartingWith(dir, 'state.json.recovered-');
    assert.equal(fs.readFileSync(path.join(dir, recovered), 'utf-8'), before);
    assert.equal(readState(statePath).workspaces[0].name, 'Oturum');

    engine.saveStateImmediate(withName(state, 'Oturum 2'));
    assert.equal(filesStartingWith(dir, 'state.json.recovered-').length, 1, 'only one copy');
    engine.dispose();
  });
}

test('Storage: a state.json that stays locked is moved aside, or the save waits', (t) => {
  const dir = tempDir(t);
  silenceErrors(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { statePath, backupPath } = seedProfile(dir);
  const before = fs.readFileSync(statePath, 'utf-8');

  const lock = lockReads(t, [statePath, backupPath]);
  const engine = new StorageEngine(dir);
  const state = engine.loadState();
  assert.equal(fs.existsSync(statePath), true, 'defaults must not be written over a locked file');

  const allowRenames = failRenames(t, 'EBUSY');
  assert.equal(engine.saveStateImmediate(withName(state, 'Oturum')), false);
  allowRenames();
  t.mock.timers.tick(2000); // still unreadable, but it can be moved now
  lock.release();

  const [recovered] = filesStartingWith(dir, 'state.json.recovered-');
  assert.equal(fs.readFileSync(path.join(dir, recovered), 'utf-8'), before);
  assert.equal(readState(statePath).workspaces[0].name, 'Oturum');
  engine.dispose();
});

test('Storage: startup notice names the recovery source and stays empty for healthy profiles', (t) => {
  silenceErrors(t);
  const fresh = new StorageEngine(tempDir(t));
  fresh.loadState();
  assert.equal(fresh.getStartupNotice(), null);

  const dir = tempDir(t);
  const { statePath, backupPath } = seedProfile(dir);
  const load = () => {
    const engine = new StorageEngine(dir);
    return { state: engine.loadState(), notice: engine.getStartupNotice(), engine };
  };
  assert.equal(load().notice, null);

  fs.writeFileSync(statePath, '{ broken');
  assert.match(load().notice ?? '', /son yedekten geri yüklendi/);
  assert.equal(filesStartingWith(dir, 'state.json.corrupt-').length, 1);

  fs.writeFileSync(statePath, '{ broken');
  fs.writeFileSync(backupPath, '{ broken too');
  assert.match(load().notice ?? '', /anlık yedekten geri yüklendi/);
  assert.equal(filesStartingWith(dir, 'state.json.bak.corrupt-').length, 1);

  fs.writeFileSync(statePath, '{ broken');
  for (const f of fs.readdirSync(path.join(dir, 'snapshots'))) fs.rmSync(path.join(dir, 'snapshots', f));
  assert.match(load().notice ?? '', /varsayılan düzenle/);
});

test('Storage: the raw file is kept when sanitizing drops content or the version is newer', (t) => {
  const dir = tempDir(t);
  const { statePath } = seedProfile(dir);
  const base = readState(statePath);
  const copies = () => filesStartingWith(dir, 'state.json.pre-sanitize-');
  const loadRaw = (raw: string) => {
    fs.writeFileSync(statePath, raw);
    const engine = new StorageEngine(dir);
    engine.loadState();
    return engine;
  };

  // Things that are not user data loss must not raise an alarm
  const harmless = {
    ...base,
    workspaces: [...base.workspaces, { id: 'ws-gizli', name: 'Gizli', ephemeral: true }],
    tabs: [
      ...base.tabs,
      { id: 'tab-gizli', workspaceId: 'ws-gizli', title: 'x', url: 'https://x.com/' },
      { id: 'tab-blank', workspaceId: base.workspaces[0].id, title: 'x', url: 'about:blank' },
    ],
  };
  assert.equal(loadRaw(JSON.stringify(harmless)).getStartupNotice(), null);
  assert.deepEqual(copies(), []);

  const orphan = JSON.stringify({
    ...base,
    tabs: [...base.tabs, { id: 'tab-orphan', workspaceId: 'ws-yok', title: 'Kayıp', url: 'https://kayip.com/' }],
  });
  assert.match(loadRaw(orphan).getStartupNotice() ?? '', /atlandı/);
  assert.equal(fs.readFileSync(path.join(dir, copies()[0]), 'utf-8'), orphan);

  loadRaw(orphan);
  assert.equal(copies().length, 1, 'an identical file is not copied twice');

  for (const extra of [
    { folders: [{ id: 'fld-1', workspaceId: 'ws-yok', name: 'x' }] },
    { bookmarks: [{ id: 'bm-1', workspaceId: null, title: 'x', url: 'ftp://x.com/' }] },
    { workspaces: [...base.workspaces, null] },
  ]) {
    loadRaw(JSON.stringify({ ...base, ...extra }));
  }
  const newer = JSON.stringify({ ...base, version: 3, gelecek: true });
  assert.match(loadRaw(newer).getStartupNotice() ?? '', /daha yeni/);

  const contents = copies().map((f) => fs.readFileSync(path.join(dir, f), 'utf-8'));
  assert.equal(contents.length, 3, 'at most 3 copies are kept');
  assert.ok(contents.includes(newer), 'the newest copy is kept');
  assert.ok(!contents.includes(orphan), 'the oldest copy is removed');
});

test('Storage: a failed save stays pending and is retried with backoff until it succeeds', (t) => {
  const dir = tempDir(t);
  silenceErrors(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const errors: string[] = [];
  const statuses: Array<string | null> = [];
  const engine: StorageEngine = new StorageEngine(
    dir,
    (msg) => errors.push(msg),
    () => statuses.push(engine.getLastSaveError())
  );
  const state = engine.loadState();
  const nameOnDisk = () => readState(engine.statePath).workspaces[0].name;

  const recover = failRenames(t);
  const renames = () => (fs.renameSync as unknown as { mock: { callCount(): number } }).mock.callCount();
  assert.equal(engine.saveStateImmediate(withName(state, 'Bekleyen')), false);

  for (const delay of [2000, 5000, 15000, 30000, 30000]) {
    const before = renames();
    t.mock.timers.tick(delay - 1);
    assert.equal(renames(), before, `no retry before ${delay} ms`);
    t.mock.timers.tick(1);
    assert.ok(renames() > before, `retry after ${delay} ms`);
  }
  assert.equal(errors.length, 1, 'one message per failure streak');
  assert.equal(statuses.length, 1);
  assert.match(engine.getLastSaveError() ?? '', /Kaydetme hatası/);

  recover();
  t.mock.timers.tick(30000);
  assert.equal(nameOnDisk(), 'Bekleyen');
  assert.equal(engine.getLastSaveError(), null);
  assert.deepEqual(statuses.slice(1), [null]);

  // A newer save replaces the pending one, and a new streak reports again
  const recover2 = failRenames(t);
  engine.saveStateImmediate(withName(state, 'Eski deneme'));
  assert.equal(errors.length, 2);
  recover2();
  engine.saveStateImmediate(withName(state, 'Son hal'));
  t.mock.timers.tick(60000);
  assert.equal(nameOnDisk(), 'Son hal');
  engine.dispose();
});

test('Storage: dispose makes a final attempt and leaves no retry behind', (t) => {
  silenceErrors(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const engine = new StorageEngine(tempDir(t));
  const state = engine.loadState();

  const recover = failRenames(t);
  engine.saveStateImmediate(withName(state, 'Kapanış'));
  recover();
  engine.dispose();
  assert.equal(readState(engine.statePath).workspaces[0].name, 'Kapanış');

  failRenames(t);
  engine.saveStateImmediate(withName(state, 'Yazılamaz'));
  engine.dispose();
  const calls = () => (fs.renameSync as unknown as { mock: { callCount(): number } }).mock.callCount();
  const after = calls();
  t.mock.timers.tick(120000);
  assert.equal(calls(), after);
});

test('Storage: unchanged saves keep .bak at the previous state and files are compact', (t) => {
  const dir = tempDir(t);
  const { statePath, backupPath } = seedProfile(dir);
  assert.equal(readState(backupPath).workspaces[0].name, 'Eski');
  assert.equal(fs.readFileSync(statePath, 'utf-8').includes('\n'), false);

  const engine = new StorageEngine(dir);
  const state = engine.loadState();
  const raw = fs.readFileSync(statePath, 'utf-8');
  assert.equal(engine.saveStateImmediate({ ...state, updatedAt: 1 }), true);
  assert.equal(fs.readFileSync(statePath, 'utf-8'), raw);
  assert.equal(readState(backupPath).workspaces[0].name, 'Eski');

  // Exit saves twice
  engine.saveStateImmediate(withName(state, 'Çıkış'));
  engine.saveStateImmediate(withName(state, 'Çıkış'));
  engine.dispose();
  assert.equal(readState(statePath).workspaces[0].name, 'Çıkış');
  assert.equal(readState(backupPath).workspaces[0].name, 'Yeni');
  assert.ok(readState(statePath).updatedAt > 1);

  // A deleted file is written again even when nothing changed
  fs.rmSync(statePath);
  engine.saveStateImmediate(withName(state, 'Çıkış'));
  assert.equal(fs.existsSync(statePath), true);

  const exported = path.join(dir, 'export.json');
  engine.exportToFile(state, exported);
  assert.ok(fs.readFileSync(exported, 'utf-8').includes('\n  "'), 'exports stay readable');
});

test('Storage: atomic writes are complete and orphaned temp files are swept at startup', (t) => {
  const dir = tempDir(t);
  const target = path.join(dir, 'big.json');
  const content = 'ışık🙂'.repeat(300_000);
  writeFileAtomicSync(target, content);
  assert.equal(fs.readFileSync(target, 'utf-8') === content, true);

  // A partial write() must be continued, not accepted
  const originalWrite = fs.writeSync;
  const partial = t.mock.method(fs, 'writeSync', ((fd: number, data: Uint8Array, offset: number, length: number) =>
    originalWrite(fd, data, offset, Math.min(length, 7))) as typeof fs.writeSync);
  writeFileAtomicSync(target, Buffer.from('kısmi yazma tamamlanmalı'));
  assert.ok(partial.mock.callCount() > 1);
  assert.equal(fs.readFileSync(target, 'utf-8'), 'kısmi yazma tamamlanmalı');

  const snapshots = path.join(dir, 'snapshots');
  fs.mkdirSync(snapshots, { recursive: true });
  const orphans = [
    path.join(dir, 'state.json.1234.1766400000000.ab3f.tmp'),
    path.join(dir, 'history.json.1234.1766400000000.x.tmp'),
    path.join(snapshots, 'snap-x__manual.json.1234.1766400000000.ab3f.tmp'),
  ];
  const foreign = path.join(dir, 'notlar.tmp');
  for (const f of [...orphans, foreign]) fs.writeFileSync(f, 'x');
  new StorageEngine(dir).loadState();
  assert.deepEqual(orphans.filter((f) => fs.existsSync(f)), []);
  assert.equal(fs.existsSync(foreign), true);
});

test('Storage: startup and pruning do not parse retained snapshots', (t) => {
  const dir = tempDir(t);
  const snapshots = path.join(dir, 'snapshots');
  const { statePath } = seedProfile(dir);
  for (const f of fs.readdirSync(snapshots)) fs.rmSync(path.join(snapshots, f));
  const raw = fs.readFileSync(statePath, 'utf-8');
  // Two per day for 20 days, all older than the 30 minute startup threshold
  for (let day = 1; day <= 20; day++) {
    for (const hour of ['09', '15']) {
      const stamp = `202511${String(day).padStart(2, '0')}-${hour}0000`;
      fs.writeFileSync(path.join(snapshots, `snap-${stamp}-ab12__hourly.json`), raw);
    }
  }
  fs.writeFileSync(path.join(snapshots, 'snap-20200101-000000-ab12__before-import.json'), raw);

  const original = fs.readFileSync;
  const snapshotReads: string[] = [];
  const spy = t.mock.method(fs, 'readFileSync', ((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    if (String(file).startsWith(snapshots)) snapshotReads.push(String(file));
    return (original as (...args: unknown[]) => unknown)(file, ...rest);
  }) as typeof fs.readFileSync);
  const engine = new StorageEngine(dir);
  engine.loadState();
  spy.mock.restore();
  assert.deepEqual(snapshotReads, []);

  const kept = fs.readdirSync(snapshots);
  assert.equal(kept.filter((f) => f.endsWith('__startup.json')).length, 1);
  // 24 newest routine (1 startup + 23 hourly) + one per older day
  assert.equal(kept.filter((f) => f.endsWith('__hourly.json')).length, 23 + 9);
  assert.ok(kept.includes('snap-20200101-000000-ab12__before-import.json'));

  // The UI list still reports real contents
  const listed = engine.listSnapshots();
  assert.equal(listed.length, kept.length);
  assert.ok(listed.every((s) => s.workspaceCount === 3));
});

test('Storage: a corrupt snapshot with a regular name is quarantined once it is discovered', (t) => {
  const engine = new StorageEngine(tempDir(t));
  const state = engine.loadState();
  const name = 'snap-20251101-090000-ab12__hourly.json';
  fs.writeFileSync(path.join(engine.snapshotsDir, name), '{ broken');
  assert.equal(engine.listSnapshots().some((s) => s.filename === name), false);
  engine.createSnapshot(state, 'manual');
  assert.equal(filesStartingWith(engine.snapshotsDir, `${name}.corrupt-`).length, 1);
});

test('Storage: file: tabs survive in own state but not in imports, shortcuts or bookmarks', (t) => {
  const fileUrl = 'file:///C:/Belgeler/not.html';
  assert.equal(sanitizeStoredTabUrl(fileUrl), '');
  assert.equal(sanitizeStoredTabUrl(fileUrl, { allowFile: true }), fileUrl);
  assert.equal(sanitizeStoredTabUrl('javascript:alert(1)', { allowFile: true }), '');

  const dir = tempDir(t);
  const engine = new StorageEngine(dir);
  const state = engine.loadState();
  state.tabs[0].url = fileUrl;
  state.closedTabs = [
    { id: 'closed-1', workspaceId: state.workspaces[0].id, title: 'x', url: fileUrl, pinned: false, closedAt: 1 },
  ];
  state.bookmarks = [{ id: 'bm-1', workspaceId: null, title: 'x', url: fileUrl, createdAt: 1 }];
  state.workspaces[0].shortcuts = [{ id: 'sc-1', title: 'x', url: fileUrl }];

  assert.equal(sanitizeState(state)?.tabs[0].url, '');
  const own = sanitizeState(state, { allowFileUrls: true });
  assert.equal(own?.tabs[0].url, fileUrl);
  assert.equal(own?.closedTabs?.[0].url, fileUrl);
  assert.deepEqual(own?.bookmarks, []);
  assert.deepEqual(own?.workspaces[0].shortcuts, []);

  state.bookmarks = [];
  engine.saveStateImmediate(state);
  const snap = engine.createSnapshot(state, 'manual');
  assert.equal(engine.readSnapshot(snap!.filename)?.tabs[0].url, fileUrl);
  assert.equal(engine.importFromFile(engine.statePath)?.tabs[0].url, '');
  const reloaded = new StorageEngine(dir);
  assert.equal(reloaded.loadState().tabs[0].url, fileUrl);
  assert.equal(reloaded.getStartupNotice(), null);
});

test('Storage: only inline raster favicons are kept', () => {
  const state = createInitialState();
  const png = 'data:image/png;base64,AAAA';
  const icons = [png, 'https://example.com/favicon.ico', 'data:image/svg+xml;base64,AAAA'];
  state.tabs.forEach((tab, i) => (tab.favicon = icons[i]));
  assert.deepEqual(sanitizeState(state)?.tabs.map((tab) => tab.favicon), [png, undefined, undefined]);
});

// ---------------------------------------------------------------------------
// HistoryStore
// ---------------------------------------------------------------------------

function seedHistory(dir: string): HistoryStore {
  const store = new HistoryStore(dir);
  store.recordVisit('ws-a', 'https://a1.example.com/', 'A1');
  store.saveImmediate();
  store.recordVisit('ws-a', 'https://a2.example.com/', 'A2');
  store.recordVisit('ws-b', 'https://b1.example.com/', 'B1');
  store.dispose();
  return store;
}

test('HistoryStore: a locked history.json is left alone and merged once it can be read', (t) => {
  const dir = tempDir(t);
  const errors = silenceErrors(t);
  const { filePath } = seedHistory(dir);
  const before = fs.readFileSync(filePath, 'utf-8');
  assert.equal(before.includes('\n'), false, 'history is compact');

  const lock = lockReads(t, [filePath], 'EPERM');
  const store = new HistoryStore(dir);
  assert.equal(store.query('ws-a', '').length, 1, '.bak is used in memory');
  store.recordVisit('ws-a', 'https://a3.example.com/', 'A3');
  store.saveImmediate();
  lock.release();
  assert.equal(fs.readFileSync(filePath, 'utf-8'), before, 'must not be overwritten while locked');
  assert.deepEqual(filesStartingWith(dir, 'history.json.corrupt-'), []);
  assert.ok(errors.mock.callCount() > 0);

  store.dispose();
  assert.deepEqual(
    new HistoryStore(dir).query('ws-a', '').map((e) => e.title).sort(),
    ['A1', 'A2', 'A3']
  );
});

test('HistoryStore: one deleted entry leaves both files, also when the file was locked at that moment', (t) => {
  const dir = tempDir(t);
  silenceErrors(t);
  const { filePath } = seedHistory(dir);
  const store = new HistoryStore(dir);
  store.recordVisit('ws-a', 'https://secret.example/', 'Secret');
  store.saveImmediate();
  store.saveImmediate(false, true);
  store.deleteEntry('ws-b', 'https://secret.example/');
  assert.ok(store.query('ws-a', '').some((e) => e.title === 'Secret'), 'another workspace keeps its own');
  store.deleteEntry('ws-a', 'https://secret.example/');
  for (const file of [filePath, `${filePath}.bak`]) {
    assert.equal(fs.readFileSync(file, 'utf-8').includes('secret'), false, file);
  }
  store.dispose();

  const lock = lockReads(t, [filePath], 'EPERM');
  const late = new HistoryStore(dir);
  const [first, ...rest] = late.query('ws-a', '');
  late.deleteEntry('ws-a', first.url);
  lock.release();
  late.dispose();
  assert.deepEqual(new HistoryStore(dir).query('ws-a', '').map((e) => e.url).sort(), rest.map((e) => e.url).sort());
});

test('HistoryStore: a locked .bak is not lost when history.json is unusable', (t) => {
  const dir = tempDir(t);
  silenceErrors(t);
  const { filePath, backupPath } = seedHistory(dir);
  fs.writeFileSync(filePath, '{ broken');
  const lock = lockReads(t, [backupPath]);
  const store = new HistoryStore(dir);
  lock.release();
  store.recordVisit('ws-a', 'https://yeni.example.com/', 'Yeni');
  store.dispose();
  assert.equal(store.query('ws-a', 'a1').length, 1);
});

test('HistoryStore: clearing a scope holds even while the file is locked or a write fails', (t) => {
  const dir = tempDir(t);
  silenceErrors(t);
  const { filePath, backupPath } = seedHistory(dir);

  const lock = lockReads(t, [filePath]);
  const locked = new HistoryStore(dir);
  locked.clearScope('ws-a');
  lock.release();
  locked.dispose();
  assert.equal(locked.hasScope('ws-a'), false);
  assert.equal(locked.hasScope('ws-b'), true);
  assert.equal(fs.readFileSync(filePath, 'utf-8').includes('ws-a'), false);
  assert.equal(fs.readFileSync(backupPath, 'utf-8').includes('ws-a'), false);

  const recover = failRenames(t);
  locked.clearScope('ws-b');
  recover();
  locked.saveImmediate();
  assert.equal(fs.readFileSync(filePath, 'utf-8').includes('ws-b'), false);
  assert.equal(fs.readFileSync(backupPath, 'utf-8').includes('ws-b'), false);
});

test('HistoryStore: failed saves are logged and written by the next save; unchanged saves keep .bak', (t) => {
  const dir = tempDir(t);
  const errors = silenceErrors(t);
  const store = seedHistory(dir);
  const bak = fs.readFileSync(store.backupPath, 'utf-8');
  store.saveImmediate();
  store.dispose();
  assert.equal(fs.readFileSync(store.backupPath, 'utf-8'), bak);

  store.recordVisit('ws-c', 'https://c.example.com/', 'C');
  const recover = failRenames(t);
  store.saveImmediate();
  recover();
  assert.equal(errors.mock.callCount(), 1);
  assert.equal(new HistoryStore(dir).hasScope('ws-c'), false);
  store.saveImmediate();
  assert.equal(new HistoryStore(dir).hasScope('ws-c'), true);
});

// ---------------------------------------------------------------------------
// Bookmark import
// ---------------------------------------------------------------------------

test('Bookmark import: entities are decoded once and dates are honoured', () => {
  assert.equal(MAX_BOOKMARK_FILE_BYTES, 32 * 1024 * 1024);
  const html = `<DL><p><DT><H3>&#199;al&#305;&#x15F;ma</H3><DL><p>
    <DT><A HREF="https://a.com/?x=1&amp;add_date=5" ADD_DATE="1700000000">&#231;&#xE7; &amp;lt;b&amp;gt; &#38;amp; &#xD800;</A>
    <DT><A HREF="https://b.com/" ADD_DATE="0">Tarihsiz</A>
    </DL></DL>`;
  const before = Date.now();
  const [a, b] = parseNetscapeBookmarksHtml(html);
  assert.equal(a.title, 'çç &lt;b&gt; &amp; \ufffd');
  assert.equal(a.url, 'https://a.com/?x=1&add_date=5');
  assert.equal(a.folder, 'Çalışma');
  assert.equal(a.createdAt, 1700000000 * 1000);
  assert.ok((b.createdAt ?? 0) >= before);

  const json = JSON.stringify({
    roots: {
      bookmark_bar: {
        children: [
          // Chromium: microseconds since 1601-01-01
          { type: 'url', name: 'A', url: 'https://a.com/', date_added: '13344473600000000' },
          { type: 'url', name: 'B', url: 'https://b.com/', date_added: '0' },
        ],
      },
    },
  });
  const [ja, jb] = parseChromiumBookmarksJson(json);
  assert.equal(ja.createdAt, 1700000000 * 1000);
  assert.ok((jb.createdAt ?? 0) >= before);
});

test('Bookmark import: duplicates are counted and path case is respected', () => {
  const html = ['https://a.com/X', 'https://a.com/x', 'https://A.com/x/', 'https://a.com/x']
    .map((u) => `<DT><A HREF="${u}">t</A>`)
    .join('\n');
  const { items, duplicates } = parseBookmarksContentWithStats(html);
  assert.deepEqual(items.map((i) => i.url), ['https://a.com/X', 'https://a.com/x']);
  assert.equal(duplicates, 2);
  assert.deepEqual(
    parseBookmarksContent(html).map((i) => i.url),
    items.map((i) => i.url)
  );
  assert.deepEqual(parseBookmarksContentWithStats('  '), { items: [], duplicates: 0 });
});

test('Bookmark import: an unclosed link does not swallow the next one', () => {
  const items = parseNetscapeBookmarksHtml(
    '<DL><DT><H3>Klasör<DL><DT><A HREF="https://a.com/">Bir<DT><A HREF="https://b.com/">İki</A></DL></DL>'
  );
  assert.deepEqual(
    items.map((i) => [i.title, i.url, i.folder]),
    [
      ['Bir', 'https://a.com/', 'Klasör'],
      ['İki', 'https://b.com/', 'Klasör'],
    ]
  );
});

test('Bookmark import: malformed HTML is parsed in linear time', () => {
  // Quadratic scanning of these inputs takes minutes, linear scanning well under a second
  for (const piece of ['<a href="https://a.com/">', '<h3>', '<a ', '<', '</a', '<a href="', '&#']) {
    const input = piece.repeat(Math.ceil(2_000_000 / piece.length));
    const started = performance.now();
    parseNetscapeBookmarksHtml(input);
    parseNetscapeBookmarksHtml(`<a href="https://a.com/">${input}</a>`);
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 5000, `${JSON.stringify(piece)} took ${Math.round(elapsed)} ms`);
  }
});

test('Bookmark import: very deep JSON does not overflow the stack', () => {
  const depth = 50_000;
  const leaf = '{"type":"url","name":"Derin","url":"https://a.com/"}';
  const json = `{"roots":{"bookmark_bar":{"children":[${'{"type":"folder","name":"k","children":['.repeat(depth)}${leaf}${']}'.repeat(depth)}]}}}`;
  const items = parseBookmarksContent(json);
  assert.equal(items.length, 1);
  assert.equal(items[0].folder, 'k');
});

test('submitted credentials and foreign protocols never reach the search engine', () => {
  for (const input of ['user:pass@router', 'user:p/ss#1@example.com', 'ftp://files.example/x']) {
    assert.equal(resolveUserNavigation(input, 'google').kind, 'blocked', input);
  }
  for (const input of ['c++ nedir', 'site:github.com electron', 'saat 12:30', 'ali@example']) {
    const intent = resolveUserNavigation(input, 'google');
    assert.ok(intent.kind === 'web' && intent.url.startsWith('https://www.google.com/search'), input);
  }
});

// Clearing data and credentials

test('URL credentials are removed from web addresses only', () => {
  const cases: Array<[string, string]> = [
    ['https://user:pass@example.com/a?b=1#c', 'https://example.com/a?b=1#c'],
    ['http://user@example.com:8080/', 'http://example.com:8080/'],
    ['https://example.com/@user:pass@x', 'https://example.com/@user:pass@x'],
    ['mailto:ali@example.com', 'mailto:ali@example.com'],
    ['file:///C:/a@b.html', 'file:///C:/a@b.html'],
    ['', ''],
    ['not a url', 'not a url'],
  ];
  for (const [input, expected] of cases) assert.equal(stripUrlCredentials(input), expected, input);
});

test('Storage: credentials saved by older versions leave tabs, closed tabs and both files', (t) => {
  const dir = tempDir(t);
  const { statePath, backupPath } = seedProfile(dir);
  const old = readState(statePath);
  const url = 'https://user:s3cret@example.com/x';
  Object.assign(old.tabs[0], { url, title: url });
  old.closedTabs = [{ id: 'closed-1', workspaceId: old.workspaces[0].id, title: url, url, closedAt: 1 }];
  for (const file of [statePath, backupPath]) fs.writeFileSync(file, JSON.stringify(old));

  const engine = new StorageEngine(dir);
  const state = engine.loadState();
  assert.equal(state.tabs[0].url, 'https://example.com/x');
  assert.equal(state.tabs[0].title, 'https://example.com/x');
  assert.equal(state.closedTabs?.[0].url, 'https://example.com/x');
  engine.saveStateImmediate(state); // nothing else changed
  engine.dispose();
  for (const file of [statePath, backupPath]) {
    assert.equal(fs.readFileSync(file, 'utf-8').includes('s3cret'), false, file);
  }

  // A bookmark is something the user saved on purpose
  const bookmark = { id: 'bm-1', workspaceId: null, title: 'Yönlendirici', url, createdAt: 1 };
  assert.equal(sanitizeState({ ...state, bookmarks: [bookmark] })?.bookmarks?.[0].url, url);
});

test('HistoryStore: credentials are never recorded and old entries are cleaned and merged', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'history.json');
  const entry = (url: string, visitCount: number, lastVisitedAt: number) => ({
    scope: 'ws-a', url, title: url, visitCount, lastVisitedAt,
  });
  const raw = JSON.stringify([
    entry('https://user:s3cret@example.com/', 2, 2000),
    entry('https://example.com/', 3, 1000),
  ]);
  fs.writeFileSync(file, raw);
  fs.writeFileSync(`${file}.bak`, raw);

  const store = new HistoryStore(dir);
  const [merged, ...rest] = store.query('ws-a', '');
  assert.equal(rest.length, 0);
  assert.deepEqual(
    [merged.url, merged.title, merged.visitCount, merged.lastVisitedAt],
    ['https://example.com/', 'https://example.com/', 5, 2000]
  );
  store.recordVisit('ws-a', 'https://user:s3cret@new.example/');
  store.updateMetadata('ws-a', 'https://user:s3cret@new.example/', { title: 'Yeni' });
  assert.equal(store.query('ws-a', 'new.example')[0].title, 'Yeni');
  store.dispose();
  for (const f of [file, `${file}.bak`]) {
    assert.equal(fs.readFileSync(f, 'utf-8').includes('s3cret'), false, f);
  }
});

test('Storage: a requested purge reaches .bak, and is retried when .bak cannot be written', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  silenceErrors(t);
  const dir = tempDir(t);
  const { statePath, backupPath } = seedProfile(dir);
  const engine = new StorageEngine(dir);
  const state = engine.loadState();

  const originalRename = fs.renameSync;
  const lock = t.mock.method(fs, 'renameSync', ((from: fs.PathLike, to: fs.PathLike) => {
    if (String(to) === backupPath) throw fsError('ENOSPC');
    originalRename(from, to);
  }) as typeof fs.renameSync);
  assert.equal(engine.saveStateImmediate(withName(state, 'Temiz'), true, true), true);
  assert.equal(readState(statePath).workspaces[0].name, 'Temiz');
  assert.equal(readState(backupPath).workspaces[0].name, 'Eski', 'a failed write keeps the old .bak');
  t.mock.timers.tick(2000);
  assert.equal(readState(backupPath).workspaces[0].name, 'Eski');

  lock.mock.restore();
  t.mock.timers.tick(5000);
  assert.equal(readState(backupPath).workspaces[0].name, 'Temiz');

  // Ordinary saves keep the previous state again
  engine.saveStateImmediate(withName(state, 'Sonraki'));
  assert.equal(readState(backupPath).workspaces[0].name, 'Temiz');
  engine.dispose();
});

test('Storage: only real snapshot names can be deleted', (t) => {
  const dir = tempDir(t);
  const engine = new StorageEngine(dir);
  const state = engine.loadState();
  const snap = engine.createSnapshot(state, 'manual')!;
  const outside = path.join(dir, snap.filename);
  fs.writeFileSync(outside, 'x');
  for (const name of [
    `../${snap.filename}`, `..\\${snap.filename}`, outside, '../state.json', 'state.json', '', '.',
  ]) {
    assert.equal(engine.deleteSnapshot(name), false, name);
  }
  assert.equal(engine.deleteSnapshot(undefined as unknown as string), false);
  assert.equal(fs.existsSync(outside), true);
  assert.equal(engine.deleteSnapshot(snap.filename), true);
  assert.equal(engine.listSnapshots().some((s) => s.filename === snap.filename), false);
  engine.dispose();
});

test('Storage: atomic writes keep binary content byte for byte', (t) => {
  const file = path.join(tempDir(t), 'icon.bin');
  const bytes = Buffer.from([0x00, 0xff, 0xfe, 0x80, 0xc3, 0x28]);
  writeFileAtomicSync(file, bytes);
  assert.deepEqual(fs.readFileSync(file), bytes);
  writeFileAtomicSync(file, 'Şğı');
  assert.equal(fs.readFileSync(file, 'utf-8'), 'Şğı');
});

test('HistoryStore: visits are counted per scope after a reload, a clear and a trim', (t) => {
  const dir = tempDir(t);
  const url = 'https://same.example.com/';
  const first = new HistoryStore(dir);
  first.recordVisit('ws-a', url, 'A');
  first.recordVisit('ws-b', url, 'B');
  first.dispose();

  const store = new HistoryStore(dir);
  const count = (scope: string) => store.query(scope, 'same').map((e) => e.visitCount);
  store.recordVisit('ws-a', url, 'A');
  assert.deepEqual([count('ws-a'), count('ws-b')], [[2], [1]]);
  store.updateMetadata('ws-b', url, { title: 'Yeni' });
  assert.equal(store.query('ws-b', 'same')[0].title, 'Yeni');
  assert.equal(store.query('ws-a', 'same')[0].title, 'A');

  store.clearScope('ws-a');
  assert.equal(store.hasScope('ws-a'), false);
  store.recordVisit('ws-a', url, 'A');
  assert.deepEqual([count('ws-a'), count('ws-b')], [[1], [1]]);

  // Trimmed entries must leave the index too, or a new visit would update an entry nobody can see
  for (let i = 0; i <= MAX_HISTORY_PER_SCOPE; i++) store.recordVisit('ws-c', `https://c${i}.example.com/`, 'C');
  const kept = store.query('ws-c', '', MAX_HISTORY_PER_SCOPE * 2).length;
  assert.equal(kept, MAX_HISTORY_PER_SCOPE);
  store.dispose();
});

test('Bookmark import: every browser profile is found, the default one first', (t) => {
  const dir = tempDir(t);
  const before = process.env.LOCALAPPDATA;
  t.after(() => {
    if (before === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = before;
  });
  process.env.LOCALAPPDATA = dir;
  const chrome = path.join(dir, 'Google', 'Chrome', 'User Data');
  const add = (profile: string, url: string) => {
    fs.mkdirSync(path.join(chrome, profile), { recursive: true });
    const roots = { bookmark_bar: { type: 'folder', name: 'Bar', children: [{ type: 'url', name: profile, url }] } };
    fs.writeFileSync(path.join(chrome, profile, 'Bookmarks'), JSON.stringify({ roots }));
  };
  add('Profile 10', 'https://ten.example/');
  add('Profile 2', 'https://two.example/');
  add('Default', 'https://default.example/');
  add('System Profile', 'https://system.example/');
  fs.mkdirSync(path.join(chrome, 'Profile 3')); // a profile without bookmarks

  const sources = getDetectedBrowserBookmarkPaths();
  assert.deepEqual(sources.map((s) => s.id), ['chrome']);
  assert.deepEqual(
    sources[0].filePaths.map((f) => path.basename(path.dirname(f))),
    ['Default', 'Profile 2', 'Profile 10']
  );
  const { items, tooLarge } = readBookmarkFiles(sources[0].filePaths);
  assert.deepEqual(items.map((i) => i.url), ['https://default.example/', 'https://two.example/', 'https://ten.example/']);
  assert.equal(tooLarge, 0);

  fs.truncateSync(sources[0].filePaths[1], MAX_BOOKMARK_FILE_BYTES + 1);
  const rest = readBookmarkFiles(sources[0].filePaths);
  assert.equal(rest.tooLarge, 1);
  assert.equal(rest.items.length, 2, 'one oversized profile does not block the others');
});

test('Split pair: shown only while the active tab is one of two existing tabs', () => {
  const tabs = [{ id: 'a' }, { id: 'b' }, { id: 'c' }] as Tab[];
  const pair = (splitTabIds: [string, string] | null, activeTabId: string | null, splitRatio?: number) =>
    resolveActiveSplitPair({ splitTabIds, activeTabId, splitRatio }, tabs);
  assert.deepEqual(pair(['a', 'b'], 'b', 0.3), { left: tabs[0], right: tabs[1], ratio: 0.3 });
  assert.equal(pair(['a', 'b'], 'a')?.ratio, 0.5);
  assert.equal(pair(null, 'a'), null);
  assert.equal(pair(['a', 'b'], null), null);
  assert.equal(pair(['a', 'b'], 'c'), null);
  assert.equal(pair(['a', 'a'], 'a'), null);
  assert.equal(pair(['a', 'gone'], 'a'), null);
});

test('Shortcut form: only web addresses are accepted, up to the limit', () => {
  const url = (input: string) => {
    const result = checkShortcutUrl(input, 0);
    return result.ok ? result.url : null;
  };
  assert.equal(url(' notion.so '), 'https://notion.so/');
  assert.equal(url('HTTP://nas/'), 'http://nas/');
  assert.equal(url('localhost:3000/x'), 'https://localhost:3000/x');
  assert.equal(url('[::1]:8080'), 'https://[::1]:8080/');
  for (const bad of ['', '   ', 'iki kelime', 'notion', 'a\\b.com', 'javascript:alert(1)', 'mailto:a@b.com',
    'tel:12345', 'ftp://a.com/', 'file:///C:/x', 'https://']) {
    assert.equal(url(bad), null, bad);
  }
  assert.equal(checkShortcutUrl('a.com', MAX_SHORTCUTS - 1).ok, true);
  const full = checkShortcutUrl('a.com', MAX_SHORTCUTS);
  assert.match(full.ok ? '' : full.error, /En fazla 50/);
});
