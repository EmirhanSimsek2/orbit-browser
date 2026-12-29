import React, { useEffect, useMemo, useState } from 'react';
import { FolderOpen, Moon } from 'lucide-react';
import { UI_LANGUAGES, type MessageKey } from '../../../shared/i18n';
import type {
  AppInfo,
  DefaultBrowserStatus,
  MemoryStats,
  SearchEngineId,
  StartupMode,
  UiLanguage,
} from '../../../shared/types';
import { useI18n } from '../../i18n';
import { Switch } from '../Switch';
import { RemovableChips, SettingGroup, SettingRow, useSettings } from './parts';

export const SearchEngineSection: React.FC = () => {
  const { t } = useI18n();
  const { settings, update } = useSettings();
  return (
    <SettingGroup title={t('settings.search.group')}>
      <SettingRow
        title={t('settings.search.engineTitle')}
        keywords={t('settings.search.engineKw')}
      >
        <select
          className="select-input"
          value={settings.searchEngine}
          aria-label={t('settings.search.engineTitle')}
          onChange={(e) => update({ searchEngine: e.target.value as SearchEngineId })}
        >
          <option value="google">Google</option>
          <option value="duckduckgo">DuckDuckGo</option>
          <option value="bing">Bing</option>
          <option value="perplexity">Perplexity</option>
        </select>
      </SettingRow>
      <SettingRow
        title={t('settings.search.suggestTitle')}
        desc={t('settings.search.suggestDesc')}
        keywords={t('settings.search.suggestKw')}
      >
        <Switch
          checked={settings.searchSuggestionsEnabled}
          label={t('settings.search.suggestTitle')}
          onChange={(searchSuggestionsEnabled) => update({ searchSuggestionsEnabled })}
        />
      </SettingRow>
    </SettingGroup>
  );
};

export const DefaultBrowserSection: React.FC = () => {
  const { t } = useI18n();
  const { runExclusive, busy, setError, onToast } = useSettings();
  const [status, setStatus] = useState<DefaultBrowserStatus | null>(null);

  useEffect(() => {
    const refresh = () =>
      void window.orbit
        .getDefaultBrowserStatus()
        .then(setStatus)
        .catch(() => undefined);
    refresh();
    window.addEventListener('focus', refresh); // the user comes back from the Windows settings
    return () => window.removeEventListener('focus', refresh);
  }, []);

  const defaultBrowserText = ({ registration, isDefault }: DefaultBrowserStatus): string => {
    if (registration === 'stale') return t('settings.defaultBrowser.stale');
    if (registration === 'otherCopy') return t('settings.defaultBrowser.otherCopy');
    return t(isDefault ? 'settings.defaultBrowser.isDefault' : 'settings.defaultBrowser.notDefault');
  };

  const openWindowsSettings = () =>
    void runExclusive(t('settings.defaultBrowser.openErr'), async () => {
      const res = await window.orbit.openDefaultBrowserSettings();
      setStatus(res.status);
      if (res.ok) onToast(t('settings.defaultBrowser.openToast'));
      else if (res.error) setError(t('settings.defaultBrowser.regErr', { error: res.error }));
    });

  const repair = () =>
    void runExclusive(t('settings.defaultBrowser.repairErr'), async () => {
      const res = await window.orbit.repairDefaultBrowser();
      setStatus(res.status);
      if (res.ok) onToast(t('settings.defaultBrowser.repairToast'));
      else if (res.error) setError(t('settings.defaultBrowser.repairErrDetail', { error: res.error }));
    });

  const needsRepair = status?.registration === 'stale' || status?.registration === 'otherCopy';
  return (
    <SettingGroup title={t('settings.defaultBrowser.group')}>
      <SettingRow
        title={t('settings.defaultBrowser.group')}
        desc={
          !status
            ? undefined
            : status.supported
              ? defaultBrowserText(status)
              : t('settings.defaultBrowser.unsupported')
        }
        keywords={t('settings.defaultBrowser.kw')}
      >
        {status?.supported &&
          (needsRepair ? (
            <button type="button" className="btn primary sm" disabled={busy} onClick={repair}>
              {t(
                status.registration === 'stale'
                  ? 'settings.defaultBrowser.repairBtn'
                  : 'settings.defaultBrowser.useCopyBtn'
              )}
            </button>
          ) : (
            <button
              type="button"
              className={status.isDefault ? 'btn sm' : 'btn primary sm'}
              disabled={busy}
              onClick={openWindowsSettings}
            >
              {t(
                status.isDefault
                  ? 'settings.defaultBrowser.openWinBtn'
                  : 'settings.defaultBrowser.makeDefaultBtn'
              )}
            </button>
          ))}
      </SettingRow>
    </SettingGroup>
  );
};

