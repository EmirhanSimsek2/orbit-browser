import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, tick } from './controllerSetup';
import { stub } from './electronStub';
import {
  DEFAULT_UI_LANGUAGE,
  EN_MESSAGES,
  TR_MESSAGES,
  UI_LANGUAGES,
  intlLang,
  isUiLanguage,
  localeTag,
  resolveUiLanguage,
  t,
  type MessageKey,
} from '../src/shared/i18n';
import { describeMediaGrants } from '../src/shared/mediaGrants';
import { getPaletteLabel, getStudioPresetLabel, getWorkspaceIconLabel } from '../src/shared/themeModel';
import { DEFAULT_SETTINGS, createInitialState, sanitizeSettings } from '../src/main/storage';
import { getMediaPermissionLabel, formatAuthPopupWindowTitle } from '../src/main/tabPolicy';
import { buildVerificationScript } from '../src/main/userVerification';
import { buildMergedSuggestions } from '../src/main/suggestions';
import { describeTabError } from '../src/renderer/netErrors';
import { bookmarkImportText, passwordImportText } from '../src/renderer/labels';
import { formatHistoryDayLabel } from '../src/renderer/components/SidebarDrawers';

function extractPlaceholders(template: string): string[] {
  return [...new Set([...template.matchAll(/\{(\w+)(?::[^|{}]+\|[^{}]+)?\}/g)].map((m) => m[1]))].sort();
}

test('i18n: EN and TR catalogs have identical keys, non-empty values, and matching placeholders', () => {
  const enKeys = Object.keys(EN_MESSAGES).sort();
  const trKeys = Object.keys(TR_MESSAGES).sort();
  assert.deepEqual(trKeys, enKeys, 'EN_MESSAGES and TR_MESSAGES must have identical key sets');
  assert.ok(enKeys.length > 100);

  for (const key of enKeys as MessageKey[]) {
    assert.ok(EN_MESSAGES[key].length > 0, `EN_MESSAGES[${key}] must not be empty`);
    assert.ok(TR_MESSAGES[key].length > 0, `TR_MESSAGES[${key}] must not be empty`);
    assert.deepEqual(
      extractPlaceholders(TR_MESSAGES[key]),
      extractPlaceholders(EN_MESSAGES[key]),
      `Placeholders must match for key "${key}"`
    );
  }
});

test('i18n: helpers, interpolation, and locale tags work for en and tr', () => {
  assert.equal(DEFAULT_UI_LANGUAGE, 'en');
  assert.deepEqual(UI_LANGUAGES.map((l) => l.id), ['en', 'tr']);
  assert.equal(isUiLanguage('en'), true);
  assert.equal(isUiLanguage('tr'), true);
  assert.equal(isUiLanguage('de'), false);
  assert.equal(isUiLanguage(null), false);
  assert.equal(resolveUiLanguage('tr'), 'tr');
  assert.equal(resolveUiLanguage('fr'), 'en');
  assert.equal(localeTag('en'), 'en-US');
  assert.equal(localeTag('tr'), 'tr-TR');
  assert.equal(intlLang('en'), 'en');
  assert.equal(intlLang('tr'), 'tr');

  assert.equal(t('en', 'sidebar.tabCount', { count: 1 }), '1 tab');
  assert.equal(t('en', 'sidebar.tabCount', { count: 4 }), '4 tabs');
  assert.equal(t('tr', 'sidebar.tabCount', { count: 1 }), '1 sekme');
  assert.equal(t('tr', 'sidebar.tabCount', { count: 4 }), '4 sekme');
  assert.equal(t('en', 'ctrl.quitDownloads', { count: 1 }), '1 active download will be cancelled.');
  assert.equal(t('en', 'ctrl.quitDownloads', { count: 2 }), '2 active downloads will be cancelled.');
  assert.equal(t('en', 'ctrl.unsavedListMore', { count: 1 }), '• and 1 more tab');
  assert.equal(t('en', 'ctrl.unsavedListMore', { count: 2 }), '• and 2 more tabs');
  assert.equal(passwordImportText({ ok: true, added: 1, updated: 0, skipped: 0 }, 'en'), 'Imported 1 password.');
  assert.equal(passwordImportText({ ok: true, added: 2, updated: 0, skipped: 0 }, 'en'), 'Imported 2 passwords.');
  assert.equal(t('en', 'ctrl.tabsSlept', { count: 1 }), '1 tab put to sleep.');
  assert.equal(t('en', 'ctrl.tabsSlept', { count: 2 }), '2 tabs put to sleep.');
  // Missing parameter keeps the placeholder untouched
  assert.equal(t('en', 'sidebar.tabCount', {}), '{count} {count:tab|tabs}');
});

