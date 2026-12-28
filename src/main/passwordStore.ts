import { safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { PasswordSummary } from '../shared/types';
import { quarantineCorruptFile, readFileWithRetrySync, writeFileAtomicSync } from './fileUtils';
import { createId } from './storage';
import { isPrivateHost } from './urlUtils';
import {
  type ExportablePassword,
  MAX_NOTE_LENGTH,
  normalizeTotpInput,
} from './passwordExtras';

/** Hard cap on saved logins so a huge import cannot exhaust DPAPI or disk space. */
export const MAX_SAVED_PASSWORDS = 10_000;
const MAX_USERNAME_LENGTH = 320;
const MAX_PASSWORD_LENGTH = 1024;

export interface PasswordBatchImportResult {
  ok: boolean;
  added: number;
  updated: number;
  skipped: number;
  limitReached?: boolean;
  error?: string;
}

export interface PasswordRevealAllResult {
  entries: Array<ExportablePassword & { id: string }>;
  skipped: number;
  skippedTotp: number;
  skippedNotes: number;
}

interface StoredPassword {
  id: string;
  origin: string;
  username: string;
  /** The password, encrypted by safeStorage (DPAPI on Windows), as base64. */
  secret: string;
  /** Optional user note, encrypted by safeStorage (DPAPI on Windows), as base64. */
  noteSecret?: string;
  /** Unencrypted note of an earlier build; `encryptLegacyNotes` turns it into noteSecret after loading. */
  note?: string;
  /** Optional TOTP (2FA) secret or otpauth URI, encrypted by safeStorage, as base64. */
  totpSecret?: string;
  updatedAt: number;
}

interface PasswordFile {
  version: 1;
  entries: StoredPassword[];
  neverOrigins: string[];
}

/**
 * The origin a password may be kept for, else null. Plain http is accepted only on this computer or
 * the local network (routers): elsewhere anyone on the way could pose as the site and read it.
 */
export function toLoginOrigin(raw: string): string | null {
  try {
    const { protocol, hostname, origin } = new URL(raw);
    if (protocol === 'https:') return origin;
    return protocol === 'http:' && isPrivateHost(hostname) ? origin : null;
  } catch {
    return null;
  }
}

function parsePasswordFile(raw: string): PasswordFile | null {
  try {
    const data = JSON.parse(raw) as Partial<PasswordFile> | null;
    if (data?.version !== 1 || !Array.isArray(data.entries)) return null;
    const str = (v: unknown): v is string => typeof v === 'string';
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : Date.now());
    return {
      version: 1,
      entries: data.entries
        .filter((e) => e && str(e.id) && str(e.username) && str(e.secret) && str(e.origin) && toLoginOrigin(e.origin) === e.origin)
        .map(({ id, origin, username, secret, noteSecret, note, totpSecret, updatedAt }) => ({
          id,
          origin,
          username,
          secret,
          ...(str(noteSecret) && noteSecret
            ? { noteSecret }
            : str(note) && note.trim()
              ? { note: note.trim().slice(0, MAX_NOTE_LENGTH) }
              : {}),
          ...(str(totpSecret) && totpSecret ? { totpSecret } : {}),
          updatedAt: num(updatedAt),
        })),
      neverOrigins: (Array.isArray(data.neverOrigins) ? data.neverOrigins : []).filter(str),
    };
  } catch {
    return null;
  }
}

/**
 * `passwords.json`: saved logins with encrypted passwords. It is not part of snapshots or exports.
 * `.bak` always gets the same content, so a deleted password does not survive there.
 */
