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
import type { MessageKey } from '../../shared/i18n';
import type {
  PasswordCopyResult,
  PasswordExportResult,
  PasswordHealthReport,
  PasswordSummary,
  TotpCodeResult,
} from '../../shared/types';
import { matchesSearch } from '../../shared/text';
import { useI18n } from '../i18n';
import { passwordImportText } from '../labels';
import { Switch } from './Switch';

export function filterPasswordEntries(entries: PasswordSummary[], query: string): PasswordSummary[] {
  if (!query.trim()) return entries;
  return entries.filter((e) => matchesSearch(query, [e.origin, e.username]));
}

const COPY_ERROR_KEYS: Partial<Record<PasswordCopyResult, MessageKey>> = {
  unavailable: 'pwSettings.errHelloUnavailable',
  failed: 'pwSettings.errVerifyFailed',
  undecryptable: 'pwSettings.errUndecryptable',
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

/** The "Passwords" tab of the settings: saved logins, add/edit/reveal, generator, TOTP, audit, and import/export. */
export const PasswordSettings: React.FC<PasswordSettingsProps> = ({
  savePasswords,
  onSavePasswordsChange,
  run,
  onToast,
}) => {
  const { lang, intl, t } = useI18n();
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

  const formatExportToast = (res: PasswordExportResult, baseKey: 'pwSettings.exportCsvDone' | 'pwSettings.exportEncDone'): string => {
    const warnings: string[] = [];
    if (res.skipped) warnings.push(t('pwSettings.exportSkippedPw', { count: res.skipped }));
    if (res.skippedTotp) warnings.push(t('pwSettings.exportSkippedTotp', { count: res.skippedTotp }));
    if (res.skippedNotes) warnings.push(t('pwSettings.exportSkippedNotes', { count: res.skippedNotes }));
    const base = t(baseKey, { count: res.count ?? 0 });
    return warnings.length > 0 ? `${base} (${warnings.join(', ')}).` : `${base}.`;
  };

  const refresh = async () => setData(await window.orbit.getPasswords());

  useEffect(() => {
    void run(t('pwSettings.loadErr'), refresh);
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
    void withBusy(t('pwSettings.saveErr'), async () => {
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
      if (!res.ok) throw new Error(res.error || t('pwSettings.saveErr'));
      onToast(t(editor.id ? 'pwSettings.updatedToast' : 'pw.savedToast'));
      pendingFocusRestoreRef.current = true;
      setPanel('none');
      setEditor(EMPTY_EDITOR);
      setRevealed(null);
      await refresh();
    });
  };

  const handleRemoveNote = () => {
    if (!editor.id) return;
    void withBusy(t('pwSettings.removeNoteErr'), async () => {
      const res = await window.orbit.savePasswordManual({
        id: editor.id,
        origin: editor.origin,
        username: editor.username,
        note: '',
      });
      if (res.cancelled) return;
      if (!res.ok) throw new Error(res.error || t('pwSettings.removeNoteErr'));
      setEditor((prev) => ({ ...prev, hasExistingNote: false, noteLoaded: true, note: '' }));
      if (revealed?.id === editor.id) setRevealed((prev) => (prev ? { ...prev, note: undefined } : null));
      onToast(t('pwSettings.noteRemovedToast'));
      await refresh();
    });
  };

  const handleRemoveTotp = () => {
    if (!editor.id) return;
    void withBusy(t('pwSettings.removeTotpErr'), async () => {
      const res = await window.orbit.savePasswordManual({
        id: editor.id,
        origin: editor.origin,
        username: editor.username,
        totp: '',
      });
      if (res.cancelled) return;
      if (!res.ok) throw new Error(res.error || t('pwSettings.removeTotpErr'));
      setEditor((prev) => ({ ...prev, hasExistingTotp: false, totp: '' }));
      if (activeTotp?.id === editor.id) setActiveTotp(null);
      onToast(t('pwSettings.totpRemovedToast'));
      await refresh();
    });
  };

  const copy = (entry: PasswordSummary) =>
    void withBusy(t('pwSettings.copyErr'), async () => {
      const result = await window.orbit.copyPassword(entry.id);
      const errKey = COPY_ERROR_KEYS[result];
      if (errKey) throw new Error(t(errKey));
      if (result === 'copied') onToast(t('pwSettings.copiedToast'));
    });

  const toggleReveal = (entry: PasswordSummary) => {
    if (revealed?.id === entry.id) {
      setRevealed(null);
      return;
    }
    void withBusy(t('pwSettings.revealErr'), async () => {
      const res = await window.orbit.revealPassword(entry.id);
      if (res.status === 'revealed' && res.password !== undefined) {
        setRevealed({ id: entry.id, password: res.password, note: res.note });
      } else if (res.status !== 'cancelled' && res.status !== 'revealed') {
        const errKey = COPY_ERROR_KEYS[res.status];
        if (errKey) throw new Error(t(errKey));
      }
    });
  };

  const toggleTotp = (entry: PasswordSummary) => {
    if (activeTotp?.id === entry.id) {
      setActiveTotp(null);
      return;
    }
    void withBusy(t('pwSettings.totpGenErr'), async () => {
      const res = await window.orbit.getPasswordTotp(entry.id);
      if (res.status === 'ok' && res.totp) {
        setActiveTotp({ id: entry.id, data: res.totp });
      } else if (res.status === 'undecryptable') {
        throw new Error(t('pwSettings.totpDecryptErr'));
      } else if (res.status !== 'ok' && res.status !== 'cancelled' && res.status !== 'expired') {
        const errKey = COPY_ERROR_KEYS[res.status];
        if (errKey) throw new Error(t(errKey));
      }
    });
  };

  const copyTotp = (entryId: string) =>
    void withBusy(t('pwSettings.totpCopyErr'), async () => {
      const result = await window.orbit.copyPasswordTotp(entryId);
      if (result === 'undecryptable') throw new Error(t('pwSettings.totpDecryptErr'));
      const errKey = COPY_ERROR_KEYS[result];
      if (errKey) throw new Error(t(errKey));
      if (result === 'copied') onToast(t('pwSettings.totpCopiedToast'));
    });

  const remove = (entry: PasswordSummary) =>
    void withBusy(t('pwSettings.deleteErr'), async () => {
      if (await window.orbit.deletePassword(entry.id)) {
        if (revealed?.id === entry.id) setRevealed(null);
        if (activeTotp?.id === entry.id) setActiveTotp(null);
        onToast(t('pwSettings.deletedToast'));
      }
      await refresh();
    });

  const allowSite = (origin: string) =>
    void run(t('pwSettings.allowSiteErr'), async () => {
      if (!(await window.orbit.allowPasswordSite(origin))) throw new Error(t('pwSettings.writeFileErr'));
      await refresh();
    });

  const handleImportCsv = () =>
    void withBusy(t('pwSettings.importErr'), async () => {
      const res = await window.orbit.importPasswords();
      if (res.ok) {
        onToast(passwordImportText(res, lang));
        await refresh();
      } else if (res.error) {
        throw new Error(res.error);
      }
    });

  const handleExportCsv = () =>
    void withBusy(t('pwSettings.exportErr'), async () => {
      const res = await window.orbit.exportPasswordsCsv();
      if (res.ok) onToast(formatExportToast(res, 'pwSettings.exportCsvDone'));
      else if (res.error) throw new Error(res.error);
    });

  const handleExportEncrypted = () =>
    void withBusy(t('pwSettings.encExportErr'), async () => {
      const res = await window.orbit.exportPasswordsEncrypted(backupPassphrase);
      if (res.ok) {
        setBackupPassphrase('');
        onToast(formatExportToast(res, 'pwSettings.exportEncDone'));
      } else if (res.error) {
        throw new Error(res.error);
      }
    });

  const handleImportEncrypted = () =>
    void withBusy(t('pwSettings.encImportErr'), async () => {
      const res = await window.orbit.importPasswordsEncrypted(backupPassphrase);
      if (res.ok) {
        setBackupPassphrase('');
        onToast(passwordImportText(res, lang));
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
    void run(t('pwSettings.copyErr'), async () => {
      if (!genPreview) return;
      const ok = await window.orbit.copyGeneratedPassword(genPreview);
      if (ok) onToast(t('pwSettings.previewCopiedToast'));
    });

  const handleRunAudit = () =>
    void withBusy(t('pwSettings.auditErr'), async () => {
      const res = await window.orbit.auditPasswords(auditHibp);
      if (!res.ok || !res.report) throw new Error(res.error || t('pwSettings.auditFailed'));
      setAuditReport(res.report);
    });

  const entries = [...(data?.entries ?? [])].sort(
    (a, b) => a.origin.localeCompare(b.origin) || a.username.localeCompare(b.username, intl)
  );
  const visibleEntries = filterPasswordEntries(entries, query);

  return (
    <>
      <div className="setting-row">
        <div>
          <div className="setting-title">{t('pwSettings.offerSaveTitle')}</div>
          <div className="setting-desc">{t('pwSettings.offerSaveDesc')}</div>
        </div>
        <Switch checked={savePasswords} label={t('pwSettings.offerSaveTitle')} onChange={onSavePasswordsChange} />
      </div>

      {/* Quick tool actions */}
      <div className="pw-toolbar">
        <button
          type="button"
          className={`btn sm ${panel === 'editor' && !editor.id ? 'primary' : ''}`}
          disabled={busy}
          onClick={(e) => openAddForm(e.currentTarget)}
        >
          <Plus size={12} /> {t('pwSettings.addBtn')}
        </button>
        <button
          type="button"
          className={`btn sm ${panel === 'generator' ? 'primary' : ''}`}
          onClick={() => togglePanel('generator')}
        >
          <Sparkles size={12} /> {t('pwSettings.genBtn')}
        </button>
        <button
          type="button"
          className={`btn sm ${panel === 'audit' ? 'primary' : ''}`}
          onClick={() => togglePanel('audit')}
        >
          <ShieldAlert size={12} /> {t('pwSettings.auditBtn')}
        </button>
        <button
          type="button"
          className={`btn sm ${panel === 'transfer' ? 'primary' : ''}`}
          onClick={() => togglePanel('transfer')}
        >
          <Upload size={12} /> {t('pwSettings.transferBtn')}
        </button>
      </div>

      {/* Add / Edit Login Form */}
      {panel === 'editor' && (
        <form ref={editorFormRef} className="setting-row pw-panel" onSubmit={handleSaveManual}>
          <div className="pw-panel-head">
            <span className="setting-title">{t(editor.id ? 'pwSettings.editTitle' : 'pwSettings.addTitle')}</span>
            <button
              type="button"
              className="micro-btn"
              aria-label={t('pwSettings.closeFormAria')}
              onClick={closeEditor}
            >
              <X size={13} />
            </button>
          </div>
          <div className="pw-form-grid">
            <label className="pw-field">
              <span>{t('pwSettings.originLabel')}</span>
              <input
                ref={editorOriginInputRef}
                type="text"
                className="text-input"
                required
                placeholder={t('pwSettings.originPh')}
                value={editor.origin}
                onChange={(e) => setEditor((prev) => ({ ...prev, origin: e.target.value }))}
              />
            </label>
            <label className="pw-field">
              <span>{t('pwSettings.usernameLabel')}</span>
              <input
                type="text"
                className="text-input"
                placeholder={t('pwSettings.usernamePh')}
                value={editor.username}
                onChange={(e) => setEditor((prev) => ({ ...prev, username: e.target.value }))}
              />
            </label>
            <label className="pw-field">
              <span>{t(editor.id ? 'pwSettings.newPasswordLabel' : 'pwSettings.passwordLabel')}</span>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="password"
                  className="text-input"
                  style={{ flex: 1 }}
                  required={!editor.id}
                  placeholder={t(editor.id ? 'pwSettings.newPasswordPh' : 'pwSettings.passwordLabel')}
                  value={editor.password}
                  onChange={(e) => setEditor((prev) => ({ ...prev, password: e.target.value }))}
                />
                <button
                  type="button"
                  className="btn sm"
                  title={t('pwSettings.genTitle')}
                  onClick={() =>
                    void window.orbit
                      .generatePassword()
                      .then((pw) => setEditor((prev) => ({ ...prev, password: pw })))
                  }
                >
                  <Sparkles size={12} /> {t('pwSettings.genShort')}
                </button>
              </div>
            </label>
            <label className="pw-field">
              <span>
                {t('pwSettings.totpLabel')}
                {editor.hasExistingTotp && t('pwSettings.totpExisting')}
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="text"
                  className="text-input"
                  style={{ flex: 1 }}
                  placeholder={t('pwSettings.totpPh')}
                  value={editor.totp}
                  onChange={(e) => setEditor((prev) => ({ ...prev, totp: e.target.value }))}
                />
                {editor.id && editor.hasExistingTotp && (
                  <button type="button" className="btn sm danger" disabled={busy} onClick={handleRemoveTotp}>
                    {t('pwSettings.removeTotpBtn')}
                  </button>
                )}
              </div>
            </label>
            <label className="pw-field">
              <span>
                {t('pwSettings.noteLabel')}
                {editor.hasExistingNote && !editor.noteLoaded && t('pwSettings.noteExisting')}
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="text"
                  className="text-input"
                  style={{ flex: 1 }}
                  maxLength={500}
                  placeholder={t(
                    editor.hasExistingNote && !editor.noteLoaded ? 'pwSettings.newPasswordPh' : 'pwSettings.notePh'
                  )}
                  value={editor.note}
                  onChange={(e) => setEditor((prev) => ({ ...prev, note: e.target.value }))}
                />
                {editor.id && editor.hasExistingNote && (
                  <button type="button" className="btn sm danger" disabled={busy} onClick={handleRemoveNote}>
                    {t('pwSettings.removeNoteBtn')}
                  </button>
                )}
              </div>
            </label>
          </div>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button type="button" className="btn sm" onClick={closeEditor}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="btn primary sm" disabled={busy}>
              {t(editor.id ? 'notice.pwUpdateBtn' : 'common.save')}
            </button>
          </div>
        </form>
      )}

      {/* Password Generator Panel */}
      {panel === 'generator' && (
        <div className="setting-row pw-panel">
          <div className="pw-panel-head">
            <span className="setting-title">{t('pwSettings.genPanelTitle')}</span>
            <button
              type="button"
              className="micro-btn"
              aria-label={t('pwSettings.closeGenAria')}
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
              aria-label={t('pwSettings.regenAria')}
              title={t('menu.page.reload')}
              onClick={() => regeneratePreview()}
            >
              <RefreshCw size={13} />
            </button>
          </div>
          <div className="pw-gen-controls">
            <label className="pw-range-label">
              <span>{t('pwSettings.lengthLabel', { n: genLength })}</span>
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
              <Copy size={12} /> {t('pwSettings.copyPreviewBtn')}
            </button>
          </div>
        </div>
      )}

      {/* Password Health Audit Panel */}
      {panel === 'audit' && (
        <div className="setting-row pw-panel">
          <div className="pw-panel-head">
            <span className="setting-title">{t('pwSettings.auditPanelTitle')}</span>
            <button
              type="button"
              className="micro-btn"
              aria-label={t('pwSettings.closeAuditAria')}
              onClick={() => setPanel('none')}
            >
              <X size={13} />
            </button>
          </div>
          <div className="setting-desc">{t('pwSettings.auditDesc')}</div>
          <label className="pw-check">
            <input
              type="checkbox"
              checked={auditHibp}
              onChange={(e) => setAuditHibp(e.target.checked)}
            />
            <span>{t('pwSettings.hibpLabel')}</span>
          </label>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn primary sm" disabled={busy} onClick={handleRunAudit}>
              <ShieldAlert size={12} /> {t(busy ? 'pwSettings.scanning' : 'pwSettings.scanNow')}
            </button>
          </div>
          {auditReport && (
            <div className="pw-audit-results">
              <div className="setting-desc">
                {t('pwSettings.auditSummary', {
                  total: auditReport.total,
                  weak: auditReport.weakCount,
                  reused: auditReport.reusedCount,
                })}
                {auditReport.checkedBreaches &&
                  t('pwSettings.auditBreached', { count: auditReport.breachedCount ?? 0 })}
              </div>
              {auditReport.breachCheckFailed && (
                <div className="setting-desc">{t('pwSettings.auditBreachFailed')}</div>
              )}
              {auditReport.issues.length === 0 ? (
                <div className="setting-desc">{t('pwSettings.auditClean')}</div>
              ) : (
                <div className="snapshot-list">
                  {auditReport.issues.map((issue) => {
                    const entry = entries.find((e) => e.id === issue.id);
                    const tags: string[] = [];
                    if (issue.weak) tags.push(t('pwSettings.tagWeak'));
                    if (issue.reusedCount >= 2) tags.push(t('pwSettings.tagReused', { count: issue.reusedCount }));
                    if ((issue.pwnedCount ?? 0) > 0) tags.push(t('pwSettings.tagBreached', { count: issue.pwnedCount! }));
                    return (
                      <div key={issue.id} className="snapshot-row">
                        <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                          <div className="setting-title">{issue.origin.replace(/^https:\/\//, '')}</div>
                          <div className="setting-desc">
                            {issue.username || t('common.noUsername')} · {tags.join(' · ')}
                          </div>
                        </div>
                        {entry && (
                          <button type="button" className="btn sm" onClick={() => openEditForm(entry)}>
                            <Pencil size={12} /> {t('pwSettings.editBtn')}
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
            <span className="setting-title">{t('pwSettings.transferPanelTitle')}</span>
            <button
              type="button"
              className="micro-btn"
              aria-label={t('pwSettings.closeTransferAria')}
              onClick={() => setPanel('none')}
            >
              <X size={13} />
            </button>
          </div>
          <div className="setting-desc">{t('pwSettings.transferDesc')}</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button type="button" className="btn sm" disabled={busy} onClick={handleImportCsv}>
              <Upload size={12} /> {t('pwSettings.importCsvBtn')}
            </button>
            <button type="button" className="btn sm" disabled={busy} onClick={handleExportCsv}>
              <Download size={12} /> {t('pwSettings.exportCsvBtn')}
            </button>
          </div>

          <div className="pw-divider" />
          <div className="setting-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Lock size={13} style={{ color: 'var(--accent)' }} />
            {t('pwSettings.encTitle')}
          </div>
          <div className="setting-desc">{t('pwSettings.encDesc')}</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <input
              type="password"
              className="text-input"
              style={{ flex: '1 1 180px', height: 32 }}
              placeholder={t('pwSettings.passphrasePh')}
              aria-label={t('pwSettings.passphraseAria')}
              value={backupPassphrase}
              onChange={(e) => setBackupPassphrase(e.target.value)}
            />
            <button
              type="button"
              className="btn sm"
              disabled={busy || backupPassphrase.length < 8}
              onClick={handleExportEncrypted}
            >
              <Download size={12} /> {t('pwSettings.exportEncBtn')}
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={busy || !backupPassphrase}
              onClick={handleImportEncrypted}
            >
              <Upload size={12} /> {t('pwSettings.importEncBtn')}
            </button>
          </div>

          <details className="import-guide">
            <summary>{t('pwSettings.guideSummary')}</summary>
            <ul>
              <li>
                <strong>Google Chrome:</strong> <code>chrome://password-manager/settings</code> →{' '}
                {t('pwSettings.guideChrome')}
              </li>
              <li>
                <strong>Microsoft Edge:</strong> <code>edge://wallet/passwords</code> → {t('pwSettings.guideEdge')}
              </li>
              <li>
                <strong>Brave:</strong> <code>brave://password-manager/settings</code> → {t('pwSettings.guideBrave')}
              </li>
              <li>
                <strong>Firefox:</strong> <code>about:logins</code> → {t('pwSettings.guideFirefox')}
              </li>
            </ul>
            <div className="setting-desc">{t('pwSettings.guideFootnote')}</div>
          </details>
        </div>
      )}

      {entries.length > 0 && (
        <div className="password-list-head">
          <span className="setting-title">{t('pwSettings.listHeader', { count: entries.length })}</span>
          {entries.length > 5 && (
            <input
              type="search"
              className="text-input password-search"
              placeholder={t('pwSettings.searchPh')}
              aria-label={t('pwSettings.searchAria')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}
        </div>
      )}

      <div className="snapshot-list">
        {data && entries.length === 0 && <div className="setting-desc">{t('pwSettings.emptyList')}</div>}
        {data && entries.length > 0 && visibleEntries.length === 0 && (
          <div className="setting-desc">{t('pwSettings.emptySearch')}</div>
        )}
        {visibleEntries.map((entry) => {
          const isRevealed = revealed?.id === entry.id;
          const totpOpen = activeTotp?.id === entry.id ? activeTotp.data : null;
          return (
            <div key={entry.id} className="snapshot-row pw-entry-row">
              <div style={{ minWidth: 0, flex: 1, overflowWrap: 'anywhere' }}>
                <div className="setting-title" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span>{entry.origin.replace(/^https:\/\//, '')}</span>
                  {entry.hasNote && <span className="snapshot-pin">{t('pwSettings.badgeNote')}</span>}
                  {entry.hasTotp && <span className="snapshot-pin">2FA</span>}
                </div>
                <div className="setting-desc">{entry.username || t('common.noUsername')}</div>
                {isRevealed && (
                  <>
                    <div className="pw-secret-line">
                      <code className="pw-code">{revealed.password}</code>
                      <span className="setting-desc">{t('pwSettings.hidesIn15s')}</span>
                    </div>
                    {revealed.note && <div className="setting-desc pw-note">{revealed.note}</div>}
                  </>
                )}
                {totpOpen && (
                  <div className="pw-secret-line">
                    <code className="pw-code">{totpOpen.code}</code>
                    <span className="setting-desc">{t('pwSettings.secondsShort', { s: totpOpen.remainingSeconds })}</span>
                    <button type="button" className="btn sm" onClick={() => copyTotp(entry.id)}>
                      <Copy size={11} /> {t('pwSettings.copyCodeBtn')}
                    </button>
                  </div>
                )}
              </div>
              <div style={{ display: 'flex', gap: 4, flexShrink: 0, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                {entry.hasTotp && (
                  <button
                    type="button"
                    className={`btn sm ${totpOpen ? 'primary' : ''}`}
                    title={t('pwSettings.showTotpTitle')}
                    aria-label={t('pwSettings.showTotpAria', { origin: entry.origin })}
                    onClick={() => toggleTotp(entry)}
                  >
                    <KeyRound size={12} /> 2FA
                  </button>
                )}
                <button
                  type="button"
                  className="btn sm"
                  disabled={busy}
                  title={t(isRevealed ? 'pwSettings.hidePwTitle' : 'pwSettings.showPwTitle')}
                  aria-label={t(isRevealed ? 'pwSettings.hidePwAria' : 'pwSettings.showPwAria', {
                    origin: entry.origin,
                  })}
                  onClick={() => toggleReveal(entry)}
                >
                  {isRevealed ? <EyeOff size={12} /> : <Eye size={12} />}
                </button>
                <button
                  type="button"
                  className="btn sm"
                  disabled={busy}
                  title={t('pwSettings.copyPwTitle')}
                  aria-label={t('pwSettings.copyPwAria', { origin: entry.origin })}
                  onClick={() => copy(entry)}
                >
                  <Copy size={12} /> {t('menu.page.copy')}
                </button>
                <button
                  type="button"
                  className="btn sm"
                  disabled={busy}
                  title={t('pwSettings.editBtn')}
                  aria-label={t('pwSettings.editEntryAria', { origin: entry.origin })}
                  onClick={(e) => openEditForm(entry, e.currentTarget)}
                >
                  <Pencil size={12} />
                </button>
                <button
                  type="button"
                  className="btn sm danger"
                  disabled={busy}
                  aria-label={t('pwSettings.deleteEntryAria', { origin: entry.origin })}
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
          <div className="setting-title">{t('pwSettings.neverListTitle')}</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {data.neverOrigins.map((origin) => (
              <span key={origin} className="template-chip">
                <span>{origin.replace(/^https:\/\//, '')}</span>
                <button
                  type="button"
                  className="del"
                  aria-label={t('pwSettings.askAgainAria', { origin })}
                  title={t('pwSettings.askAgainTitle')}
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
