import fs from 'node:fs';
import path from 'node:path';
import { sanitizePageUrl } from './urlUtils';

const MAX_HISTORY_ENTRIES = 2500;
const SAVE_DEBOUNCE_MS = 1000;

export interface HistoryEntry {
  scope: string; // workspaceId when isolated, or 'shared'
  url: string;
  title: string;
  favicon?: string;
  visitCount: number;
  lastVisitedAt: number;
}

export class HistoryStore {
  private filePath: string;
  private entries: HistoryEntry[] = [];
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'history.json');
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
      if (!Array.isArray(raw)) return;
      const cleaned: HistoryEntry[] = [];
      for (const item of raw) {
        if (cleaned.length >= MAX_HISTORY_ENTRIES) break;
        if (!item || typeof item !== 'object') continue;
        const o = item as Partial<HistoryEntry>;
        const safeUrl = typeof o.url === 'string' ? sanitizePageUrl(o.url) : null;
        if (!safeUrl || typeof o.scope !== 'string' || !o.scope) continue;
        cleaned.push({
          scope: o.scope.slice(0, 64),
          url: safeUrl,
          title: typeof o.title === 'string' && o.title.trim() ? o.title.trim().slice(0, 200) : safeUrl,
          favicon: typeof o.favicon === 'string' && o.favicon.length <= 2048 ? o.favicon : undefined,
          visitCount: typeof o.visitCount === 'number' && o.visitCount > 0 ? Math.round(o.visitCount) : 1,
          lastVisitedAt: typeof o.lastVisitedAt === 'number' ? o.lastVisitedAt : Date.now(),
        });
      }
      this.entries = cleaned;
    } catch {
      this.entries = [];
    }
  }

  recordVisit(scope: string, rawUrl: string, title?: string, favicon?: string): void {
    const safeUrl = sanitizePageUrl(rawUrl);
    if (!safeUrl) return;
    const now = Date.now();
    const cleanFavicon = favicon && favicon.length <= 2048 ? favicon : undefined;
    const existing = this.entries.find((e) => e.scope === scope && e.url === safeUrl);

    if (existing) {
      existing.visitCount = Math.min(99999, existing.visitCount + 1);
      existing.lastVisitedAt = now;
      if (title && title.trim() && title.trim() !== 'Yeni Sekme') {
        existing.title = title.trim().slice(0, 200);
      }
      if (cleanFavicon) {
        existing.favicon = cleanFavicon;
      }
    } else {
      this.entries.unshift({
        scope,
        url: safeUrl,
        title: title && title.trim() ? title.trim().slice(0, 200) : safeUrl,
        favicon: cleanFavicon,
        visitCount: 1,
        lastVisitedAt: now,
      });
      if (this.entries.length > MAX_HISTORY_ENTRIES) {
        this.entries.sort((a, b) => b.lastVisitedAt - a.lastVisitedAt);
        this.entries.length = MAX_HISTORY_ENTRIES;
      }
    }

    this.scheduleSave();
  }

  updateMetadata(scope: string, rawUrl: string, patch: { title?: string; favicon?: string }): void {
    const safeUrl = sanitizePageUrl(rawUrl);
    if (!safeUrl) return;
    const existing = this.entries.find((e) => e.scope === scope && e.url === safeUrl);
    if (!existing) return;

    let changed = false;
    if (patch.title && patch.title.trim() && existing.title !== patch.title.trim()) {
      existing.title = patch.title.trim().slice(0, 200);
      changed = true;
    }
    if (patch.favicon && patch.favicon.length <= 2048 && existing.favicon !== patch.favicon) {
      existing.favicon = patch.favicon;
      changed = true;
    }
    if (changed) {
      this.scheduleSave();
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
    if (this.entries.length !== before) {
      this.saveImmediate();
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveImmediate();
    }, SAVE_DEBOUNCE_MS);
  }

  saveImmediate(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.entries, null, 2), 'utf-8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      // non-fatal
    }
  }

  dispose(): void {
    this.saveImmediate();
  }
}
