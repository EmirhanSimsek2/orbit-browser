import React, { useEffect, useState } from 'react';
import { FolderOpen, Moon } from 'lucide-react';
import type {
  AppInfo,
  DefaultBrowserStatus,
  MemoryStats,
  SearchEngineId,
  StartupMode,
} from '../../../shared/types';
import { Switch } from '../Switch';
import { RemovableChips, SettingGroup, SettingRow, useSettings } from './parts';

export const SearchEngineSection: React.FC = () => {
  const { settings, update } = useSettings();
  return (
    <SettingGroup title="Arama motoru">
      <SettingRow
        title="Adres çubuğunda kullanılan arama motoru"
        keywords="google duckduckgo bing perplexity varsayılan"
      >
        <select
          className="select-input"
          value={settings.searchEngine}
          aria-label="Adres çubuğunda kullanılan arama motoru"
          onChange={(e) => update({ searchEngine: e.target.value as SearchEngineId })}
        >
          <option value="google">Google</option>
          <option value="duckduckgo">DuckDuckGo</option>
          <option value="bing">Bing</option>
          <option value="perplexity">Perplexity</option>
        </select>
      </SettingRow>
      <SettingRow
        title="Yazarken arama önerileri göster"
        desc="Yazdıklarınız öneri için arama motoruna gönderilir. Web adresleri ve gizli alanda yazdıklarınız gönderilmez."
        keywords="canlı öneri suggestion otomatik tamamlama"
      >
        <Switch
          checked={settings.searchSuggestionsEnabled}
          label="Yazarken arama önerileri göster"
          onChange={(searchSuggestionsEnabled) => update({ searchSuggestionsEnabled })}
        />
      </SettingRow>
    </SettingGroup>
  );
};

function defaultBrowserText({ registration, isDefault }: DefaultBrowserStatus): string {
  if (registration === 'stale') {
    return 'Orbit’in Windows kaydı bozuk veya eski; diğer uygulamalardaki bağlantılar Orbit’te açılmayabilir.';
  }
  if (registration === 'otherCopy') {
    return 'Windows kaydı başka bir Orbit kopyasını gösteriyor; Orbit’e gönderilen bağlantılar o kopyada açılır.';
  }
  return isDefault
    ? 'Orbit varsayılan tarayıcınız.'
    : 'Diğer uygulamalardaki bağlantıların Orbit’te açılması için Windows ayarlarından Orbit Browser’ı seçin.';
}

export const DefaultBrowserSection: React.FC = () => {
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

  const openWindowsSettings = () =>
    void runExclusive('Varsayılan tarayıcı ayarları açılamadı.', async () => {
      const res = await window.orbit.openDefaultBrowserSettings();
      setStatus(res.status);
      if (res.ok) onToast('Açılan Windows penceresinde Orbit Browser’ı seçin.');
      else if (res.error) setError(`Varsayılan tarayıcı kaydı yapılamadı: ${res.error}`);
    });

  const repair = () =>
    void runExclusive('Windows kaydı yenilenemedi.', async () => {
      const res = await window.orbit.repairDefaultBrowser();
      setStatus(res.status);
      if (res.ok) onToast('Windows kaydı yenilendi.');
      else if (res.error) setError(`Windows kaydı yenilenemedi: ${res.error}`);
    });

  const needsRepair = status?.registration === 'stale' || status?.registration === 'otherCopy';
  return (
    <SettingGroup title="Varsayılan tarayıcı">
      <SettingRow
        title="Varsayılan tarayıcı"
        desc={
          !status
            ? undefined
            : status.supported
              ? defaultBrowserText(status)
              : 'Bu ayar yalnızca Windows’ta kullanılabilir.'
        }
        keywords="windows default bağlantı link"
      >
        {status?.supported &&
          (needsRepair ? (
            <button type="button" className="btn primary sm" disabled={busy} onClick={repair}>
              {status.registration === 'stale' ? 'Kaydı onar' : 'Bu kopyayı kullan'}
            </button>
          ) : (
            <button
              type="button"
              className={status.isDefault ? 'btn sm' : 'btn primary sm'}
              disabled={busy}
              onClick={openWindowsSettings}
            >
              {status.isDefault ? 'Windows ayarlarını aç' : 'Varsayılan yap'}
            </button>
          ))}
      </SettingRow>
    </SettingGroup>
  );
};

