import { safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { PasswordSummary } from '../shared/types';
import { quarantineCorruptFile, readFileWithRetrySync, writeFileAtomicSync } from './fileUtils';
import { createId } from './storage';
import { isPrivateHost } from './urlUtils';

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

interface StoredPassword extends PasswordSummary {
  /** The password, encrypted by safeStorage (DPAPI on Windows), as base64. */
  secret: string;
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
        .map(({ id, origin, username, secret, updatedAt }) => ({ id, origin, username, secret, updatedAt: num(updatedAt) })),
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
  /** For the user: why saved logins are missing or came from the backup. */
  notice: string | null = null;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'passwords.json');
    this.backupPath = `${this.filePath}.bak`;
    this.load();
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
    this.notice = !corrupt
      ? null
      : this.data.entries.length > 0
        ? 'Kayıtlı şifreler dosyası bozulmuştu; şifreler yedekten geri yüklendi.'
        : 'Kayıtlı şifreler dosyası bozuk olduğu için okunamadı; dosya silinmedi, kenara ayrıldı.';
    return true;
  }

  /** Writes first and changes memory only on success, so the UI never shows an unsaved password as saved. */
  private commit(change: (current: PasswordFile) => Partial<PasswordFile>): boolean {
    if (!this.load([])) return false;
    const next = { ...this.data, ...change(this.data) };
    const serialized = JSON.stringify(next);
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      writeFileAtomicSync(this.filePath, serialized);
    } catch (err) {
      console.error('[PasswordStore] Failed to save:', err);
      return false;
    }
    this.data = next;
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
      .map(({ id, origin: o, username, updatedAt }) => ({ id, origin: o, username, updatedAt }));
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

  /** Adds a login, or replaces the password of the same username on the same origin. */
  async save(origin: string, username: string, password: string): Promise<boolean> {
    let secret: string;
    try {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) return false;
      secret = (await safeStorage.encryptStringAsync(password)).toString('base64');
    } catch (err) {
      console.error('[PasswordStore] Could not encrypt a password:', err);
      return false;
    }
    return this.commit(({ entries }) => {
      const known = entries.find((e) => e.origin === origin && e.username === username);
      const entry = { id: known?.id ?? createId('pw'), origin, username, secret, updatedAt: Date.now() };
      return { entries: known ? entries.map((e) => (e === known ? entry : e)) : [...entries, entry] };
    });
  }

  delete(id: string): boolean {
    return this.commit(({ entries }) => ({ entries: entries.filter((e) => e.id !== id) }));
  }

  /**
   * Encrypts and imports a batch of logins in a single atomic write (and `.bak` sync).
   * Respects file-lock safety and merges cleanly against any concurrent save/delete.
   */
  async importMany(
    items: ReadonlyArray<{ origin: string; username: string; password: string }>,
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
    const toEncrypt: Array<{ key: string; origin: string; username: string; password: string }> = [];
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
      toEncrypt.push({ key, origin, username: item.username, password: item.password });
    }

    if (toEncrypt.length === 0) {
      return { ok: true, added: 0, updated: 0, skipped: preSkipped, limitReached };
    }

    const encrypted: Array<{ key: string; origin: string; username: string; secret: string }> = [];
    try {
      for (const item of toEncrypt) {
        const secret = (await safeStorage.encryptStringAsync(item.password)).toString('base64');
        encrypted.push({ key: item.key, origin: item.origin, username: item.username, secret });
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
          next[idx] = { ...next[idx], secret: item.secret, updatedAt: now };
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
