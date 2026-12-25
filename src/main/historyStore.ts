import fs from 'node:fs';
import path from 'node:path';
import {
  foldForSearch,
  sanitizePageUrl,
  stripTitleCredentials,
  stripUrlCredentials,
} from './urlUtils';
import { asidePath, readFileWithRetrySync, writeFileAtomicSync } from './storage';

export const MAX_HISTORY_PER_SCOPE = 1500;
export const MAX_HISTORY_TOTAL = 10000;
const SAVE_DEBOUNCE_MS = 1000;
const METADATA_SAVE_DEBOUNCE_MS = 15000;
const SAVE_RETRY_MS = 60_000;

const entryKey = (e: { scope: string; url: string }): string => `${e.scope}|${e.url}`;

export interface HistoryEntry {
  scope: string; // workspaceId when isolated, or 'shared'
  url: string;
  title: string;
  favicon?: string; // Hydrated at runtime from FaviconStore; never persisted inside history.json
  visitCount: number;
  lastVisitedAt: number;
}

/** Address to store for a visited page: http(s) only and without `user:pass@`. */
function toHistoryUrl(rawUrl: string): string | null {
  const safeUrl = sanitizePageUrl(rawUrl);
  return safeUrl && stripUrlCredentials(safeUrl);
}

/** Entries that differed only by their credentials are the same page. */
function mergeSamePages(entries: HistoryEntry[]): HistoryEntry[] {
  const merged = new Map<string, HistoryEntry>();
  for (const entry of entries) {
    const key = `${entry.scope}|${entry.url}`;
    const known = merged.get(key);
    if (!known) {
      merged.set(key, entry);
      continue;
    }
    if (entry.lastVisitedAt > known.lastVisitedAt) {
      known.title = entry.title;
      known.lastVisitedAt = entry.lastVisitedAt;
    }
    known.visitCount = Math.min(99999, known.visitCount + entry.visitCount);
  }
  return [...merged.values()];
}

function enforceHistoryLimits(entries: HistoryEntry[]): HistoryEntry[] {
  const byScope = new Map<string, HistoryEntry[]>();
  for (const entry of entries) {
    let list = byScope.get(entry.scope);
    if (!list) {
      list = [];
      byScope.set(entry.scope, list);
    }
    list.push(entry);
  }

  let out: HistoryEntry[] = [];
  for (const list of byScope.values()) {
    if (list.length > MAX_HISTORY_PER_SCOPE) {
      list.sort((a, b) => b.lastVisitedAt - a.lastVisitedAt);
      list.length = MAX_HISTORY_PER_SCOPE;
    }
    out.push(...list);
  }

  out.sort((a, b) => b.lastVisitedAt - a.lastVisitedAt);
  if (out.length > MAX_HISTORY_TOTAL) {
    out.length = MAX_HISTORY_TOTAL;
  }
  return out;
}

type HistoryFileRead =
  | { status: 'ok'; entries: HistoryEntry[]; raw: string }
  | { status: 'missing' | 'corrupt' | 'unreadable' };

export class HistoryStore {
  readonly filePath: string;
  readonly backupPath: string;
  /** Replace only through setEntries() and add only in recordVisit(), so that `index` stays right. */
  private entries: HistoryEntry[] = [];
  /** The entries by scope, then by URL: a visit must not search the whole list. */
  private index = new Map<string, Map<string, HistoryEntry>>();
  private saveTimer: NodeJS.Timeout | null = null;
  private saveDueAt = 0;
  private lastWrittenRaw: string | null = null;
  /** Newest history file that was locked at startup; its entries are merged in before the first write. */
  private unreadPath: string | null = null;
  /** Scopes cleared while that file was unread, so the merge does not bring them back. */
  private clearedWhileUnread = new Set<string>();
  private deletedWhileUnread = new Set<string>();
  /** Cleared scopes and old credentials must also leave .bak, even when the first attempt failed. */
  private backupSyncPending = false;

  /** For the user: why the history is missing or came from the backup. */
  notice: string | null = null;
  private failedSaves = 0;

  constructor(
    dataDir: string,
    private onSaveFailed: () => void = () => undefined
  ) {
    this.filePath = path.join(dataDir, 'history.json');
    this.backupPath = `${this.filePath}.bak`;
    this.load();
  }

  private setEntries(entries: HistoryEntry[]): void {
    this.entries = entries;
    this.index.clear();
    for (const entry of entries) this.addToIndex(entry);
  }

  private addToIndex(entry: HistoryEntry): void {
    let scoped = this.index.get(entry.scope);
    if (!scoped) this.index.set(entry.scope, (scoped = new Map()));
    if (!scoped.has(entry.url)) scoped.set(entry.url, entry);
  }

