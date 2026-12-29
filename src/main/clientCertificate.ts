import { BrowserWindow, dialog, session, type Certificate, type Event, type WebContents } from 'electron';
import { DEFAULT_UI_LANGUAGE, t } from '../shared/i18n';
import type { UiLanguage } from '../shared/types';
import { formatSiteForPrompt } from './urlUtils';

/** After this many declines on one page within the window, silence further prompts on it for 60 s. */
export const MAX_DECLINES_BEFORE_COOLDOWN = 3;
/** Silence duration after repeated declines on one page so it cannot trap the user. */
export const CLIENT_CERT_DECLINE_COOLDOWN_MS = 60_000;
/** Keep native message boxes readable on Windows by showing at most four certificates per step. */
export const CERTS_PER_DIALOG = 4;

const MAX_DETAIL_NAME_LEN = 80;
const MAX_BUTTON_NAME_LEN = 36;

export type SelectClientCertificateListener = (
  event: Event,
  webContents: WebContents | null,
  url: string,
  certificateList: Certificate[],
  callback: (certificate?: Certificate) => void
) => void;

export interface ClientCertificateHandlerOptions {
  now?: () => number;
  cooldownMs?: number;
  maxDeclinesBeforeCooldown?: number;
  getLanguage?: () => UiLanguage;
}

interface PendingRequest {
  wc: WebContents;
  requestHost: string;
  certificateList: Certificate[];
  respond: (certificate?: Certificate) => void;
  cleanup: () => void;
}

interface PromptGroup {
  key: string;
  requestHost: string;
  requests: PendingRequest[];
}

type PromptOutcome =
  | { kind: 'selected'; fingerprint: string; certificate: Certificate }
  | { kind: 'declined' }
  | { kind: 'aborted' };

/** Strip control and bidirectional formatting characters, collapse whitespace, and cap length. */
function sanitizeCertText(raw: string | undefined, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const chars = Array.from(cleaned);
  if (chars.length <= maxLen) return cleaned;
  return `${chars.slice(0, maxLen - 1).join('').trimEnd()}…`;
}

function formatCertExpiry(validExpiry: number, lang: UiLanguage): string {
  if (typeof validExpiry !== 'number' || !Number.isFinite(validExpiry) || validExpiry <= 0) {
    return t(lang, 'cert.unknownExpiry');
  }
  const d = new Date(validExpiry * 1000);
  if (Number.isNaN(d.getTime())) return t(lang, 'cert.unknownExpiry');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  return lang === 'tr' ? `${day}.${month}.${d.getUTCFullYear()}` : `${d.getUTCFullYear()}-${month}-${day}`;
}

function certSubject(cert: Certificate, maxLen: number, lang: UiLanguage): string {
  return (
    sanitizeCertText(
      cert.subjectName || cert.subject?.commonName || cert.subject?.organizations?.[0],
      maxLen
    ) || t(lang, 'cert.unnamed')
  );
}

function certIssuer(cert: Certificate, maxLen: number, lang: UiLanguage): string {
  return (
    sanitizeCertText(
      cert.issuerName || cert.issuer?.commonName || cert.issuer?.organizations?.[0],
      maxLen
    ) || t(lang, 'cert.unknownIssuer')
  );
}

/**
 * Parse the `url` argument of Electron's `select-client-certificate` event into a normalized host.
 * Electron emits Chromium's `HostPortPair::ToString()` (`host:port`, e.g. `client.badssl.com:443`
 * or `127.0.0.1:8443`), without a scheme; full `https:`/`wss:` URLs are also accepted.
 * Default port `:443` is stripped by `URL.host` so it matches `wc.mainFrame.url`.
 */
function parseRequestHost(rawUrl: string): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  const hasScheme = trimmed.includes('://');
  let parsed: URL;
  try {
    parsed = new URL(hasScheme ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }
  if (hasScheme) {
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'wss:') return null;
  } else if (
    parsed.pathname !== '/' ||
    parsed.search !== '' ||
    parsed.hash !== '' ||
    parsed.username !== '' ||
    parsed.password !== ''
  ) {
    return null;
  }
  return parsed.host ? parsed.host.toLowerCase() : null;
}

function extractPageHost(wc: WebContents): string | null {
  if (wc.isDestroyed()) return null;
  let rawUrl = '';
  try {
    rawUrl = wc.mainFrame?.url || '';
  } catch {
    return null;
  }
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.host.toLowerCase() || null;
  } catch {
    return null;
  }
}

function isShellWebContents(wc: WebContents, mainWindow: BrowserWindow | null): boolean {
  if (mainWindow && !mainWindow.isDestroyed() && wc === mainWindow.webContents) {
    return true;
  }
  const defaultSession = (session as { defaultSession?: unknown }).defaultSession;
  return Boolean(defaultSession && wc.session === defaultSession);
}

