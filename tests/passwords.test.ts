import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BaseWindow as ElectronWindow } from 'electron';
import { BaseWindow, clipboard, ipcRenderer, safeStorage, stub, type StubWebContents } from './electronStub';
import { BrowserController } from '../src/main/browserController';
import { PasswordManager } from '../src/main/passwordManager';
import { PasswordStore, toLoginOrigin } from '../src/main/passwordStore';
import {
  auditPasswords,
  decryptPasswordBackup,
  encryptPasswordBackup,
  evaluatePasswordStrength,
  generateStrongPassword,
  generateTotpCode,
  matchOriginKind,
  normalizeTotpInput,
  serializePasswordsCsv,
} from '../src/main/passwordExtras';
import {
  MAX_PASSWORD_CSV_BYTES,
  parsePasswordsCsv,
  readPasswordCsvFile,
} from '../src/main/passwordsImport';
import { passwordImportText } from '../src/renderer/labels';
import { NO_HISTORY_FORMAT, SecretClipboard } from '../src/main/secretClipboard';
import {
  buildVerificationScript,
  parseVerificationOutput,
  type VerificationResult,
} from '../src/main/userVerification';
import { createInitialState, sanitizeSettings, StorageEngine } from '../src/main/storage';
import { PAGE_IPC } from '../src/shared/ipc';
import {
  type FieldInfo,
  findFillTargets,
  findGenerateTargets,
  isPasswordToggleControl,
  readLogin,
  readUsernameStep,
} from '../src/shared/loginForm';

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

