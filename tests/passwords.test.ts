import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BaseWindow as ElectronWindow } from 'electron';
import { BaseWindow, clipboard, ipcRenderer, safeStorage, stub, type StubWebContents } from './electronStub';
import { BrowserController } from '../src/main/browserController';
import { PasswordStore, toLoginOrigin } from '../src/main/passwordStore';
import { NO_HISTORY_FORMAT, SecretClipboard } from '../src/main/secretClipboard';
import {
  buildVerificationScript,
  parseVerificationOutput,
  type VerificationResult,
} from '../src/main/userVerification';
import { createInitialState, sanitizeSettings, StorageEngine } from '../src/main/storage';
import { PAGE_IPC } from '../src/shared/ipc';
import { type FieldInfo, findFillTargets, isPasswordToggleControl, readLogin, readUsernameStep } from '../src/shared/loginForm';

const SECRET = 'çok-gizli-Parola1';
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

function tempDir(): { dir: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-passwords-'));
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function setup() {
  stub.reset();
  const { dir, cleanup: removeDir } = tempDir();
  stub.userData = dir;
  const toasts: string[] = [];
  const verification = { result: 'verified' as VerificationResult, asked: 0 };
  const c = new BrowserController(
    new BaseWindow() as unknown as ElectronWindow,
    new StorageEngine(dir),
    createInitialState(),
    {
      onStateBroadcast: () => undefined,
      onBookmarksChanged: () => undefined,
      onFocusShell: () => undefined,
      onShortcut: () => undefined,
      onToast: (m) => void toasts.push(m),
      onFindResult: () => undefined,
      onFullscreenChanged: () => undefined,
      onAuthRequired: () => undefined,
      onAuthCancelled: () => undefined,
      onScreenShareRequested: () => undefined,
      onScreenShareCancelled: () => undefined,
    },
    async () => {
      verification.asked++;
      return verification.result;
    }
  );
  const open = (url: string, wsId?: string) => {
    const tab = c.createTab(wsId, url, true);
    return { tab, wc: stub.views[stub.views.length - 1].webContents };
  };
  const offers = () => c.getState().passwordOffers;
  /** Log in on the open page and land on another page of the site. */
  const logIn = async (wc: StubWebContents, username: string, password: string) => {
    const { origin } = new URL(wc.url);
    report(wc, PAGE_IPC.LOGIN_ATTEMPT, username, password);
    wc.commit(`${origin}/home`);
    report(wc, PAGE_IPC.LOGIN_FORM, 'none', false);
    await settle();
  };
  const cleanup = () => {
    c.dispose();
    removeDir();
  };
  return { c, dir, toasts, verification, open, offers, logIn, cleanup };
}

/** A message of the page's preload. */
function report(wc: StubWebContents, channel: string, ...args: unknown[]): void {
  wc.ipc.emit(channel, { sender: wc, senderFrame: { ...wc.mainFrame, parent: null } }, ...args);
}

function field(type: string, value = '', extra: Partial<FieldInfo> = {}): FieldInfo {
  return { type, value, autocomplete: '', name: '', visible: true, fillable: true, ...extra };
}

test('login fields: the username before the password is read, card and one-time codes are not', () => {
  assert.deepEqual(readLogin([field('text', ' ali '), field('password', 'p1')]), { username: 'ali', password: 'p1' });
  assert.equal(readLogin([field('text', 'ali'), field('password', '')]), null);
  assert.equal(readLogin([field('text', 'Ali'), field('password', '123', { name: 'cvv' })]), null);
  assert.equal(readLogin([field('password', '123456', { autocomplete: 'one-time-code' })]), null);
  assert.equal(readLogin([field('password', '123', { autocomplete: 'cc-csc' })]), null);
  assert.equal(readLogin([field('password', 'p1', { visible: false })]), null);
  assert.deepEqual(
    readLogin([field('email', 'a@b.c', { autocomplete: 'username' }), field('text', 'x'), field('password', 'p1')]),
    { username: 'a@b.c', password: 'p1' }
  );
});

test('login fields: a change form saves the new password, an unclear one saves nothing', () => {
  const [old, next, other] = ['old', 'new', 'other'].map((v) => field('password', v));
  assert.equal(readLogin([old, next, next])?.password, 'new');
  assert.equal(readLogin([old, next])?.password, 'new');
  assert.equal(readLogin([field('password', 'new', { autocomplete: 'new-password' }), old])?.password, 'new');
  assert.equal(readLogin([old, next, other]), null);
});

test('login fields: a two-step login keeps the username of its first step', () => {
  assert.equal(readUsernameStep([field('text', 'aranan'), field('email', 'a@b.c')]), 'a@b.c');
  assert.equal(readUsernameStep([field('text', 'aranan')]), '');
  assert.equal(readLogin([field('password', 'p1')], 'a@b.c')?.username, 'a@b.c');
  assert.equal(readLogin([field('hidden', 'x@y.z', { name: 'identifier' }), field('password', 'p1')])?.username, 'x@y.z');
});

test('login fields: filling targets the login form, not a sign-up form', () => {
  assert.deepEqual(findFillTargets([field('search'), field('text'), field('password')]), { username: 1, password: 2 });
  assert.deepEqual(findFillTargets([field('email', '', { autocomplete: 'username' })]), { username: 0, password: -1 });
  assert.deepEqual(findFillTargets([field('email'), field('password', '', { autocomplete: 'new-password' })]), {
    username: -1,
    password: -1,
  });
});

test('passwords are kept for https and for http on the local network only', () => {
  assert.equal(toLoginOrigin('https://a.example/login?x=1'), 'https://a.example');
  assert.equal(toLoginOrigin('http://192.168.1.1/'), 'http://192.168.1.1');
  assert.equal(toLoginOrigin('http://localhost:3000/'), 'http://localhost:3000');
  for (const bad of ['http://a.example/', 'file:///c:/x.html', 'about:blank', 'null', '']) {
    assert.equal(toLoginOrigin(bad), null, bad);
  }
});

test('the password file never holds a readable password, and a deleted one leaves .bak too', async () => {
  stub.reset();
  const { dir, cleanup } = tempDir();
  try {
    const store = new PasswordStore(dir);
    assert.equal(await store.save('https://a.example', 'ali', SECRET), true);
    assert.equal(await store.save('https://a.example', 'ali', `${SECRET}2`), true);
    const [entry, ...rest] = new PasswordStore(dir).list();
    assert.equal(rest.length, 0, 'the same login is replaced, not added');
    assert.equal(await new PasswordStore(dir).reveal(entry.id), `${SECRET}2`);
    assert.equal('secret' in entry, false);
    for (const file of [store.filePath, store.backupPath]) {
      assert.equal(fs.readFileSync(file, 'utf-8').includes(SECRET), false);
    }
    assert.equal(store.delete(entry.id), true);
    for (const file of [store.filePath, store.backupPath]) {
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf-8')).entries, []);
    }
  } finally {
    cleanup();
  }
});

test('a corrupt password file is moved aside and .bak is used', async () => {
  stub.reset();
  const { dir, cleanup } = tempDir();
  try {
    const store = new PasswordStore(dir);
    await store.save('https://a.example', 'ali', SECRET);
    fs.writeFileSync(store.filePath, '{"version":1,"entr');
    const recovered = new PasswordStore(dir);
    assert.equal(recovered.list().length, 1);
    assert.equal(fs.readdirSync(dir).some((f) => f.startsWith('passwords.json.corrupt-')), true);
    assert.equal(await recovered.save('https://b.example', 'veli', SECRET), true);
    assert.equal(new PasswordStore(dir).list().length, 2);
  } finally {
    cleanup();
  }
});

test('a password file that cannot be read is never overwritten', async () => {
  stub.reset();
  const { dir, cleanup } = tempDir();
  try {
    // Reading a folder fails without being "missing", like a locked file
    fs.mkdirSync(path.join(dir, 'passwords.json'));
    const store = new PasswordStore(dir);
    assert.equal(await store.save('https://a.example', 'ali', SECRET), false);
    assert.deepEqual(store.list(), []);
    assert.equal(fs.existsSync(store.backupPath), false);

    fs.rmdirSync(store.filePath);
    assert.equal(await store.save('https://a.example', 'ali', SECRET), true, 'works once the file is free');
  } finally {
    cleanup();
  }
});

test('without encryption nothing is saved, and an undecryptable password is kept', async () => {
  stub.reset();
  const { dir, cleanup } = tempDir();
  try {
    const store = new PasswordStore(dir);
    await store.save('https://a.example', 'ali', SECRET);
    stub.failEncryption = true;
    assert.equal(await store.save('https://b.example', 'ali', SECRET), false);
    assert.equal(await store.reveal(store.list()[0].id), null);
    assert.equal(new PasswordStore(dir).list().length, 1);
  } finally {
    stub.failEncryption = false;
    cleanup();
  }
});

test('a login that worked is offered, saved on request, and offered for filling next time', async () => {
  const { c, open, offers, logIn, cleanup } = setup();
  try {
    const { tab, wc } = open('https://site.example/login');
    report(wc, PAGE_IPC.LOGIN_FORM, 'password', true);
    assert.deepEqual(offers(), [], 'nothing is saved yet');

    await logIn(wc, 'ali', SECRET);
    const [offer] = offers();
    assert.deepEqual([offer.kind, offer.site, offer.accounts[0].username], ['save', 'site.example', 'ali']);
    assert.equal(JSON.stringify(c.getState()).includes(SECRET), false, 'the shell never gets the password');
    assert.equal(c.getPasswords().entries.length, 0);
    await c.answerPasswordOffer(offer.id, 'save');
    assert.deepEqual(offers(), []);
    assert.equal(c.getPasswords().entries.length, 1);

    wc.commit('https://site.example/login');
    report(wc, PAGE_IPC.LOGIN_FORM, 'password', true);
    const [fill] = offers();
    assert.equal(fill.kind, 'fill');
    assert.equal(wc.sent.length, 0, 'nothing is filled without a click');
    assert.equal(await c.fillPassword(tab.id, fill.accounts[0].id), true);
    assert.deepEqual(wc.sent, [
      { channel: PAGE_IPC.FILL, args: [{ origin: 'https://site.example', username: 'ali', password: SECRET }] },
    ]);
    assert.deepEqual(offers(), []);
  } finally {
    cleanup();
  }
});

test('a wrong password is not offered, a known one is not asked again, a new one is an update', async () => {
  const { c, open, offers, logIn, cleanup } = setup();
  try {
    const { wc } = open('https://site.example/login');
    report(wc, PAGE_IPC.LOGIN_ATTEMPT, 'ali', 'yanlış');
    wc.commit('https://site.example/login?error=1');
    report(wc, PAGE_IPC.LOGIN_FORM, 'password', true);
    await settle();
    assert.deepEqual(offers(), []);

    await logIn(wc, 'ali', SECRET);
    await c.answerPasswordOffer(offers()[0].id, 'save');
    await logIn(wc, 'ali', SECRET);
    assert.deepEqual(offers(), []);

    await logIn(wc, 'ali', 'yeni');
    assert.equal(offers()[0].kind, 'update');
    await c.answerPasswordOffer(offers()[0].id, 'save');
    assert.equal(c.getPasswords().entries.length, 1);

    // Single-page app: the form disappears without a navigation
    report(wc, PAGE_IPC.LOGIN_ATTEMPT, 'veli', SECRET);
    report(wc, PAGE_IPC.LOGIN_DONE);
    await settle();
    assert.equal(offers()[0].accounts[0].username, 'veli');
  } finally {
    cleanup();
  }
});

test('nothing is offered in a private workspace, when switched off, or for a "never" site', async () => {
  const { c, open, offers, logIn, cleanup } = setup();
  try {
    const { wc } = open('https://site.example/login');
    c.updateSettings({ savePasswords: false });
    await logIn(wc, 'ali', SECRET);
    assert.deepEqual(offers(), []);

    c.updateSettings({ savePasswords: true });
    await logIn(wc, 'ali', SECRET);
    await c.answerPasswordOffer(offers()[0].id, 'never');
    await logIn(wc, 'ali', SECRET);
    assert.deepEqual(offers(), []);
    assert.deepEqual(c.getPasswords(), { entries: [], neverOrigins: ['https://site.example'] });
    assert.equal(c.allowPasswordSite('https://site.example'), true);

    const priv = c.createEphemeralWorkspace();
    c.switchWorkspace(priv.id);
    await logIn(open('https://site.example/login', priv.id).wc, 'ali', SECRET);
    assert.deepEqual(offers(), []);
  } finally {
    cleanup();
  }
});

test('a password goes only to the origin it belongs to, and iframes cannot report logins', async () => {
  const { c, open, offers, logIn, cleanup } = setup();
  try {
    const { wc } = open('https://site.example/login');
    await logIn(wc, 'ali', SECRET);
    await c.answerPasswordOffer(offers()[0].id, 'save');
    const { id } = c.getPasswords().entries[0];

    for (const url of ['https://evil.example/', 'https://www.site.example/', 'http://site.example/']) {
      const other = open(url);
      report(other.wc, PAGE_IPC.LOGIN_FORM, 'password', true);
      assert.deepEqual(offers(), [], url);
      assert.equal(await c.fillPassword(other.tab.id, id), false, url);
      assert.deepEqual(other.wc.sent, []);
    }

    const host = open('https://news.example/');
    const senderFrame = { url: 'https://ads.example/', origin: 'https://ads.example', parent: {} };
    host.wc.ipc.emit(PAGE_IPC.LOGIN_ATTEMPT, { sender: host.wc, senderFrame }, 'x', 'y');
    host.wc.ipc.emit(PAGE_IPC.LOGIN_ATTEMPT, { sender: host.wc, senderFrame: null }, 'x', 'y');
    report(host.wc, PAGE_IPC.LOGIN_DONE);
    await settle();
    assert.deepEqual(offers(), []);
  } finally {
    cleanup();
  }
});

test('offers belong to the tab on screen', async () => {
  const { c, open, offers, logIn, cleanup } = setup();
  try {
    const { tab, wc } = open('https://site.example/login');
    await logIn(wc, 'ali', SECRET);
    assert.equal(offers().length, 1);
    open('https://other.example/');
    assert.deepEqual(offers(), []);
    c.activateTab(tab.id);
    assert.equal(offers().length, 1);
  } finally {
    cleanup();
  }
});

test('deleting a password asks first, and copying needs the user to be verified', async () => {
  const { c, verification, open, offers, logIn, cleanup } = setup();
  try {
    await logIn(open('https://site.example/login').wc, 'ali', SECRET);
    await c.answerPasswordOffer(offers()[0].id, 'save');
    const { id } = c.getPasswords().entries[0];
    clipboard.clear();
    for (const result of ['cancelled', 'unavailable', 'failed'] as const) {
      verification.result = result;
      assert.equal(await c.copyPassword(id), result);
      assert.equal(clipboard.text, '');
    }
    verification.result = 'verified';
    assert.equal(await c.copyPassword(id), 'copied');
    assert.equal(clipboard.text, SECRET);
    assert.equal(verification.asked, 4);

    // A second click while Windows is asking must not open a second prompt
    const both = await Promise.all([c.copyPassword(id), c.copyPassword(id)]);
    assert.deepEqual(both, ['copied', 'cancelled']);
    assert.equal(verification.asked, 5);

    stub.dialogAnswers = [1]; // İptal
    assert.equal(await c.confirmAndDeletePassword(id), false);
    assert.equal(c.getPasswords().entries.length, 1);
    stub.dialogAnswers = [0]; // Sil
    assert.equal(await c.confirmAndDeletePassword(id), true);
    assert.equal(c.getPasswords().entries.length, 0);
  } finally {
    clipboard.clear();
    cleanup();
  }
});

test('the save-passwords setting is on by default and survives sanitizing', () => {
  assert.equal(sanitizeSettings({}).savePasswords, true);
  assert.equal(sanitizeSettings({ savePasswords: false }).savePasswords, false);
});

test('only a clear "Verified" from Windows counts as verified', () => {
  const parse = (result: string) => parseVerificationOutput(`orbit-verification:${result}\r\n`);
  assert.equal(parse('Verified'), 'verified');
  assert.equal(parse('Canceled'), 'cancelled');
  assert.equal(parse('RetriesExhausted'), 'cancelled');
  assert.equal(parse('NotConfiguredForUser'), 'unavailable');
  assert.equal(parse('DeviceBusy'), 'failed');
  for (const output of ['', 'Verified', 'x orbit-verification:Verified', 'orbit-verification:Verified!']) {
    assert.equal(parseVerificationOutput(output), 'failed', output);
  }
  assert.match(buildVerificationScript(4242n), /::Request\(\$factory, 4242, /);
});

test('a copied password stays out of the clipboard history and is cleared, a later copy is not', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const secret = new SecretClipboard();
  await secret.copy(SECRET);
  assert.deepEqual(clipboard.types, ['text/plain', NO_HISTORY_FORMAT]);
  t.mock.timers.tick(60_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(clipboard.text, '');

  await secret.copy(SECRET);
  clipboard.writeText('başka bir şey');
  await secret.clear();
  assert.equal(clipboard.text, 'başka bir şey');
  clipboard.clear();
});

test('PasswordStore: flushBackup syncs stale backup, getNeverOrigins retries lock, and shouldReEncrypt updates ciphertext', async () => {
  stub.reset();
  const { dir, cleanup } = tempDir();
  try {
    const store = new PasswordStore(dir);
    assert.equal(await store.save('https://a.example', 'ali', SECRET), true);
    const id = store.list()[0].id;
    assert.equal(store.setNever('https://never.example', true), true);

    // Simulate a locked passwords.json during construction, then unlocked before getNeverOrigins()
    const savedRaw = fs.readFileSync(store.filePath, 'utf-8');
    const originalRead = fs.readFileSync;
    let locked = true;
    const mockRead = (target: unknown, ...rest: unknown[]) => {
      if (locked && String(target) === store.filePath) {
        throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      }
      return (originalRead as (...a: unknown[]) => unknown)(target, ...rest);
    };
    const origFn = fs.readFileSync;
    (fs as { readFileSync: typeof fs.readFileSync }).readFileSync = mockRead as typeof fs.readFileSync;
    let lateStore: PasswordStore;
    try {
      lateStore = new PasswordStore(dir);
    } finally {
      (fs as { readFileSync: typeof fs.readFileSync }).readFileSync = origFn;
    }
    locked = false;
    assert.deepEqual(lateStore.getNeverOrigins(), ['https://never.example']);

    // Stale backup on delete is flushed via flushBackup()
    const origRename = fs.renameSync;
    (fs as { renameSync: typeof fs.renameSync }).renameSync = ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === lateStore.backupPath) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      return origRename(from, to);
    }) as typeof fs.renameSync;
    try {
      assert.equal(lateStore.delete(id), true);
    } finally {
      (fs as { renameSync: typeof fs.renameSync }).renameSync = origRename;
    }
    assert.equal(JSON.parse(fs.readFileSync(lateStore.backupPath, 'utf-8')).entries.length, 1);
    lateStore.flushBackup();
    assert.equal(JSON.parse(fs.readFileSync(lateStore.backupPath, 'utf-8')).entries.length, 0);

    // shouldReEncrypt refreshes stored ciphertext cleanly
    fs.writeFileSync(store.filePath, savedRaw);
    const reStore = new PasswordStore(dir);
    const oldSecret = JSON.parse(fs.readFileSync(reStore.filePath, 'utf-8')).entries[0].secret;
    stub.shouldReEncrypt = true;
    const prevEncrypt = safeStorage.encryptStringAsync;
    safeStorage.encryptStringAsync = async (t: string) => Buffer.from(t).map((b) => b ^ 0x33) as Buffer;
    try {
      assert.equal(await reStore.reveal(id), SECRET);
    } finally {
      safeStorage.encryptStringAsync = prevEncrypt;
      stub.shouldReEncrypt = false;
    }
    const newSecret = JSON.parse(fs.readFileSync(reStore.filePath, 'utf-8')).entries[0].secret;
    assert.notEqual(newSecret, oldSecret);
  } finally {
    cleanup();
  }
});

