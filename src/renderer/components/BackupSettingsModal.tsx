import React, { useEffect, useState } from 'react';
import {
  Bookmark,
  Camera,
  Cpu,
  Download,
  FolderOpen,
  History,
  KeyRound,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  BrowserSettings,
  DefaultBrowserStatus,
  SearchEngineId,
  SnapshotMeta,
} from '../../shared/types';
import { useActionRunner } from '../hooks';
import { ipcErrorText } from '../ipcError';
import { Dialog } from './Dialog';
import { PasswordSettings } from './PasswordSettings';
import { bookmarkImportText } from '../labels';
import { handleTabListKeys } from '../tabListKeys';
import { Switch } from './Switch';

export type SettingsTabId = 'backup' | 'performance' | 'passwords';

interface BackupSettingsModalProps {
  settings: BrowserSettings;
  initialTab?: SettingsTabId;
  onClose: () => void;
  onToast: (msg: string) => void;
}

const REASON_LABELS: Record<string, string> = {
  initial: 'İlk Kurulum',
  startup: 'Başlangıç',
  hourly: 'Saatlik Otomatik',
  manual: 'Manuel Yedek',
  'before-delete-workspace': 'Silme Öncesi Koruması',
  'before-restore': 'Geri Yükleme Öncesi',
  'before-import': 'İçe Aktarma Öncesi',
};

/** The Turkish ablative suffix follows the brand's pronunciation, so it cannot be derived from the label. */
const IMPORT_LABELS: Record<'chrome' | 'edge' | 'brave', string> = {
  chrome: "Google Chrome'dan Aktar",
  edge: "Microsoft Edge'den Aktar",
  brave: "Brave'den Aktar",
};

function defaultBrowserText({ registration, isDefault }: DefaultBrowserStatus): string {
  if (registration === 'stale') {
    return 'Orbit’in Windows kaydı bozuk veya eski; diğer uygulamalardaki bağlantılar Orbit’te açılmayabilir.';
  }
  if (registration === 'otherCopy') {
    return 'Windows kaydı başka bir Orbit kopyasını gösteriyor; Orbit’e gönderilen bağlantılar o kopyada açılır.';
  }
  return isDefault
    ? 'Orbit Browser şu anda Windows varsayılan tarayıcınız.'
    : 'Dış bağlantıları Orbit’te açmak için Windows Varsayılan Uygulamalar’dan Orbit Browser’ı seçin.';
}

