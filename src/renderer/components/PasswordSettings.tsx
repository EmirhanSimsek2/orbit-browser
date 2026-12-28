import React, { useEffect, useState } from 'react';
import { Copy, Trash2, Upload, X } from 'lucide-react';
import type { PasswordCopyResult, PasswordSummary } from '../../shared/types';
import { passwordImportText } from '../labels';
import { Switch } from './Switch';

const COPY_ERRORS: Partial<Record<PasswordCopyResult, string>> = {
  unavailable:
    'Windows Hello kurulu değil. Windows Ayarları > Hesaplar > Oturum açma seçenekleri bölümünden bir PIN ekleyin.',
  failed: 'Windows doğrulaması yapılamadı.',
  undecryptable: 'Windows bu şifreyi çözemedi. Silip yeniden kaydedin.',
};

interface PasswordSettingsProps {
  savePasswords: boolean;
  onSavePasswordsChange: (on: boolean) => void;
  /** Runs an action and shows its failure in the dialog. */
  run: (failure: string, action: () => Promise<unknown>) => Promise<void>;
  onToast: (msg: string) => void;
}

/** The "Şifreler" tab of the settings: saved logins, CSV import, and the sites that never ask. */
export const PasswordSettings: React.FC<PasswordSettingsProps> = ({
  savePasswords,
  onSavePasswordsChange,
  run,
  onToast,
}) => {
  const [data, setData] = useState<{ entries: PasswordSummary[]; neverOrigins: string[] } | null>(null);
  const [copying, setCopying] = useState(false);
  const [importing, setImporting] = useState(false);
  const [query, setQuery] = useState('');
  const refresh = async () => setData(await window.orbit.getPasswords());

  useEffect(() => {
    void run('Kayıtlı şifreler okunamadı.', refresh);
  }, []);

  const copy = async (entry: PasswordSummary) => {
    setCopying(true);
    await run('Şifre kopyalanamadı.', async () => {
      const result = await window.orbit.copyPassword(entry.id);
      if (COPY_ERRORS[result]) throw new Error(COPY_ERRORS[result]);
      if (result === 'copied') onToast('Şifre kopyalandı; 1 dakika sonra panodan silinir.');
    });
    setCopying(false);
  };

  const remove = (entry: PasswordSummary) =>
    run('Şifre silinemedi.', async () => {
      if (await window.orbit.deletePassword(entry.id)) onToast('Şifre silindi.');
      await refresh();
    });

  const allowSite = (origin: string) =>
    run('Site listeden çıkarılamadı.', async () => {
      if (!(await window.orbit.allowPasswordSite(origin))) throw new Error('Dosya yazılamadı.');
      await refresh();
    });

  const handleImport = async () => {
    if (importing) return;
    setImporting(true);
    await run('Şifreler içe aktarılamadı.', async () => {
      const res = await window.orbit.importPasswords();
      if (res.ok) {
        onToast(passwordImportText(res));
        await refresh();
      } else if (res.error) {
        throw new Error(res.error);
      }
    });
    setImporting(false);
  };

  const entries = [...(data?.entries ?? [])].sort(
    (a, b) => a.origin.localeCompare(b.origin) || a.username.localeCompare(b.username, 'tr')
  );
  const needle = query.trim().toLocaleLowerCase('tr');
  const visibleEntries = needle
    ? entries.filter(
        (e) =>
          e.origin.toLocaleLowerCase('tr').includes(needle) ||
          e.username.toLocaleLowerCase('tr').includes(needle)
      )
    : entries;

  return (
    <>
      <div className="setting-row">
        <div>
          <div className="setting-title">Şifreleri kaydetmeyi öner</div>
          <div className="setting-desc">
            Giriş yaptıktan sonra sayfanın üstünde sorar. Şifreler bu Windows hesabına bağlı olarak şifrelenir ve
            tüm alanlarda kullanılabilir. Gizli alanda kaydedilmez; yedeklere ve dışa aktarmaya girmez.
          </div>
        </div>
        <Switch checked={savePasswords} label="Şifreleri kaydetmeyi öner" onChange={onSavePasswordsChange} />
      </div>

      <div className="setting-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
        <div>
          <div className="setting-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Upload size={14} style={{ color: 'var(--accent)' }} />
            Diğer Tarayıcılardan Şifre Aktar
          </div>
          <div className="setting-desc">
            Chrome, Edge, Brave, Firefox, Safari ve şifre yöneticilerinden (Bitwarden, 1Password, KeePassXC) dışa
            aktarılan CSV dosyalarından aktarın. Yalnızca HTTPS ve yerel ağ adresleri içe aktarılır.
          </div>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <button
            type="button"
            className="btn sm"
            disabled={importing || copying}
            onClick={() => void handleImport()}
          >
            <Upload size={12} /> {importing ? 'Aktarılıyor...' : 'CSV Dosyasından Aktar...'}
          </button>
        </div>
        <details className="import-guide">
          <summary>Chrome ve diğer tarayıcılardan CSV nasıl dışa aktarılır?</summary>
          <ul>
            <li>
              <strong>Google Chrome:</strong> <code>chrome://password-manager/settings</code> &rarr; Şifreleri dışa aktar &rarr; Dosya indir
            </li>
            <li>
              <strong>Microsoft Edge:</strong> <code>edge://wallet/passwords</code> &rarr; &hellip; &rarr; Parolaları dışa aktar
            </li>
            <li>
              <strong>Brave:</strong> <code>brave://password-manager/settings</code> &rarr; Şifreleri dışa aktar &rarr; Dosya indir
            </li>
            <li>
              <strong>Firefox:</strong> <code>about:logins</code> &rarr; &hellip; &rarr; Parolaları Dışa Aktar
            </li>
          </ul>
          <div className="setting-desc">
            İçe aktarma tamamlandıktan sonra şifresiz CSV dosyasını bilgisayarınızdan silmeniz önerilir.
          </div>
        </details>
      </div>

      {entries.length > 0 && (
        <div className="password-list-head">
          <span className="setting-title">Kayıtlı Şifreler ({entries.length})</span>
          {entries.length > 5 && (
            <input
              type="search"
              className="text-input password-search"
              placeholder="Site veya kullanıcı adı ara..."
              aria-label="Kayıtlı şifrelerde ara"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}
        </div>
      )}

      <div className="snapshot-list">
        {data && entries.length === 0 && <div className="setting-desc">Henüz kayıtlı şifre yok.</div>}
        {data && entries.length > 0 && visibleEntries.length === 0 && (
          <div className="setting-desc">Aramayla eşleşen kayıtlı şifre yok.</div>
        )}
        {visibleEntries.map((entry) => (
          <div key={entry.id} className="snapshot-row">
            <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
              <div className="setting-title">{entry.origin.replace(/^https:\/\//, '')}</div>
              <div className="setting-desc">{entry.username || 'Kullanıcı adı yok'}</div>
            </div>
            <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                className="btn sm"
                disabled={copying || importing}
                title="Windows PIN'i veya parmak izi ister"
                aria-label={`${entry.origin} şifresini kopyala`}
                onClick={() => void copy(entry)}
              >
                <Copy size={12} /> Kopyala
              </button>
              <button
                type="button"
                className="btn sm danger"
                disabled={importing}
                aria-label={`${entry.origin} şifresini sil`}
                onClick={() => void remove(entry)}
              >
                <Trash2 size={12} /> Sil
              </button>
            </div>
          </div>
        ))}
      </div>

      {data && data.neverOrigins.length > 0 && (
        <div className="setting-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
          <div className="setting-title">Şifre Sorulmayan Siteler</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {data.neverOrigins.map((origin) => (
              <span key={origin} className="template-chip">
                <span>{origin.replace(/^https:\/\//, '')}</span>
                <button
                  type="button"
                  className="del"
                  aria-label={`${origin} için yeniden sor`}
                  title="Yeniden sor"
                  onClick={() => void allowSite(origin)}
                >
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
    </>
  );
};
