/** `npm run test:smoke`: the built app in a real Electron, on a temporary profile and a local web server. */
import { dialogAnswers, dialogs, registerMovedCopy, registryValues } from './setup';
import '../../src/main/index';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { app, BrowserWindow, webContents, type WebContents } from 'electron';
import type { BrowserState, DefaultBrowserResult, DefaultBrowserStatus, Tab } from '../../src/shared/types';

const PAGES: Record<string, string> = {
  '/form': '<title>form</title><textarea id="t" name="message"></textarea><input id="s" name="q">',
  '/framed': '<title>framed</title><iframe src="/form" id="f"></iframe>',
  '/opener': `<title>opener</title><form id="f" action="/echo" method="post" target="_blank"><input name="a" value="1"></form>`,
  '/plain': '<title>plain</title><p>Text without any CSS</p>',
  '/beforeunload':
    '<title>popup-guard</title><input id="i"><script>window.addEventListener("beforeunload",(e)=>{e.preventDefault();e.returnValue="";});</script>',
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(what: string, probe: () => T | Promise<T>, timeoutMs = 10_000): Promise<NonNullable<T>> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value as NonNullable<T>;
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await wait(50);
  }
}

const tests: Array<[string, () => Promise<void>]> = [];
const test = (name: string, run: () => Promise<void>) => void tests.push([name, run]);

let shell: WebContents;
let origin = '';

/** Runs in the shell, so every call goes through the real preload and IPC checks. */
const orbit = <T>(call: string): Promise<T> => shell.executeJavaScript(`window.orbit.${call}`, true) as Promise<T>;
const state = () => orbit<BrowserState>('getState()');
const page = (url: string) => webContents.getAllWebContents().find((wc) => wc !== shell && wc.getURL() === url);
const tabOf = async (url: string): Promise<Tab | undefined> => (await state()).tabs.find((t) => t.url === url);

async function open(path: string): Promise<{ wc: WebContents; tab: Tab; url: string }> {
  const url = origin + path;
  const ws = (await state()).activeWorkspaceId;
  await orbit(`createTab(${JSON.stringify(ws)}, ${JSON.stringify(url)}, true)`);
  const wc = await until(`page ${path}`, () => {
    const found = page(url);
    return found && !found.isLoading() ? found : undefined;
  });
  return { wc, tab: await until(`tab ${path}`, () => tabOf(url)), url };
}

test('a page without its own background is readable', async () => {
  const { wc } = await open('/plain');
  await wait(500);
  const image = await wc.capturePage({ x: 200, y: 200, width: 4, height: 4 });
  const [blue, green, red] = image.toBitmap();
  assert.ok(Math.min(red, green, blue) > 240, `background is rgb(${red}, ${green}, ${blue})`);
});

test('touchpad pinch visual zoom and Ctrl+wheel zoom work on pages while the shell stays locked', async () => {
  const { wc, tab } = await open('/plain?zoom');
  const setPageScale = async (target: WebContents, scale: number): Promise<number> => {
    target.debugger.attach('1.3');
    try {
      await target.debugger.sendCommand('Emulation.setPageScaleFactor', { pageScaleFactor: scale });
      return (await target.executeJavaScript('window.visualViewport.scale', true)) as number;
    } finally {
      target.debugger.detach();
    }
  };

  // Shell UI stays locked at 1x while a webpage WebContentsView is attached
  assert.equal(await setPageScale(shell, 2), 1);

  // Opening an overlay (e.g. Settings modal) detaches views and allows smooth pinch zoom on the shell
  await orbit('setOverlayOpen(true)');
  await until('shell pinch unlocked', async () => (await setPageScale(shell, 2)) === 2);
  assert.equal(await setPageScale(shell, 6), 4);

  // Ctrl+0 resets shell visual zoom inside the overlay while keeping pinch zoom active
  shell.focus();
  shell.sendInputEvent({ type: 'keyDown', keyCode: '0', modifiers: ['control'] });
  shell.sendInputEvent({ type: 'keyUp', keyCode: '0', modifiers: ['control'] });
  await until('shell visual scale reset', async () => (await shell.executeJavaScript('window.visualViewport.scale', true)) === 1);
  assert.equal(await setPageScale(shell, 2), 2);

  // Closing the overlay reattaches the webpage and snaps the shell back to 1x (locked)
  await orbit('setOverlayOpen(false)');
  await until('shell visual scale locked again', async () => (await shell.executeJavaScript('window.visualViewport.scale', true)) === 1);
  assert.equal(await setPageScale(shell, 2), 1);

  // Page allows smooth visual pinch-to-zoom up to 4x and keeps limits across navigations
  assert.equal(await setPageScale(wc, 2), 2);
  assert.equal(await setPageScale(wc, 6), 4);

  // Resetting zoom returns visual scale to 1x and re-enables pinch-to-zoom
  await orbit(`setZoom('reset', ${JSON.stringify(tab.id)})`);
  await until('visual scale reset', async () => (await wc.executeJavaScript('window.visualViewport.scale', true)) === 1);
  assert.equal(await setPageScale(wc, 2.5), 2.5);

  // Navigation keeps pinch-zoom enabled
  await wc.loadURL(origin + '/plain?zoom-after-nav');
  await until('navigated page loaded', () => !wc.isLoading());
  assert.equal(await setPageScale(wc, 2), 2);

  // Ctrl + mouse wheel emits zoom-changed and updates Orbit's stepped page zoom
  wc.sendInputEvent({
    type: 'mouseWheel',
    x: 200,
    y: 200,
    deltaX: 0,
    deltaY: 120,
    wheelTicksX: 0,
    wheelTicksY: 1,
    modifiers: ['control'],
  });
  await until('wheel zoom in', async () => {
    const t = (await state()).tabs.find((x) => x.id === tab.id);
    return t && t.zoomFactor > 1.0;
  });
  await orbit(`setZoom('reset', ${JSON.stringify(tab.id)})`);
});