export const BackupSettingsModal: React.FC<BackupSettingsModalProps> = ({
  settings,
  initialTab = 'backup',
  onClose,
  onToast,
}) => {
  const [tab, setTab] = useState<SettingsTabId>(initialTab);
  const [snapshots, setSnapshots] = useState<SnapshotMeta[] | null>(null); // null until the list is read
  const [detectedBrowsers, setDetectedBrowsers] = useState<
    Array<{ id: 'chrome' | 'edge' | 'brave'; label: string }>
  >([]);
  const [defaultBrowser, setDefaultBrowser] = useState<DefaultBrowserStatus | null>(null);

  const { error, setError, run } = useActionRunner();
  const [busy, setBusy] = useState(false);

  /** run() for actions that must not be started twice (they write files or open a native dialog). */
  const runExclusive = async (failure: string, action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    await run(failure, action);
    setBusy(false);
  };

  const refreshSnapshots = async () => setSnapshots(await window.orbit.listSnapshots());
  const refreshDefaultBrowser = () =>
    window.orbit
      .getDefaultBrowserStatus()
      .then((status) => setDefaultBrowser(status))
      .catch(() => undefined);

  useEffect(() => {
    void run('Yedek listesi okunamadı.', refreshSnapshots);
    void refreshDefaultBrowser();
    // Only hides the per-browser import buttons; importing from a file still works
    window.orbit
      .getDetectedBookmarkSources()
      .then((list) => setDetectedBrowsers(list))
      .catch((err) => setError(ipcErrorText('Yüklü tarayıcılar algılanamadı.', err)));
    const onFocus = () => void refreshDefaultBrowser();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  const updateSettings = (patch: Partial<BrowserSettings>) =>
    void run('Ayar kaydedilemedi.', () => window.orbit.updateSettings(patch));

  const handleSetDefaultBrowser = () =>
    runExclusive('Varsayılan tarayıcı ayarları açılamadı.', async () => {
      const res = await window.orbit.openDefaultBrowserSettings();
      setDefaultBrowser(res.status);
      if (res.ok) {
        onToast('Windows Varsayılan Uygulamalar penceresinden Orbit Browser’ı seçin.');
      } else if (res.error) {
        setError(`Varsayılan tarayıcı kaydı yapılamadı: ${res.error}`);
      }
    });

  const handleRepairDefaultBrowser = () =>
    runExclusive('Windows kaydı yenilenemedi.', async () => {
      const res = await window.orbit.repairDefaultBrowser();
      setDefaultBrowser(res.status);
      if (res.ok) onToast('Windows kaydı yenilendi.');
      else if (res.error) setError(`Windows kaydı yenilenemedi: ${res.error}`);
    });

  const handleManualSnapshot = () =>
    runExclusive('Yedek oluşturulamadı.', async () => {
      const snap = await window.orbit.createSnapshot('manual');
      if (snap) onToast('Anlık yedek oluşturuldu.');
      else setError('Yedek oluşturulamadı.');
      await refreshSnapshots();
    });

  const handleRestore = (snap: SnapshotMeta) =>
    runExclusive('Yedek geri yüklenemedi.', async () => {
      const res = await window.orbit.restoreSnapshot(snap.filename);
      if (res.ok) {
        onToast('Seçilen yedek geri yüklendi.');
        await refreshSnapshots();
      } else if (res.error) {
        setError(`Yedek geri yüklenemedi: ${res.error}`);
      }
    });

  const handleDelete = (snap: SnapshotMeta) =>
    runExclusive('Yedek silinemedi.', async () => {
      const res = await window.orbit.deleteSnapshot(snap.filename);
      if (res.ok) onToast('Yedek silindi.');
      else if (res.error) setError(`Yedek silinemedi: ${res.error}`);
      await refreshSnapshots();
    });

  const handleExport = () =>
    runExclusive('Dışa aktarılamadı.', async () => {
      const res = await window.orbit.exportBackupToFile();
      if (res.ok) onToast('Alanlar ve tema şablonları JSON olarak dışa aktarıldı.');
      else if (res.error) setError(`Dışa aktarılamadı: ${res.error}`);
    });

  const handleImport = () =>
    runExclusive('İçe aktarılamadı.', async () => {
      const res = await window.orbit.importBackupFromFile();
      if (res.ok) {
        onToast('Yedek başarıyla içe aktarıldı.');
        await refreshSnapshots();
      } else if (res.error) {
        setError(`İçe aktarılamadı: ${res.error}`);
      }
    });

  const handleImportBookmarks = (source: 'file' | 'chrome' | 'edge' | 'brave') =>
    runExclusive('Yer imleri içe aktarılamadı.', async () => {
      const res = await window.orbit.importBookmarks(source);
      if (res.ok) {
        onToast(bookmarkImportText(res));
      } else if (res.error) {
        setError(`Yer imleri içe aktarılamadı: ${res.error}`);
      }
    });

  return (
    <Dialog label="Yedekleme ve tarayıcı ayarları" cardStyle={{ maxWidth: 640 }} onClose={onClose}>
      <div className="modal-head">
        <h2>
          <ShieldCheck size={17} style={{ color: 'var(--accent)' }} />
          Yedekleme & Tarayıcı Ayarları
        </h2>
        <button type="button" className="micro-btn" aria-label="Ayarları kapat" title="Kapat (Esc)" onClick={onClose}>
          <X size={16} />
        </button>
      </div>

      <div className="modal-tabs" role="tablist" onKeyDown={(e) => handleTabListKeys(e, true)}>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'backup'}
          tabIndex={tab === 'backup' ? 0 : -1}
          className={`modal-tab ${tab === 'backup' ? 'active' : ''}`}
          onClick={() => setTab('backup')}
        >
          <History size={14} /> Kayıp Korumalı Yedekler {snapshots && ` (${snapshots.length})`}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'performance'}
          tabIndex={tab === 'performance' ? 0 : -1}
          className={`modal-tab ${tab === 'performance' ? 'active' : ''}`}
          onClick={() => setTab('performance')}
        >
          <Cpu size={14} /> RAM & Gizlilik
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'passwords'}
          tabIndex={tab === 'passwords' ? 0 : -1}
          className={`modal-tab ${tab === 'passwords' ? 'active' : ''}`}
          onClick={() => setTab('passwords')}
        >
          <KeyRound size={14} /> Şifreler
        </button>
      </div>

      {error && (
        <div className="modal-note" role="alert">
          {error}
        </div>
      )}

      <div className="modal-body">
        {tab === 'passwords' ? (
          <PasswordSettings
            savePasswords={settings.savePasswords}
            onSavePasswordsChange={(savePasswords) => updateSettings({ savePasswords })}
            run={run}
            onToast={onToast}
          />
        ) : tab === 'backup' ? (
          <>
            <div className="setting-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 12 }}>
              <div>
                <div className="setting-title">Katmanlı Kayıp Koruması</div>
                <div className="setting-desc">
                  Veriler atomik olarak kaydedilir; değişiklik olduğunda saatlik otomatik yedek alınır (24 son yedek + 14 günlük + korumalı silme öncesi yedekleri). Bozuk dosyalar karantinaya alınır.
                </div>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <button className="btn primary sm" disabled={busy} onClick={() => void handleManualSnapshot()}>
                  <Camera size={13} /> Şimdi Yedek Al
                </button>
                <button className="btn sm" disabled={busy} onClick={() => void handleExport()}>
                  <Download size={13} /> JSON Dışa Aktar
                </button>
                <button className="btn sm" disabled={busy} onClick={() => void handleImport()}>
                  <Upload size={13} /> JSON İçe Aktar
                </button>
                <button className="btn sm" onClick={() => void run('Yedek klasörü açılamadı.', () => window.orbit.openBackupFolder())}>
                  <FolderOpen size={13} /> Klasörü Aç
                </button>
              </div>
            </div>

            <div className="setting-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
              <div>
                <div className="setting-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Bookmark size={14} style={{ color: 'var(--accent)' }} />
                  Yer İmlerini İçe Aktar
                </div>
                <div className="setting-desc">
                  Diğer tarayıcılardan veya HTML/JSON yer imi dışa aktarım dosyalarından tek tıkla aktarın.
                </div>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {detectedBrowsers.map((src) => (
                  <button
                    key={src.id}
                    type="button"
                    className="btn sm"
                    disabled={busy}
                    onClick={() => void handleImportBookmarks(src.id)}
                  >
                    <Bookmark size={12} /> {IMPORT_LABELS[src.id] ?? src.label}
                  </button>
                ))}
                <button
                  type="button"
                  className="btn sm"
                  disabled={busy}
                  onClick={() => void handleImportBookmarks('file')}
                >
                  <Upload size={12} /> HTML / JSON Dosyasından Aktar...
                </button>
              </div>
            </div>

            <div className="snapshot-list">
              {snapshots?.length === 0 && (
                <div className="setting-desc">Henüz yedek yok. "Şimdi Yedek Al" ile ilk yedeği oluşturabilirsiniz.</div>
              )}
              {snapshots?.map((snap) => (
                <div key={snap.filename} className="snapshot-row">
                  <div>
                    <div className="setting-title">
                      {new Date(snap.timestamp).toLocaleString('tr-TR')} ·{' '}
                      <span style={{ color: 'var(--accent)' }}>
                        {REASON_LABELS[snap.reason] || snap.reason}
                      </span>
                      {snap.pinned && <span className="snapshot-pin">Korumalı</span>}
                    </div>
                    <div className="setting-desc">
                      {snap.workspaceCount} alan · {snap.tabCount} sekme ·{' '}
                      {Math.max(1, Math.round(snap.sizeBytes / 1024))} KB
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                    <button className="btn sm" disabled={busy} onClick={() => void handleRestore(snap)}>
                      <RotateCcw size={12} /> Geri Yükle
                    </button>
                    <button
                      className="btn sm danger"
                      disabled={busy}
                      aria-label={`${new Date(snap.timestamp).toLocaleString('tr-TR')} tarihli yedeği sil`}
                      onClick={() => void handleDelete(snap)}
                    >
                      <Trash2 size={12} /> Sil
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : (
          <>
            <div className="setting-row">
              <div>
                <div className="setting-title">Otomatik sekme uyutma (RAM tasarrufu)</div>
                <div className="setting-desc">
                  Sabit sekmeler, ses çalanlar ve aktif kamera/mikrofon sekmeleri hariç pasif sekmeler uyutulur; geri/ileri geçmişi korunur.
                </div>
              </div>
              <select
                className="select-input"
                value={settings.autoSleepMinutes}
                aria-label="Otomatik sekme uyutma süresi"
                onChange={(e) => updateSettings({ autoSleepMinutes: Number(e.target.value) })}
              >
                <option value={5}>5 dakika</option>
                <option value={15}>15 dakika</option>
                <option value={30}>30 dakika</option>
                <option value={60}>60 dakika</option>
                <option value={0}>Kapalı</option>
              </select>
            </div>

            <div className="setting-row">
              <div>
                <div className="setting-title">Alan değiştirince eski alanı uyut</div>
                <div className="setting-desc">
                  Başka bir alana geçtiğinizde ayrıldığınız alandaki pasif (sabitlenmemiş) sekmeleri hemen uyutur.
                </div>
              </div>
              <Switch
                checked={settings.sleepOnWorkspaceSwitch}
                label="Alan değiştirince eski alanı uyut"
                onChange={(sleepOnWorkspaceSwitch) => updateSettings({ sleepOnWorkspaceSwitch })}
              />
            </div>

            <div className="setting-row">
              <div>
                <div className="setting-title">Yerleşik reklam ve izleyici engelleyici</div>
                <div className="setting-desc">
                  Chromium URL filtresi ile reklam ve izleyici isteklerini ağ seviyesinde keser. Alt çubuktaki kalkanla site bazlı duraklatabilirsiniz.
                </div>
              </div>
              <Switch
                checked={settings.adBlockerEnabled}
                label="Yerleşik reklam ve izleyici engelleyici"
                onChange={(adBlockerEnabled) => updateSettings({ adBlockerEnabled })}
              />
            </div>

            {settings.adBlockAllowlist.length > 0 && (
              <div className="setting-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
                <div className="setting-title">Reklam Engelleyici İstisna Siteleri</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {settings.adBlockAllowlist.map((host) => (
                    <span key={host} className="template-chip">
                      <span>{host}</span>
                      <button
                        type="button"
                        className="del"
                        aria-label={`${host} istisnasını kaldır`}
                        title="İstisnayı kaldır"
                        onClick={() =>
                          void run('İstisna kaldırılamadı.', () => window.orbit.toggleAdblockSite(host))
                        }
                      >
                        <X size={11} />
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="setting-row">
              <div>
                <div className="setting-title">Otomatik gizlenen kenar çubuğu (Odak Modu)</div>
                <div className="setting-desc">
                  Açıkken kenar çubuğu gizlenir ve tüm genişlik web sayfasına kalır; fareyi sol kenara yaklaştırınca açılır.
                </div>
              </div>
              <Switch
                checked={settings.sidebarAutoHide}
                label="Otomatik gizlenen kenar çubuğu"
                onChange={(sidebarAutoHide) => updateSettings({ sidebarAutoHide })}
              />
            </div>

            <div className="setting-row">
              <div>
                <div className="setting-title">Ctrl+K'yi web sayfalarına bırak</div>
                <div className="setting-desc">
                  Google Docs, Gmail ve Notion bu kısayolu bağlantı eklemek için kullanır. Komut Paleti Ctrl+Shift+P ile her zaman açılır.
                </div>
              </div>
              <Switch
                checked={settings.leaveCtrlKToPages}
                label="Ctrl+K'yi web sayfalarına bırak"
                onChange={(leaveCtrlKToPages) => updateSettings({ leaveCtrlKToPages })}
              />
            </div>

            <div className="setting-row">
              <div>
                <div className="setting-title">Canlı arama önerileri</div>
                <div className="setting-desc">
                  Adres çubuğu ve Yeni Sekmede yazarken seçili arama motorundan anlık öneriler getirir (URL'ler gönderilmez).
                </div>
              </div>
              <Switch
                checked={settings.searchSuggestionsEnabled}
                label="Canlı arama önerileri"
                onChange={(searchSuggestionsEnabled) => updateSettings({ searchSuggestionsEnabled })}
              />
            </div>

            <div className="setting-row">
              <div>
                <div className="setting-title">Varsayılan arama motoru</div>
                <div className="setting-desc">Adres çubuğunda arama yaparken kullanılır.</div>
              </div>
              <select
                className="select-input"
                value={settings.searchEngine}
                aria-label="Varsayılan arama motoru"
                onChange={(e) => updateSettings({ searchEngine: e.target.value as SearchEngineId })}
              >
                <option value="google">Google</option>
                <option value="duckduckgo">DuckDuckGo</option>
                <option value="bing">Bing</option>
                <option value="perplexity">Perplexity</option>
              </select>
            </div>

            {defaultBrowser?.supported && (
              <div className="setting-row">
                <div>
                  <div className="setting-title">Varsayılan tarayıcı</div>
                  <div className="setting-desc">
                    {defaultBrowserText(defaultBrowser)}
                  </div>
                </div>
                {defaultBrowser.registration === 'stale' || defaultBrowser.registration === 'otherCopy' ? (
                  <button
                    type="button"
                    className="btn primary"
                    disabled={busy}
                    onClick={handleRepairDefaultBrowser}
                  >
                    {defaultBrowser.registration === 'stale' ? 'Kaydı Onar' : 'Bu Kopyayı Kullan'}
                  </button>
                ) : (
                  <button
                    type="button"
                    className={defaultBrowser.isDefault ? 'btn' : 'btn primary'}
                    disabled={busy}
                    onClick={handleSetDefaultBrowser}
                  >
                    {defaultBrowser.isDefault ? 'Varsayılan (Ayarları Aç)' : 'Varsayılan Tarayıcı Yap'}
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>

      <div className="modal-foot">
        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--muted)' }}>
          Orbit Browser · Ctrl+K Komut Paleti · Ctrl+L Adres Çubuğu · Alt+S Kenar Çubuğu · Alt+1..9 Alanlar
        </span>
        <button type="button" className="btn primary" onClick={onClose}>
          Tamam
        </button>
      </div>
    </Dialog>
  );
};
