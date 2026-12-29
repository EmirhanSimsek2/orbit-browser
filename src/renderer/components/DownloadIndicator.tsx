import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowDown, Check } from 'lucide-react';
import type { DownloadItemState } from '../../shared/types';
import {
  DOWNLOAD_COMPLETE_HOLD_MS,
  DOWNLOAD_ERROR_HOLD_MS,
  detectDownloadTransitions,
  formatCompactBytes,
  ringDashOffset,
  summarizeActiveDownloads,
  type DownloadIndicatorPhase,
  type DownloadProgressSummary,
} from '../downloadIndicator';
import { useI18n } from '../i18n';

export interface DownloadIndicatorState {
  phase: DownloadIndicatorPhase;
  summary: DownloadProgressSummary;
  recentFilename: string | null;
  recentCount: number;
  unread: 'none' | 'completed' | 'interrupted';
  pulseKey: number;
}

interface RecentNotice {
  phase: 'idle' | 'completed' | 'interrupted';
  filename: string | null;
  count: number;
}

const IDLE_NOTICE: RecentNotice = { phase: 'idle', filename: null, count: 0 };
const EMPTY_DOWNLOADS: DownloadItemState[] = [];

/**
 * Tracks active download progress and short-lived completion/error celebrations, keeping the returned
 * object reference stable when nothing visible changed so memoised children avoid extra renders.
 */
export function useDownloadIndicator(
  downloads: DownloadItemState[] | undefined,
  downloadsDrawerOpen: boolean
): DownloadIndicatorState {
  const seenRef = useRef<Map<string, DownloadItemState['state']>>(new Map());
  const initializedRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const drawerOpenRef = useRef(downloadsDrawerOpen);
  drawerOpenRef.current = downloadsDrawerOpen;

  const [recent, setRecent] = useState<RecentNotice>(IDLE_NOTICE);
  const [unread, setUnread] = useState<'none' | 'completed' | 'interrupted'>('none');
  const [pulseKey, setPulseKey] = useState(0);

  const clearHoldTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => () => clearHoldTimer(), []);

  useEffect(() => {
    if (!downloads) return;
    const res = detectDownloadTransitions(downloads, seenRef.current, !initializedRef.current, Date.now());
    seenRef.current = res.nextSeen;
    initializedRef.current = true;

    if (res.started.length > 0) {
      setPulseKey((k) => k + 1);
    }

    if (res.completed.length > 0) {
      setRecent((prev) => ({
        phase: 'completed',
        filename: res.completed[0].filename,
        count: prev.phase === 'completed' ? prev.count + res.completed.length : res.completed.length,
      }));
      if (!drawerOpenRef.current) setUnread('completed');
      setPulseKey((k) => k + 1);
      clearHoldTimer();
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setRecent(IDLE_NOTICE);
      }, DOWNLOAD_COMPLETE_HOLD_MS);
    } else if (res.interrupted.length > 0) {
      setRecent({
        phase: 'interrupted',
        filename: res.interrupted[0].filename,
        count: res.interrupted.length,
      });
      if (!drawerOpenRef.current) setUnread('interrupted');
      setPulseKey((k) => k + 1);
      clearHoldTimer();
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setRecent(IDLE_NOTICE);
      }, DOWNLOAD_ERROR_HOLD_MS);
    }

    // Drop stale highlights when the user clears completed/interrupted downloads or switches away
    const hasCompleted = downloads.some((d) => d.state === 'completed');
    const hasInterrupted = downloads.some((d) => d.state === 'interrupted');
    setUnread((prev) => {
      if (prev === 'completed' && !hasCompleted) return 'none';
      if (prev === 'interrupted' && !hasInterrupted) return 'none';
      return prev;
    });
    setRecent((prev) => {
      if (prev.phase === 'completed' && !hasCompleted) return IDLE_NOTICE;
      if (prev.phase === 'interrupted' && !hasInterrupted) return IDLE_NOTICE;
      return prev;
    });
  }, [downloads]);

  useEffect(() => {
    if (!downloadsDrawerOpen) return;
    setUnread('none');
    clearHoldTimer();
    setRecent(IDLE_NOTICE);
  }, [downloadsDrawerOpen]);

  const list = downloads ?? EMPTY_DOWNLOADS;
  const summary = useMemo(() => summarizeActiveDownloads(list), [list]);
  const phase: DownloadIndicatorPhase = summary.activeCount > 0 ? 'progressing' : recent.phase;

  return useMemo<DownloadIndicatorState>(
    () => ({
      phase,
      summary,
      recentFilename: recent.filename,
      recentCount: recent.count,
      unread,
      pulseKey,
    }),
    [phase, summary, recent.filename, recent.count, unread, pulseKey]
  );
}

