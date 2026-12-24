import test from 'node:test';
import { ErrorLog, MAX_LOG_BYTES } from '../src/main/errorLog';
import { planRelaunch } from '../src/main/relaunch';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BaseWindow as ElectronWindow } from 'electron';
import { BaseWindow, stub } from './electronStub';
import { BrowserController } from '../src/main/browserController';
import { createInitialState, StorageEngine } from '../src/main/storage';
import { extractLaunchUrls, isAllowedLaunchUrl, sanitizeLaunchArg } from '../src/main/launchArgs';
import {
  buildOrbitRegistryEntries,
  ORBIT_APP_KEY,
  ORBIT_HTML_PROG_ID,
  ORBIT_URL_PROG_ID,
  readUserChoiceProgId,
} from '../src/main/defaultBrowser';

test('readUserChoiceProgId: prefers UserChoiceLatest over a stale UserChoice and falls back to it', async () => {
  const base = 'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https';
  const read = (values: Record<string, string>) =>
    readUserChoiceProgId('https', async (key, name) => values[`${key}|${name}`] ?? null);
  const latest = `${base}\\UserChoiceLatest\\ProgId|ProgId`;
  const legacy = `${base}\\UserChoice|ProgId`;

  assert.equal(await read({ [latest]: ORBIT_URL_PROG_ID, [legacy]: 'MSEdgeHTM' }), ORBIT_URL_PROG_ID);
  assert.equal(await read({ [latest]: 'MSEdgeHTM', [legacy]: ORBIT_URL_PROG_ID }), 'MSEdgeHTM');
  assert.equal(await read({ [legacy]: ORBIT_URL_PROG_ID }), ORBIT_URL_PROG_ID);
  assert.equal(await read({}), null);
});

test('extractLaunchUrls: skips executable, Chromium flags, and unpackaged appPath while extracting valid URLs', () => {
  const appPath = path.resolve('C:\\Projects\\orbit-browser');
  const argv = [
    path.join(appPath, 'node_modules', 'electron', 'dist', 'electron.exe'),
    appPath,
    '--allow-file-access-from-files',
    '--original-process-start-time=123456',
    'https://example.com/path?a=1',
    'http://localhost:3000/login',
    'https://example.com/path?a=1', // duplicate
  ];
  const urls = extractLaunchUrls(argv, { isPackaged: false, appPath });
  assert.deepEqual(urls, ['https://example.com/path?a=1', 'http://localhost:3000/login']);
});

test('extractLaunchUrls: blocks dangerous schemes and non-browser files, allows existing HTML/PDF files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-launch-'));
  try {
    const htmlFile = path.join(dir, 'page.html');
    const exeFile = path.join(dir, 'evil.exe');
    fs.writeFileSync(htmlFile, '<h1>Hi</h1>');
    fs.writeFileSync(exeFile, 'mz');

    assert.equal(sanitizeLaunchArg('javascript:alert(1)'), null);
    assert.equal(sanitizeLaunchArg('data:text/html,<h1>x</h1>'), null);
    assert.equal(sanitizeLaunchArg('vbscript:msgbox(1)'), null);
    assert.equal(sanitizeLaunchArg('ms-settings:defaultapps'), null);
    assert.equal(sanitizeLaunchArg(exeFile), null);
    assert.equal(sanitizeLaunchArg(path.join(dir, 'missing.html')), null);

    const parsedHtml = sanitizeLaunchArg('page.html', { cwd: dir });
    assert.ok(parsedHtml?.startsWith('file:///'));
    assert.ok(parsedHtml?.endsWith('/page.html'));

    assert.equal(isAllowedLaunchUrl('https://orbit.test'), true);
    assert.equal(isAllowedLaunchUrl('file:///C:/docs/readme.pdf'), true);
    assert.equal(isAllowedLaunchUrl('file:///C:/Windows/System32/cmd.exe'), false);
    assert.equal(isAllowedLaunchUrl('javascript:alert(1)'), false);

    const afterDash = extractLaunchUrls(
      ['orbit.exe', '--some-flag', '--', htmlFile, 'https://example.org'],
      { isPackaged: true }
    );
    assert.equal(afterDash.length, 2);
    assert.equal(afterDash[1], 'https://example.org/');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildOrbitRegistryEntries: builds unpackaged and packaged Windows Default Apps keys', () => {
  const unpackaged = buildOrbitRegistryEntries({
    execPath: 'C:\\Projects\\orbit-browser\\node_modules\\electron\\dist\\electron.exe',
    appPath: 'C:\\Projects\\orbit-browser',
    iconPath: 'C:\\Projects\\orbit-browser\\assets\\orbit.ico',
    isPackaged: false,
  });

  const regApp = unpackaged.find(
    (e) => e.key === 'HKCU\\Software\\RegisteredApplications' && e.name === ORBIT_APP_KEY
  );
  assert.equal(regApp?.value, `Software\\Clients\\StartMenuInternet\\${ORBIT_APP_KEY}\\Capabilities`);

  const urlCmd = unpackaged.find(
    (e) => e.key === `HKCU\\Software\\Classes\\${ORBIT_URL_PROG_ID}\\shell\\open\\command`
  );
  assert.equal(
    urlCmd?.value,
    '"C:\\Projects\\orbit-browser\\node_modules\\electron\\dist\\electron.exe" "C:\\Projects\\orbit-browser" -- "%1"'
  );

  const htmlCmd = unpackaged.find(
    (e) => e.key === `HKCU\\Software\\Classes\\${ORBIT_HTML_PROG_ID}\\shell\\open\\command`
  );
  assert.equal(htmlCmd?.value, urlCmd?.value);

  const packaged = buildOrbitRegistryEntries({
    execPath: 'C:\\Program Files\\Orbit Browser\\Orbit Browser.exe',
    appPath: 'C:\\Program Files\\Orbit Browser\\resources\\app.asar',
    iconPath: 'C:\\Program Files\\Orbit Browser\\resources\\assets\\orbit.ico',
    isPackaged: true,
  });
  const packagedUrlCmd = packaged.find(
    (e) => e.key === `HKCU\\Software\\Classes\\${ORBIT_URL_PROG_ID}\\shell\\open\\command`
  );
  assert.equal(
    packagedUrlCmd?.value,
    '"C:\\Program Files\\Orbit Browser\\Orbit Browser.exe" -- "%1"'
  );
});