/**
 * Real key presses, so the page sees trusted events. Keys sent to a page without keyboard focus are lost, and
 * another window can take the focus for a moment, so this waits for it.
 */
async function type(wc: WebContents, text: string): Promise<void> {
  await until('keyboard focus', () => {
    wc.focus();
    return wc.executeJavaScript('document.hasFocus()');
  });
  for (const keyCode of text) {
    wc.sendInputEvent({ type: 'keyDown', keyCode });
    wc.sendInputEvent({ type: 'char', keyCode });
    wc.sendInputEvent({ type: 'keyUp', keyCode });
  }
  await wait(200);
}

/** True while the tab still has its page after "put inactive tabs to sleep". */
async function survivesSleep(tab: Tab): Promise<boolean> {
  await open('/plain');
  await orbit('sleepInactiveTabs()');
  return !(await state()).tabs.find((t) => t.id === tab.id)?.sleeping;
}

test('typed text keeps a page awake, a search box does not', async () => {
  const { wc, tab } = await open('/form');
  await wc.executeJavaScript('s.focus()');
  await type(wc, 'abc');
  assert.equal(await wc.executeJavaScript('s.value'), 'abc');
  assert.equal(await survivesSleep(tab), false, 'text in a search box must not keep the page awake');

  await orbit(`wakeTab(${JSON.stringify(tab.id)})`);
  const awake = await until('woken page', () => page(origin + '/form'));
  await until('textarea', () => awake.executeJavaScript('Boolean(document.querySelector("#t"))'));
  await awake.executeJavaScript('t.focus()');
  await type(awake, 'abc');
  assert.equal(await survivesSleep(tab), true, 'typed text must keep the page awake');

  // The page looks every 3 s whether the text is still there, and in the background its timers run late
  await awake.executeJavaScript('t.value = ""');
  await until('sleep after the text was cleared', async () => {
    await orbit('sleepInactiveTabs()');
    return (await tabOf(origin + '/form'))?.sleeping;
  });
});

test('text typed into an iframe keeps the page awake', async () => {
  const { wc, tab } = await open('/framed');
  const frame = await until('iframe', () => wc.mainFrame.frames[0]);
  wc.focus();
  await frame.executeJavaScript('window.focus(); t.focus()', true);
  await type(wc, 'abc');
  assert.equal(await survivesSleep(tab), true);
});

test('an empty window can be sent on by its opener, and a form can post to a new tab', async () => {
  const { wc } = await open('/opener');
  await wc.executeJavaScript('window.w = window.open("about:blank"); w.document.title = "x"; w.location = "/plain?popup"; 1', true);
  const popup = await until('popup', () => page(origin + '/plain?popup'));
  const win = BrowserWindow.fromWebContents(popup)!;
  assert.notEqual(win.webContents, shell);
  assert.match(win.getTitle(), /127\.0\.0\.1/);
  win.close();

  await wc.executeJavaScript('f.submit()', true);
  const echo = await until('echo page', () => page(origin + '/echo'));
  await until('echo loaded', () => !echo.isLoading());
  assert.match(await echo.executeJavaScript('document.body.innerText'), /^POST a=1 http:\/\/127/);
});