const STARTUP_MODES: ReadonlyArray<{ id: StartupMode; titleKey: MessageKey; descKey: MessageKey }> = [
  { id: 'restore', titleKey: 'settings.startup.restoreTitle', descKey: 'settings.startup.restoreDesc' },
  { id: 'new-tab', titleKey: 'settings.startup.newTabTitle', descKey: 'settings.startup.newTabDesc' },
];

export const StartupSection: React.FC = () => {
  const { t } = useI18n();
  const { settings, update } = useSettings();
  return (
    <SettingGroup title={t('settings.startup.group')}>
      <SettingRow
        title={t('settings.startup.whenTitle')}
        keywords={`startup açılış ${STARTUP_MODES.map((m) => t(m.titleKey)).join(' ')}`}
        below={
          <div role="radiogroup" aria-label={t('settings.startup.whenTitle')} className="st-radios">
            {STARTUP_MODES.map(({ id, titleKey, descKey }) => (
              <label key={id} className="st-radio">
                <input
                  type="radio"
                  name="startup-mode"
                  checked={settings.startupMode === id}
                  onChange={() => update({ startupMode: id })}
                />
                <span>
                  <span className="st-row-title">{t(titleKey)}</span>
                  <span className="st-row-desc">{t(descKey)}</span>
                </span>
              </label>
            ))}
          </div>
        }
      />
    </SettingGroup>
  );
};

interface PerformanceSectionProps {
  memory: MemoryStats | null;
  onSleepInactive: () => Promise<void>;
}

export const PerformanceSection: React.FC<PerformanceSectionProps> = ({ memory, onSleepInactive }) => {
  const { locale, t } = useI18n();
  const { settings, update, run } = useSettings();
  return (
    <SettingGroup title={t('settings.perf.group')}>
      <SettingRow
        title={t('settings.perf.memTitle')}
        desc={
          memory
            ? t('settings.perf.memDesc', {
                mb: memory.approxMemoryMB.toLocaleString(locale),
                awake: memory.awakeTabs,
                sleeping: memory.sleepingTabs,
              })
            : undefined
        }
        keywords={t('settings.perf.memKw')}
      >
        <button
          type="button"
          className="btn sm"
          onClick={() => void run(t('settings.perf.sleepErr'), onSleepInactive)}
        >
          <Moon size={13} /> {t('settings.perf.sleepBtn')}
        </button>
      </SettingRow>
      <SettingRow
        title={t('settings.perf.autoSleepTitle')}
        desc={t('settings.perf.autoSleepDesc')}
        keywords={t('settings.perf.autoSleepKw')}
      >
        <select
          className="select-input"
          value={settings.autoSleepMinutes}
          aria-label={t('settings.perf.autoSleepAria')}
          onChange={(e) => update({ autoSleepMinutes: Number(e.target.value) })}
        >
          {[5, 15, 30, 60].map((minutes) => (
            <option key={minutes} value={minutes}>
              {t('settings.perf.afterMinutes', { minutes })}
            </option>
          ))}
          <option value={0}>{t('settings.perf.never')}</option>
        </select>
      </SettingRow>
      <SettingRow
        title={t('settings.perf.sleepSwitchTitle')}
        desc={t('settings.perf.sleepSwitchDesc')}
        keywords={t('settings.perf.sleepSwitchKw')}
      >
        <Switch
          checked={settings.sleepOnWorkspaceSwitch}
          label={t('settings.perf.sleepSwitchTitle')}
          onChange={(sleepOnWorkspaceSwitch) => update({ sleepOnWorkspaceSwitch })}
        />
      </SettingRow>
    </SettingGroup>
  );
};

export const DownloadsSection: React.FC<{ info: AppInfo | null }> = ({ info }) => {
  const { t } = useI18n();
  const { settings, update, runExclusive, busy } = useSettings();
  return (
    <SettingGroup title={t('settings.dl.group')}>
      <SettingRow
        title={t('settings.dl.locationTitle')}
        desc={settings.downloadDirectory ?? info?.downloadsPath}
        keywords={t('settings.dl.locationKw')}
      >
        {settings.downloadDirectory && (
          <button type="button" className="btn sm" onClick={() => update({ downloadDirectory: null })}>
            {t('settings.dl.resetDir')}
          </button>
        )}
        <button
          type="button"
          className="btn sm"
          disabled={busy}
          onClick={() => void runExclusive(t('settings.dl.chooseErr'), () => window.orbit.chooseDownloadDirectory())}
        >
          <FolderOpen size={13} /> {t('settings.dl.changeDir')}
        </button>
      </SettingRow>
      <SettingRow
        title={t('settings.dl.askTitle')}
        desc={t('settings.dl.askDesc')}
        keywords={t('settings.dl.askKw')}
      >
        <Switch
          checked={settings.askDownloadLocation}
          label={t('settings.dl.askTitle')}
          onChange={(askDownloadLocation) => update({ askDownloadLocation })}
        />
      </SettingRow>
    </SettingGroup>
  );
};

