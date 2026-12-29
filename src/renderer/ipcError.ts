import { DEFAULT_UI_LANGUAGE, t } from '../shared/i18n';
import type { UiLanguage } from '../shared/types';

const IPC_INVOKE_ERROR_RE = /^Error invoking remote method\b/;
export const UNHANDLED_IPC_FAILURE_MESSAGE = t(DEFAULT_UI_LANGUAGE, 'ipc.failed');
export const IPC_TOAST_DEDUPE_MS = 5_000;

export interface IpcRejectionState {
  lastText: string;
  lastAt: number;
}

/** Localized message plus the technical detail, without Electron's "Error invoking remote method" prefix. */
export function ipcErrorText(message: string, err: unknown): string {
  const raw = err instanceof Error ? err.message : '';
  const detail = raw.replace(/^Error invoking remote method '[^']*':\s*/, '').replace(/^Error:\s*/, '').trim();
  return detail ? `${message} (${detail})` : message;
}

/**
 * Decides whether an unhandled rejection is an Electron IPC failure to surface as a toast.
 * Non-IPC errors and identical texts repeated within 5 s return null.
 */
export function unhandledIpcToastText(
  reason: unknown,
  last: IpcRejectionState | null,
  now: number,
  lang: UiLanguage = DEFAULT_UI_LANGUAGE
): { text: string; next: IpcRejectionState } | null {
  const raw = reason instanceof Error ? reason.message : '';
  if (!IPC_INVOKE_ERROR_RE.test(raw)) return null;
  const text = ipcErrorText(t(lang, 'ipc.failed'), reason);
  if (last && last.lastText === text && now - last.lastAt < IPC_TOAST_DEDUPE_MS) {
    return null;
  }
  return { text, next: { lastText: text, lastAt: now } };
}
