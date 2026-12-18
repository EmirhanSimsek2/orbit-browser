import React, { useEffect, useState } from 'react';
import {
  Bookmark,
  Camera,
  Cpu,
  Download,
  FolderOpen,
  History,
  RotateCcw,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import type { BrowserSettings, SearchEngineId, SnapshotMeta } from '../../shared/types';

interface BackupSettingsModalProps {
  settings: BrowserSettings;
  onClose: () => void;
  onToast: (msg: string) => void;
}

const REASON_LABELS: Record<string, string> = {
  initial: 'İlk Kurulum',
  startup: 'Başlangıç',
  hourly: 'Saatlik Otomatik',
  manual: 'Manuel Yedek',
  'workspace-created': 'Yeni Workspace',
  'before-delete-workspace': 'Silme Öncesi Koruması',
  'before-restore': 'Geri Yükleme Öncesi',
  'before-import': 'İçe Aktarma Öncesi',
};

export const BackupSettingsModal: React.FC<BackupSettingsModalProps> = ({
  settings,
  onClose,
  onToast,
}) => {
  const [tab, setTab] = useState<'backup' | 'performance'>('backup');
  const [snapshots, setSnapshots] = useState<SnapshotMeta[]>([]);
  const [detectedBrowsers, setDetectedBrowsers] = useState<
    Array<{ id: 'chrome' | 'edge' | 'brave'; label: string }>
  >([]);

  const refreshSnapshots = async () => {
    const list = await window.orbit.listSnapshots();
    setSnapshots(list);
  };

  useEffect(() => {
    void refreshSnapshots();
    void window.orbit.getDetectedBookmarkSources().then((list) => setDetectedBrowsers(list));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleManualSnapshot = async () => {
    const snap = await window.orbit.createSnapshot('manual');
    await refreshSnapshots();
    onToast(snap ? 'Anlık yedek oluşturuldu.' : 'Yedek oluşturulamadı.');
  };

  const handleRestore = async (snap: SnapshotMeta) => {
    const ok = await window.orbit.restoreSnapshot(snap.filename);
    if (ok) {
      await refreshSnapshots();
      onToast('Seçilen yedek geri yüklendi.');
    }
  };

  const handleExport = async () => {
    const res = await window.orbit.exportBackupToFile();
    if (res.ok) {
      onToast('Workspace ve tema şablonları JSON olarak dışa aktarıldı.');
    }
  };

  const handleImport = async () => {
    const res = await window.orbit.importBackupFromFile();
    if (res.ok) {
      await refreshSnapshots();
      onToast('Yedek başarıyla içe aktarıldı.');
    } else if (res.error) {
      onToast(`Hata: ${res.error}`);
    }
  };

  const handleImportBookmarks = async (source: 'file' | 'chrome' | 'edge' | 'brave') => {
    const res = await window.orbit.importBookmarks(source);
    if (res.ok) {
      onToast(
        res.limitReached
          ? `${res.added} yer imi içe aktarıldı, ${res.skipped} atlandı (maksimum yer imi sınırına ulaşıldı).`
          : `${res.added} yer imi içe aktarıldı (${res.skipped} atlandı).`
      );
    } else if (res.error) {
      onToast(`Hata: ${res.error}`);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal-card" style={{ maxWidth: 640 }} onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>
            <ShieldCheck size={17} style={{ color: 'var(--accent)' }} />
            Yedekleme & Tarayıcı Ayarları
          </h2>
          <button className="micro-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-tabs">
          <button
            className={`modal-tab ${tab === 'backup' ? 'active' : ''}`}
            onClick={() => setTab('backup')}
          >
            <History size={14} /> Kayıp Korumalı Yedekler ({snapshots.length})
          </button>
          <button
            className={`modal-tab ${tab === 'performance' ? 'active' : ''}`}
            onClick={() => setTab('performance')}
          >
            <Cpu size={14} /> RAM & Gizlilik
          </button>
        </div>

        <div className="modal-body">
          {tab === 'backup' ? (
            <>
              <div className="setting-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 12 }}>
                <div>
                  <div className="setting-title">Katmanlı Kayıp Koruması</div>
                  <div className="setting-desc">
                    Veriler atomik olarak kaydedilir; değişiklik olduğunda saatlik otomatik yedek alınır (24 son yedek + 14 günlük + korumalı silme öncesi yedekleri). Bozuk dosyalar karantinaya alınır.
                  </div>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  <button className="btn primary sm" onClick={() => void handleManualSnapshot()}>
                    <Camera size={13} /> Şimdi Yedek Al
                  </button>
                  <button className="btn sm" onClick={() => void handleExport()}>
                    <Download size={13} /> JSON Dışa Aktar
                  </button>
                  <button className="btn sm" onClick={() => void handleImport()}>
                    <Upload size={13} /> JSON İçe Aktar
                  </button>
                  <button className="btn sm" onClick={() => void window.orbit.openBackupFolder()}>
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
                      onClick={() => void handleImportBookmarks(src.id)}
                    >
                      <Bookmark size={12} /> {src.label}'dan Aktar
                    </button>
                  ))}
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => void handleImportBookmarks('file')}
                  >
                    <Upload size={12} /> HTML / JSON Dosyasından Aktar...
                  </button>
                </div>
              </div>

              <div className="snapshot-list">
                {snapshots.map((snap) => (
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
                        {snap.workspaceCount} workspace · {snap.tabCount} sekme ·{' '}
                        {Math.max(1, Math.round(snap.sizeBytes / 1024))} KB
                      </div>
                    </div>
                    <button className="btn sm" onClick={() => void handleRestore(snap)}>
                      <RotateCcw size={12} /> Geri Yükle
                    </button>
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
                  onChange={(e) =>
                    void window.orbit.updateSettings({ autoSleepMinutes: Number(e.target.value) })
                  }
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
                  <div className="setting-title">Workspace değiştirince eski alanı uyut</div>
                  <div className="setting-desc">
                    Başka bir alana geçtiğinizde ayrıldığınız alandaki pasif (sabitlenmemiş) sekmeleri hemen uyutur.
                  </div>
                </div>
                <button
                  type="button"
                  className={`switch ${settings.sleepOnWorkspaceSwitch ? 'on' : ''}`}
                  onClick={() =>
                    void window.orbit.updateSettings({
                      sleepOnWorkspaceSwitch: !settings.sleepOnWorkspaceSwitch,
                    })
                  }
                />
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-title">Yerleşik reklam ve izleyici engelleyici</div>
                  <div className="setting-desc">
                    Chromium URL filtresi ile reklam ve izleyici isteklerini ağ seviyesinde keser. Alt çubuktaki kalkanla site bazlı duraklatabilirsiniz.
                  </div>
                </div>
                <button
                  type="button"
                  className={`switch ${settings.adBlockerEnabled ? 'on' : ''}`}
                  onClick={() =>
                    void window.orbit.updateSettings({
                      adBlockerEnabled: !settings.adBlockerEnabled,
                    })
                  }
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
                          title="İstisnayı kaldır"
                          onClick={() => void window.orbit.toggleAdblockSite(host)}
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
                <button
                  type="button"
                  className={`switch ${settings.sidebarAutoHide ? 'on' : ''}`}
                  onClick={() =>
                    void window.orbit.updateSettings({
                      sidebarAutoHide: !settings.sidebarAutoHide,
                    })
                  }
                />
              </div>

              <div className="setting-row">
                <div>
                  <div className="setting-title">Canlı arama önerileri</div>
                  <div className="setting-desc">
                    Adres çubuğu ve Yeni Sekmede yazarken seçili arama motorundan anlık öneriler getirir (URL'ler gönderilmez).
                  </div>
                </div>
                <button
                  type="button"
                  className={`switch ${settings.searchSuggestionsEnabled ? 'on' : ''}`}
                  onClick={() =>
                    void window.orbit.updateSettings({
                      searchSuggestionsEnabled: !settings.searchSuggestionsEnabled,
                    })
                  }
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
                  onChange={(e) =>
                    void window.orbit.updateSettings({
                      searchEngine: e.target.value as SearchEngineId,
                    })
                  }
                >
                  <option value="google">Google</option>
                  <option value="duckduckgo">DuckDuckGo</option>
                  <option value="bing">Bing</option>
                  <option value="perplexity">Perplexity</option>
                </select>
              </div>
            </>
          )}
        </div>

        <div className="modal-foot">
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--muted)' }}>
            Orbit Browser · Ctrl+K Komut Paleti · Ctrl+L Omnibar · Alt+S Kenar Çubuğu · Alt+1..9 Workspace
          </span>
          <button className="btn primary" onClick={onClose}>
            Tamam
          </button>
        </div>
      </div>
    </div>
  );
};