test('sharing the screen shows the picker, and the choice reaches the page', async () => {
  const { wc, tab } = await open('/plain?share');
  const share = (then: string) =>
    wc.executeJavaScript(`navigator.mediaDevices.getDisplayMedia({ video: true }).then(${then}, (e) => e.name)`, true);
  const button = (label: string) =>
    until(label, () =>
      shell.executeJavaScript(`(() => {
        const card = document.querySelector('[aria-label="Screen Sharing"]');
        if (!card) return false;
        card.querySelector('input[type=radio]')?.click();
        const b = [...card.querySelectorAll('button')].find((x) => x.textContent.trim() === '${label}' && !x.disabled);
        b?.click();
        return Boolean(b);
      })()`)
    );

  const refused = share('() => "shared"');
  await button('Cancel');
  assert.notEqual(await refused, 'shared');

  const accepted = share('(s) => s.getVideoTracks()[0].readyState');
  await button('Share');
  assert.equal(await accepted, 'live');
  assert.equal((await state()).tabs.find((t) => t.id === tab.id)?.mediaGrants?.[0].kind, 'screen');
  await wc.executeJavaScript('location.reload()');
});

test('the sidebar works with the keyboard: arrow keys, folder rename, deleting one history entry', async () => {
  const { activeWorkspaceId } = await state();
  const press = async (keyCode: string) => {
    shell.sendInputEvent({ type: 'keyDown', keyCode });
    if (keyCode === 'Enter') shell.sendInputEvent({ type: 'char', keyCode });
    shell.sendInputEvent({ type: 'keyUp', keyCode });
    await wait(150);
  };
  const ui = <T>(js: string) => shell.executeJavaScript(js, true) as Promise<T>;

  await open('/plain?second');
  shell.focus();
  const stops = await ui<number>(`document.querySelectorAll('.tabs-scroll [role=tab][tabindex="0"]').length`);
  assert.equal(stops, 1);
  await ui(`document.querySelector('.tabs-scroll [role=tab][tabindex="0"]').focus()`);
  const focused = () => ui<number>(`[...document.querySelectorAll('.tabs-scroll [role=tab]')].indexOf(document.activeElement)`);
  await press('Home');
  assert.equal(await focused(), 0);
  await press('Down');
  assert.equal(await focused(), 1);

  await orbit(`createFolder(${JSON.stringify(activeWorkspaceId)}, 'Eski')`);
  await until('folder', () => ui(`Boolean(document.querySelector('.folder-toggle'))`));
  await ui(`document.querySelector('.folder-toggle').focus()`);
  await press('F2');
  assert.equal(await ui(`document.activeElement.value`), 'Eski');
  await type(shell, 'yeni');
  await press('Enter');
  await until('new folder name', async () => (await state()).folders.some((f) => f.name === 'yeni'));

  const history = () => orbit<Array<{ url: string }>>(`getHistory('', ${JSON.stringify(activeWorkspaceId)})`);
  const before = await history();
  await ui(`document.querySelector('[aria-label^="History"]').click()`);
  await until('history list', () => ui(`Boolean(document.querySelector('.history-item .tab-mini'))`));
  await ui(`document.querySelector('.history-item .tab-mini').click()`);
  await until('one entry less', async () => (await history()).length === before.length - 1);

  for (const label of ['Bookmarks', 'Downloads', 'History and recently closed tabs']) {
    const isOpen = () => ui<boolean>(`Boolean(document.querySelector('[aria-label="${label}"][aria-expanded=true]')) && Boolean(document.querySelector('.downloads-drawer'))`);
    if (!(await isOpen())) await ui(`document.querySelector('[aria-label="${label}"]').click()`);
    await until(`${label} opens`, isOpen);
    await ui(`document.querySelector('.downloads-drawer').focus()`);
    await press('Escape');
    assert.equal(await isOpen(), false, `${label}: Escape closes it`);
  }
});

