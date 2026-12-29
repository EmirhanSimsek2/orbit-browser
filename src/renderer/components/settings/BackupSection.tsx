import React, { useEffect, useState } from 'react';
import { Camera, Download, FolderOpen, RotateCcw, Trash2, Upload } from 'lucide-react';
import type { MessageKey } from '../../../shared/i18n';
import type { SnapshotMeta } from '../../../shared/types';
import { useI18n } from '../../i18n';
import { bookmarkImportText } from '../../labels';
import { SettingGroup, SettingRow, useIsSearching, useSettings } from './parts';

const REASON_KEYS: Record<string, MessageKey> = {
  initial: 'settings.backup.reason.initial',
  startup: 'settings.backup.reason.startup',
  hourly: 'settings.backup.reason.hourly',
  manual: 'settings.backup.reason.manual',
  'before-delete-workspace': 'settings.backup.reason.beforeDelete',
  'before-restore': 'settings.backup.reason.beforeRestore',
  'before-import': 'settings.backup.reason.beforeImport',
};

type BookmarkBrowser = 'chrome' | 'edge' | 'brave';

/** The Turkish ablative suffix follows the brand's pronunciation, so it cannot be derived from the label. */
const TR_IMPORT_LABELS: Record<BookmarkBrowser, string> = {
  chrome: "Chrome'dan",
  edge: "Edge'den",
  brave: "Brave'den",
};

const EN_IMPORT_BRANDS: Record<BookmarkBrowser, string> = {
  chrome: 'Chrome',
  edge: 'Edge',
  brave: 'Brave',
};

const SHOWN_AT_FIRST = 6;