interface DownloadProgressRingProps {
  size: number;
  strokeWidth: number;
  progress: number | null;
  state: 'progressing' | 'completed' | 'interrupted';
  className?: string;
}

export const DownloadProgressRing: React.FC<DownloadProgressRingProps> = ({
  size,
  strokeWidth,
  progress,
  state,
  className,
}) => {
  const center = size / 2;
  const radius = center - strokeWidth / 2;
  const indeterminate = state === 'progressing' && progress === null;
  const effectiveProgress =
    state === 'progressing' ? (progress !== null ? Math.max(0.06, progress) : 0.34) : 1;
  const { circumference, dashOffset } = ringDashOffset(effectiveProgress, radius);

  return (
    <svg
      className={`dl-ring ${indeterminate ? 'is-indeterminate' : ''} is-${state} ${className ?? ''}`}
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      aria-hidden="true"
    >
      <circle
        className="dl-ring-track"
        cx={center}
        cy={center}
        r={radius}
        strokeWidth={strokeWidth}
      />
      <circle
        className="dl-ring-arc"
        cx={center}
        cy={center}
        r={radius}
        strokeWidth={strokeWidth}
        strokeDasharray={
          indeterminate ? `${(circumference * 0.34).toFixed(2)} ${circumference.toFixed(2)}` : circumference
        }
        strokeDashoffset={indeterminate ? 0 : dashOffset}
      />
    </svg>
  );
};

interface DownloadStripPillProps {
  indicator: DownloadIndicatorState;
  onClick: () => void;
}

/** Compact animated download capsule in the window top strip (always visible, even when sidebar is hidden). */
export const DownloadStripPill: React.FC<DownloadStripPillProps> = ({ indicator, onClick }) => {
  const { lang, t } = useI18n();
  if (indicator.phase === 'idle') return null;

  const { phase, summary, recentFilename, recentCount, pulseKey } = indicator;
  const pctText =
    summary.percent !== null ? (lang === 'tr' ? `%${summary.percent}` : `${summary.percent}%`) : null;

  let labelText = '';
  let titleText = t('sidebar.downloadsTitle');

  if (phase === 'progressing') {
    const statusText =
      pctText ?? (summary.receivedBytes > 0 ? formatCompactBytes(summary.receivedBytes) : t('app.dlInProgress'));
    if (pctText) {
      labelText = summary.activeCount > 1 ? `${summary.activeCount} · ${pctText}` : pctText;
    } else if (summary.receivedBytes > 0) {
      const compact = formatCompactBytes(summary.receivedBytes);
      labelText = summary.activeCount > 1 ? `${summary.activeCount} · ${compact}` : compact;
    } else if (summary.activeCount > 1) {
      labelText = String(summary.activeCount);
    }
    titleText =
      summary.activeCount > 1
        ? t('app.dlMultiProgressTitle', { count: summary.activeCount, status: statusText })
        : t('app.dlProgressTitle', {
            filename: summary.primaryFilename ?? t('settings.shortcuts.downloads'),
            status: statusText,
          });
  } else if (phase === 'completed') {
    labelText =
      recentCount > 1 ? t('app.dlDoneCount', { count: recentCount }) : recentFilename || t('app.dlDoneShort');
    titleText =
      recentCount > 1
        ? t('app.dlDoneMultiTitle', { count: recentCount })
        : t('app.dlDoneTitle', { filename: recentFilename ?? t('app.dlDoneShort') });
  } else if (phase === 'interrupted') {
    labelText = t('drawer.dlInterrupted');
    titleText = t('app.dlInterruptedTitle', {
      filename: recentFilename ?? t('settings.shortcuts.downloads'),
    });
  }

  return (
    <button
      type="button"
      className={`download-pill is-${phase} ${labelText ? '' : 'is-icon-only'}`}
      aria-label={titleText}
      title={titleText}
      onClick={onClick}
    >
      <span className="download-pill-icon">
        <DownloadProgressRing
          size={16}
          strokeWidth={1.8}
          progress={phase === 'progressing' ? summary.progress : 1}
          state={phase}
        />
        {phase === 'progressing' && (
          <ArrowDown size={9} strokeWidth={2.5} className="download-glyph is-drop" aria-hidden="true" />
        )}
        {phase === 'completed' && (
          <Check
            key={pulseKey}
            size={9.5}
            strokeWidth={2.8}
            className="download-glyph is-pop"
            aria-hidden="true"
          />
        )}
        {phase === 'interrupted' && (
          <AlertCircle size={10} strokeWidth={2.4} className="download-glyph" aria-hidden="true" />
        )}
      </span>
      {labelText && <span className="download-pill-text">{labelText}</span>}
    </button>
  );
};