test('password visibility toggles are ignored as login submissions, and save offers expire via timer', async (t) => {
  assert.equal(isPasswordToggleControl({ type: 'button', ariaPressed: 'false' }), true);
  assert.equal(isPasswordToggleControl({ type: 'button', label: 'Şifreyi göster' }), true);
  assert.equal(isPasswordToggleControl({ type: 'submit', ariaPressed: 'false' }), false);
  assert.equal(isPasswordToggleControl({ type: 'button', label: 'Giriş Yap' }), false);
  assert.equal(isPasswordToggleControl({ type: 'button', text: ' Göster ' }), true);
  assert.equal(isPasswordToggleControl({ text: 'Parolayı gizle' }), true);
  assert.equal(isPasswordToggleControl({ text: 'Giriş Yap' }), false);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { c, open, offers, cleanup } = setup();
  try {
    const { wc } = open('https://site.example/login');
    report(wc, PAGE_IPC.LOGIN_ATTEMPT, 'ali', SECRET);
    wc.commit('https://site.example/home');
    report(wc, PAGE_IPC.LOGIN_FORM, 'none', false);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(offers().length, 1);
    t.mock.timers.tick(5 * 60_000);
    assert.deepEqual(offers(), [], 'unanswered save offer is cleared from memory after TTL');
  } finally {
    cleanup();
  }
});