test('i18n: storage settings default to English and sanitize language values safely', () => {
  assert.equal(DEFAULT_SETTINGS.language, 'en');
  assert.equal(sanitizeSettings(undefined).language, 'en');
  assert.equal(sanitizeSettings({}).language, 'en');
  assert.equal(sanitizeSettings({ language: 'tr' }).language, 'tr');
  assert.equal(sanitizeSettings({ language: 'en' }).language, 'en');
  for (const invalid of ['de', 'EN', '', null, 42, {}]) {
    assert.equal(sanitizeSettings({ language: invalid }).language, 'en', String(invalid));
  }

  const freshEn = createInitialState();
  assert.equal(freshEn.settings.language, 'en');
  assert.deepEqual(freshEn.workspaces.map((w) => w.name), ['Personal', 'Work & Projects', 'Research']);
  assert.equal(freshEn.tabs[0].title, 'New Tab');

  const freshTr = createInitialState('tr');
  assert.equal(freshTr.settings.language, 'tr');
  assert.deepEqual(freshTr.workspaces.map((w) => w.name), ['Kişisel', 'İş & Projeler', 'Araştırma']);
  assert.equal(freshTr.tabs[0].title, 'Yeni Sekme');
});

test('i18n: shared labels, net errors, history days, and verification script support both en and tr', () => {
  const grants = [
    { kind: 'camera' as const, origin: 'https://meet.example' },
    { kind: 'microphone' as const, origin: 'https://meet.example' },
  ];
  assert.equal(describeMediaGrants(grants, 'en'), 'Camera and Microphone');
  assert.equal(describeMediaGrants(grants, 'tr'), 'Kamera ve Mikrofon');
  assert.equal(describeMediaGrants([{ kind: 'screen', origin: 'https://meet.example' }], 'en'), 'Screen');
  assert.equal(describeMediaGrants([{ kind: 'screen', origin: 'https://meet.example' }], 'tr'), 'Ekran');

  assert.equal(getMediaPermissionLabel(['media:video', 'media:audio'], 'en'), 'Camera and Microphone');
  assert.equal(getMediaPermissionLabel(['media:video', 'media:audio'], 'tr'), 'Kamera ve Mikrofon');
  assert.equal(formatAuthPopupWindowTitle('not-a-url', '', 'en'), 'Unknown address');
  assert.equal(formatAuthPopupWindowTitle('not-a-url', '', 'tr'), 'Bilinmeyen adres');

  assert.equal(getPaletteLabel('youtube', 'en'), 'Matte Neutral');
  assert.equal(getPaletteLabel('youtube', 'tr'), 'Sade Mat');
  assert.equal(getWorkspaceIconLabel('briefcase', 'en'), 'Work');
  assert.equal(getWorkspaceIconLabel('briefcase', 'tr'), 'İş');
  assert.equal(getStudioPresetLabel('obsidian-pure', 'en'), 'Pure Obsidian');
  assert.equal(getStudioPresetLabel('obsidian-pure', 'tr'), 'Saf Obsidyen');

  const err = { kind: 'load-failed' as const, code: -106, description: 'ERR_INTERNET_DISCONNECTED', url: 'https://x.test' };
  assert.equal(describeTabError(err, 'en').text, 'No internet connection.');
  assert.equal(describeTabError(err, 'tr').text, 'İnternet bağlantısı yok.');

  assert.equal(bookmarkImportText({ ok: true, added: 4, skipped: 1 }, 'en'), 'Imported 4 bookmarks (1 skipped).');
  assert.equal(bookmarkImportText({ ok: true, added: 4, skipped: 1 }, 'tr'), '4 yer imi içe aktarıldı (1 atlandı).');
  assert.equal(passwordImportText({ ok: true, added: 2, updated: 0, skipped: 0 }, 'en'), 'Imported 2 passwords.');
  assert.equal(passwordImportText({ ok: true, added: 2, updated: 0, skipped: 0 }, 'tr'), '2 şifre içe aktarıldı.');

  const now = new Date(2026, 5, 15, 12, 0, 0).getTime();
  const today = new Date(2026, 5, 15, 9, 0, 0).getTime();
  const yesterday = new Date(2026, 5, 14, 9, 0, 0).getTime();
  assert.equal(formatHistoryDayLabel(today, now, 'en'), 'Today');
  assert.equal(formatHistoryDayLabel(today, now, 'tr'), 'Bugün');
  assert.equal(formatHistoryDayLabel(yesterday, now, 'en'), 'Yesterday');
  assert.equal(formatHistoryDayLabel(yesterday, now, 'tr'), 'Dün');

  const scriptEn = buildVerificationScript(123n, 'en');
  const scriptTr = buildVerificationScript(123n, 'tr');
  assert.ok(scriptEn.includes("Verify your identity to access saved account details."));
  assert.ok(scriptTr.includes("Kayıtlı hesap bilgilerine erişmek için kimliğinizi doğrulayın."));
});