export const BackupSection: React.FC = () => {
  const { lang, locale, t } = useI18n();
  const { run, runExclusive, busy, setError, onToast } = useSettings();
  const searching = useIsSearching();
  const [snapshots, setSnapshots] = useState<SnapshotMeta[] | null>(null); // null until the list is read
  const [showAll, setShowAll] = useState(false);
  const [browsers, setBrowsers] = useState<Array<{ id: BookmarkBrowser; label: string }>>([]);

  const formatDate = (timestamp: number) =>
    new Date(timestamp).toLocaleString(locale, {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

  const refresh = async () => setSnapshots(await window.orbit.listSnapshots());

  useEffect(() => {
    void run(t('settings.backup.listErr'), refresh);
    // Without this list only the buttons per browser are missing; importing from a file still works
    void window.orbit
      .getDetectedBookmarkSources()
      .then(setBrowsers)
      .catch(() => undefined);
  }, [run, t]);

  const takeSnapshot = () =>
    void runExclusive(t('settings.backup.createErr'), async () => {
      const snap = await window.orbit.createSnapshot('manual');
      if (snap) onToast(t('settings.backup.createdToast'));
      else setError(t('settings.backup.createErr'));
      await refresh();
    });

  const restore = (snap: SnapshotMeta) =>
    void runExclusive(t('settings.backup.restoreErr'), async () => {
      const res = await window.orbit.restoreSnapshot(snap.filename);
      if (res.ok) {
        onToast(t('settings.backup.restoredToast'));
        await refresh();
      } else if (res.error) {
        setError(t('settings.backup.restoreErrDetail', { error: res.error }));
      }
    });

  const remove = (snap: SnapshotMeta) =>
    void runExclusive(t('settings.backup.deleteErr'), async () => {
      const res = await window.orbit.deleteSnapshot(snap.filename);
      if (res.ok) onToast(t('settings.backup.deletedToast'));
      else if (res.error) setError(t('settings.backup.deleteErrDetail', { error: res.error }));
      await refresh();
    });

  const exportFile = () =>
    void runExclusive(t('settings.backup.exportErr'), async () => {
      const res = await window.orbit.exportBackupToFile();
      if (res.ok) onToast(t('settings.backup.exportedToast'));
      else if (res.error) setError(t('settings.backup.exportErrDetail', { error: res.error }));
    });

  const importFile = () =>
    void runExclusive(t('settings.backup.importErr'), async () => {
      const res = await window.orbit.importBackupFromFile();
      if (res.ok) {
        onToast(t('settings.backup.importedToast'));
        await refresh();
      } else if (res.error) {
        setError(t('settings.backup.importErrDetail', { error: res.error }));
      }
    });

  const importBookmarks = (source: 'file' | BookmarkBrowser) =>
    void runExclusive(t('drawer.importBmErr'), async () => {
      const res = await window.orbit.importBookmarks(source);
      if (res.ok) onToast(bookmarkImportText(res, lang));
      else if (res.error) setError(t('settings.backup.bmImportErrDetail', { error: res.error }));
    });

  const count = snapshots?.length ?? 0;
  const shown = showAll ? snapshots : snapshots?.slice(0, SHOWN_AT_FIRST);

  return (
    <>
      <SettingGroup title={t('settings.backup.groupBackups')}>
        <SettingRow
          title={t('settings.backup.autoTitle')}
          desc={t('settings.backup.autoDesc')}
          keywords={t('settings.backup.autoKw')}
        >
          <button type="button" className="btn primary sm" disabled={busy} onClick={takeSnapshot}>
            <Camera size={13} /> {t('settings.backup.takeNowBtn')}
          </button>
        </SettingRow>
        <SettingRow
          title={count > 0 ? t('settings.backup.savedTitleCount', { count }) : t('settings.backup.savedTitle')}
          desc={snapshots && count === 0 ? t('settings.backup.emptyDesc') : undefined}
          keywords={t('settings.backup.savedKw')}
          below={
            !searching && count > 0 && (
              <>
                <ul className="st-list">
                  {shown?.map((snap) => {
                    const reasonKey = REASON_KEYS[snap.reason];
                    const dateText = formatDate(snap.timestamp);
                    return (
                      <li key={snap.filename}>
                        <span className="st-list-text">
                          <span>
                            {dateText}
                            {snap.pinned && <span className="snapshot-pin">{t('settings.backup.protected')}</span>}
                          </span>
                          <span className="st-list-note">
                            {t('settings.backup.snapMeta', {
                              reason: reasonKey ? t(reasonKey) : snap.reason,
                              workspaces: snap.workspaceCount,
                              tabs: snap.tabCount,
                            })}
                          </span>
                        </span>
                        <button type="button" className="btn sm" disabled={busy} onClick={() => restore(snap)}>
                          <RotateCcw size={12} /> {t('settings.backup.restoreBtn')}
                        </button>
                        <button
                          type="button"
                          className="micro-btn"
                          disabled={busy}
                          aria-label={t('settings.backup.deleteAria', { date: dateText })}
                          title={t('settings.backup.deleteTitle')}
                          onClick={() => remove(snap)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </li>
                    );
                  })}
                </ul>
                {count > SHOWN_AT_FIRST && (
                  <button type="button" className="st-more" onClick={() => setShowAll((v) => !v)}>
                    {showAll ? t('settings.backup.showLess') : t('settings.backup.showAll', { count })}
                  </button>
                )}
              </>
            )
          }
        />
      </SettingGroup>

      <SettingGroup title={t('settings.backup.groupTransfer')}>
        <SettingRow
          title={t('settings.backup.importBmTitle')}
          desc={t('settings.backup.importBmDesc')}
          keywords={t('settings.backup.importBmKw')}
        >
          {browsers.map(({ id, label }) => (
            <button key={id} type="button" className="btn sm" disabled={busy} onClick={() => importBookmarks(id)}>
              {lang === 'tr'
                ? (TR_IMPORT_LABELS[id] ?? label)
                : t('settings.backup.importFromBrowser', { browser: EN_IMPORT_BRANDS[id] ?? label })}
            </button>
          ))}
          <button type="button" className="btn sm" disabled={busy} onClick={() => importBookmarks('file')}>
            {t('settings.backup.fromFileBtn')}
          </button>
        </SettingRow>
        <SettingRow
          title={t('settings.backup.fileTitle')}
          desc={t('settings.backup.fileDesc')}
          keywords={t('settings.backup.fileKw')}
        >
          <button type="button" className="btn sm" disabled={busy} onClick={exportFile}>
            <Download size={13} /> {t('settings.backup.exportBtn')}
          </button>
          <button type="button" className="btn sm" disabled={busy} onClick={importFile}>
            <Upload size={13} /> {t('settings.backup.importBtn')}
          </button>
        </SettingRow>
        <SettingRow
          title={t('settings.backup.dataDirTitle')}
          desc={t('settings.backup.dataDirDesc')}
          keywords={t('settings.backup.dataDirKw')}
        >
          <button
            type="button"
            className="btn sm"
            onClick={() => void run(t('settings.backup.openDirErr'), () => window.orbit.openBackupFolder())}
          >
            <FolderOpen size={13} /> {t('settings.backup.openDirBtn')}
          </button>
        </SettingRow>
      </SettingGroup>
    </>
  );
};
