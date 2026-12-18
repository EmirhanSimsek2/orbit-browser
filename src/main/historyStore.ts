import fs from 'node:fs';
import path from 'node:path';
import { sanitizePageUrl } from './urlUtils';
import { writeFileAtomicSync } from './storage';

export const MAX_HISTORY_PER_SCOPE = 1500;
export const MAX_HISTORY_TOTAL = 10000;
const SAVE_DEBOUNCE_MS = 1000;
const METADATA_SAVE_DEBOUNCE_MS = 15000;

export interface HistoryEntry {
  scope: string; // workspaceId when isolated, or 'shared'
  url: string;
  title: string;
  favicon?: string; // Hydrated at runtime from FaviconStore; never persisted inside history.json
  visitCount: number;
  lastVisitedAt: number;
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

export class HistoryStore {
  readonly filePath: string;
  readonly backupPath: string;
  private entries: HistoryEntry[] = [];
  private saveTimer: NodeJS.Timeout | null = null;
  private saveDueAt = 0;
  private lastWrittenRaw: string | null = null;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'history.json');
    this.backupPath = `${this.filePath}.bak`;
    this.load();
  }

  private tryReadHistoryFile(targetPath: string): { entries: HistoryEntry[] | null; raw: string | null } {
    try {
      if (!fs.existsSync(targetPath)) return { entries: null, raw: null };
      const rawText = fs.readFileSync(targetPath, 'utf-8');
      if (!rawText.trim()) return { entries: null, raw: null };
      const raw = JSON.parse(rawText);
      if (!Array.isArray(raw)) return { entries: null, raw: null };
      const cleaned: HistoryEntry[] = [];
      for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const o = item as Partial<HistoryEntry>;
        const safeUrl = typeof o.url === 'string' ? sanitizePageUrl(o.url) : null;
        if (!safeUrl || typeof o.scope !== 'string' || !o.scope) continue;
        cleaned.push({
          scope: o.scope.slice(0, 64),
          url: safeUrl,
          title: typeof o.title === 'string' && o.title.trim() ? o.title.trim().slice(0, 200) : safeUrl,
          visitCount: typeof o.visitCount === 'number' && o.visitCount > 0 ? Math.round(o.visitCount) : 1,
          lastVisitedAt: typeof o.lastVisitedAt === 'number' && Number.isFinite(o.lastVisitedAt) ? o.lastVisitedAt : Date.now(),
        });
      }
      return { entries: enforceHistoryLimits(cleaned), raw: rawText };
    } catch {
      return { entries: null, raw: null };
    }
  }

  private quarantineCorruptFile(targetPath: string): void {
    try {
      if (!fs.existsSync(targetPath)) return;
      const quarantinePath = `${targetPath}.corrupt-${Date.now()}`;
      fs.renameSync(targetPath, quarantinePath);
    } catch (err) {
      console.error('[HistoryStore] Failed to quarantine corrupt history file:', err);
    }
  }

  private load(): void {
    const primary = this.tryReadHistoryFile(this.filePath);
    if (primary.entries) {
      this.entries = primary.entries;
      this.lastWrittenRaw = primary.raw;
      return;
    }

    // IMPORTANT: Never let a corrupt history.json overwrite a valid .bak
    if (fs.existsSync(this.filePath)) {
      this.quarantineCorruptFile(this.filePath);
    }

    const fallback = this.tryReadHistoryFile(this.backupPath);
    if (fallback.entries) {
      this.entries = fallback.entries;
      this.saveImmediate(false);
      return;
    }

    this.entries = [];
  }

  recordVisit(scope: string, rawUrl: string, title?: string): void {
    const safeUrl = sanitizePageUrl(rawUrl);
    if (!safeUrl) return;
    const now = Date.now();
    const existing = this.entries.find((e) => e.scope === scope && e.url === safeUrl);

    if (existing) {
      existing.visitCount = Math.min(99999, existing.visitCount + 1);
      existing.lastVisitedAt = now;
      if (title && title.trim() && title.trim() !== 'Yeni Sekme') {
        existing.title = title.trim().slice(0, 200);
      }
    } else {
      this.entries.unshift({
        scope,
        url: safeUrl,
        title: title && title.trim() ? title.trim().slice(0, 200) : safeUrl,
        visitCount: 1,
        lastVisitedAt: now,
      });

      const scopedCount = this.entries.reduce((acc, e) => (e.scope === scope ? acc + 1 : acc), 0);
      if (scopedCount > MAX_HISTORY_PER_SCOPE || this.entries.length > MAX_HISTORY_TOTAL) {
        this.entries = enforceHistoryLimits(this.entries);
      }
    }

    this.scheduleSave(SAVE_DEBOUNCE_MS);
  }

  updateMetadata(scope: string, rawUrl: string, patch: { title?: string }): void {
    const safeUrl = sanitizePageUrl(rawUrl);
    if (!safeUrl) return;
    const existing = this.entries.find((e) => e.scope === scope && e.url === safeUrl);
    if (!existing) return;

    if (patch.title && patch.title.trim() && existing.title !== patch.title.trim()) {
      existing.title = patch.title.trim().slice(0, 200);
      this.scheduleSave(METADATA_SAVE_DEBOUNCE_MS);
    }
  }

  query(scope: string, rawQuery: string, limit = 6): HistoryEntry[] {
    const q = rawQuery.trim().toLocaleLowerCase('tr');
    const scoped = this.entries.filter((e) => e.scope === scope);

    if (!q) {
      return [...scoped]
        .sort((a, b) => b.lastVisitedAt - a.lastVisitedAt)
        .slice(0, limit);
    }

    const now = Date.now();
    const scored: Array<{ entry: HistoryEntry; score: number }> = [];

    for (const entry of scoped) {
      const lowerUrl = entry.url.toLocaleLowerCase('tr');
      const lowerTitle = entry.title.toLocaleLowerCase('tr');
      let host = '';
      try {
        host = new URL(entry.url).hostname.replace(/^www\./, '').toLocaleLowerCase('tr');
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

  clearScope(scope: string): void {
    const before = this.entries.length;
    this.entries = this.entries.filter((e) => e.scope !== scope);
    if (this.entries.length !== before || fs.existsSync(this.backupPath)) {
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
  }

  saveImmediate(copyPreviousToBak = true, syncBackupWithCurrent = false): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
      this.saveDueAt = 0;
    }
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const serialized = JSON.stringify(this.entries, null, 2);

      if (syncBackupWithCurrent) {
        writeFileAtomicSync(this.backupPath, serialized);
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
    } catch {
      // non-fatal
    }
  }

  dispose(): void {
    this.saveImmediate();
  }
}
