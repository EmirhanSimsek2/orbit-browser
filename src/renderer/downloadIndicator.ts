import type { DownloadItemState } from '../shared/types';

/** How long the top-strip pill stays visible after a download completes. */
export const DOWNLOAD_COMPLETE_HOLD_MS = 6000;
/** How long the top-strip pill stays visible after a download is interrupted. */
export const DOWNLOAD_ERROR_HOLD_MS = 8000;
/** Fast downloads can start and finish between two broadcasts; treat unseen recent items as fresh. */
export const FAST_DOWNLOAD_WINDOW_MS = 10_000;
const MAX_SEEN_ENTRIES = 200;

export type DownloadIndicatorPhase = 'idle' | 'progressing' | 'completed' | 'interrupted';

export interface DownloadProgressSummary {
  activeCount: number;
  /** 0..1 when every active download reports totalBytes > 0, else null (indeterminate). */
  progress: number | null;
  /** Rounded 0..100 when determinate, else null. */
  percent: number | null;
  receivedBytes: number;
  totalBytes: number;
  primaryFilename: string | null;
}

export interface DownloadTransitionResult {
  started: DownloadItemState[];
  completed: DownloadItemState[];
  interrupted: DownloadItemState[];
  nextSeen: Map<string, DownloadItemState['state']>;
}

export function summarizeActiveDownloads(
  downloads: ReadonlyArray<DownloadItemState>
): DownloadProgressSummary {
  const active = downloads.filter((d) => d.state === 'progressing');
  if (active.length === 0) {
    return {
      activeCount: 0,
      progress: null,
      percent: null,
      receivedBytes: 0,
      totalBytes: 0,
      primaryFilename: null,
    };
  }

  let receivedBytes = 0;
  let totalBytes = 0;
  let allKnownTotal = true;
  for (const dl of active) {
    receivedBytes += Math.max(0, dl.receivedBytes);
    if (dl.totalBytes > 0) {
      totalBytes += dl.totalBytes;
    } else {
      allKnownTotal = false;
    }
  }

  if (allKnownTotal && totalBytes > 0) {
    const progress = Math.max(0, Math.min(1, receivedBytes / totalBytes));
    return {
      activeCount: active.length,
      progress,
      percent: Math.round(progress * 100),
      receivedBytes,
      totalBytes,
      primaryFilename: active[0].filename,
    };
  }

  return {
    activeCount: active.length,
    progress: null,
    percent: null,
    receivedBytes,
    totalBytes: 0,
    primaryFilename: active[0].filename,
  };
}

/**
 * Compares the latest download list against previously seen download states to find freshly started,
 * completed, or interrupted items without re-triggering on workspace switches or initial load.
 */
export function detectDownloadTransitions(
  downloads: ReadonlyArray<DownloadItemState>,
  prevSeen: ReadonlyMap<string, DownloadItemState['state']>,
  isInitial: boolean,
  now: number = Date.now()
): DownloadTransitionResult {
  const nextSeen = new Map<string, DownloadItemState['state']>(prevSeen);
  const started: DownloadItemState[] = [];
  const completed: DownloadItemState[] = [];
  const interrupted: DownloadItemState[] = [];

  for (const dl of downloads) {
    const prev = prevSeen.get(dl.id);
    nextSeen.set(dl.id, dl.state);
    if (isInitial) continue;

    if (dl.state === 'progressing' && prev === undefined) {
      started.push(dl);
    } else if (dl.state === 'completed') {
      const isFresh = prev === undefined && now - dl.startedAt <= FAST_DOWNLOAD_WINDOW_MS;
      if (prev === 'progressing' || isFresh) {
        completed.push(dl);
      }
    } else if (dl.state === 'interrupted') {
      const isFresh = prev === undefined && now - dl.startedAt <= FAST_DOWNLOAD_WINDOW_MS;
      if (prev === 'progressing' || isFresh) {
        interrupted.push(dl);
      }
    }
  }

  if (nextSeen.size > MAX_SEEN_ENTRIES) {
    const activeIds = new Set(downloads.map((d) => d.id));
    for (const id of nextSeen.keys()) {
      if (nextSeen.size <= MAX_SEEN_ENTRIES) break;
      if (!activeIds.has(id)) nextSeen.delete(id);
    }
  }

  return { started, completed, interrupted, nextSeen };
}

/** Computes SVG circle stroke circumference and dashoffset for a 0..1 progress value. */
export function ringDashOffset(progress: number, radius: number): { circumference: number; dashOffset: number } {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  const circumference = 2 * Math.PI * radius;
  return { circumference, dashOffset: circumference * (1 - clamped) };
}

export function formatCompactBytes(bytes: number): string {
  const safe = Math.max(0, bytes);
  if (safe < 1024) return `${Math.round(safe)} B`;
  if (safe < 1024 * 1024) return `${(safe / 1024).toFixed(safe < 10 * 1024 ? 1 : 0)} KB`;
  if (safe < 1024 * 1024 * 1024) return `${(safe / (1024 * 1024)).toFixed(1)} MB`;
  return `${(safe / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}