const STARTUP_MODES: ReadonlyArray<{ id: StartupMode; title: string; desc: string }> = [
  { id: 'restore', title: 'Kaldığım yerden devam et', desc: 'Son açık olan sekme yeniden yüklenir.' },
  {
    id: 'new-tab',
    title: 'Yeni sekme sayfasını aç',
    desc: 'Önceki sekmeleriniz kenar çubuğunda uykuda bekler, hiçbiri kapanmaz.',
  },
];

export const StartupSection: React.FC = () => {
  const { settings, update } = useSettings();
  return (
    <SettingGroup title="Başlangıçta">
      <SettingRow
        title="Orbit açıldığında"
        keywords={`açılış startup ${STARTUP_MODES.map((m) => m.title).join(' ')}`}
        below={
          <div role="radiogroup" aria-label="Orbit açıldığında" className="st-radios">
            {STARTUP_MODES.map(({ id, title, desc }) => (
              <label key={id} className="st-radio">
                <input
                  type="radio"
                  name="startup-mode"
                  checked={settings.startupMode === id}
                  onChange={() => update({ startupMode: id })}
                />
                <span>
                  <span className="st-row-title">{title}</span>
                  <span className="st-row-desc">{desc}</span>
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
  const { settings, update, run } = useSettings();
  return (
    <SettingGroup title="Performans">
      <SettingRow
        title="Bellek kullanımı"
        desc={
          memory
            ? `Orbit yaklaşık ${memory.approxMemoryMB.toLocaleString('tr-TR')} MB kullanıyor. ${memory.awakeTabs} sekme açık, ${memory.sleepingTabs} sekme uykuda.`
            : undefined
        }
        keywords="ram memory pasif sekmeleri uyut boşalt"
      >
        <button type="button" className="btn sm" onClick={() => void run('Sekmeler uyutulamadı.', onSleepInactive)}>
          <Moon size={13} /> Pasif sekmeleri uyut
        </button>
      </SettingRow>
      <SettingRow
        title="Kullanılmayan sekmeleri uyut"
        desc="Sabit sekmeler, ses çalanlar, kamera veya mikrofon kullananlar ve yazı yazdığınız sayfalar uyutulmaz."
        keywords="ram otomatik uyku süre dakika bellek"
      >
        <select
          className="select-input"
          value={settings.autoSleepMinutes}
          aria-label="Kullanılmayan sekmeleri uyutma süresi"
          onChange={(e) => update({ autoSleepMinutes: Number(e.target.value) })}
        >
          {[5, 15, 30, 60].map((minutes) => (
            <option key={minutes} value={minutes}>
              {minutes} dakika sonra
            </option>
          ))}
          <option value={0}>Hiçbir zaman</option>
        </select>
      </SettingRow>
      <SettingRow
        title="Alan değiştirince önceki alanı uyut"
        desc="Ayrıldığınız alanın sabitlenmemiş sekmeleri hemen uyutulur."
        keywords="ram workspace bellek"
      >
        <Switch
          checked={settings.sleepOnWorkspaceSwitch}
          label="Alan değiştirince önceki alanı uyut"
          onChange={(sleepOnWorkspaceSwitch) => update({ sleepOnWorkspaceSwitch })}
        />
      </SettingRow>
    </SettingGroup>
  );
};

export const DownloadsSection: React.FC<{ info: AppInfo | null }> = ({ info }) => {
  const { settings, update, runExclusive, busy } = useSettings();
  return (
    <SettingGroup title="İndirilenler">
      <SettingRow
        title="Konum"
        desc={settings.downloadDirectory ?? info?.downloadsPath}
        keywords="indirme klasörü dizin download"
      >
        {settings.downloadDirectory && (
          <button type="button" className="btn sm" onClick={() => update({ downloadDirectory: null })}>
            Varsayılana dön
          </button>
        )}
        <button
          type="button"
          className="btn sm"
          disabled={busy}
          onClick={() => void runExclusive('Klasör seçilemedi.', () => window.orbit.chooseDownloadDirectory())}
        >
          <FolderOpen size={13} /> Değiştir…
        </button>
      </SettingRow>
      <SettingRow
        title="Her dosyanın nereye kaydedileceğini sor"
        desc="Kapalıyken dosyalar sorulmadan bu klasöre iner. Aynı adlı dosyaların üzerine yazılmaz."
        keywords="indirme kaydet download"
      >
        <Switch
          checked={settings.askDownloadLocation}
          label="Her dosyanın nereye kaydedileceğini sor"
          onChange={(askDownloadLocation) => update({ askDownloadLocation })}
        />
      </SettingRow>
    </SettingGroup>
  );
};

const languageNames = new Intl.DisplayNames('tr', { type: 'language' });
function languageName(code: string): string {
  const name = languageNames.of(code) ?? code;
  return name.charAt(0).toLocaleUpperCase('tr') + name.slice(1);
}

const MAX_LANGUAGES = 5;

export const LanguageSection: React.FC<{ info: AppInfo | null }> = ({ info }) => {
  const { settings, update } = useSettings();
  const chosen = settings.spellcheckLanguages;
  const available = (info?.spellcheckLanguages ?? [])
    .filter((code) => !chosen.includes(code))
    .map((code) => ({ code, name: languageName(code) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'tr'));
  return (
    <SettingGroup title="Yazım denetimi">
      <SettingRow
        title="Yazarken yazım hatalarını göster"
        desc="Hatalı sözcüğe sağ tıklayınca öneriler çıkar."
        keywords="spellcheck imla dil sözlük"
      >
        <Switch
          checked={settings.spellcheckEnabled}
          label="Yazarken yazım hatalarını göster"
          onChange={(spellcheckEnabled) => update({ spellcheckEnabled })}
        />
      </SettingRow>
      {settings.spellcheckEnabled && (
        <SettingRow
          title="Denetlenen diller"
          desc={
            chosen.length === 0
              ? 'Şu anda Windows dili denetleniyor. Başka dillerde de yazıyorsanız hepsini ekleyin.'
              : 'Yalnızca bu diller denetlenir. Hepsini kaldırırsanız Windows dili kullanılır.'
          }
          keywords="türkçe ingilizce almanca spellcheck sözlük ekle"
          below={
            chosen.length > 0 && (
              <RemovableChips
                items={chosen.map((code) => ({ id: code, label: languageName(code) }))}
                removeLabel={(label) => `${label} dilini kaldır`}
                onRemove={(code) => update({ spellcheckLanguages: chosen.filter((c) => c !== code) })}
              />
            )
          }
        >
          {chosen.length < MAX_LANGUAGES && (
            <select
              className="select-input"
              value=""
              aria-label="Denetlenecek dil ekle"
              onChange={(e) => update({ spellcheckLanguages: [...chosen, e.target.value] })}
            >
              <option value="" disabled>
                Dil ekle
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
  );
};

/** Mirrors `src/main/shortcutRouter.ts`. */
const SHORTCUTS: ReadonlyArray<{ title: string; items: ReadonlyArray<{ label: string; keys: readonly string[] }> }> = [
  {
    title: 'Sekmeler',
    items: [
      { label: 'Yeni sekme', keys: ['Ctrl+T'] },
      { label: 'Sekmeyi kapat', keys: ['Ctrl+W'] },
      { label: 'Son kapatılan sekmeyi aç', keys: ['Ctrl+Shift+T'] },
      { label: 'Sonraki sekme', keys: ['Ctrl+Tab'] },
      { label: 'Önceki sekme', keys: ['Ctrl+Shift+Tab'] },
    ],
  },
  {
    title: 'Alanlar ve pencere',
    items: [
      { label: '1–9. alana geç', keys: ['Alt+1…9'] },
      { label: 'Yeni gizli alan', keys: ['Ctrl+Shift+N'] },
      { label: 'Kenar çubuğunu daralt veya genişlet', keys: ['Alt+S', 'Ctrl+Shift+B'] },
      { label: 'Adres çubuğu', keys: ['Ctrl+L'] },
      { label: 'Komut paleti', keys: ['Ctrl+K', 'Ctrl+Shift+P'] },
    ],
  },
  {
    title: 'Sayfa',
    items: [
      { label: 'Geri', keys: ['Alt+Sol ok'] },
      { label: 'İleri', keys: ['Alt+Sağ ok'] },
      { label: 'Yenile', keys: ['Ctrl+R', 'F5'] },
      { label: 'Önbelleği atlayarak yenile', keys: ['Ctrl+Shift+R', 'Ctrl+F5'] },
      { label: 'Sayfada bul', keys: ['Ctrl+F'] },
      { label: 'Yakınlaştır, uzaklaştır, sıfırla', keys: ['Ctrl++', 'Ctrl+-', 'Ctrl+0'] },
      { label: 'Yazdır', keys: ['Ctrl+P'] },
      { label: 'Geliştirici araçları', keys: ['F12', 'Ctrl+Shift+I'] },
    ],
  },
  {
    title: 'Kayıtlar',
    items: [
      { label: 'Yer imi ekle veya kaldır', keys: ['Ctrl+D'] },
      { label: 'Yer imleri', keys: ['Ctrl+Shift+O'] },
      { label: 'Geçmiş', keys: ['Ctrl+H'] },
      { label: 'İndirilenler', keys: ['Ctrl+J'] },
    ],
  },
];

export const ShortcutsSection: React.FC = () => {
  const { settings, update } = useSettings();
  return (
    <>
      <SettingGroup title="Klavye kısayolları">
        <SettingRow
          title="Ctrl+K kısayolunu sayfalara bırak"
          desc="Google Docs, Gmail ve Notion bu kısayolla bağlantı ekler. Komut paleti Ctrl+Shift+P ile yine açılır."
          keywords="komut paleti"
        >
          <Switch
            checked={settings.leaveCtrlKToPages}
            label="Ctrl+K kısayolunu sayfalara bırak"
            onChange={(leaveCtrlKToPages) => update({ leaveCtrlKToPages })}
          />
        </SettingRow>
      </SettingGroup>
      {SHORTCUTS.map(({ title, items }) => (
        <SettingGroup key={title} title={title}>
          {items.map(({ label, keys }) => (
            <SettingRow key={label} title={label} keywords={`klavye kısayolu ${keys.join(' ')}`}>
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
  const { runExclusive, busy, onToast } = useSettings();
  return (
    <SettingGroup title="Ayarları sıfırla">
      <SettingRow
        title="Varsayılan ayarlara dön"
        desc="Sekmeler, alanlar, temalar, yer imleri, geçmiş ve şifreler değişmez."
        keywords="reset fabrika temizle"
      >
        <button
          type="button"
          className="btn sm"
          disabled={busy}
          onClick={() =>
            void runExclusive('Ayarlar sıfırlanamadı.', async () => {
              if (await window.orbit.resetSettings()) onToast('Ayarlar varsayılana döndürüldü.');
            })
          }
        >
          Sıfırla…
        </button>
      </SettingRow>
    </SettingGroup>
  );
};

export const AboutSection: React.FC<{ info: AppInfo | null }> = ({ info }) => (
  <SettingGroup title="Orbit hakkında">
    <SettingRow title="Orbit Browser" keywords="sürüm version hakkında">
      <span className="st-value">{info?.version}</span>
    </SettingRow>
    <SettingRow title="Chromium" desc="Sayfaları görüntüleyen motor." keywords="sürüm version chrome">
      <span className="st-value">{info?.chromium}</span>
    </SettingRow>
    <SettingRow title="Electron" keywords="sürüm version">
      <span className="st-value">{info?.electron}</span>
    </SettingRow>
  </SettingGroup>
);