function resolveParentWindow(
  wc: WebContents,
  getMainWindow: () => BrowserWindow | null
): BrowserWindow | null {
  if (!wc.isDestroyed()) {
    const ownWindow = BrowserWindow.fromWebContents(wc);
    if (ownWindow && !ownWindow.isDestroyed()) {
      return ownWindow;
    }
  }
  const main = getMainWindow();
  return main && !main.isDestroyed() ? main : null;
}

function buildDialogOptions(
  requestHost: string,
  embedderHost: string | null,
  certificates: Certificate[],
  offset: number,
  lang: UiLanguage
): { options: Electron.MessageBoxOptions; page: Certificate[]; hasMore: boolean } {
  const page = certificates.slice(offset, offset + CERTS_PER_DIALOG);
  const hasMore = certificates.length > CERTS_PER_DIALOG;

  const message = embedderHost
    ? t(lang, 'cert.messageEmbedded', {
        host: formatSiteForPrompt(requestHost),
        embedder: formatSiteForPrompt(embedderHost),
      })
    : t(lang, 'cert.message', { host: formatSiteForPrompt(requestHost) });

  const lines = [t(lang, 'cert.detailIntro'), ''];
  if (hasMore) {
    lines.push(
      t(lang, 'cert.listHeader', {
        start: offset + 1,
        end: offset + page.length,
        total: certificates.length,
      })
    );
  }
  page.forEach((cert, i) => {
    const index = offset + i + 1;
    lines.push(`${index}. ${certSubject(cert, MAX_DETAIL_NAME_LEN, lang)}`);
    lines.push(
      t(lang, 'cert.issuerExpiry', {
        issuer: certIssuer(cert, MAX_DETAIL_NAME_LEN, lang),
        expiry: formatCertExpiry(cert.validExpiry, lang),
      })
    );
  });

  const buttons = [
    t(lang, 'cert.sendNone'),
    ...page.map((cert, i) => `${offset + i + 1}. ${certSubject(cert, MAX_BUTTON_NAME_LEN, lang)}`),
  ];
  if (hasMore) {
    buttons.push(t(lang, 'cert.more'));
  }

  return {
    page,
    hasMore,
    options: {
      type: 'question',
      title: t(lang, 'cert.title'),
      message,
      detail: lines.join('\n'),
      buttons,
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    },
  };
}

/**
 * Handles Electron's `app` `select-client-certificate` event so certificates from the OS store
 * are never sent silently. Always prevents Electron's default and answers every callback once.
 */