test('re-encrypting a password never undoes one that was saved meanwhile', async (t) => {
  stub.reset();
  const { dir, cleanup } = tempDir();
  try {
    const store = new PasswordStore(dir);
    await store.save('https://a.example', 'ali', SECRET);
    const id = store.list()[0].id;
    stub.shouldReEncrypt = true;
    const encrypt = safeStorage.encryptStringAsync;
    const slow = t.mock.method(safeStorage, 'encryptStringAsync', async (text: string) => {
      if (text === SECRET) await store.save('https://a.example', 'ali', 'yeni-parola');
      return encrypt(text);
    });
    assert.equal(await store.reveal(id), SECRET);
    slow.mock.restore();
    stub.shouldReEncrypt = false;
    assert.equal(await store.reveal(id), 'yeni-parola');
  } finally {
    stub.reset();
    cleanup();
  }
});

// --- Page preload, on a minimal DOM ---

class FakeElement {
  attributes: Record<string, string> = {};
  textContent = '';
  id = '';
  form = null;
  getAttribute = (name: string) => this.attributes[name] ?? null;
  closest = (selector: string) => (selector.startsWith('button') ? this : null);
}
class FakeInput extends FakeElement {
  autocomplete = '';
  name = '';
  disabled = false;
  readOnly = false;
  size = 20;
  opacity = 1;
  constructor(public type: string, public value = '') {
    super();
  }
  getBoundingClientRect = () => ({ width: this.size, height: this.size });
  checkVisibility = (options: { opacityProperty?: boolean }) => !(options.opacityProperty && this.opacity === 0);
}

