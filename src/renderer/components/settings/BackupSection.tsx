import React, { useEffect, useState } from 'react';
import { Camera, Download, FolderOpen, RotateCcw, Trash2, Upload } from 'lucide-react';
import type { SnapshotMeta } from '../../../shared/types';
import { bookmarkImportText } from '../../labels';
import { SettingGroup, SettingRow, useIsSearching, useSettings } from './parts';

const REASON_LABELS: Record<string, string> = {
  initial: 'İlk kurulum',
  startup: 'Açılışta alındı',
  hourly: 'Saatlik',
  manual: 'Elle alındı',
  'before-delete-workspace': 'Alan silinmeden önce',
  'before-restore': 'Geri yüklemeden önce',
  'before-import': 'İçe aktarmadan önce',
};

type BookmarkBrowser = 'chrome' | 'edge' | 'brave';

/** The Turkish ablative suffix follows the brand's pronunciation, so it cannot be derived from the label. */
const IMPORT_LABELS: Record<BookmarkBrowser, string> = {
  chrome: "Chrome'dan",
  edge: "Edge'den",
  brave: "Brave'den",
};

const SHOWN_AT_FIRST = 6;

const formatDate = (timestamp: number) =>
  new Date(timestamp).toLocaleString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export const BackupSection: React.FC = () => {
  const { run, runExclusive, busy, setError, onToast } = useSettings();
  const searching = useIsSearching();
  const [snapshots, setSnapshots] = useState<SnapshotMeta[] | null>(null); // null until the list is read
  const [showAll, setShowAll] = useState(false);
  const [browsers, setBrowsers] = useState<Array<{ id: BookmarkBrowser; label: string }>>([]);

  const refresh = async () => setSnapshots(await window.orbit.listSnapshots());

  useEffect(() => {
    void run('Yedek listesi okunamadı.', refresh);
    // Without this list only the buttons per browser are missing; importing from a file still works
    void window.orbit
      .getDetectedBookmarkSources()
      .then(setBrowsers)
      .catch(() => undefined);
  }, [run]);

  const takeSnapshot = () =>
    void runExclusive('Yedek oluşturulamadı.', async () => {
      const snap = await window.orbit.createSnapshot('manual');
      if (snap) onToast('Yedek alındı.');
      else setError('Yedek oluşturulamadı.');
      await refresh();
    });

  const restore = (snap: SnapshotMeta) =>
    void runExclusive('Yedek geri yüklenemedi.', async () => {
      const res = await window.orbit.restoreSnapshot(snap.filename);
      if (res.ok) {
        onToast('Yedek geri yüklendi.');
        await refresh();
      } else if (res.error) {
        setError(`Yedek geri yüklenemedi: ${res.error}`);
      }
    });

  const remove = (snap: SnapshotMeta) =>
    void runExclusive('Yedek silinemedi.', async () => {
      const res = await window.orbit.deleteSnapshot(snap.filename);
      if (res.ok) onToast('Yedek silindi.');
      else if (res.error) setError(`Yedek silinemedi: ${res.error}`);
      await refresh();
    });

  const exportFile = () =>
    void runExclusive('Dışa aktarılamadı.', async () => {
      const res = await window.orbit.exportBackupToFile();
      if (res.ok) onToast('Alanlar ve tema şablonları dışa aktarıldı.');
      else if (res.error) setError(`Dışa aktarılamadı: ${res.error}`);
    });

  const importFile = () =>
    void runExclusive('İçe aktarılamadı.', async () => {
      const res = await window.orbit.importBackupFromFile();
      if (res.ok) {
        onToast('Yedek içe aktarıldı.');
        await refresh();
      } else if (res.error) {
        setError(`İçe aktarılamadı: ${res.error}`);
      }
    });

  const importBookmarks = (source: 'file' | BookmarkBrowser) =>
    void runExclusive('Yer imleri içe aktarılamadı.', async () => {
      const res = await window.orbit.importBookmarks(source);
      if (res.ok) onToast(bookmarkImportText(res));
      else if (res.error) setError(`Yer imleri içe aktarılamadı: ${res.error}`);
    });

  const count = snapshots?.length ?? 0;
  const shown = showAll ? snapshots : snapshots?.slice(0, SHOWN_AT_FIRST);

  return (
    <>
      <SettingGroup title="Yedekler">
        <SettingRow
          title="Otomatik yedekleme açık"
          desc="Değişiklik oldukça saatte bir, ayrıca silme ve geri yükleme öncesinde yedek alınır. Son 24 yedek ile 14 günlük yedek saklanır. Şifreler yedeklere girmez."
          keywords="snapshot kayıp koruması şimdi yedek al backup"
        >
          <button type="button" className="btn primary sm" disabled={busy} onClick={takeSnapshot}>
            <Camera size={13} /> Şimdi yedek al
          </button>
        </SettingRow>
        <SettingRow
          title={count > 0 ? `Kayıtlı yedekler (${count})` : 'Kayıtlı yedekler'}
          desc={snapshots && count === 0 ? 'Henüz yedek yok. İlk yedeği “Şimdi yedek al” ile oluşturun.' : undefined}
          keywords="geri yükle restore snapshot sil"
          below={
            !searching && count > 0 && (
              <>
                <ul className="st-list">
                  {shown?.map((snap) => (
                    <li key={snap.filename}>
                      <span className="st-list-text">
                        <span>
                          {formatDate(snap.timestamp)}
                          {snap.pinned && <span className="snapshot-pin">Korumalı</span>}
                        </span>
                        <span className="st-list-note">
                          {REASON_LABELS[snap.reason] || snap.reason}, {snap.workspaceCount} alan, {snap.tabCount} sekme
                        </span>
                      </span>
                      <button type="button" className="btn sm" disabled={busy} onClick={() => restore(snap)}>
                        <RotateCcw size={12} /> Geri yükle
                      </button>
                      <button
                        type="button"
                        className="micro-btn"
                        disabled={busy}
                        aria-label={`${formatDate(snap.timestamp)} tarihli yedeği sil`}
                        title="Yedeği sil"
                        onClick={() => remove(snap)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </li>
                  ))}
                </ul>
                {count > SHOWN_AT_FIRST && (
                  <button type="button" className="st-more" onClick={() => setShowAll((v) => !v)}>
                    {showAll ? 'Daha az göster' : `Tümünü göster (${count})`}
                  </button>
                )}
              </>
            )
          }
        />
      </SettingGroup>

      <SettingGroup title="Aktarma">
        <SettingRow
          title="Yer imlerini içe aktar"
          desc="Yüklü tarayıcılardan veya bir HTML / JSON dosyasından."
          keywords="bookmark chrome edge brave taşı"
        >
          {browsers.map(({ id, label }) => (
            <button key={id} type="button" className="btn sm" disabled={busy} onClick={() => importBookmarks(id)}>
              {IMPORT_LABELS[id] ?? label}
            </button>
          ))}
          <button type="button" className="btn sm" disabled={busy} onClick={() => importBookmarks('file')}>
            Dosyadan…
          </button>
        </SettingRow>
        <SettingRow
          title="Orbit yedek dosyası"
          desc="Alanları, sekmeleri, yer imlerini ve temaları başka bir bilgisayara taşıyın."
          keywords="json dışa aktar içe aktar export import"
        >
          <button type="button" className="btn sm" disabled={busy} onClick={exportFile}>
            <Download size={13} /> Dışa aktar…
          </button>
          <button type="button" className="btn sm" disabled={busy} onClick={importFile}>
            <Upload size={13} /> İçe aktar…
          </button>
        </SettingRow>
        <SettingRow title="Veri klasörü" desc="Yedeklerin ve tarayıcı verilerinin durduğu klasör." keywords="aç dizin profil">
          <button
            type="button"
            className="btn sm"
            onClick={() => void run('Klasör açılamadı.', () => window.orbit.openBackupFolder())}
          >
            <FolderOpen size={13} /> Klasörü aç
          </button>
        </SettingRow>
      </SettingGroup>
    </>
  );
};