test('i18n: switching language live updates context menus and permission labels in controller', async () => {
  const { c, open, cleanup } = setup();
  try {
    const { tab, wc } = open('https://site.example/');
    const wsId = c.getState().activeWorkspaceId;
    const [partition] = stub.permissionRequests.keys();

    stub.dialogAnswers.push(0);
    stub.permissionRequests.get(partition)!(wc, 'geolocation', () => undefined, {
      requestingUrl: 'https://site.example/',
      isMainFrame: true,
    });
    await tick();
    await tick();

    // Default English
    assert.equal(c.getState().settings.language, 'en');
    assert.equal(c.getSitePermissions(wsId)[0].label, 'Location');
    c.showTabContextMenu(tab.id);
    assert.equal(stub.menu.some((i) => i.label === 'Close Tab'), true);
    c.showWorkspaceContextMenu(wsId);
    assert.equal(stub.menu.some((i) => i.label === 'Workspace && Theme Studio'), true);
    wc.emit('context-menu', {}, { mediaType: 'image', srcURL: 'https://site.example/a.png', editFlags: {}, x: 0, y: 0 });
    assert.equal(stub.menu.some((i) => i.label === 'Save Image...'), true);

    // Switch to Turkish live
    c.updateSettings({ language: 'tr' });
    assert.equal(c.getState().settings.language, 'tr');
    assert.equal(c.getSitePermissions(wsId)[0].label, 'Konum Bilgisi');
    c.showTabContextMenu(tab.id);
    assert.equal(stub.menu.some((i) => i.label === 'Sekmeyi Kapat'), true);
    c.showWorkspaceContextMenu(wsId);
    assert.equal(stub.menu.some((i) => i.label === 'Alan && Tema Stüdyosu'), true);
    wc.emit('context-menu', {}, { mediaType: 'image', srcURL: 'https://site.example/a.png', editFlags: {}, x: 0, y: 0 });
    assert.equal(stub.menu.some((i) => i.label === 'Resmi Kaydet...'), true);
  } finally {
    cleanup();
  }
});

test('i18n: direct-address suggestion subtitle follows active language', () => {
  const ws = createInitialState().workspaces[0];
  const base = {
    query: 'github.com',
    workspace: ws,
    workspaceTabs: [],
    activeTabId: null,
    historyMatches: [],
    remoteQueries: [],
  };
  const enDirect = buildMergedSuggestions({ ...base, lang: 'en' }).find((s) => s.id === 'direct-url');
  const trDirect = buildMergedSuggestions({ ...base, lang: 'tr' }).find((s) => s.id === 'direct-url');
  assert.equal(enDirect?.subtitle, 'Go to address');
  assert.equal(trDirect?.subtitle, 'Adrese git');
});

test('i18n: restoring a backup and resetting settings preserve the chosen UI language', async () => {
  const { c, cleanup } = setup();
  try {
    c.updateSettings({ language: 'tr' });
    assert.equal(c.getState().settings.language, 'tr');

    // Legacy backup without a language field (sanitized to 'en') must not overwrite the user's UI language
    const legacyBackup = createInitialState('en');
    c.replaceState(legacyBackup);
    assert.equal(c.getState().settings.language, 'tr');

    // Resetting settings keeps the user's chosen UI language
    stub.dialogAnswers = [0];
    assert.equal(await c.confirmAndResetSettings(), true);
    assert.equal(c.getState().settings.language, 'tr');
  } finally {
    cleanup();
  }
});
