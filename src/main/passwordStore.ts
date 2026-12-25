import { safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { PasswordSummary } from '../shared/types';
import { asidePath, createId, readFileWithRetrySync, writeFileAtomicSync } from './storage';
import { isPrivateHost } from './urlUtils';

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
      try {
        fs.renameSync(target, asidePath(target, 'corrupt'));
      } catch (err) {
        console.error('[PasswordStore] Could not move the corrupt file aside:', err);
        return false;
      }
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
