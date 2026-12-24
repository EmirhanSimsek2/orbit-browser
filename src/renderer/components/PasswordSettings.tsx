import React, { useEffect, useState } from 'react';
import { Copy, Trash2, X } from 'lucide-react';
import type { PasswordCopyResult, PasswordSummary } from '../../shared/types';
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

/** The "Şifreler" tab of the settings: saved logins and the sites that never ask. */
export const PasswordSettings: React.FC<PasswordSettingsProps> = ({
  savePasswords,
  onSavePasswordsChange,
  run,
  onToast,
}) => {
  const [data, setData] = useState<{ entries: PasswordSummary[]; neverOrigins: string[] } | null>(null);
  const [copying, setCopying] = useState(false);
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

  const entries = [...(data?.entries ?? [])].sort(
    (a, b) => a.origin.localeCompare(b.origin) || a.username.localeCompare(b.username, 'tr')
  );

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

      <div className="snapshot-list">
        {data && entries.length === 0 && <div className="setting-desc">Henüz kayıtlı şifre yok.</div>}
        {entries.map((entry) => (
          <div key={entry.id} className="snapshot-row">
            <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
              <div className="setting-title">{entry.origin.replace(/^https:\/\//, '')}</div>
              <div className="setting-desc">{entry.username || 'Kullanıcı adı yok'}</div>
            </div>
            <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                className="btn sm"
                disabled={copying}
                title="Windows PIN'i veya parmak izi ister"
                aria-label={`${entry.origin} şifresini kopyala`}
                onClick={() => void copy(entry)}
              >
                <Copy size={12} /> Kopyala
              </button>
              <button
                type="button"
                className="btn sm danger"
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