export class PasswordStore {
  readonly filePath: string;
  readonly backupPath: string;
  private data: PasswordFile = { version: 1, entries: [], neverOrigins: [] };
  /** False while the file is locked: nothing may be written then, or the saved logins would be lost. */
  private loaded = false;
  private backupStale = false;
  private entryChangeListeners = new Set<() => void>();
  /** For the user: why saved logins are missing or came from the backup. */
  notice: string | null = null;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'passwords.json');
    this.backupPath = `${this.filePath}.bak`;
    this.load();
  }

  /** Subscribes to any change in stored entries (save, edit, delete, import, or initial/late load). */
  onEntriesChanged(listener: () => void): () => void {
    this.entryChangeListeners.add(listener);
    return () => this.entryChangeListeners.delete(listener);
  }

  /** Retries loading the file if it was locked earlier; cheap boolean check once loaded. */
  ensureLoaded(): boolean {
    return this.load([]);
  }

  private notifyEntriesChanged(): void {
    for (const listener of this.entryChangeListeners) listener();
  }

  private load(retryDelaysMs?: readonly number[]): boolean {
    if (this.loaded) return true;
    let corrupt = false;
    for (const target of [this.filePath, this.backupPath]) {
      const file = readFileWithRetrySync(target, retryDelaysMs);
      if (file.status === 'missing') continue;
      if (file.status === 'unreadable') {
        console.error(`[PasswordStore] Could not read ${target}:`, file.error);
        this.notice = 'Kayıtlı şifreler dosyası şu anda açılamıyor; şifreleriniz silinmedi, dosya açılınca geri gelir.';
        return false;
      }
      const parsed = parsePasswordFile(file.raw);
      if (parsed) {
        this.data = parsed;
        break;
      }
      corrupt = true;
      if (!quarantineCorruptFile(target)) return false;
    }
    this.loaded = true;
    this.notifyEntriesChanged();
    this.notice = !corrupt
      ? null
      : this.data.entries.length > 0
        ? 'Kayıtlı şifreler dosyası bozulmuştu; şifreler yedekten geri yüklendi.'
        : 'Kayıtlı şifreler dosyası bozuk olduğu için okunamadı; dosya silinmedi, kenara ayrıldı.';
    void this.encryptLegacyNotes();
    return true;
  }

  /** An earlier build kept notes as plain text. On failure they stay readable and the next start tries again. */
  private async encryptLegacyNotes(): Promise<void> {
    const legacy = this.data.entries.filter((e) => e.note && !e.noteSecret);
    if (legacy.length === 0) return;
    try {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) return;
      const encrypted = new Map<string, { note?: string; noteSecret: string }>();
      for (const { id, note } of legacy) {
        const noteSecret = (await safeStorage.encryptStringAsync(note ?? '')).toString('base64');
        encrypted.set(id, { note, noteSecret });
      }
      this.commit(({ entries }) => ({
        entries: entries.map((e) => {
          const done = encrypted.get(e.id);
          // A note edited or removed meanwhile must win
          if (!done || e.noteSecret || e.note !== done.note) return e;
          const { note: _plain, ...rest } = e;
          return { ...rest, noteSecret: done.noteSecret };
        }),
      }));
    } catch (err) {
      console.error('[PasswordStore] Could not encrypt older notes, they stay as they are:', err);
    }
  }

  /** Writes first and changes memory only on success, so the UI never shows an unsaved password as saved. */
  private commit(change: (current: PasswordFile) => Partial<PasswordFile> | null): boolean {
    if (!this.load([])) return false;
    const patch = change(this.data);
    if (!patch) return false;
    const next = { ...this.data, ...patch };
    const serialized = JSON.stringify(next);
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      writeFileAtomicSync(this.filePath, serialized);
    } catch (err) {
      console.error('[PasswordStore] Failed to save:', err);
      return false;
    }
    this.data = next;
    if (patch.entries !== undefined) this.notifyEntriesChanged();
    this.writeBackup(serialized);
    return true;
  }

  private writeBackup(serialized: string): void {
    try {
      writeFileAtomicSync(this.backupPath, serialized);
      this.backupStale = false;
    } catch (err) {
      this.backupStale = true; // the next save or flushBackup() writes it again
      console.error('[PasswordStore] Failed to update the backup:', err);
    }
  }

  list(origin?: string): PasswordSummary[] {
    this.load([]);
    return this.data.entries
      .filter((e) => !origin || e.origin === origin)
      .map(({ id, origin: o, username, noteSecret, note, totpSecret, updatedAt }) => ({
        id,
        origin: o,
        username,
        ...(noteSecret || note ? { hasNote: true } : {}),
        ...(totpSecret ? { hasTotp: true } : {}),
        updatedAt,
      }));
  }

  /** Decrypts a saved note (or returns a legacy plaintext note). Null when absent or undecryptable. */
  async revealNote(id: string): Promise<string | null> {
    const entry = this.data.entries.find((e) => e.id === id);
    if (!entry) return null;
    if (entry.noteSecret) {
      try {
        const { result } = await safeStorage.decryptStringAsync(
          Buffer.from(entry.noteSecret, 'base64')
        );
        return result;
      } catch (err) {
        console.error('[PasswordStore] Could not decrypt a password note:', err);
        return null;
      }
    }
    return entry.note ?? null;
  }

  /** Null when the entry is gone, has no TOTP secret, or Windows cannot decrypt it. */
  async revealTotp(id: string): Promise<string | null> {
    const entry = this.data.entries.find((e) => e.id === id);
    if (!entry?.totpSecret) return null;
    try {
      const { result } = await safeStorage.decryptStringAsync(
        Buffer.from(entry.totpSecret, 'base64')
      );
      return result;
    } catch (err) {
      console.error('[PasswordStore] Could not decrypt a TOTP secret:', err);
      return null;
    }
  }

  /** Decrypts every readable entry for export or health auditing, reporting any undecryptable items. */
  async revealAll(): Promise<PasswordRevealAllResult> {
    this.load([]);
    const entries: Array<ExportablePassword & { id: string }> = [];
    let skipped = 0;
    let skippedTotp = 0;
    let skippedNotes = 0;
    for (const entry of this.data.entries) {
      const password = await this.reveal(entry.id);
      if (password === null) {
        skipped++;
        continue;
      }
      let totp: string | undefined;
      if (entry.totpSecret) {
        const revealedTotp = await this.revealTotp(entry.id);
        if (revealedTotp === null) skippedTotp++;
        else totp = revealedTotp;
      }
      let note: string | undefined;
      if (entry.noteSecret || entry.note) {
        const revealedNote = await this.revealNote(entry.id);
        if (revealedNote === null) skippedNotes++;
        else if (revealedNote) note = revealedNote;
      }
      entries.push({
        id: entry.id,
        origin: entry.origin,
        username: entry.username,
        password,
        ...(note ? { note } : {}),
        ...(totp ? { totp } : {}),
      });
    }
    return { entries, skipped, skippedTotp, skippedNotes };
  }

  /** Null when the entry is gone or Windows cannot decrypt it (e.g. the profile came from another PC). */
  async reveal(id: string): Promise<string | null> {
    const entry = this.data.entries.find((e) => e.id === id);
    if (!entry) return null;
    try {
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(
        Buffer.from(entry.secret, 'base64')
      );
      if (shouldReEncrypt) {
        await this.reEncryptEntry(id, entry.secret, result);
      }
      return result;
    } catch (err) {
      console.error('[PasswordStore] Could not decrypt a password:', err);
      return null;
    }
  }

  /** Replaces only `oldSecret`: a password saved while this one was being encrypted must win. */
  private async reEncryptEntry(id: string, oldSecret: string, plaintext: string): Promise<void> {
    try {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) return;
      const secret = (await safeStorage.encryptStringAsync(plaintext)).toString('base64');
      const isSame = (e: { id: string; secret: string }) => e.id === id && e.secret === oldSecret;
      if (!this.data.entries.some(isSame)) return;
      this.commit(({ entries }) => ({ entries: entries.map((e) => (isSame(e) ? { ...e, secret } : e)) }));
    } catch (err) {
      console.error('[PasswordStore] Could not re-encrypt a password, the old copy stays:', err);
    }
  }

  /** Adds a login, or replaces the password of the same username on the same origin when allowed. */
  async save(
    origin: string,
    username: string,
    password: string,
    extras?: { note?: string; totp?: string; allowOverwrite?: boolean }
  ): Promise<boolean> {
    const validOrigin = toLoginOrigin(origin);
    if (!validOrigin || !password || password.length > MAX_PASSWORD_LENGTH || username.length > MAX_USERNAME_LENGTH) {
      return false;
    }
    const allowOverwrite = extras?.allowOverwrite ?? true;
    const trimmedNote = extras?.note !== undefined ? extras.note.trim().slice(0, MAX_NOTE_LENGTH) : undefined;
    let secret: string;
    let noteSecret: string | undefined;
    let totpSecret: string | undefined;
    try {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) return false;
      secret = (await safeStorage.encryptStringAsync(password)).toString('base64');
      if (trimmedNote) {
        noteSecret = (await safeStorage.encryptStringAsync(trimmedNote)).toString('base64');
      }
      if (extras?.totp) {
        const normalizedTotp = normalizeTotpInput(extras.totp);
        if (!normalizedTotp) return false;
        totpSecret = (await safeStorage.encryptStringAsync(normalizedTotp)).toString('base64');
      }
    } catch (err) {
      console.error('[PasswordStore] Could not encrypt a password:', err);
      return false;
    }
    return this.commit(({ entries }) => {
      const known = entries.find((e) => e.origin === validOrigin && e.username === username);
      if (known && !allowOverwrite) return null;
      const keepNoteSecret =
        extras?.note !== undefined ? noteSecret : known?.noteSecret;
      const keepLegacyNote =
        extras?.note !== undefined || keepNoteSecret ? undefined : known?.note;
      const keepTotpSecret =
        extras?.totp !== undefined ? totpSecret : known?.totpSecret;
      const entry: StoredPassword = {
        id: known?.id ?? createId('pw'),
        origin: validOrigin,
        username,
        secret,
        ...(keepNoteSecret ? { noteSecret: keepNoteSecret } : {}),
        ...(keepLegacyNote ? { note: keepLegacyNote } : {}),
        ...(keepTotpSecret ? { totpSecret: keepTotpSecret } : {}),
        updatedAt: Date.now(),
      };
      return { entries: known ? entries.map((e) => (e === known ? entry : e)) : [...entries, entry] };
    });
  }

  /** Edits an existing saved login by id. Keeps existing password/note/TOTP when omitted; refuses conflicts unless overwrite is true. */
  async update(
    id: string,
    patch: { origin: string; username: string; password?: string; note?: string; totp?: string },
    options?: { overwrite?: boolean }
  ): Promise<{ ok: boolean; conflict?: boolean; error?: string }> {
    if (!this.load([])) {
      return { ok: false, error: 'Kayıtlı şifreler dosyası şu anda açılamıyor.' };
    }
    const existing = this.data.entries.find((e) => e.id === id);
    if (!existing) return { ok: false, error: 'Düzenlenecek şifre bulunamadı.' };

    const validOrigin = toLoginOrigin(patch.origin);
    if (!validOrigin) {
      return { ok: false, error: 'Geçersiz adres (yalnızca HTTPS veya yerel ağ adresleri desteklenir).' };
    }
    const username = patch.username.trim();
    if (username.length > MAX_USERNAME_LENGTH) {
      return { ok: false, error: 'Kullanıcı adı çok uzun.' };
    }
    if (patch.password !== undefined && patch.password.length > MAX_PASSWORD_LENGTH) {
      return { ok: false, error: 'Şifre çok uzun.' };
    }

    const overwrite = options?.overwrite ?? false;
    if (
      !overwrite &&
      this.data.entries.some((e) => e.id !== id && e.origin === validOrigin && e.username === username)
    ) {
      return {
        ok: false,
        conflict: true,
        error: 'Bu site ve kullanıcı adı için zaten kayıtlı başka bir şifre var.',
      };
    }

    let encryptedPassword: string | undefined;
    let totpChange: { value: string | undefined } | null = null;
    let noteChange: { value: string | undefined } | null = null;

    const trimmedNote = patch.note !== undefined ? patch.note.trim().slice(0, MAX_NOTE_LENGTH) : undefined;
    const trimmedTotp = patch.totp !== undefined ? patch.totp.trim() : undefined;
    const needsEncrypt = Boolean(patch.password) || Boolean(trimmedTotp) || Boolean(trimmedNote);

    if (needsEncrypt) {
      try {
        if (!(await safeStorage.isAsyncEncryptionAvailable())) {
          return { ok: false, error: 'Windows şifreleme hizmeti kullanılamıyor.' };
        }
        if (patch.password) {
          encryptedPassword = (await safeStorage.encryptStringAsync(patch.password)).toString('base64');
        }
        if (trimmedNote !== undefined) {
          noteChange = {
            value: trimmedNote
              ? (await safeStorage.encryptStringAsync(trimmedNote)).toString('base64')
              : undefined,
          };
        }
        if (trimmedTotp !== undefined) {
          if (!trimmedTotp) {
            totpChange = { value: undefined };
          } else {
            const normalized = normalizeTotpInput(trimmedTotp);
            if (!normalized) {
              return { ok: false, error: 'Geçersiz 2FA (TOTP) anahtarı veya otpauth:// adresi.' };
            }
            totpChange = {
              value: (await safeStorage.encryptStringAsync(normalized)).toString('base64'),
            };
          }
        }
      } catch (err) {
        console.error('[PasswordStore] Could not encrypt updated password:', err);
        return { ok: false, error: 'Şifre şifrelenemedi.' };
      }
    } else {
      if (trimmedNote !== undefined) noteChange = { value: undefined };
      if (trimmedTotp !== undefined) totpChange = { value: undefined };
    }

    let conflictHit = false;
    let missingHit = false;
    const committed = this.commit(({ entries }) => {
      const target = entries.find((e) => e.id === id);
      if (!target) {
        missingHit = true;
        return null;
      }
      const duplicate = entries.find(
        (e) => e.id !== id && e.origin === validOrigin && e.username === username
      );
      if (duplicate && !overwrite) {
        conflictHit = true;
        return null;
      }
      // Always take unchanged secrets from the latest `target` inside commit so concurrent saves win
      const nextSecret = encryptedPassword ?? target.secret;
      const nextNoteSecret = noteChange ? noteChange.value : target.noteSecret;
      const nextLegacyNote = noteChange || nextNoteSecret ? undefined : target.note;
      const nextTotpSecret = totpChange ? totpChange.value : target.totpSecret;
      const updated: StoredPassword = {
        id: target.id,
        origin: validOrigin,
        username,
        secret: nextSecret,
        ...(nextNoteSecret ? { noteSecret: nextNoteSecret } : {}),
        ...(nextLegacyNote ? { note: nextLegacyNote } : {}),
        ...(nextTotpSecret ? { totpSecret: nextTotpSecret } : {}),
        updatedAt: Date.now(),
      };
      return {
        entries: entries
          .filter((e) => e.id === id || !(e.origin === validOrigin && e.username === username))
          .map((e) => (e.id === id ? updated : e)),
      };
    });
    if (missingHit) return { ok: false, error: 'Düzenlenecek şifre bulunamadı.' };
    if (conflictHit) {
      return {
        ok: false,
        conflict: true,
        error: 'Bu site ve kullanıcı adı için zaten kayıtlı başka bir şifre var.',
      };
    }
    return committed
      ? { ok: true }
      : { ok: false, error: 'Şifre kaydedilemedi. Disk alanını ve izinleri kontrol edin.' };
  }

  delete(id: string): boolean {
    return this.commit(({ entries }) => ({ entries: entries.filter((e) => e.id !== id) }));
  }

  /**
   * Encrypts and imports a batch of logins in a single atomic write (and `.bak` sync).
   * Respects file-lock safety and merges cleanly against any concurrent save/delete.
   */
  async importMany(
    items: ReadonlyArray<{ origin: string; username: string; password: string; note?: string; totp?: string }>,
    options?: { overwrite?: boolean; maxEntries?: number }
  ): Promise<PasswordBatchImportResult> {
    if (!this.load([])) {
      return {
        ok: false,
        added: 0,
        updated: 0,
        skipped: 0,
        error: 'Kayıtlı şifreler dosyası şu anda açılamıyor.',
      };
    }

    let encryptionReady = false;
    try {
      encryptionReady = await safeStorage.isAsyncEncryptionAvailable();
    } catch (err) {
      console.error('[PasswordStore] Could not check encryption availability:', err);
    }
    if (!encryptionReady) {
      return {
        ok: false,
        added: 0,
        updated: 0,
        skipped: 0,
        error: 'Windows şifreleme hizmeti kullanılamıyor.',
      };
    }

    const overwrite = options?.overwrite ?? false;
    const maxEntries = options?.maxEntries ?? MAX_SAVED_PASSWORDS;
    const existingKeys = new Set(this.data.entries.map((e) => `${e.origin}\0${e.username}`));
    const seen = new Set<string>();
    const toEncrypt: Array<{
      key: string;
      origin: string;
      username: string;
      password: string;
      note?: string;
      totp?: string;
    }> = [];
    let preSkipped = 0;
    let plannedAdds = 0;
    let limitReached = false;

    for (const item of items) {
      const origin = toLoginOrigin(item.origin);
      if (
        !origin ||
        origin !== item.origin ||
        !item.password ||
        item.password.length > MAX_PASSWORD_LENGTH ||
        item.username.length > MAX_USERNAME_LENGTH
      ) {
        preSkipped++;
        continue;
      }
      const key = `${origin}\0${item.username}`;
      if (seen.has(key)) {
        preSkipped++;
        continue;
      }
      seen.add(key);

      const exists = existingKeys.has(key);
      if (exists && !overwrite) {
        preSkipped++;
        continue;
      }
      if (!exists && this.data.entries.length + plannedAdds >= maxEntries) {
        preSkipped++;
        limitReached = true;
        continue;
      }
      if (!exists) plannedAdds++;
      const cleanNote = item.note?.trim().slice(0, MAX_NOTE_LENGTH) || undefined;
      const cleanTotp = item.totp ? normalizeTotpInput(item.totp) ?? undefined : undefined;
      toEncrypt.push({
        key,
        origin,
        username: item.username,
        password: item.password,
        note: cleanNote,
        totp: cleanTotp,
      });
    }

    if (toEncrypt.length === 0) {
      return { ok: true, added: 0, updated: 0, skipped: preSkipped, limitReached };
    }

    const encrypted: Array<{
      key: string;
      origin: string;
      username: string;
      secret: string;
      noteSecret?: string;
      totpSecret?: string;
    }> = [];
    try {
      for (const item of toEncrypt) {
        const secret = (await safeStorage.encryptStringAsync(item.password)).toString('base64');
        const noteSecret = item.note
          ? (await safeStorage.encryptStringAsync(item.note)).toString('base64')
          : undefined;
        const totpSecret = item.totp
          ? (await safeStorage.encryptStringAsync(item.totp)).toString('base64')
          : undefined;
        encrypted.push({
          key: item.key,
          origin: item.origin,
          username: item.username,
          secret,
          noteSecret,
          totpSecret,
        });
      }
    } catch (err) {
      console.error('[PasswordStore] Could not encrypt imported passwords:', err);
      return {
        ok: false,
        added: 0,
        updated: 0,
        skipped: 0,
        error: 'Şifreler şifrelenemedi.',
      };
    }

    let added = 0;
    let updated = 0;
    let commitSkipped = 0;
    let commitLimitReached = limitReached;

    const committed = this.commit(({ entries }) => {
      const next = [...entries];
      const indexByKey = new Map<string, number>();
      next.forEach((e, i) => indexByKey.set(`${e.origin}\0${e.username}`, i));
      const now = Date.now();
      added = 0;
      updated = 0;
      commitSkipped = 0;
      commitLimitReached = limitReached;

      for (const item of encrypted) {
        const idx = indexByKey.get(item.key);
        if (idx !== undefined) {
          if (!overwrite) {
            commitSkipped++;
            continue;
          }
          const prev = next[idx];
          const nextNoteSecret = item.noteSecret ?? prev.noteSecret;
          const nextLegacyNote = nextNoteSecret ? undefined : prev.note;
          next[idx] = {
            id: prev.id,
            origin: prev.origin,
            username: prev.username,
            secret: item.secret,
            ...(nextNoteSecret ? { noteSecret: nextNoteSecret } : {}),
            ...(nextLegacyNote ? { note: nextLegacyNote } : {}),
            ...(item.totpSecret
              ? { totpSecret: item.totpSecret }
              : prev.totpSecret
                ? { totpSecret: prev.totpSecret }
                : {}),
            updatedAt: now,
          };
          updated++;
        } else {
          if (next.length >= maxEntries) {
            commitSkipped++;
            commitLimitReached = true;
            continue;
          }
          indexByKey.set(item.key, next.length);
          next.push({
            id: createId('pw'),
            origin: item.origin,
            username: item.username,
            secret: item.secret,
            ...(item.noteSecret ? { noteSecret: item.noteSecret } : {}),
            ...(item.totpSecret ? { totpSecret: item.totpSecret } : {}),
            updatedAt: now,
          });
          added++;
        }
      }
      return { entries: next };
    });

    if (!committed) {
      return {
        ok: false,
        added: 0,
        updated: 0,
        skipped: 0,
        error: 'Şifreler dosyaya yazılamadı. Disk alanını ve izinleri kontrol edin.',
      };
    }

    return {
      ok: true,
      added,
      updated,
      skipped: preSkipped + commitSkipped,
      limitReached: commitLimitReached,
    };
  }

  getNeverOrigins(): string[] {
    this.load([]);
    return this.data.neverOrigins;
  }

  setNever(origin: string, never: boolean): boolean {
    return this.commit(({ neverOrigins }) => {
      const others = neverOrigins.filter((o) => o !== origin);
      return { neverOrigins: never ? [...others, origin] : others };
    });
  }

  flushBackup(): void {
    if (this.backupStale) this.writeBackup(JSON.stringify(this.data));
  }

  dispose(): void {
    this.flushBackup();
  }
}