export function createClientCertificateHandler(
  mainWindowOrGetter: BrowserWindow | null | (() => BrowserWindow | null),
  options: ClientCertificateHandlerOptions = {}
): SelectClientCertificateListener {
  const getMainWindow =
    typeof mainWindowOrGetter === 'function' ? mainWindowOrGetter : () => mainWindowOrGetter;
  const now = options.now ?? (() => Date.now());
  const cooldownMs = options.cooldownMs ?? CLIENT_CERT_DECLINE_COOLDOWN_MS;
  const maxDeclinesBeforeCooldown =
    options.maxDeclinesBeforeCooldown ?? MAX_DECLINES_BEFORE_COOLDOWN;
  const getLanguage = options.getLanguage ?? (() => DEFAULT_UI_LANGUAGE);

  const sessionIds = new WeakMap<object, number>();
  let nextSessionId = 1;
  const getSessionKey = (wc: WebContents): number => {
    const ses = wc.session as object | null | undefined;
    if (!ses || typeof ses !== 'object') return 0;
    let id = sessionIds.get(ses);
    if (id === undefined) {
      id = nextSessionId++;
      sessionIds.set(ses, id);
    }
    return id;
  };

  const recentDeclines = new Map<number, number[]>();
  const silencedUntil = new Map<number, number>();
  const isInCooldown = (wcId: number): boolean => now() < (silencedUntil.get(wcId) ?? 0);
  const recordDecline = (wcId: number): void => {
    const current = now();
    const cutoff = current - cooldownMs;
    for (const [id, until] of silencedUntil) {
      if (until <= current) silencedUntil.delete(id);
    }
    for (const [id, times] of recentDeclines) {
      const kept = times.filter((t) => t > cutoff);
      if (kept.length === 0) recentDeclines.delete(id);
      else recentDeclines.set(id, kept);
    }
    const times = [...(recentDeclines.get(wcId) ?? []), current];
    if (times.length >= maxDeclinesBeforeCooldown) {
      silencedUntil.set(wcId, current + cooldownMs);
      recentDeclines.delete(wcId);
    } else {
      recentDeclines.set(wcId, times);
    }
  };

  const groupsByKey = new Map<string, PromptGroup>();
  const queue: PromptGroup[] = [];
  let processing = false;

  const promptForGroup = async (group: PromptGroup): Promise<PromptOutcome> => {
    const lead = group.requests.find((r) => !r.wc.isDestroyed());
    if (!lead) return { kind: 'aborted' };

    const certificates = lead.certificateList;
    const pageHost = extractPageHost(lead.wc);
    const embedderHost = pageHost && pageHost !== group.requestHost ? pageHost : null;

    let offset = 0;
    while (true) {
      const live = group.requests.find((r) => !r.wc.isDestroyed());
      if (!live) return { kind: 'aborted' };

      const parentWindow = resolveParentWindow(live.wc, getMainWindow);
      if (!parentWindow) return { kind: 'aborted' };

      const { options: dialogOptions, page, hasMore } = buildDialogOptions(
        group.requestHost,
        embedderHost,
        certificates,
        offset,
        getLanguage()
      );

      let response: number;
      try {
        const res = await dialog.showMessageBox(parentWindow, dialogOptions);
        response = res.response;
      } catch {
        return { kind: 'aborted' };
      }

      if (response === 0) {
        return { kind: 'declined' };
      }
      if (response >= 1 && response <= page.length) {
        const chosen = page[response - 1];
        return { kind: 'selected', fingerprint: chosen.fingerprint, certificate: chosen };
      }
      if (hasMore && response === page.length + 1) {
        offset = offset + CERTS_PER_DIALOG < certificates.length ? offset + CERTS_PER_DIALOG : 0;
        continue;
      }
      return { kind: 'declined' };
    }
  };

  const runGroup = async (group: PromptGroup): Promise<void> => {
    // Drop requests whose page closed or entered cooldown while waiting in the queue
    const active: PendingRequest[] = [];
    for (const req of group.requests) {
      if (req.wc.isDestroyed() || isInCooldown(req.wc.id)) {
        req.cleanup();
        req.respond();
      } else {
        active.push(req);
      }
    }
    group.requests = active;

    if (group.requests.length === 0) {
      groupsByKey.delete(group.key);
      return;
    }

    const outcome = await promptForGroup(group);

    // Detach the group before running callbacks so re-entrant requests start a fresh cycle
    groupsByKey.delete(group.key);
    const settled = group.requests.splice(0);

    if (outcome.kind === 'declined') {
      const declinedPages = new Set<number>();
      for (const req of settled) {
        if (!req.wc.isDestroyed()) {
          declinedPages.add(req.wc.id);
        }
      }
      for (const wcId of declinedPages) {
        recordDecline(wcId);
      }
    }

    for (const req of settled) {
      req.cleanup();
      if (outcome.kind === 'selected' && !req.wc.isDestroyed()) {
        const match = outcome.fingerprint
          ? req.certificateList.find((c) => c.fingerprint === outcome.fingerprint)
          : req.certificateList.find((c) => c === outcome.certificate);
        req.respond(match);
      } else {
        req.respond();
      }
    }
  };

  const processQueue = async (): Promise<void> => {
    processing = true;
    try {
      while (queue.length > 0) {
        const next = queue.shift()!;
        await runGroup(next);
      }
    } finally {
      processing = false;
      if (queue.length > 0) {
        void processQueue();
      }
    }
  };

  return (event, webContents, url, certificateList, callback) => {
    // Must come first: without preventDefault() Electron sends the first store certificate silently
    event.preventDefault();

    let answered = false;
    const respond = (certificate?: Certificate): void => {
      if (answered) return;
      answered = true;
      if (certificate) callback(certificate);
      else callback();
    };

    if (!webContents || webContents.isDestroyed()) {
      respond();
      return;
    }
    if (isShellWebContents(webContents, getMainWindow())) {
      respond();
      return;
    }
    if (!Array.isArray(certificateList) || certificateList.length === 0) {
      respond();
      return;
    }

    const requestHost = parseRequestHost(url);
    if (!requestHost) {
      respond();
      return;
    }

    if (isInCooldown(webContents.id)) {
      respond();
      return;
    }

    const onDestroyed = (): void => {
      respond();
    };
    webContents.once('destroyed', onDestroyed);
    const cleanup = (): void => {
      try {
        if (!webContents.isDestroyed()) {
          webContents.removeListener('destroyed', onDestroyed);
        }
      } catch {
        // WebContents may already be torn down
      }
    };

    const req: PendingRequest = {
      wc: webContents,
      requestHost,
      certificateList,
      respond,
      cleanup,
    };

    const groupKey = `${getSessionKey(webContents)}|${requestHost}`;
    const existing = groupsByKey.get(groupKey);
    if (existing) {
      existing.requests.push(req);
      return;
    }

    const group: PromptGroup = {
      key: groupKey,
      requestHost,
      requests: [req],
    };
    groupsByKey.set(groupKey, group);
    queue.push(group);
    if (!processing) {
      void processQueue();
    }
  };
}