const MAX_LANGUAGES = 5;

export const LanguageSection: React.FC<{ info: AppInfo | null }> = ({ info }) => {
  const { intl, t } = useI18n();
  const { settings, update } = useSettings();
  const chosen = settings.spellcheckLanguages;

  const displayNames = useMemo(() => new Intl.DisplayNames(intl, { type: 'language' }), [intl]);
  const languageName = (code: string): string => {
    const name = displayNames.of(code) ?? code;
    return name.charAt(0).toLocaleUpperCase(intl) + name.slice(1);
  };

  const available = (info?.spellcheckLanguages ?? [])
    .filter((code) => !chosen.includes(code))
    .map((code) => ({ code, name: languageName(code) }))
    .sort((a, b) => a.name.localeCompare(b.name, intl));

  return (
    <>
      <SettingGroup title={t('settings.lang.uiGroup')}>
        <SettingRow
          title={t('settings.lang.uiTitle')}
          desc={t('settings.lang.uiDesc')}
          keywords={t('settings.lang.uiKw')}
        >
          <select
            className="select-input"
            value={settings.language}
            aria-label={t('settings.lang.uiTitle')}
            onChange={(e) => update({ language: e.target.value as UiLanguage })}
          >
            {UI_LANGUAGES.map(({ id, nativeLabel }) => (
              <option key={id} value={id}>
                {nativeLabel}
              </option>
            ))}
          </select>
        </SettingRow>
      </SettingGroup>

      <SettingGroup title={t('settings.lang.spellGroup')}>
        <SettingRow
          title={t('settings.lang.spellEnableTitle')}
          desc={t('settings.lang.spellEnableDesc')}
          keywords={t('settings.lang.spellEnableKw')}
        >
          <Switch
            checked={settings.spellcheckEnabled}
            label={t('settings.lang.spellEnableTitle')}
            onChange={(spellcheckEnabled) => update({ spellcheckEnabled })}
          />
        </SettingRow>
        {settings.spellcheckEnabled && (
          <SettingRow
            title={t('settings.lang.spellLangsTitle')}
            desc={t(
              chosen.length === 0 ? 'settings.lang.spellLangsEmptyDesc' : 'settings.lang.spellLangsChosenDesc'
            )}
            keywords={t('settings.lang.spellLangsKw')}
            below={
              chosen.length > 0 && (
                <RemovableChips
                  items={chosen.map((code) => ({ id: code, label: languageName(code) }))}
                  removeLabel={(label) => t('settings.lang.removeLangAria', { label })}
                  onRemove={(code) => update({ spellcheckLanguages: chosen.filter((c) => c !== code) })}
                />
              )
            }
          >
            {chosen.length < MAX_LANGUAGES && (
              <select
                className="select-input"
                value=""
                aria-label={t('settings.lang.addLangAria')}
                onChange={(e) => update({ spellcheckLanguages: [...chosen, e.target.value] })}
              >
                <option value="" disabled>
                  {t('settings.lang.addLangPh')}
                </option>
                {available.map(({ code, name }) => (
                  <option key={code} value={code}>
                    {name}
                  </option>
                ))}
              </select>
            )}
          </SettingRow>
        )}
      </SettingGroup>
    </>
  );
};