test('page preload: fills only usable fields, waits for the real outcome and forgets a stale username', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let inputs: FakeInput[] = [];
  const listeners = new Map<string, (event: unknown) => void>();
  const globals: Record<string, unknown> = {
    window: { addEventListener: (type: string, fn: (event: unknown) => void) => void listeners.set(type, fn) },
    document: { querySelectorAll: () => inputs },
    location: { protocol: 'https:', origin: 'https://site.example' },
    Element: FakeElement,
    HTMLInputElement: FakeInput,
    HTMLFormElement: class {},
    ShadowRoot: class {},
  };
  const before = Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
  for (const [k, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  }
  const taken = () => ipcRenderer.sent.splice(0).map(({ channel, args }) => [channel, ...args]);
  const click = (button: FakeElement) =>
    listeners.get('click')!({ isTrusted: true, composedPath: () => [button] });
  const submit = new FakeElement();
  submit.textContent = 'Giriş Yap';
  const checkForm = () => {
    ipcRenderer.emit(PAGE_IPC.CHECK_FORM);
    t.mock.timers.tick(1000);
    return taken();
  };
  try {
    await import('../src/preload/page');

    // A field the user cannot see or edit is not offered for filling, but the login form is still there
    const password = new FakeInput('password');
    inputs = [password];
    assert.deepEqual(checkForm(), [[PAGE_IPC.LOGIN_FORM, 'password', true]]);
    for (const [key, bad, good] of [
      ['opacity', 0, 1], ['size', 3, 20], ['disabled', true, false], ['readOnly', true, false],
    ] as const) {
      Object.assign(password, { [key]: bad });
      assert.deepEqual(checkForm(), [[PAGE_IPC.LOGIN_FORM, 'none', true]], key);
      Object.assign(password, { [key]: good });
    }

    // "Show password" is not a login
    password.value = SECRET;
    const eye = new FakeElement();
    eye.attributes = { 'aria-label': 'Şifreyi göster' };
    click(eye);
    assert.deepEqual(taken(), []);

    // First step of a two-step login; the username survives a wrong password on the second one
    inputs = [new FakeInput('email', 'ali@example.com')];
    click(submit);
    inputs = [password];
    click(submit);
    assert.deepEqual(taken(), [[PAGE_IPC.LOGIN_ATTEMPT, 'ali@example.com', SECRET]]);
    // Many sites disable the form while they check the login: that is not a success
    password.disabled = true;
    t.mock.timers.tick(5000);
    assert.deepEqual(taken(), []);
    password.disabled = false;
    click(submit);
    assert.deepEqual(taken(), [[PAGE_IPC.LOGIN_ATTEMPT, 'ali@example.com', SECRET]]);
    inputs = [];
    t.mock.timers.tick(1000);
    assert.deepEqual(taken(), [[PAGE_IPC.LOGIN_DONE]]);
    inputs = [password];
    click(submit);
    assert.deepEqual(taken(), [[PAGE_IPC.LOGIN_ATTEMPT, '', SECRET]], 'forgotten after the login');

    inputs = [];
    t.mock.timers.tick(1000); // that login ends before the next one starts
    taken();

    // The password step comes late: the username is still known
    inputs = [new FakeInput('email', 'veli@example.com')];
    click(submit);
    inputs = [];
    checkForm();
    t.mock.timers.tick(10_000);
    inputs = [password];
    click(submit);
    assert.deepEqual(taken(), [[PAGE_IPC.LOGIN_ATTEMPT, 'veli@example.com', SECRET]]);
    t.mock.timers.tick(20_000); // the wait ends while the login is still open
    click(submit);
    assert.deepEqual(taken().at(-1), [PAGE_IPC.LOGIN_ATTEMPT, 'veli@example.com', SECRET]);

    // The user gave up after the first step and moved on inside the app, page after page
    inputs = [new FakeInput('email', 'can@example.com')];
    click(submit);
    inputs = [];
    for (let i = 0; i < 4; i++) {
      checkForm();
      t.mock.timers.tick(9000);
    }
    inputs = [password];
    click(submit);
    assert.deepEqual(taken().at(-1), [PAGE_IPC.LOGIN_ATTEMPT, '', SECRET]);
  } finally {
    ipcRenderer.removeAllListeners();
    for (const [k, descriptor] of before) {
      if (descriptor) Object.defineProperty(globalThis, k, descriptor);
      else delete (globalThis as Record<string, unknown>)[k];
    }
  }
});