test('the settings page opens, switches sections, finds settings and applies them', async () => {
  const ui = <T>(js: string) => shell.executeJavaScript(js, true) as Promise<T>;
  const titles = () => ui<string[]>(`[...document.querySelectorAll('.settings-page .st-row-title')].map((e) => e.textContent)`);
  await ui(`document.querySelector('.sidebar [aria-label="Settings"]').click()`);
  await until('settings page', () => ui(`Boolean(document.querySelector('.settings-page'))`));

  // Dedicated Settings theme decouples the page and top strip from the workspace theme
  const themeCheck = await ui<{ hasClass: boolean; hasPill: boolean; pillText: string; rootBg: string; settingsBg: string; rootAccent: string; settingsAccent: string }>(
    `(() => {
      const root = getComputedStyle(document.documentElement);
      const page = getComputedStyle(document.querySelector('.settings-page'));
      const pill = document.querySelector('.strip-settings-pill');
      return {
        hasClass: document.querySelector('.app-shell')?.classList.contains('is-settings-open') ?? false,
        hasPill: Boolean(pill),
        pillText: pill?.textContent?.trim() ?? '',
        rootBg: root.getPropertyValue('--bg').trim(),
        settingsBg: page.getPropertyValue('--bg').trim(),
        rootAccent: root.getPropertyValue('--accent').trim(),
        settingsAccent: page.getPropertyValue('--accent').trim(),
      };
    })()`
  );
  assert.equal(themeCheck.hasClass, true);
  assert.equal(themeCheck.hasPill, true);
  assert.equal(themeCheck.pillText, 'Settings');
  assert.notEqual(themeCheck.settingsBg, themeCheck.rootBg);
  assert.notEqual(themeCheck.settingsAccent, themeCheck.rootAccent);

  // Clicking a workspace palette updates the live workspace preview immediately while keeping Settings' own theme
  const previewBefore = await ui<{ palette: string; accent: string }>(`(() => {
    const p = document.querySelector('.ws-theme-preview');
    return { palette: p?.dataset.palette ?? '', accent: p ? getComputedStyle(p).getPropertyValue('--accent').trim() : '' };
  })()`);
  await ui(`([...document.querySelectorAll('.palette-card')].find((b) => b.textContent.includes('Ocean'))).click()`);
  await until('workspace preview switches to ocean', async () =>
    (await ui<string>(`document.querySelector('.ws-theme-preview')?.dataset.palette ?? ''`)) === 'ocean'
  );
  const previewAfter = await ui<{ accent: string; settingsAccent: string }>(`(() => {
    const p = document.querySelector('.ws-theme-preview');
    const page = document.querySelector('.settings-page');
    return {
      accent: p ? getComputedStyle(p).getPropertyValue('--accent').trim() : '',
      settingsAccent: page ? getComputedStyle(page).getPropertyValue('--accent').trim() : '',
    };
  })()`);
  assert.notEqual(previewAfter.accent, previewBefore.accent);
  assert.equal(previewAfter.settingsAccent, themeCheck.settingsAccent);
  await ui(`([...document.querySelectorAll('.palette-card')].find((b) => b.textContent.includes('Matte Neutral'))).click()`);
  await until('workspace preview restored', async () =>
    (await ui<string>(`document.querySelector('.ws-theme-preview')?.dataset.palette ?? ''`)) === (previewBefore.palette || 'youtube')
  );

  const sections = await ui<number>(`document.querySelectorAll('.st-nav-item').length`);
  for (let i = 0; i < sections; i++) {
    const label = await ui<string>(`(() => { const b = document.querySelectorAll('.st-nav-item')[${i}]; b.click(); return b.textContent; })()`);
    await until(`section ${label}`, () => ui(`document.querySelectorAll('.st-nav-item')[${i}].ariaSelected === 'true' && document.querySelectorAll('.st-group').length > 0`));
    assert.equal(await ui(`document.querySelector('.settings-page [role=alert]')?.textContent ?? ''`), '', label);
  }

  await ui(`document.querySelector('.st-search input').focus()`);
  shell.focus();
  await type(shell, 'download');
  await until('download settings', async () => (await titles()).includes('Location'));
  assert.equal((await titles()).includes('Color mode'), false);
  await ui(`document.querySelector('[aria-label="Ask where to save each file before downloading"]').click()`);
  await until('setting applied', async () => !(await state()).settings.askDownloadLocation);

  // Switching UI language live updates Settings labels and empty pinned tab tooltip, then switches back to English
  const wsId = (await state()).activeWorkspaceId;
  const emptyPinned = await orbit<Tab>(`createTab(${JSON.stringify(wsId)}, '', false)`);
  try {
    await orbit(`togglePinTab(${JSON.stringify(emptyPinned.id)})`);
    await until('pinned empty tab in English', async () =>
      (await ui<string>(`document.querySelector('.pinned-tile')?.getAttribute('aria-label') ?? ''`)) === 'New Tab' &&
      (await ui<string>(`document.querySelector('.pinned-tile')?.getAttribute('title') ?? ''`)).startsWith('New Tab')
    );
    await orbit(`updateSettings({ language: 'tr' })`);
    await until('switched to Turkish UI', async () =>
      (await ui<string>(`document.querySelector('.settings-page h1')?.textContent ?? ''`)) === 'Ayarlar' &&
      (await ui<string>(`document.querySelector('.pinned-tile')?.getAttribute('aria-label') ?? ''`)) === 'Yeni Sekme' &&
      (await ui<string>(`document.querySelector('.pinned-tile')?.getAttribute('title') ?? ''`)).startsWith('Yeni Sekme')
    );
    await orbit(`updateSettings({ language: 'en' })`);
    await until('switched back to English UI', async () =>
      (await ui<string>(`document.querySelector('.settings-page h1')?.textContent ?? ''`)) === 'Settings' &&
      (await ui<string>(`document.querySelector('.pinned-tile')?.getAttribute('aria-label') ?? ''`)) === 'New Tab' &&
      (await ui<string>(`document.querySelector('.pinned-tile')?.getAttribute('title') ?? ''`)).startsWith('New Tab')
    );
  } finally {
    await orbit(`closeTab(${JSON.stringify(emptyPinned.id)})`);
  }

  for (const open of [true, false]) {
    shell.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    shell.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await until('Escape', async () => (await ui(`Boolean(document.querySelector('.settings-page'))`)) === open && (await ui(`!document.querySelector('.st-search input')?.value`)));
  }
  assert.equal(await ui(`document.querySelector('.app-shell')?.classList.contains('is-settings-open') ?? false`), false);
  assert.equal(await ui(`Boolean(document.querySelector('.strip-settings-pill'))`), false);
});