export const ShortcutsSection: React.FC = () => {
  const { t } = useI18n();
  const { settings, update } = useSettings();
  /** Mirrors `src/main/shortcutRouter.ts`. */
  const groups: ReadonlyArray<{ title: string; items: ReadonlyArray<{ label: string; keys: readonly string[] }> }> = [
    {
      title: t('settings.shortcuts.catTabs'),
      items: [
        { label: t('settings.shortcuts.newTab'), keys: ['Ctrl+T'] },
        { label: t('settings.shortcuts.closeTab'), keys: ['Ctrl+W'] },
        { label: t('settings.shortcuts.reopenTab'), keys: ['Ctrl+Shift+T'] },
        { label: t('settings.shortcuts.nextTab'), keys: ['Ctrl+Tab'] },
        { label: t('settings.shortcuts.prevTab'), keys: ['Ctrl+Shift+Tab'] },
      ],
    },
    {
      title: t('settings.shortcuts.catWorkspaces'),
      items: [
        { label: t('settings.shortcuts.switchWs'), keys: ['Alt+1…9'] },
        { label: t('settings.shortcuts.newPrivateWs'), keys: ['Ctrl+Shift+N'] },
        { label: t('settings.shortcuts.toggleSidebar'), keys: ['Alt+S', 'Ctrl+Shift+B'] },
        { label: t('settings.shortcuts.addressBar'), keys: ['Ctrl+L'] },
        { label: t('settings.shortcuts.palette'), keys: ['Ctrl+K', 'Ctrl+Shift+P'] },
      ],
    },
    {
      title: t('settings.shortcuts.catPage'),
      items: [
        { label: t('settings.shortcuts.back'), keys: [t('settings.shortcuts.keyLeft')] },
        { label: t('settings.shortcuts.forward'), keys: [t('settings.shortcuts.keyRight')] },
        { label: t('settings.shortcuts.reload'), keys: ['Ctrl+R', 'F5'] },
        { label: t('settings.shortcuts.hardReload'), keys: ['Ctrl+Shift+R', 'Ctrl+F5'] },
        { label: t('settings.shortcuts.find'), keys: ['Ctrl+F'] },
        { label: t('settings.shortcuts.zoom'), keys: ['Ctrl++', 'Ctrl+-', 'Ctrl+0'] },
        { label: t('settings.shortcuts.print'), keys: ['Ctrl+P'] },
        { label: t('settings.shortcuts.devTools'), keys: ['F12', 'Ctrl+Shift+I'] },
      ],
    },
    {
      title: t('settings.shortcuts.catRecords'),
      items: [
        { label: t('settings.shortcuts.toggleBm'), keys: ['Ctrl+D'] },
        { label: t('settings.shortcuts.bookmarks'), keys: ['Ctrl+Shift+O'] },
        { label: t('settings.shortcuts.history'), keys: ['Ctrl+H'] },
        { label: t('settings.shortcuts.downloads'), keys: ['Ctrl+J'] },
      ],
    },
  ];
  return (
    <>
      <SettingGroup title={t('settings.shortcuts.group')}>
        <SettingRow
          title={t('settings.shortcuts.ctrlKTitle')}
          desc={t('settings.shortcuts.ctrlKDesc')}
          keywords={t('settings.shortcuts.ctrlKKw')}
        >
          <Switch
            checked={settings.leaveCtrlKToPages}
            label={t('settings.shortcuts.ctrlKTitle')}
            onChange={(leaveCtrlKToPages) => update({ leaveCtrlKToPages })}
          />
        </SettingRow>
      </SettingGroup>
      {groups.map(({ title, items }) => (
        <SettingGroup key={title} title={title}>
          {items.map(({ label, keys }) => (
            <SettingRow
              key={label}
              title={label}
              keywords={`${t('settings.shortcuts.kwPrefix')} ${keys.join(' ')}`}
            >
              {keys.map((k) => (
                <kbd key={k} className="st-kbd">
                  {k}
                </kbd>
              ))}
            </SettingRow>
          ))}
        </SettingGroup>
      ))}
    </>
  );
};

export const ResetSection: React.FC = () => {
  const { t } = useI18n();
  const { runExclusive, busy, onToast } = useSettings();
  return (
    <SettingGroup title={t('settings.reset.group')}>
      <SettingRow
        title={t('settings.reset.title')}
        desc={t('settings.reset.desc')}
        keywords={t('settings.reset.kw')}
      >
        <button
          type="button"
          className="btn sm"
          disabled={busy}
          onClick={() =>
            void runExclusive(t('settings.reset.err'), async () => {
              if (await window.orbit.resetSettings()) onToast(t('settings.reset.toast'));
            })
          }
        >
          {t('settings.reset.btn')}
        </button>
      </SettingRow>
    </SettingGroup>
  );
};

export const AboutSection: React.FC<{ info: AppInfo | null }> = ({ info }) => {
  const { t } = useI18n();
  return (
    <SettingGroup title={t('settings.about.group')}>
      <SettingRow title="Orbit Browser" keywords={t('settings.about.kw')}>
        <span className="st-value">{info?.version}</span>
      </SettingRow>
      <SettingRow
        title="Chromium"
        desc={t('settings.about.chromiumDesc')}
        keywords={`${t('settings.about.kw')} chrome`}
      >
        <span className="st-value">{info?.chromium}</span>
      </SettingRow>
      <SettingRow title="Electron" keywords={t('settings.about.kw')}>
        <span className="st-value">{info?.electron}</span>
      </SettingRow>
    </SettingGroup>
  );
};