test('a password goes only to its origin or HTTPS eTLD+1 subdomain, and iframes cannot report logins', async () => {
  const { c, open, offers, logIn, cleanup } = setup();
  try {
    const { wc } = open('https://site.example/login');
    await logIn(wc, 'ali', SECRET);
    await c.answerPasswordOffer(offers()[0].id, 'save');
    const { id } = c.getPasswords().entries[0];

    // Cross-domain and plain HTTP remain strictly blocked
    for (const url of ['https://evil.example/', 'http://site.example/']) {
      const other = open(url);
      report(other.wc, PAGE_IPC.LOGIN_FORM, 'password', true);
      assert.deepEqual(offers(), [], url);
      assert.equal(await c.fillPassword(other.tab.id, id), false, url);
      assert.deepEqual(other.wc.sent, []);
    }

    // Same HTTPS eTLD+1 subdomain is offered with an explicit subdomain badge and fills with target origin
    const sub = open('https://www.site.example/signin');
    report(sub.wc, PAGE_IPC.LOGIN_FORM, 'password', true);
    const [subOffer] = offers();
    assert.equal(subOffer?.kind, 'fill');
    assert.equal(subOffer.accounts[0].isSubdomain, true);
    assert.equal(subOffer.accounts[0].origin, 'https://site.example');
    assert.equal(await c.fillPassword(sub.tab.id, id), true);
    assert.deepEqual(sub.wc.sent, [
      { channel: PAGE_IPC.FILL, args: [{ origin: 'https://www.site.example', username: 'ali', password: SECRET }] },
    ]);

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
  focus = () => undefined;
  dispatchEvent = () => true;
  getBoundingClientRect = () => ({ width: this.size, height: this.size });
  checkVisibility = (options: { opacityProperty?: boolean }) => !(options.opacityProperty && this.opacity === 0);
}

test('page preload: fills only usable fields, waits for the real outcome and forgets a stale username', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let inputs: FakeInput[] = [];
  let activeElement: FakeInput | null = null;
  const listeners = new Map<string, (event: unknown) => void>();
  const globals: Record<string, unknown> = {
    window: { addEventListener: (type: string, fn: (event: unknown) => void) => void listeners.set(type, fn) },
    document: {
      querySelectorAll: () => inputs,
      get activeElement() {
        return activeElement;
      },
    },
    location: { protocol: 'https:', origin: 'https://site.example' },
    Element: FakeElement,
    HTMLInputElement: FakeInput,
    HTMLFormElement: class {},
    ShadowRoot: class {},
    Event: class {
      constructor(public type: string, public init?: unknown) {}
    },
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

    // FILL_GENERATED never fills a plain text input, a current-password input, or an unfillable password input
    const plainText = new FakeInput('text');
    inputs = [plainText];
    activeElement = plainText;
    ipcRenderer.emit(PAGE_IPC.FILL_GENERATED, {}, { origin: 'https://site.example', password: 'Generated!123456' });
    assert.equal(plainText.value, '');
    assert.deepEqual(taken(), [[PAGE_IPC.FILL_GENERATED_RESULT, false]]);

    const currentPw = new FakeInput('password');
    currentPw.autocomplete = 'current-password';
    inputs = [currentPw];
    activeElement = currentPw;
    ipcRenderer.emit(PAGE_IPC.FILL_GENERATED, {}, { origin: 'https://site.example', password: 'Generated!123456' });
    assert.equal(currentPw.value, '');
    assert.deepEqual(taken(), [[PAGE_IPC.FILL_GENERATED_RESULT, false]]);

    const hiddenPw = new FakeInput('password');
    hiddenPw.opacity = 0;
    inputs = [hiddenPw];
    activeElement = hiddenPw;
    ipcRenderer.emit(PAGE_IPC.FILL_GENERATED, {}, { origin: 'https://site.example', password: 'Generated!123456' });
    assert.equal(hiddenPw.value, '');
    assert.deepEqual(taken(), [[PAGE_IPC.FILL_GENERATED_RESULT, false]]);

    const newPw = new FakeInput('password');
    newPw.autocomplete = 'new-password';
    inputs = [currentPw, newPw];
    activeElement = null;
    ipcRenderer.emit(PAGE_IPC.FILL_GENERATED, {}, { origin: 'https://site.example', password: 'Generated!123456' });
    assert.equal(currentPw.value, '');
    assert.equal(newPw.value, 'Generated!123456');
    assert.deepEqual(taken(), [[PAGE_IPC.FILL_GENERATED_RESULT, true]]);
  } finally {
    ipcRenderer.removeAllListeners();
    for (const [k, descriptor] of before) {
      if (descriptor) Object.defineProperty(globalThis, k, descriptor);
      else delete (globalThis as Record<string, unknown>)[k];
    }
  }
});

// --- Password CSV import ---

test('password CSV import: parses Chrome, Firefox, Safari, Bitwarden and semicolon CSVs securely', () => {
  // Chrome / Edge / Brave with BOM, quoted commas/quotes, preserved password spaces, multiline notes, invalid rows & duplicates
  const chromeCsv =
    '\uFEFFname,url,username,password,note\r\n' +
    'GitHub,https://github.com/login, ali@example.com ,"  p,a""ss  ","line 1\r\nline 2"\r\n' +
    'GitHub dup,https://github.com/settings,ali@example.com,other,\r\n' +
    'Router,http://192.168.1.1/admin,admin,router123,\r\n' +
    'Local,http://localhost:3000/login,dev,local123,\r\n' +
    'Plain HTTP,http://insecure.example/login,bob,secret,\r\n' +
    'Android,android://hash@com.example.app/,bob,secret,\r\n' +
    'Empty pass,https://empty.example/,bob,,\r\n' +
    `Too long,https://long.example/,bob,${'x'.repeat(1025)},\r\n`;
  const chrome = parsePasswordsCsv(chromeCsv);
  assert.equal(chrome.recognizedFormat, true);
  assert.deepEqual(chrome.items, [
    { origin: 'https://github.com', username: 'ali@example.com', password: '  p,a"ss  ', note: 'line 1\r\nline 2' },
    { origin: 'http://192.168.1.1', username: 'admin', password: 'router123' },
    { origin: 'http://localhost:3000', username: 'dev', password: 'local123' },
  ]);
  assert.equal(chrome.duplicates, 1);
  assert.equal(chrome.invalid, 4);

  // Firefox CSV with formActionOrigin fallback and internal chrome:// entry
  const firefoxCsv =
    '"url","username","password","httpRealm","formActionOrigin","guid"\n' +
    '"https://mail.example/signin","ayse","ff-pass","","https://mail.example","g1"\n' +
    '"","can","fallback-pass","","https://auth.example/post","g2"\n' +
    '"chrome://FirefoxAccounts","ayse","skip","","","g3"\n';
  const firefox = parsePasswordsCsv(firefoxCsv);
  assert.equal(firefox.recognizedFormat, true);
  assert.deepEqual(firefox.items, [
    { origin: 'https://mail.example', username: 'ayse', password: 'ff-pass' },
    { origin: 'https://auth.example', username: 'can', password: 'fallback-pass' },
  ]);
  assert.equal(firefox.invalid, 1);

  // Bitwarden CSV: skips non-login types (note, card) and picks valid HTTPS line from multi-URI cell
  const bitwardenCsv =
    'folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n' +
    ',0,login,Site,,,0,"http://plain.example\nhttps://vault.example/login",user1,bw-secret,\n' +
    ',0,note,WiFi,secret note,,0,https://ignored.example,u,p,\n' +
    ',0,card,Visa,,,0,https://card.example,u,p,\n';
  const bw = parsePasswordsCsv(bitwardenCsv);
  assert.equal(bw.recognizedFormat, true);
  assert.deepEqual(bw.items, [{ origin: 'https://vault.example', username: 'user1', password: 'bw-secret' }]);
  assert.equal(bw.invalid, 2);

  // Safari & semicolon-delimited (localized Excel) CSV
  const safari = parsePasswordsCsv('Title,URL,Username,Password,Notes,OTPAuth\nApp,https://app.example,u,s,,\n');
  assert.deepEqual(safari.items, [{ origin: 'https://app.example', username: 'u', password: 's' }]);

  const semi = parsePasswordsCsv('name;url;username;password\nSite;https://semi.example;veli;s3mi!\n');
  assert.deepEqual(semi.items, [{ origin: 'https://semi.example', username: 'veli', password: 's3mi!' }]);

  // Unrecognized CSV
  assert.equal(parsePasswordsCsv('first,last,age\nAli,Yilmaz,30\n').recognizedFormat, false);
  assert.equal(parsePasswordsCsv('').recognizedFormat, false);
});

test('readPasswordCsvFile refuses oversized files without reading them', () => {
  const { dir, cleanup } = tempDir();
  const origStat = fs.statSync;
  const file = path.join(dir, 'huge.csv');
  fs.writeFileSync(file, 'name,url,username,password\n');
  try {
    (fs as { statSync: typeof fs.statSync }).statSync = ((p: fs.PathLike, opts?: unknown) => {
      if (String(p) === file) return { size: MAX_PASSWORD_CSV_BYTES + 1 } as fs.Stats;
      return (origStat as (a: fs.PathLike, b?: unknown) => fs.Stats)(p, opts);
    }) as typeof fs.statSync;
    const res = readPasswordCsvFile(file);
    assert.equal(res.tooLarge, true);
    assert.deepEqual(res.items, []);
  } finally {
    (fs as { statSync: typeof fs.statSync }).statSync = origStat;
    cleanup();
  }
});

test('PasswordStore.importMany writes atomically, encrypts, respects overwrite & limits, and fails safely when locked', async () => {
  stub.reset();
  const { dir, cleanup } = tempDir();
  try {
    const store = new PasswordStore(dir);
    assert.equal(await store.save('https://a.example', 'ali', 'old-secret'), true);
    const existingId = store.list()[0].id;

    // overwrite: false keeps existing and adds new
    const r1 = await store.importMany(
      [
        { origin: 'https://a.example', username: 'ali', password: 'new-secret' },
        { origin: 'https://b.example', username: 'veli', password: 'b-secret' },
        { origin: 'http://public.example', username: 'x', password: 'bad' },
      ],
      { overwrite: false }
    );
    assert.deepEqual(r1, { ok: true, added: 1, updated: 0, skipped: 2, limitReached: false });
    assert.equal(await store.reveal(existingId), 'old-secret');
    assert.equal(store.list().length, 2);

    // Neither passwords.json nor .bak contains plaintext secrets
    for (const f of [store.filePath, store.backupPath]) {
      const raw = fs.readFileSync(f, 'utf-8');
      assert.equal(raw.includes('b-secret'), false);
      assert.equal(raw.includes('old-secret'), false);
    }

    // overwrite: true updates password and preserves entry id
    const r2 = await store.importMany(
      [{ origin: 'https://a.example', username: 'ali', password: 'new-secret' }],
      { overwrite: true }
    );
    assert.deepEqual(r2, { ok: true, added: 0, updated: 1, skipped: 0, limitReached: false });
    assert.equal(await store.reveal(existingId), 'new-secret');

    // maxEntries cap
    const r3 = await store.importMany(
      [
        { origin: 'https://c.example', username: 'c', password: 'p1' },
        { origin: 'https://d.example', username: 'd', password: 'p2' },
      ],
      { overwrite: false, maxEntries: 3 }
    );
    assert.deepEqual(r3, { ok: true, added: 1, updated: 0, skipped: 1, limitReached: true });
    assert.equal(store.list().length, 3);

    // Refuses when encryption is unavailable
    stub.failEncryption = true;
    const r4 = await store.importMany([{ origin: 'https://e.example', username: 'e', password: 'p3' }]);
    assert.equal(r4.ok, false);
    assert.equal(store.list().length, 3);
    stub.failEncryption = false;

    // Refuses when passwords.json is locked on startup
    const lockedDir = path.join(dir, 'locked');
    fs.mkdirSync(path.join(lockedDir, 'passwords.json'), { recursive: true });
    const lockedStore = new PasswordStore(lockedDir);
    const r5 = await lockedStore.importMany([{ origin: 'https://e.example', username: 'e', password: 'p3' }]);
    assert.equal(r5.ok, false);
  } finally {
    stub.failEncryption = false;
    cleanup();
  }
});

test('BrowserController.importPasswordsFromCsv confirms, handles conflicts, and refreshes open login fill offers', async () => {
  const { c, dir, open, offers, cleanup } = setup();
  try {
    const csvPath = path.join(dir, 'chrome-passwords.csv');
    fs.writeFileSync(
      csvPath,
      'name,url,username,password,note\n' +
        'Site,https://site.example/login,ali,chrome-pass-1,\n' +
        'Other,https://other.example/signin,veli,chrome-pass-2,\n' +
        'Bad,http://plain.example/,x,y,\n'
    );

    // Open a login page before importing
    const { tab, wc } = open('https://site.example/login');
    report(wc, PAGE_IPC.LOGIN_FORM, 'password', true);
    assert.deepEqual(offers(), []);

    // Cancelling the confirm dialog imports nothing
    stub.dialogAnswers = [1]; // İptal
    const cancelled = await c.importPasswordsFromCsv(csvPath);
    assert.equal(cancelled.ok, false);
    assert.equal(cancelled.error, undefined);
    assert.equal(c.getPasswords().entries.length, 0);

    // Confirming imports both entries and immediately exposes fill offer on the open tab
    stub.dialogAnswers = [0]; // İçe Aktar
    const imported = await c.importPasswordsFromCsv(csvPath);
    assert.deepEqual(imported, { ok: true, added: 2, updated: 0, skipped: 1, limitReached: false });
    assert.equal(c.getPasswords().entries.length, 2);
    const [fill] = offers();
    assert.equal(fill?.kind, 'fill');
    assert.equal(fill.accounts[0].username, 'ali');
    assert.equal(await c.fillPassword(tab.id, fill.accounts[0].id), true);
    assert.deepEqual(wc.sent.at(-1), {
      channel: PAGE_IPC.FILL,
      args: [{ origin: 'https://site.example', username: 'ali', password: 'chrome-pass-1' }],
    });

    // Re-import with 1 conflict + 1 new entry: choose "Yalnızca Yenileri Aktar" (0)
    const csv2 = path.join(dir, 'chrome-passwords-2.csv');
    fs.writeFileSync(
      csv2,
      'name,url,username,password\n' +
        'Site,https://site.example/login,ali,updated-pass\n' +
        'Third,https://third.example/login,can,third-pass\n'
    );
    stub.dialogAnswers = [0]; // Yalnızca Yenileri Aktar
    const onlyNew = await c.importPasswordsFromCsv(csv2);
    assert.deepEqual(onlyNew, { ok: true, added: 1, updated: 0, skipped: 1, limitReached: false });
    assert.equal(c.getPasswords().entries.length, 3);

    // Re-import with all existing: choose "Mevcutların Üzerine Yaz" (0)
    stub.dialogAnswers = [0]; // Mevcutların Üzerine Yaz
    const overwritten = await c.importPasswordsFromCsv(csv2);
    assert.deepEqual(overwritten, { ok: true, added: 0, updated: 2, skipped: 0, limitReached: false });
    const siteEntry = c.getPasswords().entries.find((e) => e.origin === 'https://site.example')!;
    wc.sent.length = 0;
    assert.equal(await c.fillPassword(tab.id, siteEntry.id), true);
    assert.deepEqual(wc.sent.at(-1), {
      channel: PAGE_IPC.FILL,
      args: [{ origin: 'https://site.example', username: 'ali', password: 'updated-pass' }],
    });

    // Unrecognized CSV returns a user-friendly error
    const badCsv = path.join(dir, 'bad.csv');
    fs.writeFileSync(badCsv, 'col1,col2\n1,2\n');
    const badRes = await c.importPasswordsFromCsv(badCsv);
    assert.equal(badRes.ok, false);
    assert.ok(badRes.error);
  } finally {
    cleanup();
  }
});

test('passwordImportText formats summary messages cleanly in English and Turkish', () => {
  assert.equal(
    passwordImportText({ ok: true, added: 5, updated: 0, skipped: 0 }),
    'Imported 5 passwords.'
  );
  assert.equal(
    passwordImportText({ ok: true, added: 5, updated: 0, skipped: 2 }),
    'Imported 5 passwords (2 skipped).'
  );
  assert.equal(
    passwordImportText({ ok: true, added: 3, updated: 2, skipped: 1 }),
    'Added 3 passwords, updated 2 (1 skipped).'
  );
  assert.equal(
    passwordImportText({ ok: true, added: 0, updated: 4, skipped: 0 }),
    'Updated 4 saved passwords.'
  );
  assert.equal(
    passwordImportText({ ok: true, added: 0, updated: 0, skipped: 3 }),
    'No new passwords were added (3 skipped).'
  );
  assert.equal(
    passwordImportText({ ok: true, added: 10, updated: 0, skipped: 5, limitReached: true }),
    'Imported 10 passwords, skipped 5 (maximum password limit reached).'
  );
  assert.equal(
    passwordImportText({ ok: true, added: 3, updated: 2, skipped: 1 }, 'tr'),
    '3 şifre eklendi, 2 güncellendi (1 atlandı).'
  );
});

// --- Full Password Manager Suite tests ---

test('eTLD+1 subdomain matching respects HTTPS and public suffix boundaries', () => {
  assert.equal(matchOriginKind('https://site.example', 'https://site.example'), 'exact');
  assert.equal(matchOriginKind('https://login.site.example', 'https://app.site.example'), 'subdomain');
  assert.equal(matchOriginKind('https://a.github.io', 'https://b.github.io'), null);
  assert.equal(matchOriginKind('https://site.example', 'http://site.example'), null);
  assert.equal(matchOriginKind('http://a.localhost', 'http://b.localhost'), null);
  assert.equal(matchOriginKind('http://192.168.1.1', 'http://192.168.1.2'), null);
});

test('CSPRNG password generator and findGenerateTargets obey rules', () => {
  const pw = generateStrongPassword({ length: 24, uppercase: true, lowercase: true, digits: true, symbols: true });
  assert.equal(pw.length, 24);
  assert.match(pw, /[A-Z]/);
  assert.match(pw, /[a-z]/);
  assert.match(pw, /[0-9]/);
  assert.match(pw, /[!@#$%^&*\-_=+?]/);
  assert.equal(generateStrongPassword({ length: 2 }).length, 8);
  assert.equal(generateStrongPassword({ length: 200 }).length, 64);
  assert.equal(
    generateStrongPassword({ length: 12, uppercase: false, lowercase: false, digits: false, symbols: false }).length,
    12
  );

  // Prefers new-password fields (including confirmation input) and never targets current-password
  assert.deepEqual(
    findGenerateTargets([
      field('password', '', { autocomplete: 'current-password' }),
      field('password', '', { autocomplete: 'new-password' }),
      field('password', '', { autocomplete: 'new-password' }),
    ]),
    [1, 2]
  );
  // Three untagged password fields (old / new / confirm): fills only [1, 2], never [0]
  assert.deepEqual(
    findGenerateTargets([field('password'), field('password'), field('password')]),
    [1, 2]
  );
  // current-password + untagged: fills only [1], never [0]
  assert.deepEqual(
    findGenerateTargets([field('password', '', { autocomplete: 'current-password' }), field('password')]),
    [1]
  );
  // current-password alone: fills nothing
  assert.deepEqual(
    findGenerateTargets([field('password', '', { autocomplete: 'current-password' })]),
    []
  );
  // Plain login form: fills nothing
  assert.deepEqual(findGenerateTargets([field('text'), field('password')]), []);
  assert.deepEqual(findGenerateTargets([field('password')]), []);
  // Two untagged password fields (signup new + confirm)
  assert.deepEqual(findGenerateTargets([field('text'), field('password'), field('password')]), [1, 2]);
});

test('RFC 6238 TOTP parsing and code generation match official test vectors', () => {
  // RFC 6238 ASCII "12345678901234567890" -> Base32 GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(normalizeTotpInput(secret), secret);
  assert.equal(
    normalizeTotpInput(`otpauth://totp/Orbit:ali?secret=${secret}&digits=8&period=30&algorithm=SHA1`),
    `otpauth://totp/?secret=${secret}&algorithm=SHA1&digits=8&period=30`
  );
  assert.equal(normalizeTotpInput('otpauth://hotp/x?secret=' + secret), null);
  assert.equal(normalizeTotpInput('not!base32'), null);

  // At T = 59s: 8-digit SHA-1 vector is 94287082, 6-digit is 287082, remaining = 1s
  const r6 = generateTotpCode(secret, 59_000);
  assert.deepEqual(r6, { code: '287082', remainingSeconds: 1, period: 30 });
  const r8 = generateTotpCode(`otpauth://totp/?secret=${secret}&digits=8&period=30&algorithm=SHA1`, 59_000);
  assert.deepEqual(r8, { code: '94287082', remainingSeconds: 1, period: 30 });
});

test('manual add/edit, notes, TOTP, Windows Hello reveal, and CSV note/TOTP import work securely', async () => {
  const { c, dir, verification, cleanup } = setup();
  try {
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    // Add manually with bare domain, note, and TOTP
    assert.equal(
      (await c.savePasswordManual({
        origin: 'vault.example',
        username: 'ali',
        password: 'VeryStrong!Password99',
        note: 'Ana hesap',
        totp: secret,
      })).ok,
      true
    );
    // Rejects public HTTP
    assert.equal(
      (await c.savePasswordManual({ origin: 'http://public.example', username: 'a', password: 'p' })).ok,
      false
    );

    const [entry] = c.getPasswords().entries;
    assert.equal(entry.origin, 'https://vault.example');
    assert.equal(entry.hasNote, true);
    assert.equal(entry.hasTotp, true);
    // Notes are encrypted at rest: neither passwords.json, .bak, nor getPasswords() holds the plaintext note
    assert.equal(JSON.stringify(c.getPasswords()).includes('Ana hesap'), false);
    const pwFile = path.join(dir, 'passwords.json');
    assert.equal(fs.readFileSync(pwFile, 'utf-8').includes('Ana hesap'), false);
    assert.equal(fs.readFileSync(`${pwFile}.bak`, 'utf-8').includes('Ana hesap'), false);

    // Reveal requires Windows Hello and returns both password and decrypted note
    verification.result = 'cancelled';
    assert.deepEqual(await c.revealPassword(entry.id), { status: 'cancelled' });
    verification.result = 'verified';
    assert.deepEqual(await c.revealPassword(entry.id), {
      status: 'revealed',
      password: 'VeryStrong!Password99',
      note: 'Ana hesap',
    });

    // Edit note without changing password or TOTP
    assert.equal(
      (await c.savePasswordManual({ id: entry.id, origin: 'https://vault.example', username: 'ali2', note: 'Yeni not' })).ok,
      true
    );
    assert.deepEqual(await c.revealPassword(entry.id), {
      status: 'revealed',
      password: 'VeryStrong!Password99',
      note: 'Yeni not',
    });
    assert.equal(c.getPasswords().entries[0].username, 'ali2');
    assert.equal(c.getPasswords().entries[0].hasNote, true);
    assert.equal(c.getPasswords().entries[0].hasTotp, true);
    assert.equal(fs.readFileSync(pwFile, 'utf-8').includes('Yeni not'), false);

    // TOTP generation & safe clipboard copy
    const totpRes = await c.getPasswordTotp(entry.id);
    assert.equal(totpRes.status, 'ok');
    assert.ok(totpRes.totp && /^\d{6}$/.test(totpRes.totp.code));
    clipboard.clear();
    assert.equal(await c.copyPasswordTotp(entry.id), 'copied');
    assert.equal(clipboard.text, totpRes.totp.code);
    assert.deepEqual(clipboard.types, ['text/plain', NO_HISTORY_FORMAT]);

    // Remove TOTP via empty string (keeps encrypted note intact)
    assert.equal(
      (await c.savePasswordManual({ id: entry.id, origin: 'https://vault.example', username: 'ali2', totp: '' })).ok,
      true
    );
    assert.equal(c.getPasswords().entries[0].hasTotp, undefined);
    assert.equal((await c.revealPassword(entry.id)).note, 'Yeni not');

    // CSV export (Windows Hello + confirm) & roundtrip import with note + TOTP (imported notes are encrypted on disk)
    assert.equal(
      (await c.savePasswordManual({
        origin: 'https://twofa.example',
        username: 'veli',
        password: 'AnotherStrong#Password1',
        note: '2FA hesabi',
        totp: secret,
      })).ok,
      true
    );
    const csvOut = path.join(dir, 'exported.csv');
    stub.dialogAnswers = [0]; // Dışa Aktar
    const exp = await c.exportPasswordsToCsv(csvOut);
    assert.deepEqual(exp, { ok: true, count: 2 });
    const reparsed = parsePasswordsCsv(fs.readFileSync(csvOut, 'utf-8'));
    const twofa = reparsed.items.find((i) => i.origin === 'https://twofa.example');
    assert.equal(twofa?.note, '2FA hesabi');
    assert.equal(twofa?.totp, secret);

    // Copying a generated preview copies that exact string to the safe clipboard
    const preview = c.generatePassword({ length: 18 });
    clipboard.clear();
    assert.equal(await c.copyGeneratedPassword(preview), true);
    assert.equal(clipboard.text, preview);
    assert.deepEqual(clipboard.types, ['text/plain', NO_HISTORY_FORMAT]);
  } finally {
    clipboard.clear();
    cleanup();
  }
});

test('manual add and edit confirm before overwriting a conflicting login', async () => {
  const { c, verification, cleanup } = setup();
  try {
    verification.result = 'verified';
    const totpA = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    const totpB = 'MFRGGZDFMZTWQ2LKNNWG23TPOBYXE43U';
    assert.equal(
      (await c.savePasswordManual({
        origin: 'https://vault.example',
        username: 'ali',
        password: 'AliPassword!1',
        note: 'Ali kurtarma',
        totp: totpA,
      })).ok,
      true
    );
    assert.equal(
      (await c.savePasswordManual({
        origin: 'https://vault.example',
        username: 'veli',
        password: 'VeliPassword!2',
        note: 'Veli kurtarma',
        totp: totpB,
      })).ok,
      true
    );

    const ali = c.getPasswords().entries.find((e) => e.username === 'ali')!;
    const veli = c.getPasswords().entries.find((e) => e.username === 'veli')!;

    // Renaming veli -> ali without confirming leaves both accounts untouched
    stub.dialogAnswers = [1]; // İptal
    const editCancelled = await c.savePasswordManual({
      id: veli.id,
      origin: 'https://vault.example',
      username: 'ali',
    });
    assert.deepEqual(editCancelled, { ok: false, cancelled: true });
    assert.equal(c.getPasswords().entries.length, 2);
    assert.deepEqual(await c.revealPassword(ali.id), {
      status: 'revealed',
      password: 'AliPassword!1',
      note: 'Ali kurtarma',
    });
    assert.deepEqual(await c.revealPassword(veli.id), {
      status: 'revealed',
      password: 'VeliPassword!2',
      note: 'Veli kurtarma',
    });
    assert.equal((await c.getPasswordTotp(ali.id)).status, 'ok');
    assert.equal((await c.getPasswordTotp(veli.id)).status, 'ok');

    // Adding ali again without confirming preserves existing ali
    stub.dialogAnswers = [1]; // İptal
    const addCancelled = await c.savePasswordManual({
      origin: 'https://vault.example',
      username: 'ali',
      password: 'ReplacementPassword!9',
      note: 'Yeni',
    });
    assert.deepEqual(addCancelled, { ok: false, cancelled: true });
    assert.deepEqual(await c.revealPassword(ali.id), {
      status: 'revealed',
      password: 'AliPassword!1',
      note: 'Ali kurtarma',
    });

    // Confirmed add with a blank note and 2FA field replaces only the password
    for (const blank of [{}, { note: ' ', totp: '' }]) {
      stub.dialogAnswers = [0]; // Üzerine Yaz
      const added = await c.savePasswordManual({
        origin: 'https://vault.example',
        username: 'ali',
        password: 'AliPassword!3',
        ...blank,
      });
      assert.equal(added.ok, true);
      assert.match(stub.dialogs.at(-1)?.detail ?? '', /2FA key.*kept/);
      assert.deepEqual(await c.revealPassword(ali.id), {
        status: 'revealed',
        password: 'AliPassword!3',
        note: 'Ali kurtarma',
      });
      assert.equal((await c.getPasswordTotp(ali.id)).totp?.code, generateTotpCode(totpA)?.code);
    }

    // Confirming an edit onto another login removes that login, and the dialog says so
    stub.dialogAnswers = [0]; // Üzerine Yaz
    const confirmed = await c.savePasswordManual({
      id: veli.id,
      origin: 'https://vault.example',
      username: 'ali',
    });
    assert.equal(confirmed.ok, true);
    assert.equal(c.getPasswords().entries.length, 1);
    assert.equal(c.getPasswords().entries[0].username, 'ali');
    assert.equal((await c.revealPassword(veli.id)).password, 'VeliPassword!2');
    assert.match(stub.dialogs.at(-1)?.detail ?? '', /delete the existing account's password, note, and 2FA key/);
  } finally {
    cleanup();
  }
});

test('plain-text notes of an earlier build are encrypted after loading, in the backup too', async () => {
  stub.reset();
  const { dir, cleanup } = tempDir();
  try {
    const first = new PasswordStore(dir);
    await first.save('https://a.example', 'ali', SECRET);
    await first.save('https://b.example', 'veli', SECRET);
    const [a, b] = first.list();
    const files = [first.filePath, first.backupPath];
    const old = JSON.parse(fs.readFileSync(first.filePath, 'utf-8'));
    old.entries[0].note = 'kurtarma-kodu-1';
    old.entries[1].note = 'kurtarma-kodu-2';
    for (const file of files) fs.writeFileSync(file, JSON.stringify(old));
    const onDisk = (text: string) => files.map((file) => fs.readFileSync(file, 'utf-8').includes(text));

    // Without encryption nothing is lost: the notes stay readable
    stub.failEncryption = true;
    const locked = new PasswordStore(dir);
    await settle();
    assert.equal(await locked.revealNote(a.id), 'kurtarma-kodu-1');
    assert.deepEqual(onDisk('kurtarma-kodu-1'), [true, true]);

    stub.failEncryption = false;
    const store = new PasswordStore(dir);
    // A note changed while the old ones are being encrypted wins
    const edit = store.update(b.id, { origin: b.origin, username: b.username, note: 'yeni-not' });
    assert.equal((await edit).ok, true);
    await settle();
    assert.deepEqual(onDisk('kurtarma-kodu'), [false, false]);
    assert.equal(await store.revealNote(a.id), 'kurtarma-kodu-1');
    assert.equal(await store.revealNote(b.id), 'yeni-not');
    assert.equal(await store.reveal(a.id), SECRET);
    assert.equal(await new PasswordStore(dir).revealNote(a.id), 'kurtarma-kodu-1');
  } finally {
    stub.reset();
    cleanup();
  }
});

test('editing TOTP concurrently never overwrites a password saved during encryption', async (t) => {
  stub.reset();
  const { dir, cleanup } = tempDir();
  try {
    const store = new PasswordStore(dir);
    await store.save('https://race.example', 'ali', 'old-pass');
    const id = store.list()[0].id;
    const totpSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    let gatedStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      gatedStarted = resolve;
    });

    const origEncrypt = safeStorage.encryptStringAsync;
    const mock = t.mock.method(safeStorage, 'encryptStringAsync', async (text: string) => {
      if (text === totpSecret) {
        gatedStarted();
        await gate;
      }
      return origEncrypt(text);
    });

    const editPromise = store.update(id, {
      origin: 'https://race.example',
      username: 'ali',
      totp: totpSecret,
    });
    await started;
    // Meanwhile, a newer password is saved for the same login
    assert.equal(await store.save('https://race.example', 'ali', 'newer-pass'), true);
    releaseGate();
    const res = await editPromise;
    mock.mock.restore();

    assert.equal(res.ok, true);
    assert.equal(await store.reveal(id), 'newer-pass');
    assert.equal(await store.revealTotp(id), totpSecret);
  } finally {
    stub.reset();
    cleanup();
  }
});

test('exports report undecryptable entries and TOTP secrets instead of silently dropping them', async (t) => {
  const { c, dir, verification, cleanup } = setup();
  try {
    verification.result = 'verified';
    const totpSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    await c.savePasswordManual({
      origin: 'https://good.example',
      username: 'ali',
      password: 'GoodPassword!1',
      totp: totpSecret,
    });
    await c.savePasswordManual({
      origin: 'https://broken.example',
      username: 'veli',
      password: 'BrokenPassword!2',
    });

    const origDecrypt = safeStorage.decryptStringAsync;
    const mock = t.mock.method(safeStorage, 'decryptStringAsync', async (buf: Buffer) => {
      const decoded = await origDecrypt(buf);
      if (decoded.result === 'BrokenPassword!2' || decoded.result === totpSecret) {
        throw new Error('DPAPI failed');
      }
      return decoded;
    });

    const csvOut = path.join(dir, 'partial.csv');
    stub.dialogAnswers = [0]; // Dışa Aktar
    const csvRes = await c.exportPasswordsToCsv(csvOut);
    assert.deepEqual(csvRes, { ok: true, count: 1, skipped: 1, skippedTotp: 1 });
    assert.match(stub.dialogs.at(-1)?.detail ?? '', /1 passwords could not be decrypted/);

    const encOut = path.join(dir, 'partial.orbitpw');
    const encRes = await c.exportPasswordsToEncryptedFile(encOut, 'parola-1234');
    assert.deepEqual(encRes, { ok: true, count: 1, skipped: 1, skippedTotp: 1 });

    mock.mock.restore();
  } finally {
    cleanup();
  }
});

test('AES-256-GCM encrypted password backup roundtrips and rejects wrong passphrase or tampering', async () => {
  const entries = [
    { origin: 'https://a.example', username: 'ali', password: 'Strong!Password1', note: 'n1', totp: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ' },
  ];
  const blob = await encryptPasswordBackup(entries, 'gizli-yedek-parola');
  assert.equal(blob.includes('Strong!Password1'), false);

  const ok = await decryptPasswordBackup(blob, 'gizli-yedek-parola');
  assert.equal(ok.ok, true);
  if (ok.ok) assert.deepEqual(ok.entries, entries);

  const wrong = await decryptPasswordBackup(blob, 'yanlis-parola');
  assert.deepEqual(wrong, { ok: false, reason: 'wrong-passphrase' });

  const parsed = JSON.parse(blob);
  parsed.tag = Buffer.alloc(16, 0).toString('base64');
  assert.deepEqual(await decryptPasswordBackup(JSON.stringify(parsed), 'gizli-yedek-parola'), {
    ok: false,
    reason: 'wrong-passphrase',
  });
  assert.deepEqual(await decryptPasswordBackup('{"format":"other"}', 'gizli-yedek-parola'), {
    ok: false,
    reason: 'invalid-format',
  });

  // End-to-end controller encrypted export + import
  const { c, dir, verification, cleanup } = setup();
  try {
    verification.result = 'verified';
    await c.savePasswordManual({ origin: 'https://b.example', username: 'can', password: 'My$ecretPassword22' });
    const encFile = path.join(dir, 'backup.orbitpw');
    const exp = await c.exportPasswordsToEncryptedFile(encFile, 'parola-1234');
    assert.deepEqual(exp, { ok: true, count: 1 });
    assert.equal(fs.readFileSync(encFile, 'utf-8').includes('My$ecretPassword22'), false);

    // Delete entry then restore from encrypted backup
    stub.dialogAnswers = [0]; // Sil
    await c.confirmAndDeletePassword(c.getPasswords().entries[0].id);
    assert.equal(c.getPasswords().entries.length, 0);

    stub.dialogAnswers = [0]; // İçe Aktar
    const imp = await c.importPasswordsFromEncryptedFile(encFile, 'parola-1234');
    assert.deepEqual(imp, { ok: true, added: 1, updated: 0, skipped: 0, limitReached: false });
    assert.equal(c.getPasswords().entries.length, 1);
  } finally {
    cleanup();
  }
});

test('local password health audit and opt-in HIBP k-anonymity check preserve privacy', async () => {
  assert.equal(evaluatePasswordStrength('123456'), 'weak');
  assert.equal(evaluatePasswordStrength('password123'), 'weak');
  assert.equal(evaluatePasswordStrength('X9!kL2#mQ8$vR4@p'), 'strong');

  const requestedUrls: string[] = [];
  const requestedHeaders: Array<Record<string, string> | undefined> = [];
  // SHA-1("password123") = CBFDAC6008F9CAB4083784CBD1874F76618D2A97
  const mockFetcher = async (url: string, init?: { headers?: Record<string, string> }) => {
    requestedUrls.push(url);
    requestedHeaders.push(init?.headers);
    if (url.endsWith('/CBFDA')) {
      return { ok: true, text: async () => 'C6008F9CAB4083784CBD1874F76618D2A97:42150\r\n00000000000000000000000000000000000:0' };
    }
    return { ok: true, text: async () => '' };
  };

  const report = await auditPasswords(
    [
      { id: '1', origin: 'https://a.example', username: 'u1', password: 'password123' },
      { id: '2', origin: 'https://b.example', username: 'u2', password: 'password123' },
      { id: '3', origin: 'https://c.example', username: 'u3', password: 'X9!kL2#mQ8$vR4@p' },
    ],
    { checkBreaches: true, hibpFetcher: mockFetcher }
  );

  assert.equal(report.total, 3);
  assert.equal(report.weakCount, 2);
  assert.equal(report.reusedCount, 2);
  assert.equal(report.breachedCount, 2);
  assert.equal(report.issues.length, 2);
  assert.equal(report.issues[0].pwnedCount, 42150);
  // Only 5-char SHA-1 prefixes were ever sent, with Add-Padding: true
  assert.ok(requestedUrls.every((u) => /^https:\/\/api\.pwnedpasswords\.com\/range\/[0-9A-F]{5}$/.test(u)));
  assert.ok(requestedHeaders.every((h) => h?.['Add-Padding'] === 'true'));
  assert.equal(JSON.stringify(report).includes('password123'), false);
});

test('quick-access password count, reopen fill offer, and OAuth popup login handoff work', async () => {
  const { c, open, offers, cleanup } = setup();
  try {
    await c.savePasswordManual({ origin: 'https://sso.example', username: 'ali', password: SECRET });
    const { tab, wc } = open('https://sso.example/login');
    assert.equal(c.getState().activeTabPasswordCount, 1);

    report(wc, PAGE_IPC.LOGIN_FORM, 'password', true);
    assert.equal(offers().length, 1);
    await c.answerPasswordOffer(offers()[0].id, 'later');
    assert.deepEqual(offers(), []);

    // Quick-access key button reopens the fill offer
    c.showActiveTabPasswords();
    assert.equal(offers().length, 1);
    assert.equal(offers()[0].kind, 'fill');

    // Simulated OAuth popup spawned by the active tab
    const popupWc = new (wc.constructor as new () => StubWebContents)();
    popupWc.session = wc.session;
    popupWc.commit('https://auth.partner.example/login');
    const childWin = Object.assign(new BaseWindow(), {
      webContents: popupWc,
      setMenuBarVisibility: () => undefined,
      setTitle: () => undefined,
    });
    wc.emit('did-create-window', childWin);

    // Submitting a new login in the popup and closing the popup hands the save offer to the opener tab
    report(popupWc, PAGE_IPC.LOGIN_ATTEMPT, 'oauth-user', 'OAuth$ecret99');
    popupWc.close();
    await settle();
    const saveOffer = offers().find((o) => o.kind === 'save');
    assert.ok(saveOffer);
    assert.equal(saveOffer.site, 'auth.partner.example');
    assert.equal(saveOffer.accounts[0].username, 'oauth-user');
    await c.answerPasswordOffer(saveOffer.id, 'save');
    assert.equal(c.getPasswords().entries.some((e) => e.origin === 'https://auth.partner.example'), true);
    assert.ok(tab.id);
  } finally {
    cleanup();
  }
});

test('popup save offer handed off on close expires after SAVE_OFFER_TTL_MS', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { open, offers, cleanup } = setup();
  try {
    const { wc } = open('https://app.example/');
    const popupWc = new (wc.constructor as new () => StubWebContents)();
    popupWc.session = wc.session;
    popupWc.commit('https://auth.partner.example/login');
    const childWin = Object.assign(new BaseWindow(), {
      webContents: popupWc,
      setMenuBarVisibility: () => undefined,
      setTitle: () => undefined,
    });
    wc.emit('did-create-window', childWin, {
      url: 'https://auth.partner.example/login',
      options: { webPreferences: { preload: 'page.js' } },
    });

    report(popupWc, PAGE_IPC.LOGIN_ATTEMPT, 'oauth-user', 'OAuth$ecret99');
    report(popupWc, PAGE_IPC.LOGIN_DONE);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(offers().length, 1);

    // Closing the popup hands the offer to its opener tab with a fresh owner-bound TTL timer
    popupWc.close();
    assert.equal(offers().length, 1);
    t.mock.timers.tick(5 * 60_000);
    assert.deepEqual(offers(), [], 'handed-off popup save offer must expire from RAM after TTL');
  } finally {
    cleanup();
  }
});

test('context menu hides password items on about:blank popups and hides generator on non-password inputs, and toast reflects fill result', async () => {
  const { c, open, toasts, cleanup } = setup();
  try {
    await c.savePasswordManual({ origin: 'https://sso.example', username: 'ali', password: SECRET });
    const { tab, wc } = open('https://sso.example/login');
    const baseParams = {
      isEditable: true,
      frame: { parent: null },
      editFlags: { canCut: true, canCopy: true, canPaste: true, canSelectAll: true },
      misspelledWord: '',
      dictionarySuggestions: [],
      linkURL: '',
      mediaType: 'none',
      srcURL: '',
      selectionText: '',
      x: 0,
      y: 0,
    };

    // Main tab plain text input: fill appears, generator does NOT
    wc.emit('context-menu', {}, { ...baseParams, formControlType: 'input-text' });
    assert.equal(stub.menu.some((i) => i.label === 'Fill Saved Password'), true);
    assert.equal(stub.menu.some((i) => i.label === 'Generate && Fill Strong Password'), false);

    // Main tab password input: both fill and generator appear
    wc.emit('context-menu', {}, { ...baseParams, formControlType: 'input-password' });
    assert.equal(stub.menu.some((i) => i.label === 'Fill Saved Password'), true);
    assert.equal(stub.menu.some((i) => i.label === 'Generate && Fill Strong Password'), true);

    // generateAndFillPassword toast reflects real preload result (false vs true)
    toasts.length = 0;
    c.generateAndFillPassword(tab.id);
    report(wc, PAGE_IPC.FILL_GENERATED_RESULT, false);
    assert.match(toasts.at(-1) ?? '', /no matching new-password field found/);
    assert.equal((toasts.at(-1) ?? '').includes('filled into the field'), false);

    c.generateAndFillPassword(tab.id);
    report(wc, PAGE_IPC.FILL_GENERATED_RESULT, true);
    assert.match(toasts.at(-1) ?? '', /filled into the field/);

    // about:blank popup (no page preload) navigated later to https://sso.example: neither fill nor generate appears
    const blankWc = new (wc.constructor as new () => StubWebContents)();
    blankWc.session = wc.session;
    const blankWin = Object.assign(new BaseWindow(), {
      webContents: blankWc,
      setMenuBarVisibility: () => undefined,
      setTitle: () => undefined,
    });
    wc.emit('did-create-window', blankWin, { url: 'about:blank', options: { webPreferences: {} } });
    blankWc.commit('https://sso.example/login');
    stub.menu = [];
    blankWc.emit('context-menu', {}, { ...baseParams, formControlType: 'input-password' });
    assert.equal(stub.menu.some((i) => i.label === 'Fill Saved Password'), false);
    assert.equal(stub.menu.some((i) => i.label === 'Generate && Fill Strong Password'), false);
  } finally {
    cleanup();
  }
});

test('O4: 2FA codes require verification, fail closed, cache per entry for 2 minutes, and refresh never prompts', async (t) => {
  let now = 1_700_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const { c, cleanup, verification } = setup();
  try {
    const secretA = 'JBSWY3DPEHPK3PXP';
    const secretB = 'GEZDGNBVGY3TQOJQ';
    assert.equal(
      (await c.savePasswordManual({ origin: 'https://a.example', username: 'ali', password: 'Strong!Password1', totp: secretA })).ok,
      true
    );
    assert.equal(
      (await c.savePasswordManual({ origin: 'https://b.example', username: 'veli', password: 'Strong!Password2', totp: secretB })).ok,
      true
    );
    const [a, b] = c.getPasswords().entries;
    let promptCount = 0;
    const origVerify = (c as unknown as { verifyUser: (w: unknown) => Promise<VerificationResult> }).verifyUser;
    (c as unknown as { verifyUser: (w: unknown) => Promise<VerificationResult> }).verifyUser = async (w) => {
      promptCount++;
      return origVerify(w);
    };

    // Cancelled / unavailable fail closed without copying or returning a code
    clipboard.clear();
    verification.result = 'cancelled';
    assert.deepEqual(await c.getPasswordTotp(a.id), { status: 'cancelled' });
    assert.equal(await c.copyPasswordTotp(a.id), 'cancelled');
    assert.equal(clipboard.text, '');

    verification.result = 'unavailable';
    assert.deepEqual(await c.getPasswordTotp(a.id), { status: 'unavailable' });
    assert.equal(await c.copyPasswordTotp(a.id), 'unavailable');
    assert.equal(clipboard.text, '');
    assert.equal(promptCount, 4);

    // Non-prompting refresh before verification never prompts
    assert.deepEqual(await c.getPasswordTotp(a.id, false), { status: 'expired' });
    assert.equal(promptCount, 4);

    // Verified once for entry A: cached for 2 minutes for show, refresh, and copy of entry A
    verification.result = 'verified';
    const first = await c.getPasswordTotp(a.id);
    assert.equal(first.status, 'ok');
    assert.ok(first.totp && /^\d{6}$/.test(first.totp.code));
    assert.equal(promptCount, 5);

    now += 60_000; // 1 min later: still within 2 min window
    const refreshed = await c.getPasswordTotp(a.id, false);
    assert.equal(refreshed.status, 'ok');
    assert.equal(await c.copyPasswordTotp(a.id), 'copied');
    assert.equal(clipboard.text, refreshed.totp?.code);
    assert.equal(promptCount, 5, 'reused within 2 minutes without prompting again');

    // Entry B is not unlocked by entry A's verification
    assert.deepEqual(await c.getPasswordTotp(b.id, false), { status: 'expired' });
    assert.equal(promptCount, 5);
    assert.equal((await c.getPasswordTotp(b.id)).status, 'ok');
    assert.equal(promptCount, 6);

    // After 2 minutes from entry A's verification, refresh returns expired and never prompts
    now += 60_001; // 120_001 ms since A verified
    assert.deepEqual(await c.getPasswordTotp(a.id, false), { status: 'expired' });
    assert.equal(promptCount, 6);

    // Prompting again after expiry asks Windows Hello again
    verification.result = 'cancelled';
    assert.deepEqual(await c.getPasswordTotp(a.id), { status: 'cancelled' });
    assert.equal(promptCount, 7);
  } finally {
    cleanup();
  }
});

test('D7: matchingAccounts caches per origin, protects copies, and invalidates on save/edit/delete/import/load', async (t) => {
  stub.reset();
  const { dir, cleanup } = tempDir();
  try {
    const store = new PasswordStore(dir);
    await store.save('https://alpha.example', 'ali', SECRET);
    const manager = new PasswordManager(store, {
      isSavingEnabled: () => true,
      onOffersChanged: () => undefined,
      onToast: () => undefined,
    });
    const fakeWc = (origin: string) =>
      ({
        isDestroyed: () => false,
        mainFrame: { url: `${origin}/login`, origin },
        ipc: { on: () => undefined },
        on: () => undefined,
        once: () => undefined,
        send: () => undefined,
      }) as unknown as import('electron').WebContents;

    manager.attach('tab-1', fakeWc('https://alpha.example'));
    const listSpy = t.mock.method(store, 'list');

    // First lookup scans once; repeated lookups for the same origin reuse cache
    const first = manager.getAccounts('tab-1');
    assert.equal(first.length, 1);
    assert.equal(first[0].username, 'ali');
    assert.equal(listSpy.mock.callCount(), 1);

    // Mutating returned array or object cannot corrupt the cache
    first[0].username = 'tampered';
    first.push({ id: 'fake', username: 'evil', origin: 'https://alpha.example' });

    const second = manager.getAccounts('tab-1');
    assert.equal(listSpy.mock.callCount(), 1, 'same origin must not rescan store');
    assert.equal(second.length, 1);
    assert.equal(second[0].username, 'ali');

    // Save invalidates cache
    await store.save('https://alpha.example', 'veli', SECRET);
    const afterSave = manager.getAccounts('tab-1');
    assert.equal(listSpy.mock.callCount(), 2);
    assert.deepEqual(afterSave.map((a) => a.username), ['ali', 'veli']);

    // Edit (update) invalidates cache
    const veliId = afterSave.find((a) => a.username === 'veli')!.id;
    const updated = await store.update(veliId, { origin: 'https://alpha.example', username: 'veli-2' });
    assert.equal(updated.ok, true);
    const afterEdit = manager.getAccounts('tab-1');
    assert.equal(listSpy.mock.callCount(), 3);
    assert.deepEqual(afterEdit.map((a) => a.username), ['ali', 'veli-2']);

    // Delete invalidates cache
    assert.equal(store.delete(veliId), true);
    const afterDelete = manager.getAccounts('tab-1');
    assert.equal(listSpy.mock.callCount(), 4);
    assert.deepEqual(afterDelete.map((a) => a.username), ['ali']);

    // Batch import invalidates cache
    const imported = await store.importMany([
      { origin: 'https://alpha.example', username: 'ayse', password: SECRET },
    ]);
    assert.equal(imported.ok, true);
    const afterImport = manager.getAccounts('tab-1');
    assert.equal(listSpy.mock.callCount(), 5);
    assert.deepEqual(afterImport.map((a) => a.username), ['ali', 'ayse']);

    // Late reload after an initially locked passwords.json invalidates and returns fresh entries
    const savedRaw = fs.readFileSync(store.filePath, 'utf-8');
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-passwords-lock-'));
    try {
      const target = path.join(dir2, 'passwords.json');
      fs.mkdirSync(target); // simulates unreadable/locked file on startup
      const lateStore = new PasswordStore(dir2);
      const lateManager = new PasswordManager(lateStore, {
        isSavingEnabled: () => true,
        onOffersChanged: () => undefined,
        onToast: () => undefined,
      });
      lateManager.attach('tab-2', fakeWc('https://alpha.example'));
      assert.deepEqual(lateManager.getAccounts('tab-2'), []);

      // Unlock and place saved file on disk: next lookup loads it and returns fresh results
      fs.rmdirSync(target);
      fs.writeFileSync(target, savedRaw);
      const afterReload = lateManager.getAccounts('tab-2');
      assert.deepEqual(afterReload.map((a) => a.username), ['ali', 'ayse']);
    } finally {
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    cleanup();
  }
});

test('D10: readPasswordCsvFile decodes Windows-1254 Turkish files and keeps UTF-8 (with or without BOM) intact', () => {
  const { dir, cleanup } = tempDir();
  try {
    // Windows-1254 bytes: ş=0xFE, ğ=0xF0, ı=0xFD
    const win1254Bytes = Buffer.concat([
      Buffer.from('url,username,password,note\r\nhttps://banka.example,a', 'ascii'),
      Buffer.from([0xfe, 0xf0, 0xfd]), // aşğı
      Buffer.from(',Parola', 'ascii'),
      Buffer.from([0xfe]), // Parolaş
      Buffer.from(',not-', 'ascii'),
      Buffer.from([0xf0, 0xfd]), // not-ğı
      Buffer.from('\r\n', 'ascii'),
    ]);
    const cp1254File = path.join(dir, 'cp1254.csv');
    fs.writeFileSync(cp1254File, win1254Bytes);
    const cp1254Res = readPasswordCsvFile(cp1254File);
    assert.equal(cp1254Res.tooLarge, false);
    assert.equal(cp1254Res.recognizedFormat, true);
    assert.deepEqual(cp1254Res.items, [
      { origin: 'https://banka.example', username: 'aşğı', password: 'Parolaş', note: 'not-ğı' },
    ]);

    const utf8Text = 'url,username,password,note\r\nhttps://site.example,şğüöçıİ,Şifre123,Özel not\r\n';
    const utf8NoBom = path.join(dir, 'utf8.csv');
    const utf8Bom = path.join(dir, 'utf8-bom.csv');
    fs.writeFileSync(utf8NoBom, Buffer.from(utf8Text, 'utf-8'));
    fs.writeFileSync(utf8Bom, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(utf8Text, 'utf-8')]));

    for (const file of [utf8NoBom, utf8Bom]) {
      const res = readPasswordCsvFile(file);
      assert.equal(res.tooLarge, false);
      assert.equal(res.recognizedFormat, true);
      assert.deepEqual(res.items, [
        { origin: 'https://site.example', username: 'şğüöçıİ', password: 'Şifre123', note: 'Özel not' },
      ]);
    }
  } finally {
    cleanup();
  }
});

test('D11: encrypted backup opens N=131072, rejects >128 MiB as invalid-format, and keeps wrong-passphrase distinct', async () => {
  const passphrase = 'uzun-yedek-parolasi-123';
  const entry = { origin: 'https://vault.example', username: 'ali', password: SECRET };
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const N = 131_072;
  const r = 8;
  const p = 1;
  const key = crypto.scryptSync(passphrase, salt, 32, { N, r, p, maxmem: 160 * 1024 * 1024 });
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from('orbit-passwords-v1', 'utf-8'));
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.from(JSON.stringify({ version: 1, entries: [entry] }), 'utf-8')),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  const validHighN = JSON.stringify({
    format: 'orbit-passwords-encrypted',
    version: 1,
    kdf: 'scrypt',
    kdfParams: { N, r, p, salt: salt.toString('base64') },
    cipher: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  });

  // N = 131072, r = 8 (128 MiB) opens with the right passphrase
  const opened = await decryptPasswordBackup(validHighN, passphrase);
  assert.equal(opened.ok, true);
  if (opened.ok) {
    assert.equal(opened.entries.length, 1);
    assert.deepEqual(
      { origin: opened.entries[0].origin, username: opened.entries[0].username, password: opened.entries[0].password },
      entry
    );
  }

  // Wrong passphrase still reports wrong-passphrase
  assert.deepEqual(await decryptPasswordBackup(validHighN, 'yanlis-parola-999'), {
    ok: false,
    reason: 'wrong-passphrase',
  });

  // Above 128 MiB working memory (128 * 131072 * 16 = 256 MiB) reports invalid-format, never wrong-passphrase
  const aboveLimit = JSON.stringify({
    ...JSON.parse(validHighN),
    kdfParams: { N: 131_072, r: 16, p: 1, salt: salt.toString('base64') },
  });
  assert.deepEqual(await decryptPasswordBackup(aboveLimit, passphrase), {
    ok: false,
    reason: 'invalid-format',
  });

  // Orbit's own backups stay at N = 32768
  const ownRaw = await encryptPasswordBackup([entry], passphrase);
  assert.equal(JSON.parse(ownRaw).kdfParams.N, 32_768);
});