test('a download goes to the chosen folder without a question, never over an existing file', async () => {
  const ui = <T>(js: string) => shell.executeJavaScript(js, true) as Promise<T>;
  await orbit('updateSettings({ askDownloadLocation: false })');
  const { wc } = await open('/plain?download');
  const save = () => wc.executeJavaScript(`{ const a = document.createElement('a'); a.href = '/file'; a.download = ''; document.body.append(a); a.click(); }`, true);
  const finished = async () => (await state()).downloads.filter((d) => d.state === 'completed');
  await save();
  await until('first download', async () => (await finished()).length === 1);
  await until('download indicator pill', () => ui<boolean>(`Boolean(document.querySelector('.download-pill.is-completed'))`));
  await save();
  await until('second download', async () => (await finished()).length === 2);
  assert.deepEqual(fs.readdirSync(app.getPath('downloads')).sort(), ['rapor (1).txt', 'rapor.txt']);
  await ui(`document.querySelector('.download-pill').click()`);
  await until('downloads drawer opens from pill', () => ui<boolean>(`Boolean(document.querySelector('.downloads-drawer'))`));
  await ui(`document.querySelector('.downloads-drawer [aria-label="Close panel"]').click()`);
  await until('downloads drawer closes', () => ui<boolean>(`!document.querySelector('.downloads-drawer')`));
});

test('closing the window asks while a page holds typed text', async () => {
  const win = BrowserWindow.fromWebContents(shell)!;
  win.close();
  await wait(300);
  assert.equal(win.isDestroyed(), false);
  assert.match(dialogs[0]?.title ?? '', /Close Orbit\?/);
});

test('a popup with beforeunload stays open on cancel and closes after Ayrıl', async () => {
  const { wc } = await open('/opener?o3');
  await wc.executeJavaScript(
    'window.g = window.open("about:blank"); g.location = "/beforeunload"; 1',
    true
  );
  const popup = await until('beforeunload popup', () => page(origin + '/beforeunload'));
  await until('beforeunload popup loaded', () => !popup.isLoading());
  const win = BrowserWindow.fromWebContents(popup)!;

  // Chromium only triggers beforeunload after user activation on the page
  win.focus();
  popup.focus();
  await popup.executeJavaScript('i.focus()', true);
  popup.sendInputEvent({ type: 'keyDown', keyCode: 'a' });
  popup.sendInputEvent({ type: 'char', keyCode: 'a' });
  popup.sendInputEvent({ type: 'keyUp', keyCode: 'a' });
  await until('popup input typed', async () => (await popup.executeJavaScript('i.value')) === 'a');

  const before = dialogs.length;
  win.close();
  await until('beforeunload dialog shown', () => dialogs.length > before);
  assert.equal(dialogs.at(-1)?.title, 'Leave this page?');
  await wait(200);
  assert.equal(win.isDestroyed(), false, 'popup must stay open when user picks Sayfada Kal');

  dialogAnswers.push(0); // Ayrıl
  win.close();
  await until('popup closed after Ayrıl', () => win.isDestroyed());
});

