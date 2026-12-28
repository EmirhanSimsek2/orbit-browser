import React, { useEffect, useRef, useState } from 'react';
import {
  Copy,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  PasswordCopyResult,
  PasswordExportResult,
  PasswordHealthReport,
  PasswordSummary,
  TotpCodeResult,
} from '../../shared/types';
import { matchesSearch } from '../../shared/text';
import { passwordImportText } from '../labels';
import { Switch } from './Switch';

function formatExportToast(res: PasswordExportResult, suffix: string): string {
  const warnings: string[] = [];
  if (res.skipped) warnings.push(`${res.skipped} çözülemeyen kayıt atlandı`);
  if (res.skippedTotp) warnings.push(`${res.skippedTotp} 2FA anahtarı çözülemedi`);
  if (res.skippedNotes) warnings.push(`${res.skippedNotes} not çözülemedi`);
  const base = `${res.count ?? 0} şifre ${suffix}`;
  return warnings.length > 0 ? `${base} (${warnings.join(', ')}).` : `${base}.`;
}

export function filterPasswordEntries(entries: PasswordSummary[], query: string): PasswordSummary[] {
  if (!query.trim()) return entries;
  return entries.filter((e) => matchesSearch(query, [e.origin, e.username]));
}

const COPY_ERRORS: Partial<Record<PasswordCopyResult, string>> = {
  unavailable:
    'Windows Hello kurulu değil. Windows Ayarları > Hesaplar > Oturum açma seçenekleri bölümünden bir PIN ekleyin.',
  failed: 'Windows doğrulaması yapılamadı.',
  undecryptable: 'Windows bu şifreyi çözemedi. Silip yeniden kaydedin.',
};

type ToolPanel = 'none' | 'editor' | 'generator' | 'audit' | 'transfer';

interface EditorState {
  id?: string;
  origin: string;
  username: string;
  password: string;
  note: string;
  totp: string;
  hasExistingNote?: boolean;
  noteLoaded?: boolean;
  hasExistingTotp?: boolean;
}

const EMPTY_EDITOR: EditorState = {
  origin: 'https://',
  username: '',
  password: '',
  note: '',
  totp: '',
};

interface PasswordSettingsProps {
  savePasswords: boolean;
  onSavePasswordsChange: (on: boolean) => void;
  /** Runs an action and shows its failure in the dialog. */
  run: (failure: string, action: () => Promise<unknown>) => Promise<void>;
  onToast: (msg: string) => void;
}

