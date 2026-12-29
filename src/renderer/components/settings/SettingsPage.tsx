import React, { useEffect, useRef, useState } from 'react';
import {
  AppWindow,
  ArrowLeft,
  Download,
  Gauge,
  History,
  Info,
  Keyboard,
  KeyRound,
  Languages,
  Palette,
  Power,
  RotateCcw,
  Search,
  Settings,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { MessageKey } from '../../../shared/i18n';
import type { AppInfo, BrowserSettings, MemoryStats, Workspace } from '../../../shared/types';
import { useActionRunner } from '../../hooks';
import { useI18n } from '../../i18n';
import { handleTabListKeys } from '../../tabListKeys';
import { Dialog } from '../Dialog';
import { PasswordSettings } from '../PasswordSettings';
import { AppearanceSection } from './AppearanceSection';
import { BackupSection } from './BackupSection';
import {
  AboutSection,
  DefaultBrowserSection,
  DownloadsSection,
  LanguageSection,
  PerformanceSection,
  ResetSection,
  SearchEngineSection,
  ShortcutsSection,
  StartupSection,
} from './GeneralSections';
import { SettingGroup, SettingRow, SettingsContext, SettingsQuery } from './parts';
import { PrivacySection } from './PrivacySection';

/** Groups are separated by a line in the menu. */
const SECTION_GROUPS = [
  [
    { id: 'appearance', labelKey: 'settings.nav.appearance' as MessageKey, Icon: Palette },
    { id: 'search', labelKey: 'settings.nav.search' as MessageKey, Icon: Search },
    { id: 'default-browser', labelKey: 'settings.nav.defaultBrowser' as MessageKey, Icon: AppWindow },
    { id: 'startup', labelKey: 'settings.nav.startup' as MessageKey, Icon: Power },
  ],
  [
    { id: 'passwords', labelKey: 'settings.nav.passwords' as MessageKey, Icon: KeyRound },
    { id: 'privacy', labelKey: 'settings.nav.privacy' as MessageKey, Icon: ShieldCheck },
    { id: 'performance', labelKey: 'settings.nav.performance' as MessageKey, Icon: Gauge },
    { id: 'downloads', labelKey: 'settings.nav.downloads' as MessageKey, Icon: Download },
    { id: 'language', labelKey: 'settings.nav.language' as MessageKey, Icon: Languages },
    { id: 'shortcuts', labelKey: 'settings.nav.shortcuts' as MessageKey, Icon: Keyboard },
  ],
  [
    { id: 'backup', labelKey: 'settings.nav.backup' as MessageKey, Icon: History },
    { id: 'reset', labelKey: 'settings.nav.reset' as MessageKey, Icon: RotateCcw },
    { id: 'about', labelKey: 'settings.nav.about' as MessageKey, Icon: Info },
  ],
] as const;

const SECTIONS = SECTION_GROUPS.flat();
export type SettingsSectionId = (typeof SECTIONS)[number]['id'];

interface SettingsPageProps {
  settings: BrowserSettings;
  workspaces: Workspace[];
  activeWorkspace: Workspace;
  memory: MemoryStats | null;
  initialSection: SettingsSectionId;
  onOpenThemeStudio: () => void;
  onSleepInactive: () => Promise<void>;
  onClose: () => void;
  onToast: (msg: string) => void;
}

/** Fills the window below the top strip. Every change applies at once, so there is nothing to save. */
export const SettingsPage: React.FC<SettingsPageProps> = ({
  settings,
  workspaces,
  activeWorkspace,
  memory,
  initialSection,
  onOpenThemeStudio,
  onSleepInactive,
  onClose,
  onToast,
}) => {
  const { t } = useI18n();
  const [section, setSection] = useState<SettingsSectionId>(initialSection);
  const [search, setSearch] = useState('');
  const query = search.trim();
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const { error, setError, run } = useActionRunner();
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    void run(t('settings.appInfoErr'), async () => setInfo(await window.orbit.getAppInfo()));
  }, [run, t]);

  useEffect(() => {
    scrollRef.current?.scrollTo(0, 0);
  }, [section, query]);

  const runExclusive = async (failure: string, action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    await run(failure, action);
    setBusy(false);
  };

  const update = (patch: Partial<BrowserSettings>) =>
    void run(t('settings.saveErr'), () => window.orbit.updateSettings(patch));

  const openSection = (id: SettingsSectionId) => {
    setSearch('');
    setError(null);
    setSection(id);
  };

  const renderSection = (id: SettingsSectionId): React.ReactNode => {
    switch (id) {
      case 'appearance':
        return <AppearanceSection workspace={activeWorkspace} onOpenThemeStudio={onOpenThemeStudio} />;
      case 'search':
        return <SearchEngineSection />;
      case 'default-browser':
        return <DefaultBrowserSection />;
      case 'startup':
        return <StartupSection />;
      case 'passwords':
        // The list has its own search and tools, so the results only lead to it
        return query ? (
          <SettingGroup title={t('settings.nav.passwords')}>
            <SettingRow
              title={t('settings.pwSearchTitle')}
              desc={t('settings.pwSearchDesc')}
              keywords={t('settings.pwSearchKw')}
            >
              <button type="button" className="btn sm" onClick={() => openSection('passwords')}>
                {t('settings.pwOpenBtn')}
              </button>
            </SettingRow>
          </SettingGroup>
        ) : (
          <section className="st-group st-passwords" aria-label={t('settings.nav.passwords')}>
            <div className="st-group-head">
              <h2>{t('settings.nav.passwords')}</h2>
            </div>
            <PasswordSettings
              savePasswords={settings.savePasswords}
              onSavePasswordsChange={(savePasswords) => update({ savePasswords })}
              run={run}
              onToast={onToast}
            />
          </section>
        );
      case 'privacy':
        return <PrivacySection workspaces={workspaces} activeWorkspaceId={activeWorkspace.id} />;
      case 'performance':
        return <PerformanceSection memory={memory} onSleepInactive={onSleepInactive} />;
      case 'downloads':
        return <DownloadsSection info={info} />;
      case 'language':
        return <LanguageSection info={info} />;
      case 'shortcuts':
        return <ShortcutsSection />;
      case 'backup':
        return <BackupSection />;
      case 'reset':
        return <ResetSection />;
      case 'about':
        return <AboutSection info={info} />;
    }
  };

  return (
    <Dialog label={t('settings.title')} backdropClassName="settings-backdrop" cardClassName="settings-page" onClose={onClose}>
      <aside className="st-nav">
        <div className="st-nav-head">
          <button
            type="button"
            className="micro-btn"
            aria-label={t('settings.exitAria')}
            title={t('settings.exitTitle')}
            onClick={onClose}
          >
            <ArrowLeft size={16} />
          </button>
          <span className="st-brand-icon" aria-hidden="true">
            <Settings size={14} />
          </span>
          <h1>{t('settings.title')}</h1>
        </div>
        <div
          className="st-nav-list"
          role="tablist"
          aria-label={t('settings.sectionsAria')}
          aria-orientation="vertical"
          onKeyDown={(e) => handleTabListKeys(e, true)}
        >
          {SECTION_GROUPS.map((group) => (
            <div key={group[0].id} className="st-nav-group" role="presentation">
              {group.map(({ id, labelKey, Icon }) => {
                const selected = !query && section === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    id={`settings-tab-${id}`}
                    aria-selected={selected}
                    aria-controls="settings-panel"
                    tabIndex={section === id ? 0 : -1}
                    className={`st-nav-item ${selected ? 'active' : ''}`}
                    onClick={() => openSection(id)}
                  >
                    <Icon size={16} />
                    <span>{t(labelKey)}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </aside>

      <div className="st-main" ref={scrollRef}>
        <div className="st-search-bar">
          <div className="st-search">
            <Search size={15} aria-hidden="true" />
            <input
              type="text"
              data-autofocus
              spellCheck={false}
              placeholder={t('settings.searchPh')}
              aria-label={t('settings.searchAria')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Escape' || !search) return;
                e.preventDefault(); // the first Escape clears the search, the next one closes the page
                setSearch('');
              }}
            />
            {search && (
              <button
                type="button"
                className="micro-btn"
                aria-label={t('settings.clearSearchAria')}
                onClick={() => setSearch('')}
              >
                <X size={14} />
              </button>
            )}
          </div>
        </div>

        <div
          className="st-content"
          id="settings-panel"
          role="tabpanel"
          aria-labelledby={query ? undefined : `settings-tab-${section}`}
          aria-label={query ? t('settings.searchResultsAria') : undefined}
        >
          {error && (
            <div className="modal-note" role="alert">
              {error}
            </div>
          )}
          <SettingsContext.Provider value={{ settings, update, run, runExclusive, busy, setError, onToast }}>
            <SettingsQuery.Provider value={query}>
              {(query ? SECTIONS.map((s) => s.id) : [section]).map((id) => (
                <React.Fragment key={id}>{renderSection(id)}</React.Fragment>
              ))}
            </SettingsQuery.Provider>
          </SettingsContext.Provider>
          {query && (
            <p className="st-empty">{t('settings.noMatches', { query })}</p>
          )}
        </div>
      </div>
    </Dialog>
  );
};