test('opening the edit form of the last of many passwords scrolls it into view, focuses it, and returns focus on close', async () => {
  const ui = <T>(js: string) => shell.executeJavaScript(js, true) as Promise<T>;
  for (let i = 0; i < 25; i++) {
    const num = String(i).padStart(2, '0');
    const res = await orbit<{ ok: boolean }>(
      `savePasswordManual({ origin: "https://pw-${num}.example", username: "user-${num}", password: "Strong!Pass${num}" })`
    );
    assert.equal(res.ok, true);
  }

  await ui(`document.querySelector('.sidebar [aria-label="Settings"]').click()`);
  await until('settings page', () => ui(`Boolean(document.querySelector('.settings-page'))`));
  await ui(`([...document.querySelectorAll('.st-nav-item')].find((b) => b.textContent.includes('Passwords'))).click()`);
  await until('25 password rows', () => ui(`document.querySelectorAll('.pw-entry-row').length >= 25`));

  const lastLabel = 'Edit entry for https://pw-24.example';
  await ui(`document.querySelector('[aria-label="${lastLabel}"]').scrollIntoView({ behavior: 'instant' })`);
  await ui(`document.querySelector('[aria-label="${lastLabel}"]').click()`);
  await until('edit form open', () => ui(`Boolean(document.querySelector('form.pw-panel'))`));

  const check = await ui<{ inView: boolean; focused: boolean; value: string }>(`(() => {
    const form = document.querySelector('form.pw-panel');
    const input = form.querySelector('input');
    const rect = form.getBoundingClientRect();
    const inView = rect.top >= 0 && rect.top < window.innerHeight;
    return { inView, focused: document.activeElement === input, value: input.value };
  })()`);
  assert.equal(check.inView, true, 'edit form must be scrolled into view');
  assert.equal(check.focused, true, 'first field of edit form must be focused');
  assert.equal(check.value, 'https://pw-24.example');

  await ui(`([...document.querySelectorAll('form.pw-panel button')].find((b) => b.textContent.trim() === 'Cancel')).click()`);
  await until('edit form closed', () => ui(`!document.querySelector('form.pw-panel')`));
  await until('focus returned to edit button', () =>
    ui(`document.activeElement === document.querySelector('[aria-label="${lastLabel}"]')`)
  );

  shell.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  shell.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  await until('settings closed', () => ui(`!document.querySelector('.settings-page')`));
});