/** The "Şifreler" tab of the settings: saved logins, add/edit/reveal, generator, TOTP, audit, and import/export. */
export const PasswordSettings: React.FC<PasswordSettingsProps> = ({
  savePasswords,
  onSavePasswordsChange,
  run,
  onToast,
}) => {
  const [data, setData] = useState<{ entries: PasswordSummary[]; neverOrigins: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [panel, setPanel] = useState<ToolPanel>('none');

  // Add / Edit form state
  const [editor, setEditor] = useState<EditorState>(EMPTY_EDITOR);
  const [editorOpenSeq, setEditorOpenSeq] = useState(0);
  const editorFormRef = useRef<HTMLFormElement | null>(null);
  const editorOriginInputRef = useRef<HTMLInputElement | null>(null);
  const editorOpenerRef = useRef<HTMLElement | null>(null);
  const pendingFocusRestoreRef = useRef(false);

  // Short-lived Windows Hello reveal state (auto-hides after 15s)
  const [revealed, setRevealed] = useState<{ id: string; password: string; note?: string } | null>(null);

  // TOTP live code state
  const [activeTotp, setActiveTotp] = useState<{ id: string; data: TotpCodeResult } | null>(null);

  // Generator state
  const [genLength, setGenLength] = useState(20);
  const [genUpper, setGenUpper] = useState(true);
  const [genLower, setGenLower] = useState(true);
  const [genDigits, setGenDigits] = useState(true);
  const [genSymbols, setGenSymbols] = useState(true);
  const [genPreview, setGenPreview] = useState('');

  // Health audit state
  const [auditReport, setAuditReport] = useState<PasswordHealthReport | null>(null);
  const [auditHibp, setAuditHibp] = useState(false);

  // Encrypted backup passphrase state
  const [backupPassphrase, setBackupPassphrase] = useState('');

  const refresh = async () => setData(await window.orbit.getPasswords());

  useEffect(() => {
    void run('Kayıtlı şifreler okunamadı.', refresh);
  }, []);

  // Auto-hide revealed plaintext password after 15 seconds
  useEffect(() => {
    if (!revealed) return;
    const timer = window.setTimeout(() => setRevealed(null), 15_000);
    return () => window.clearTimeout(timer);
  }, [revealed]);

  // Live TOTP countdown while a 2FA code is open (never prompts Windows Hello; closes once verification expires)
  useEffect(() => {
    if (!activeTotp) return;
    const timer = window.setInterval(() => {
      setActiveTotp((prev) => {
        if (!prev) return null;
        if (prev.data.remainingSeconds <= 1) {
          void window.orbit
            .getPasswordTotp(prev.id, false)
            .then((res) => setActiveTotp(res.status === 'ok' && res.totp ? { id: prev.id, data: res.totp } : null))
            .catch(() => setActiveTotp(null));
          return prev;
        }
        return {
          id: prev.id,
          data: { ...prev.data, remainingSeconds: prev.data.remainingSeconds - 1 },
        };
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeTotp?.id]);

  // Populate initial preview when opening generator panel
  useEffect(() => {
    if (panel === 'generator' && !genPreview) {
      void window.orbit
        .generatePassword({
          length: genLength,
          uppercase: genUpper,
          lowercase: genLower,
          digits: genDigits,
          symbols: genSymbols,
        })
        .then(setGenPreview)
        .catch(() => {});
    }
  }, [panel]);

  const withBusy = async (failure: string, action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    await run(failure, action);
    setBusy(false);
  };

  // Scroll the add/edit form into view and focus its first field whenever it opens or switches entry
  useEffect(() => {
    if (panel !== 'editor' || editorOpenSeq === 0) return;
    editorFormRef.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    editorOriginInputRef.current?.focus();
  }, [panel, editorOpenSeq]);

  // Return focus to the opener button after closing or saving once buttons are re-enabled
  useEffect(() => {
    if (panel === 'editor' || busy || !pendingFocusRestoreRef.current) return;
    pendingFocusRestoreRef.current = false;
    const opener = editorOpenerRef.current;
    editorOpenerRef.current = null;
    if (opener?.isConnected) {
      opener.focus();
    }
  }, [panel, busy]);

  const togglePanel = (next: ToolPanel) => {
    pendingFocusRestoreRef.current = false;
    editorOpenerRef.current = null;
    setPanel((prev) => (prev === next ? 'none' : next));
  };

  const closeEditor = () => {
    pendingFocusRestoreRef.current = true;
    setPanel('none');
  };

  const openAddForm = (opener?: HTMLElement | null) => {
    pendingFocusRestoreRef.current = false;
    editorOpenerRef.current = opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setEditor(EMPTY_EDITOR);
    setPanel('editor');
    setEditorOpenSeq((n) => n + 1);
  };

  const openEditForm = (entry: PasswordSummary, opener?: HTMLElement | null) => {
    pendingFocusRestoreRef.current = false;
    editorOpenerRef.current = opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const isCurrentlyRevealed = revealed?.id === entry.id;
    setEditor({
      id: entry.id,
      origin: entry.origin,
      username: entry.username,
      password: '',
      note: isCurrentlyRevealed ? (revealed.note ?? '') : '',
      totp: '',
      hasExistingNote: Boolean(entry.hasNote),
      noteLoaded: isCurrentlyRevealed || !entry.hasNote,
      hasExistingTotp: Boolean(entry.hasTotp),
    });
    setPanel('editor');
    setEditorOpenSeq((n) => n + 1);
  };

  const handleSaveManual = (e: React.FormEvent) => {
    e.preventDefault();
    void withBusy('Şifre kaydedilemedi.', async () => {
      const payload = {
        id: editor.id,
        origin: editor.origin,
        username: editor.username,
        password: editor.password || undefined,
        // On edit, leave encrypted note/totp undefined unless loaded or user typed a replacement
        note: editor.id
          ? editor.noteLoaded
            ? editor.note
            : editor.note.trim()
              ? editor.note.trim()
              : undefined
          : editor.note.trim() || undefined,
        totp: editor.id ? (editor.totp.trim() ? editor.totp.trim() : undefined) : editor.totp.trim() || undefined,
      };
      const res = await window.orbit.savePasswordManual(payload);
      if (res.cancelled) return;
      if (!res.ok) throw new Error(res.error || 'Şifre kaydedilemedi.');
      onToast(editor.id ? 'Şifre güncellendi.' : 'Şifre kaydedildi.');
      pendingFocusRestoreRef.current = true;
      setPanel('none');
      setEditor(EMPTY_EDITOR);
      setRevealed(null);
      await refresh();
    });
  };

  const handleRemoveNote = () => {
    if (!editor.id) return;
    void withBusy('Not kaldırılamadı.', async () => {
      const res = await window.orbit.savePasswordManual({
        id: editor.id,
        origin: editor.origin,
        username: editor.username,
        note: '',
      });
      if (res.cancelled) return;
      if (!res.ok) throw new Error(res.error || 'Not kaldırılamadı.');
      setEditor((prev) => ({ ...prev, hasExistingNote: false, noteLoaded: true, note: '' }));
      if (revealed?.id === editor.id) setRevealed((prev) => (prev ? { ...prev, note: undefined } : null));
      onToast('Not kaldırıldı.');
      await refresh();
    });
  };

  const handleRemoveTotp = () => {
    if (!editor.id) return;
    void withBusy('2FA anahtarı kaldırılamadı.', async () => {
      const res = await window.orbit.savePasswordManual({
        id: editor.id,
        origin: editor.origin,
        username: editor.username,
        totp: '',
      });
      if (res.cancelled) return;
      if (!res.ok) throw new Error(res.error || '2FA anahtarı kaldırılamadı.');
      setEditor((prev) => ({ ...prev, hasExistingTotp: false, totp: '' }));
      if (activeTotp?.id === editor.id) setActiveTotp(null);
      onToast('2FA (TOTP) anahtarı kaldırıldı.');
      await refresh();
    });
  };

  const copy = (entry: PasswordSummary) =>
    void withBusy('Şifre kopyalanamadı.', async () => {
      const result = await window.orbit.copyPassword(entry.id);
      if (COPY_ERRORS[result]) throw new Error(COPY_ERRORS[result]);
      if (result === 'copied') onToast('Şifre kopyalandı; 1 dakika sonra panodan silinir.');
    });

  const toggleReveal = (entry: PasswordSummary) => {
    if (revealed?.id === entry.id) {
      setRevealed(null);
      return;
    }
    void withBusy('Şifre görüntülenemedi.', async () => {
      const res = await window.orbit.revealPassword(entry.id);
      if (res.status === 'revealed' && res.password !== undefined) {
        setRevealed({ id: entry.id, password: res.password, note: res.note });
      } else if (res.status !== 'cancelled' && res.status !== 'revealed') {
        const msg = COPY_ERRORS[res.status];
        if (msg) throw new Error(msg);
      }
    });
  };

  const toggleTotp = (entry: PasswordSummary) => {
    if (activeTotp?.id === entry.id) {
      setActiveTotp(null);
      return;
    }
    void withBusy('2FA kodu üretilemedi.', async () => {
      const res = await window.orbit.getPasswordTotp(entry.id);
      if (res.status === 'ok' && res.totp) {
        setActiveTotp({ id: entry.id, data: res.totp });
      } else if (res.status === 'undecryptable') {
        throw new Error('2FA (TOTP) kodu çözülemedi.');
      } else if (res.status !== 'ok' && res.status !== 'cancelled' && res.status !== 'expired') {
        const msg = COPY_ERRORS[res.status];
        if (msg) throw new Error(msg);
      }
    });
  };

  const copyTotp = (entryId: string) =>
    void withBusy('2FA kodu kopyalanamadı.', async () => {
      const result = await window.orbit.copyPasswordTotp(entryId);
      if (result === 'undecryptable') throw new Error('2FA (TOTP) kodu çözülemedi.');
      if (COPY_ERRORS[result]) throw new Error(COPY_ERRORS[result]);
      if (result === 'copied') onToast('2FA kodu panoya kopyalandı; 1 dakika sonra panodan silinir.');
    });

  const remove = (entry: PasswordSummary) =>
    void withBusy('Şifre silinemedi.', async () => {
      if (await window.orbit.deletePassword(entry.id)) {
        if (revealed?.id === entry.id) setRevealed(null);
        if (activeTotp?.id === entry.id) setActiveTotp(null);
        onToast('Şifre silindi.');
      }
      await refresh();
    });

  const allowSite = (origin: string) =>
    void run('Site listeden çıkarılamadı.', async () => {
      if (!(await window.orbit.allowPasswordSite(origin))) throw new Error('Dosya yazılamadı.');
      await refresh();
    });

  const handleImportCsv = () =>
    void withBusy('Şifreler içe aktarılamadı.', async () => {
      const res = await window.orbit.importPasswords();
      if (res.ok) {
        onToast(passwordImportText(res));
        await refresh();
      } else if (res.error) {
        throw new Error(res.error);
      }
    });

  const handleExportCsv = () =>
    void withBusy('Şifreler dışa aktarılamadı.', async () => {
      const res = await window.orbit.exportPasswordsCsv();
      if (res.ok) onToast(formatExportToast(res, 'CSV olarak dışa aktarıldı'));
      else if (res.error) throw new Error(res.error);
    });

  const handleExportEncrypted = () =>
    void withBusy('Şifreli yedek oluşturulamadı.', async () => {
      const res = await window.orbit.exportPasswordsEncrypted(backupPassphrase);
      if (res.ok) {
        setBackupPassphrase('');
        onToast(formatExportToast(res, 'şifreli yedek (.orbitpw) olarak kaydedildi'));
      } else if (res.error) {
        throw new Error(res.error);
      }
    });

  const handleImportEncrypted = () =>
    void withBusy('Şifreli yedek içe aktarılamadı.', async () => {
      const res = await window.orbit.importPasswordsEncrypted(backupPassphrase);
      if (res.ok) {
        setBackupPassphrase('');
        onToast(passwordImportText(res));
        await refresh();
      } else if (res.error) {
        throw new Error(res.error);
      }
    });

  const regeneratePreview = (
    opts = {
      length: genLength,
      uppercase: genUpper,
      lowercase: genLower,
      digits: genDigits,
      symbols: genSymbols,
    }
  ) => {
    void window.orbit.generatePassword(opts).then(setGenPreview).catch(() => {});
  };

  const handleCopyPreview = () =>
    void run('Şifre kopyalanamadı.', async () => {
      if (!genPreview) return;
      const ok = await window.orbit.copyGeneratedPassword(genPreview);
      if (ok) onToast('Gösterilen şifre kopyalandı; 1 dakika sonra panodan silinir.');
    });

  const handleRunAudit = () =>
    void withBusy('Şifre sağlığı taranamadı.', async () => {
      const res = await window.orbit.auditPasswords(auditHibp);
      if (!res.ok || !res.report) throw new Error(res.error || 'Tarama başarısız.');
      setAuditReport(res.report);
    });

  const entries = [...(data?.entries ?? [])].sort(
    (a, b) => a.origin.localeCompare(b.origin) || a.username.localeCompare(b.username, 'tr')
  );
  const visibleEntries = filterPasswordEntries(entries, query);

  return (
    <>
      <div className="setting-row">
        <div>
          <div className="setting-title">Şifreleri kaydetmeyi öner</div>
          <div className="setting-desc">
            Giriş yaptıktan sonra sayfanın üstünde sorar. Şifreler bu Windows hesabına bağlı olarak şifrelenir ve
            tüm alanlarda kullanılabilir. Gizli alanda kaydedilmez; normal yedeklere girmez.
          </div>
        </div>
        <Switch checked={savePasswords} label="Şifreleri kaydetmeyi öner" onChange={onSavePasswordsChange} />
      </div>

      {/* Quick tool actions */}
      <div className="pw-toolbar">
        <button
          type="button"
          className={`btn sm ${panel === 'editor' && !editor.id ? 'primary' : ''}`}
          disabled={busy}
          onClick={(e) => openAddForm(e.currentTarget)}
        >
          <Plus size={12} /> Şifre Ekle
        </button>
        <button
          type="button"
          className={`btn sm ${panel === 'generator' ? 'primary' : ''}`}
          onClick={() => togglePanel('generator')}
        >
          <Sparkles size={12} /> Şifre Üretici
        </button>
        <button
          type="button"
          className={`btn sm ${panel === 'audit' ? 'primary' : ''}`}
          onClick={() => togglePanel('audit')}
        >
          <ShieldAlert size={12} /> Şifre Sağlığı
        </button>
        <button
          type="button"
          className={`btn sm ${panel === 'transfer' ? 'primary' : ''}`}
          onClick={() => togglePanel('transfer')}
        >
          <Upload size={12} /> İçe / Dışa Aktar
        </button>
      </div>

      {/* Add / Edit Login Form */}
      {panel === 'editor' && (
        <form ref={editorFormRef} className="setting-row pw-panel" onSubmit={handleSaveManual}>
          <div className="pw-panel-head">
            <span className="setting-title">{editor.id ? 'Kayıtlı Şifreyi Düzenle' : 'Yeni Şifre Ekle'}</span>
            <button
              type="button"
              className="micro-btn"
              aria-label="Formu kapat"
              onClick={closeEditor}
            >
              <X size={13} />
            </button>
          </div>
          <div className="pw-form-grid">
            <label className="pw-field">
              <span>Site Adresi (HTTPS veya yerel ağ)</span>
              <input
                ref={editorOriginInputRef}
                type="text"
                className="text-input"
                required
                placeholder="https://ornek.com"
                value={editor.origin}
                onChange={(e) => setEditor((prev) => ({ ...prev, origin: e.target.value }))}
              />
            </label>
            <label className="pw-field">
              <span>Kullanıcı Adı / E-posta</span>
              <input
                type="text"
                className="text-input"
                placeholder="kullanici@ornek.com"
                value={editor.username}
                onChange={(e) => setEditor((prev) => ({ ...prev, username: e.target.value }))}
              />
            </label>
            <label className="pw-field">
              <span>{editor.id ? 'Yeni Şifre (boş bırakırsanız mevcut kalır)' : 'Şifre'}</span>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="password"
                  className="text-input"
                  style={{ flex: 1 }}
                  required={!editor.id}
                  placeholder={editor.id ? 'Değiştirmek için yazın' : 'Şifre'}
                  value={editor.password}
                  onChange={(e) => setEditor((prev) => ({ ...prev, password: e.target.value }))}
                />
                <button
                  type="button"
                  className="btn sm"
                  title="Güçlü rastgele şifre üret"
                  onClick={() =>
                    void window.orbit
                      .generatePassword()
                      .then((pw) => setEditor((prev) => ({ ...prev, password: pw })))
                  }
                >
                  <Sparkles size={12} /> Üret
                </button>
              </div>
            </label>
            <label className="pw-field">
              <span>
                2FA / TOTP Anahtarı (isteğe bağlı)
                {editor.hasExistingTotp && ' · Kayıtlı anahtar var'}
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="text"
                  className="text-input"
                  style={{ flex: 1 }}
                  placeholder="Base32 anahtar veya otpauth://totp/..."
                  value={editor.totp}
                  onChange={(e) => setEditor((prev) => ({ ...prev, totp: e.target.value }))}
                />
                {editor.id && editor.hasExistingTotp && (
                  <button type="button" className="btn sm danger" disabled={busy} onClick={handleRemoveTotp}>
                    2FA Kaldır
                  </button>
                )}
              </div>
            </label>
            <label className="pw-field">
              <span>
                Not (isteğe bağlı, şifreli saklanır)
                {editor.hasExistingNote && !editor.noteLoaded && ' · Kayıtlı not var (boş bırakırsanız korunur)'}
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="text"
                  className="text-input"
                  style={{ flex: 1 }}
                  maxLength={500}
                  placeholder={editor.hasExistingNote && !editor.noteLoaded ? 'Değiştirmek için yazın' : 'Kısa açıklama veya kurtarma notu'}
                  value={editor.note}
                  onChange={(e) => setEditor((prev) => ({ ...prev, note: e.target.value }))}
                />
                {editor.id && editor.hasExistingNote && (
                  <button type="button" className="btn sm danger" disabled={busy} onClick={handleRemoveNote}>
                    Notu Kaldır
                  </button>
                )}
              </div>
            </label>
          </div>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button type="button" className="btn sm" onClick={closeEditor}>
              İptal
            </button>
            <button type="submit" className="btn primary sm" disabled={busy}>
              {editor.id ? 'Güncelle' : 'Kaydet'}
            </button>
          </div>
        </form>
      )}

      {/* Password Generator Panel */}
      {panel === 'generator' && (
        <div className="setting-row pw-panel">
          <div className="pw-panel-head">
            <span className="setting-title">Güçlü Şifre Üretici</span>
            <button
              type="button"
              className="micro-btn"
              aria-label="Üreticiyi kapat"
              onClick={() => setPanel('none')}
            >
              <X size={13} />
            </button>
          </div>
          <div className="pw-gen-box">
            <code className="pw-code">{genPreview || '...'}</code>
            <button
              type="button"
              className="micro-btn"
              aria-label="Yeni şifre üret"
              title="Yenile"
              onClick={() => regeneratePreview()}
            >
              <RefreshCw size={13} />
            </button>
          </div>
          <div className="pw-gen-controls">
            <label className="pw-range-label">
              <span>Uzunluk: {genLength}</span>
              <input
                type="range"
                min={12}
                max={32}
                value={genLength}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setGenLength(next);
                  regeneratePreview({
                    length: next,
                    uppercase: genUpper,
                    lowercase: genLower,
                    digits: genDigits,
                    symbols: genSymbols,
                  });
                }}
              />
            </label>
            <div className="pw-check-row">
              {[
                { label: 'A-Z', checked: genUpper, set: setGenUpper, key: 'uppercase' as const },
                { label: 'a-z', checked: genLower, set: setGenLower, key: 'lowercase' as const },
                { label: '0-9', checked: genDigits, set: setGenDigits, key: 'digits' as const },
                { label: '!@#$', checked: genSymbols, set: setGenSymbols, key: 'symbols' as const },
              ].map((opt) => (
                <label key={opt.key} className="pw-check">
                  <input
                    type="checkbox"
                    checked={opt.checked}
                    onChange={(e) => {
                      const val = e.target.checked;
                      opt.set(val);
                      regeneratePreview({
                        length: genLength,
                        uppercase: opt.key === 'uppercase' ? val : genUpper,
                        lowercase: opt.key === 'lowercase' ? val : genLower,
                        digits: opt.key === 'digits' ? val : genDigits,
                        symbols: opt.key === 'symbols' ? val : genSymbols,
                      });
                    }}
                  />
                  <span>{opt.label}</span>
                </label>
              ))}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn primary sm"
              disabled={!genPreview}
              onClick={handleCopyPreview}
            >
              <Copy size={12} /> Bu Şifreyi Kopyala (60 sn)
            </button>
          </div>
        </div>
      )}

      {/* Password Health Audit Panel */}
      {panel === 'audit' && (
        <div className="setting-row pw-panel">
          <div className="pw-panel-head">
            <span className="setting-title">Şifre Sağlığı Taraması</span>
            <button
              type="button"
              className="micro-btn"
              aria-label="Tarama panelini kapat"
              onClick={() => setPanel('none')}
            >
              <X size={13} />
            </button>
          </div>
          <div className="setting-desc">
            Zayıf ve birden fazla sitede tekrar kullanılan şifreleri tamamen yerel olarak denetler.
          </div>
          <label className="pw-check">
            <input
              type="checkbox"
              checked={auditHibp}
              onChange={(e) => setAuditHibp(e.target.checked)}
            />
            <span>
              Have I Been Pwned sızıntı kontrolü yap (şifreler gönderilmez; yalnızca SHA-1 özetinin ilk 5 karakteri
              sorgulanır)
            </span>
          </label>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn primary sm" disabled={busy} onClick={handleRunAudit}>
              <ShieldAlert size={12} /> {busy ? 'Taranıyor...' : 'Şimdi Tara'}
            </button>
          </div>
          {auditReport && (
            <div className="pw-audit-results">
              <div className="setting-desc">
                <strong>{auditReport.total}</strong> kayıt tarandı · <strong>{auditReport.weakCount}</strong> zayıf ·{' '}
                <strong>{auditReport.reusedCount}</strong> tekrarlanan
                {auditReport.checkedBreaches && (
                  <>
                    {' '}
                    · <strong>{auditReport.breachedCount ?? 0}</strong> sızıntıda görülen
                  </>
                )}
              </div>
              {auditReport.breachCheckFailed && (
                <div className="setting-desc">
                  Bazı sızıntı sorguları ağ hatası nedeniyle tamamlanamadı.
                </div>
              )}
              {auditReport.issues.length === 0 ? (
                <div className="setting-desc">Harika! Sorunlu şifre tespit edilmedi.</div>
              ) : (
                <div className="snapshot-list">
                  {auditReport.issues.map((issue) => {
                    const entry = entries.find((e) => e.id === issue.id);
                    const tags: string[] = [];
                    if (issue.weak) tags.push('Zayıf');
                    if (issue.reusedCount >= 2) tags.push(`${issue.reusedCount} sitede aynı`);
                    if ((issue.pwnedCount ?? 0) > 0) tags.push(`Sızıntıda (${issue.pwnedCount})`);
                    return (
                      <div key={issue.id} className="snapshot-row">
                        <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                          <div className="setting-title">{issue.origin.replace(/^https:\/\//, '')}</div>
                          <div className="setting-desc">
                            {issue.username || 'Kullanıcı adı yok'} · {tags.join(' · ')}
                          </div>
                        </div>
                        {entry && (
                          <button type="button" className="btn sm" onClick={() => openEditForm(entry)}>
                            <Pencil size={12} /> Düzenle
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Import / Export Panel (CSV + AES-256-GCM encrypted backup) */}
      {panel === 'transfer' && (
        <div className="setting-row pw-panel">
          <div className="pw-panel-head">
            <span className="setting-title">Şifreleri İçe &amp; Dışa Aktar</span>
            <button
              type="button"
              className="micro-btn"
              aria-label="Aktarım panelini kapat"
              onClick={() => setPanel('none')}
            >
              <X size={13} />
            </button>
          </div>
          <div className="setting-desc">
            Chrome, Edge, Brave, Firefox, Safari, Bitwarden, 1Password ve KeePassXC CSV dosyalarından (not ve 2FA/TOTP
            dahil) aktarabilir veya Windows Hello doğrulamasıyla dışa aktarabilirsiniz.
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button type="button" className="btn sm" disabled={busy} onClick={handleImportCsv}>
              <Upload size={12} /> CSV Dosyasından Aktar...
            </button>
            <button type="button" className="btn sm" disabled={busy} onClick={handleExportCsv}>
              <Download size={12} /> CSV Olarak Dışa Aktar...
            </button>
          </div>

          <div className="pw-divider" />
          <div className="setting-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Lock size={13} style={{ color: 'var(--accent)' }} />
            Taşınabilir Şifreli Yedek (.orbitpw · AES-256-GCM)
          </div>
          <div className="setting-desc">
            Başka bir bilgisayara geçerken şifrelerinizi düz metin CSV yapmadan kendi belirlediğiniz parolayla (en az 8
            karakter) şifreleyip taşıyabilirsiniz.
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <input
              type="password"
              className="text-input"
              style={{ flex: '1 1 180px', height: 32 }}
              placeholder="Yedek parolası (en az 8 karakter)"
              aria-label="Şifreli yedek parolası"
              value={backupPassphrase}
              onChange={(e) => setBackupPassphrase(e.target.value)}
            />
            <button
              type="button"
              className="btn sm"
              disabled={busy || backupPassphrase.length < 8}
              onClick={handleExportEncrypted}
            >
              <Download size={12} /> Şifreli Dışa Aktar
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={busy || !backupPassphrase}
              onClick={handleImportEncrypted}
            >
              <Upload size={12} /> Şifreli İçe Aktar
            </button>
          </div>

          <details className="import-guide">
            <summary>Chrome ve diğer tarayıcılardan CSV nasıl dışa aktarılır?</summary>
            <ul>
              <li>
                <strong>Google Chrome:</strong> <code>chrome://password-manager/settings</code> &rarr; Şifreleri dışa
                aktar &rarr; Dosya indir
              </li>
              <li>
                <strong>Microsoft Edge:</strong> <code>edge://wallet/passwords</code> &rarr; &hellip; &rarr; Parolaları
                dışa aktar
              </li>
              <li>
                <strong>Brave:</strong> <code>brave://password-manager/settings</code> &rarr; Şifreleri dışa aktar
                &rarr; Dosya indir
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
      )}

      {entries.length > 0 && (
        <div className="password-list-head">
          <span className="setting-title">Kayıtlı Şifreler ({entries.length})</span>
          {entries.length > 5 && (
            <input
              type="search"
              className="text-input password-search"
              placeholder="Site veya kullanıcı ara..."
              aria-label="Kayıtlı şifrelerde ara"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}
        </div>
      )}

      <div className="snapshot-list">
        {data && entries.length === 0 && (
          <div className="setting-desc">
            Henüz kayıtlı şifre yok. &ldquo;Şifre Ekle&rdquo; veya &ldquo;İçe / Dışa Aktar&rdquo; ile başlayabilirsiniz.
          </div>
        )}
        {data && entries.length > 0 && visibleEntries.length === 0 && (
          <div className="setting-desc">Aramayla eşleşen kayıtlı şifre yok.</div>
        )}
        {visibleEntries.map((entry) => {
          const isRevealed = revealed?.id === entry.id;
          const totpOpen = activeTotp?.id === entry.id ? activeTotp.data : null;
          return (
            <div key={entry.id} className="snapshot-row pw-entry-row">
              <div style={{ minWidth: 0, flex: 1, overflowWrap: 'anywhere' }}>
                <div className="setting-title" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span>{entry.origin.replace(/^https:\/\//, '')}</span>
                  {entry.hasNote && <span className="snapshot-pin">Not</span>}
                  {entry.hasTotp && <span className="snapshot-pin">2FA</span>}
                </div>
                <div className="setting-desc">{entry.username || 'Kullanıcı adı yok'}</div>
                {isRevealed && (
                  <>
                    <div className="pw-secret-line">
                      <code className="pw-code">{revealed.password}</code>
                      <span className="setting-desc">(15 sn içinde gizlenir)</span>
                    </div>
                    {revealed.note && <div className="setting-desc pw-note">{revealed.note}</div>}
                  </>
                )}
                {totpOpen && (
                  <div className="pw-secret-line">
                    <code className="pw-code">{totpOpen.code}</code>
                    <span className="setting-desc">{totpOpen.remainingSeconds} sn</span>
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => copyTotp(entry.id)}
                    >
                      <Copy size={11} /> Kodu Kopyala
                    </button>
                  </div>
                )}
              </div>
              <div style={{ display: 'flex', gap: 4, flexShrink: 0, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                {entry.hasTotp && (
                  <button
                    type="button"
                    className={`btn sm ${totpOpen ? 'primary' : ''}`}
                    title="2FA (TOTP) kodunu göster"
                    aria-label={`${entry.origin} 2FA kodunu göster`}
                    onClick={() => toggleTotp(entry)}
                  >
                    <KeyRound size={12} /> 2FA
                  </button>
                )}
                <button
                  type="button"
                  className="btn sm"
                  disabled={busy}
                  title={isRevealed ? 'Şifreyi gizle' : "Windows PIN'i veya parmak izi ile göster"}
                  aria-label={`${entry.origin} şifresini ${isRevealed ? 'gizle' : 'göster'}`}
                  onClick={() => toggleReveal(entry)}
                >
                  {isRevealed ? <EyeOff size={12} /> : <Eye size={12} />}
                </button>
                <button
                  type="button"
                  className="btn sm"
                  disabled={busy}
                  title="Windows PIN'i veya parmak izi ister"
                  aria-label={`${entry.origin} şifresini kopyala`}
                  onClick={() => copy(entry)}
                >
                  <Copy size={12} /> Kopyala
                </button>
                <button
                  type="button"
                  className="btn sm"
                  disabled={busy}
                  title="Düzenle"
                  aria-label={`${entry.origin} kaydını düzenle`}
                  onClick={(e) => openEditForm(entry, e.currentTarget)}
                >
                  <Pencil size={12} />
                </button>
                <button
                  type="button"
                  className="btn sm danger"
                  disabled={busy}
                  aria-label={`${entry.origin} şifresini sil`}
                  onClick={() => remove(entry)}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          );
        })}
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
                  onClick={() => allowSite(origin)}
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