test('a start as plain Node is repeated without ELECTRON_RUN_AS_NODE, with the same arguments', () => {
  const argv = ['electron.exe', 'C:\\orbit', '--', 'https://a.example/?x=1&y=%22'];
  const env = { ELECTRON_RUN_AS_NODE: '1', PATH: 'p' };
  assert.deepEqual(planRelaunch(env, argv, false), { args: argv.slice(1), env: { PATH: 'p' } });
  assert.equal(planRelaunch(env, argv, true), null);
  assert.equal(planRelaunch({ PATH: 'p' }, argv, false), null);
});

test('the error log keeps no addresses and stays small', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-log-'));
  try {
    const log = new ErrorLog(path.join(dir, 'logs'));
    log.write('load failed', new Error("ERR_FAILED loading 'https://user:pw@secret.example/a?b=c'"));
    const text = fs.readFileSync(log.filePath, 'utf8');
    assert.match(text, /load failed.*ERR_FAILED/);
    assert.doesNotMatch(text, /secret|pw@/);

    for (let i = 0; i < 200; i++) log.write('x'.repeat(5000));
    const total = fs.readdirSync(path.dirname(log.filePath))
      .reduce((sum, f) => sum + fs.statSync(path.join(dir, 'logs', f)).size, 0);
    assert.ok(total < 2 * MAX_LOG_BYTES + 10_000, `${total} bytes`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('BrowserController.openExternalLaunchUrls: opens valid URLs in persistent workspace and ignores ephemeral/unsafe', () => {
  stub.reset();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-launch-ctrl-'));
  stub.userData = dataDir;
  const storage = new StorageEngine(dataDir);
  const win = new BaseWindow();
  const c = new BrowserController(
    win as unknown as ElectronWindow,
    storage,
    createInitialState(),
    {
      onStateBroadcast: () => undefined,
      onBookmarksChanged: () => undefined,
      onFocusShell: () => undefined,
      onShortcut: () => undefined,
      onToast: () => undefined,
      onFindResult: () => undefined,
      onFullscreenChanged: () => undefined,
      onAuthRequired: () => undefined,
      onAuthCancelled: () => undefined,
      onScreenShareRequested: () => undefined,
      onScreenShareCancelled: () => undefined,
    }
  );
  try {
    const normalWsId = c.getState().activeWorkspaceId;
    c.createEphemeralWorkspace();
    assert.notEqual(c.getState().activeWorkspaceId, normalWsId);

    c.openExternalLaunchUrls(['javascript:alert(1)', 'https://example.com/opened']);

    const state = c.getState();
    assert.equal(state.activeWorkspaceId, normalWsId);
    const activeTab = state.tabs.find((t) => t.workspaceId === normalWsId && t.url === 'https://example.com/opened');
    assert.ok(activeTab);
    assert.equal(
      state.workspaces.find((w) => w.id === normalWsId)?.activeTabId,
      activeTab.id
    );
  } finally {
    c.dispose();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