test('middle click closes a pinned and a normal tab, also when the tab list scrolls', async () => {
  const ui = <T>(js: string) => shell.executeJavaScript(js, true) as Promise<T>;
  const middleClick = async (selector: string) => {
    const { x, y } = await ui<{ x: number; y: number }>(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      el.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })()`);
    shell.focus();
    shell.sendInputEvent({ type: 'mouseDown', x, y, button: 'middle', clickCount: 1 });
    shell.sendInputEvent({ type: 'mouseUp', x, y, button: 'middle', clickCount: 1 });
  };
  const closesBoth = async (label: string) => {
    const { tab: pinned } = await open(`/plain?middle-pinned-${label}`);
    await orbit(`togglePinTab(${JSON.stringify(pinned.id)})`);
    await until('pinned tile rendered', () => ui(`Boolean(document.querySelector('.pinned-tile'))`));
    await middleClick('.pinned-tile');
    await until(`pinned tab closed (${label})`, async () => !(await state()).tabs.some((t) => t.id === pinned.id));

    const { tab: normal, url } = await open(`/plain?middle-normal-${label}`);
    const row = `.tab-row[title*="${url}"]`;
    await until('tab row rendered', () => ui(`Boolean(document.querySelector(${JSON.stringify(row)}))`));
    await middleClick(row);
    await until(`normal tab closed (${label})`, async () => !(await state()).tabs.some((t) => t.id === normal.id));
  };
  // Windows: a middle press in a scrollable area starts autoscroll, which swallows the click
  const listScrolls = () =>
    ui<boolean>(`(() => { const l = document.querySelector('.tabs-scroll'); return l.scrollHeight > l.clientHeight + 80; })()`);

  await closesBoth('as-is');

  const win = BrowserWindow.fromWebContents(shell)!;
  const before = win.getBounds();
  const ws = (await state()).activeWorkspaceId;
  const known = new Set((await state()).tabs.map((t) => t.id));
  try {
    win.setBounds({ ...before, height: 620 });
    for (let i = 0; i < 30 && !(await listScrolls()); i++) {
      await orbit(`createTab(${JSON.stringify(ws)}, ${JSON.stringify(`${origin}/plain?fill-${i}`)}, false)`);
      await wait(50);
    }
    assert.equal(await listScrolls(), true, 'the tab list must scroll');
    await closesBoth('scrolling');
  } finally {
    for (const t of (await state()).tabs) if (!known.has(t.id)) await orbit(`closeTab(${JSON.stringify(t.id)})`);
    win.setBounds(before);
  }
});

test('corner close buttons close pinned, essential, and collapsed regular tabs without nesting inside role=tab', async () => {
  const ui = <T>(js: string) => shell.executeJavaScript(js, true) as Promise<T>;
  const clickClose = async (selector: string) => {
    const { x, y } = await ui<{ x: number; y: number }>(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      el.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })()`);
    shell.focus();
    shell.sendInputEvent({ type: 'mouseMove', x, y });
    await until(`close button ready (${selector})`, () =>
      ui<boolean>(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).pointerEvents === 'auto'`)
    );
    shell.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    shell.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  };
  const prevCollapsed = (await state()).settings.sidebarCollapsed;
  const known = new Set((await state()).tabs.map((t) => t.id));
  try {
    await orbit(`updateSettings({ sidebarCollapsed: false })`);

    const { tab: pinned } = await open('/plain?corner-close-pinned');
    await orbit(`togglePinTab(${JSON.stringify(pinned.id)})`);
    await until('pinned corner close button', () =>
      ui(`Boolean(document.querySelector('.pinned-grid .tab-tile-close'))`)
    );
    assert.equal(await ui<boolean>(`Boolean(document.querySelector('[role="tab"] button'))`), false);
    await clickClose('.pinned-grid .tab-tile-close');
    await until('pinned tab closed via corner button', async () => !(await state()).tabs.some((t) => t.id === pinned.id));

    const { tab: essential } = await open('/plain?corner-close-essential');
    await orbit(`toggleEssentialTab(${JSON.stringify(essential.id)})`);
    await until('essential corner close button', () =>
      ui(`Boolean(document.querySelector('.essentials-grid .tab-tile-close'))`)
    );
    assert.equal(await ui<boolean>(`Boolean(document.querySelector('[role="tab"] button'))`), false);
    await clickClose('.essentials-grid .tab-tile-close');
    await until('essential tab closed via corner button', async () => !(await state()).tabs.some((t) => t.id === essential.id));

    const { tab: collapsedTab, url } = await open('/plain?corner-close-collapsed');
    await orbit(`updateSettings({ sidebarCollapsed: true })`);
    const sel = `.tab-row.collapsed-row[title*="${url}"] .tab-tile-close`;
    await until('collapsed corner close button', () => ui(`Boolean(document.querySelector(${JSON.stringify(sel)}))`));
    assert.equal(await ui<boolean>(`Boolean(document.querySelector('[role="tab"] button'))`), false);
    await clickClose(sel);
    await until('collapsed tab closed via corner button', async () => !(await state()).tabs.some((t) => t.id === collapsedTab.id));
  } finally {
    await orbit(`updateSettings({ sidebarCollapsed: ${JSON.stringify(prevCollapsed)} })`);
    for (const t of (await state()).tabs) if (!known.has(t.id)) await orbit(`closeTab(${JSON.stringify(t.id)})`);
  }
});

test('history and bookmark searches without a result show search-specific empty texts', async () => {
  const ui = <T>(js: string) => shell.executeJavaScript(js, true) as Promise<T>;
  const openDrawer = async (label: string) => {
    const isOpen = () =>
      ui<boolean>(`Boolean(document.querySelector('[aria-label="${label}"][aria-expanded=true]')) && Boolean(document.querySelector('.downloads-drawer'))`);
    if (!(await isOpen())) await ui(`document.querySelector('[aria-label="${label}"]').click()`);
    await until(`${label} opens`, isOpen);
  };
  const closeDrawer = async (label: string) => {
    await ui(`document.querySelector('[aria-label="${label}"]').click()`);
    await until(`${label} closes`, () => ui(`!document.querySelector('.downloads-drawer')`));
  };

  await openDrawer('History and recently closed tabs');
  await ui(`document.querySelector('[aria-label="Search history"]').focus()`);
  shell.focus();
  await type(shell, 'eslesmeyen-gecmis-xyz');
  await until('history no-match text', async () =>
    (await ui<string>(`document.querySelector('.downloads-drawer .download-meta')?.textContent ?? ''`)) ===
    'No history entries match your search.'
  );
  await closeDrawer('History and recently closed tabs');

  await openDrawer('Bookmarks');
  await ui(`document.querySelector('[aria-label="Search bookmarks"]').focus()`);
  shell.focus();
  await type(shell, 'eslesmeyen-yer-imi-xyz');
  await until('bookmarks no-match text', async () =>
    (await ui<string>(`document.querySelector('.downloads-drawer .download-meta')?.textContent ?? ''`)) ===
    'No bookmarks match your search.'
  );
  await closeDrawer('Bookmarks');
});

test('a resized main window is saved in the temporary profile', async () => {
  const win = BrowserWindow.fromWebContents(shell)!;
  const before = win.getBounds();
  win.setBounds({ x: before.x, y: before.y, width: 1080, height: 720 });
  const actual = win.getBounds();
  assert.ok(actual.width !== before.width || actual.height !== before.height, 'window should have resized');

  const localStatePath = path.join(app.getPath('userData'), 'Local State');
  await until(
    'window state saved in Local State',
    () => {
      if (!fs.existsSync(localStatePath)) return false;
      try {
        const raw = JSON.parse(fs.readFileSync(localStatePath, 'utf-8')) as {
          windowStates?: Record<string, { left: number; right: number; top: number; bottom: number }>;
        };
        const saved = raw.windowStates?.['orbit-main'];
        if (!saved) return false;
        return (
          Math.abs(saved.right - saved.left - actual.width) <= 2 &&
          Math.abs(saved.bottom - saved.top - actual.height) <= 2
        );
      } catch {
        return false;
      }
    },
    15_000
  );
  win.setBounds(before);
});

test('a registration of a moved Orbit is repaired at the start, and from the settings', async () => {
  const command = 'HKCU\\Software\\Classes\\OrbitBrowserURL\\shell\\open\\command|';
  const status = () => orbit<DefaultBrowserStatus>('getDefaultBrowserStatus()');
  await until('repair at the start', async () => (await status()).registration === 'current');
  assert.equal(registryValues.get(command), `"${process.execPath}" "${app.getAppPath()}" -- "%1"`);

  registerMovedCopy();
  assert.equal((await status()).registration, 'stale');
  const result = await orbit<DefaultBrowserResult>('repairDefaultBrowser()');
  assert.equal(result.ok, true);
  assert.equal(result.status.registration, 'current');
});

async function run(): Promise<number> {
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://x');
    if (pathname === '/echo') {
      let sent = '';
      req.on('data', (chunk) => (sent += chunk));
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(`<title>echo</title>${req.method} ${sent} ${req.headers.referer ?? ''}`);
      });
      return;
    }
    if (pathname === '/file') {
      res.writeHead(200, { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="rapor.txt"' });
      res.end('rapor');
      return;
    }
    const body = PAGES[pathname];
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body ?? '');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const win = await until('main window', () => BrowserWindow.getAllWindows()[0]);
  shell = win.webContents;
  await until('shell UI', () => shell.executeJavaScript('Boolean(window.orbit && document.querySelector(".sidebar"))'));

  let failed = 0;
  for (const [name, body] of tests) {
    dialogs.length = 0;
    dialogAnswers.length = 0;
    try {
      await body();
      console.log(`ok - ${name}`);
    } catch (err) {
      failed++;
      console.log(`not ok - ${name}\n    ${err instanceof Error ? err.message : String(err)}`);
      // An overlay left open would hide the pages of every later test
      await orbit('setOverlayOpen(false)').catch(() => undefined);
    }
  }
  server.closeAllConnections();
  server.close();
  console.log(`# smoke: ${tests.length - failed} passed, ${failed} failed`);
  return failed ? 1 : 0;
}

// app.exit() does not come here, so this is the app quitting on its own, which would count as a success
app.on('will-quit', () => {
  console.log('not ok - the app quit before the tests were done');
  app.exit(1);
});
setTimeout(() => {
  console.log('not ok - the smoke run took longer than two minutes');
  app.exit(1);
}, 120_000).unref();
app
  .whenReady()
  .then(run)
  .catch((err) => (console.log(`not ok - ${String(err)}`), 1))
  .then((code) => app.exit(code));
