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
  Palette,
  Power,
  RotateCcw,
  Search,
  ShieldCheck,
  SpellCheck,
  X,
} from 'lucide-react';
import type { AppInfo, BrowserSettings, MemoryStats, Workspace } from '../../../shared/types';
import { useActionRunner } from '../../hooks';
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
    { id: 'appearance', label: 'Görünüm', Icon: Palette },
    { id: 'search', label: 'Arama motoru', Icon: Search },
    { id: 'default-browser', label: 'Varsayılan tarayıcı', Icon: AppWindow },
    { id: 'startup', label: 'Başlangıçta', Icon: Power },
  ],
  [
    { id: 'passwords', label: 'Şifreler', Icon: KeyRound },
    { id: 'privacy', label: 'Gizlilik ve güvenlik', Icon: ShieldCheck },
    { id: 'performance', label: 'Performans', Icon: Gauge },
    { id: 'downloads', label: 'İndirilenler', Icon: Download },
    { id: 'language', label: 'Yazım denetimi', Icon: SpellCheck },
    { id: 'shortcuts', label: 'Klavye kısayolları', Icon: Keyboard },
  ],
  [
    { id: 'backup', label: 'Yedekleme ve aktarma', Icon: History },
    { id: 'reset', label: 'Ayarları sıfırla', Icon: RotateCcw },
    { id: 'about', label: 'Orbit hakkında', Icon: Info },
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
  const [section, setSection] = useState<SettingsSectionId>(initialSection);
  const [search, setSearch] = useState('');
  const query = search.trim();
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const { error, setError, run } = useActionRunner();
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    void run('Sürüm bilgisi okunamadı.', async () => setInfo(await window.orbit.getAppInfo()));
  }, [run]);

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
    void run('Ayar kaydedilemedi.', () => window.orbit.updateSettings(patch));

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
          <SettingGroup title="Şifreler">
            <SettingRow
              title="Kayıtlı şifreler"
              desc="Şifreleri görüntüleyin, ekleyin, denetleyin veya aktarın."
              keywords="parola şifre üretici şifre sağlığı 2fa totp içe dışa aktar csv kaydetmeyi öner password"
            >
              <button type="button" className="btn sm" onClick={() => openSection('passwords')}>
                Şifreleri aç
              </button>
            </SettingRow>
          </SettingGroup>
        ) : (
          <section className="st-group st-passwords" aria-label="Şifreler">
            <div className="st-group-head">
              <h2>Şifreler</h2>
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
    <Dialog label="Ayarlar" backdropClassName="settings-backdrop" cardClassName="settings-page" onClose={onClose}>
      <aside className="st-nav">
        <div className="st-nav-head">
          <button type="button" className="micro-btn" aria-label="Ayarlardan çık" title="Geri dön (Esc)" onClick={onClose}>
            <ArrowLeft size={16} />
          </button>
          <h1>Ayarlar</h1>
        </div>
        <div
          className="st-nav-list"
          role="tablist"
          aria-label="Ayar bölümleri"
          aria-orientation="vertical"
          onKeyDown={(e) => handleTabListKeys(e, true)}
        >
          {SECTION_GROUPS.map((group) => (
            <div key={group[0].id} className="st-nav-group" role="presentation">
              {group.map(({ id, label, Icon }) => {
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
                    <span>{label}</span>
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
              placeholder="Ayarlarda ara"
              aria-label="Ayarlarda ara"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Escape' || !search) return;
                e.preventDefault(); // the first Escape clears the search, the next one closes the page
                setSearch('');
              }}
            />
            {search && (
              <button type="button" className="micro-btn" aria-label="Aramayı temizle" onClick={() => setSearch('')}>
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
          aria-label={query ? 'Arama sonuçları' : undefined}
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
            <p className="st-empty">“{query}” ile eşleşen ayar yok. Daha kısa bir sözcük deneyin.</p>
          )}
        </div>
      </div>
    </Dialog>
  );
};