  private readHistoryFile(targetPath: string, retryDelaysMs?: readonly number[]): HistoryFileRead {
    const file = readFileWithRetrySync(targetPath, retryDelaysMs);
    if (file.status === 'unreadable') {
      console.error(`[HistoryStore] Could not read ${targetPath}:`, file.error);
    }
    if (file.status !== 'ok') return { status: file.status };
    try {
      const raw = JSON.parse(file.raw);
      if (!Array.isArray(raw)) return { status: 'corrupt' };
      let cleaned: HistoryEntry[] = [];
      let hadCredentials = false;
      for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const o = item as Partial<HistoryEntry>;
        const storedUrl = typeof o.url === 'string' ? sanitizePageUrl(o.url) : null;
        if (!storedUrl || typeof o.scope !== 'string' || !o.scope) continue;
        const safeUrl = stripUrlCredentials(storedUrl);
        const storedTitle = typeof o.title === 'string' ? o.title.trim() : '';
        const title = stripTitleCredentials(storedTitle);
        if (safeUrl !== storedUrl || title !== storedTitle) hadCredentials = true;
        cleaned.push({
          scope: o.scope.slice(0, 64),
          url: safeUrl,
          title: title ? title.slice(0, 200) : safeUrl,
          visitCount: typeof o.visitCount === 'number' && o.visitCount > 0 ? Math.round(o.visitCount) : 1,
          lastVisitedAt: typeof o.lastVisitedAt === 'number' && Number.isFinite(o.lastVisitedAt) ? o.lastVisitedAt : Date.now(),
        });
      }
      if (hadCredentials) {
        cleaned = mergeSamePages(cleaned);
        this.backupSyncPending = true; // both files still hold them until the next save
      }
      return { status: 'ok', entries: enforceHistoryLimits(cleaned), raw: file.raw };
    } catch {
      return { status: 'corrupt' };
    }
  }

  private quarantineCorruptFile(targetPath: string): void {
    try {
      if (!fs.existsSync(targetPath)) return;
      fs.renameSync(targetPath, asidePath(targetPath, 'corrupt'));
    } catch (err) {
      console.error('[HistoryStore] Failed to quarantine corrupt history file:', err);
    }
  }

  private load(): void {
    const primary = this.readHistoryFile(this.filePath);
    if (primary.status === 'ok') {
      this.setEntries(primary.entries);
      this.lastWrittenRaw = primary.raw;
      return;
    }

    // IMPORTANT: Never let a corrupt history.json overwrite a valid .bak
    if (primary.status === 'corrupt') {
      this.quarantineCorruptFile(this.filePath);
    }
    if (primary.status === 'unreadable') this.unreadPath = this.filePath;

    const fallback = this.readHistoryFile(this.backupPath);
    if (fallback.status === 'ok') {
      this.setEntries(fallback.entries);
      if (primary.status === 'corrupt') this.notice = 'Geçmiş dosyası bozulmuştu; geçmiş yedekten geri yüklendi.';
      if (!this.unreadPath) this.saveImmediate(false);
      return;
    }
    if (fallback.status === 'unreadable') this.unreadPath ??= this.backupPath;
    if (primary.status === 'corrupt') {
      this.notice = 'Geçmiş dosyası bozuk olduğu için okunamadı; dosya silinmedi, kenara ayrıldı.';
    }
  }

  /**
   * Bring in the entries of a history file that was locked at startup. Throws while it is still
   * locked, so the caller must not overwrite it.
   */
  private mergeUnreadFile(): void {
    if (!this.unreadPath) return;
    const late = this.readHistoryFile(this.unreadPath, []);
    if (late.status === 'unreadable') throw new Error(`${this.unreadPath} is still locked`);
    if (late.status === 'corrupt') this.quarantineCorruptFile(this.unreadPath);
    if (late.status === 'ok') {
      const merged = new Map(this.entries.map((e) => [entryKey(e), e]));
      for (const entry of late.entries) {
        const key = entryKey(entry);
        if (this.clearedWhileUnread.has(entry.scope) || this.deletedWhileUnread.has(key)) continue;
        const current = merged.get(key);
        if (!current) {
          merged.set(key, entry);
        } else {
          current.visitCount = Math.max(current.visitCount, entry.visitCount);
          current.lastVisitedAt = Math.max(current.lastVisitedAt, entry.lastVisitedAt);
        }
      }
      this.setEntries(enforceHistoryLimits([...merged.values()]));
    }
    this.unreadPath = null;
    this.clearedWhileUnread.clear();
    this.deletedWhileUnread.clear();
  }

  hasScope(scope: string): boolean {
    return this.index.has(scope);
  }

  recordVisit(scope: string, rawUrl: string, title?: string): void {
    const safeUrl = toHistoryUrl(rawUrl);
    if (!safeUrl) return;
    const now = Date.now();
    const existing = this.index.get(scope)?.get(safeUrl);

    if (existing) {
      existing.visitCount = Math.min(99999, existing.visitCount + 1);
      existing.lastVisitedAt = now;
      if (title && title.trim() && title.trim() !== 'Yeni Sekme') {
        existing.title = title.trim().slice(0, 200);
      }
    } else {
      const entry: HistoryEntry = {
        scope,
        url: safeUrl,
        title: title && title.trim() ? title.trim().slice(0, 200) : safeUrl,
        visitCount: 1,
        lastVisitedAt: now,
      };
      this.entries.unshift(entry);
      this.addToIndex(entry);

      const scopedCount = this.index.get(scope)?.size ?? 0;
      if (scopedCount > MAX_HISTORY_PER_SCOPE || this.entries.length > MAX_HISTORY_TOTAL) {
        this.setEntries(enforceHistoryLimits(this.entries));
      }
    }

    this.scheduleSave(SAVE_DEBOUNCE_MS);
  }

  updateMetadata(scope: string, rawUrl: string, patch: { title?: string }): void {
    const safeUrl = toHistoryUrl(rawUrl);
    if (!safeUrl) return;
    const existing = this.index.get(scope)?.get(safeUrl);
    if (!existing) return;

    if (patch.title && patch.title.trim() && existing.title !== patch.title.trim()) {
      existing.title = patch.title.trim().slice(0, 200);
      this.scheduleSave(METADATA_SAVE_DEBOUNCE_MS);
    }
  }

  query(scope: string, rawQuery: string, limit = 6): HistoryEntry[] {
    const q = foldForSearch(rawQuery.trim());
    const scoped = this.entries.filter((e) => e.scope === scope);

    if (!q) {
      return [...scoped]
        .sort((a, b) => b.lastVisitedAt - a.lastVisitedAt)
        .slice(0, limit);
    }

    const now = Date.now();
    const scored: Array<{ entry: HistoryEntry; score: number }> = [];

    for (const entry of scoped) {
      const lowerUrl = foldForSearch(entry.url);
      const lowerTitle = foldForSearch(entry.title);
      let host = '';
      try {
        host = foldForSearch(new URL(entry.url).hostname.replace(/^www\./, ''));
      } catch {
        host = '';
      }

      let matchScore = 0;
      if (host.startsWith(q)) matchScore = 100;
      else if (host.includes(q)) matchScore = 75;
      else if (lowerTitle.startsWith(q)) matchScore = 65;
      else if (lowerTitle.includes(q)) matchScore = 45;
      else if (lowerUrl.includes(q)) matchScore = 35;
      else continue;

      const ageHours = Math.max(0, (now - entry.lastVisitedAt) / 3_600_000);
      const recencyBonus = Math.max(0, 25 - Math.log2(ageHours + 1) * 3);
      const freqBonus = Math.min(20, Math.log2(entry.visitCount + 1) * 5);

      scored.push({ entry, score: matchScore + recencyBonus + freqBonus });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map((s) => s.entry);
  }

  /** The entry must also leave `.bak`, so both files are written at once. */
  deleteEntry(scope: string, url: string): void {
    const target = this.index.get(scope)?.get(url);
    if (!target && !this.unreadPath) return;
    this.setEntries(this.entries.filter((e) => e !== target));
    if (this.unreadPath) this.deletedWhileUnread.add(entryKey({ scope, url }));
    this.saveImmediate(false, true);
  }

  clearScope(scope: string): void {
    const before = this.entries.length;
    this.setEntries(this.entries.filter((e) => e.scope !== scope));
    if (this.unreadPath) this.clearedWhileUnread.add(scope);
    if (this.entries.length !== before || this.unreadPath || fs.existsSync(this.backupPath)) {
      this.saveImmediate(false, true);
    }
  }

  private scheduleSave(delayMs = SAVE_DEBOUNCE_MS): void {
    const dueAt = Date.now() + delayMs;
    if (this.saveTimer && this.saveDueAt <= dueAt) {
      return;
    }
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
    }
    this.saveDueAt = dueAt;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveDueAt = 0;
      this.saveImmediate();
    }, delayMs);
    this.saveTimer.unref();
  }

  saveImmediate(copyPreviousToBak = true, syncBackupWithCurrent = false): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
      this.saveDueAt = 0;
    }
    if (syncBackupWithCurrent) this.backupSyncPending = true;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      this.mergeUnreadFile();
      const serialized = JSON.stringify(this.entries);

      if (this.backupSyncPending) {
        writeFileAtomicSync(this.backupPath, serialized);
      } else if (serialized === this.lastWrittenRaw && fs.existsSync(this.filePath)) {
        return; // unchanged: rewriting would only make .bak a copy of history.json
      } else if (copyPreviousToBak && fs.existsSync(this.filePath)) {
        if (this.lastWrittenRaw !== null) {
          writeFileAtomicSync(this.backupPath, this.lastWrittenRaw);
        } else {
          try {
            const prevRaw = fs.readFileSync(this.filePath, 'utf-8');
            if (Array.isArray(JSON.parse(prevRaw))) {
              writeFileAtomicSync(this.backupPath, prevRaw);
            }
          } catch {
            // Never overwrite good .bak with unreadable/corrupt history.json
          }
        }
      }

      writeFileAtomicSync(this.filePath, serialized);
      this.lastWrittenRaw = serialized;
      this.backupSyncPending = false;
      this.failedSaves = 0;
    } catch (err) {
      // Non-fatal: the entries stay in memory and the next save writes all of them again
      console.error('[HistoryStore] Failed to save history:', err);
      if (this.failedSaves++ === 0) this.onSaveFailed();
      this.scheduleSave(SAVE_RETRY_MS);
    }
  }

  dispose(): void {
    this.saveImmediate();
  }
}
