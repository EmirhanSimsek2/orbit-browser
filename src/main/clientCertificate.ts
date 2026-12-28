import { BrowserWindow, dialog, session, type Certificate, type Event, type WebContents } from 'electron';
import { formatSiteForPrompt } from './urlUtils';

/** After declining, the same page is refused silently for one minute so it cannot trap the user. */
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

function formatCertExpiry(validExpiry: number): string {
  if (typeof validExpiry !== 'number' || !Number.isFinite(validExpiry) || validExpiry <= 0) {
    return 'Bilinmiyor';
  }
  const d = new Date(validExpiry * 1000);
  if (Number.isNaN(d.getTime())) return 'Bilinmiyor';
  const day = String(d.getUTCDate()).padStart(2, '0');
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${day}.${month}.${d.getUTCFullYear()}`;
}

function certSubject(cert: Certificate, maxLen: number): string {
  return (
    sanitizeCertText(
      cert.subjectName || cert.subject?.commonName || cert.subject?.organizations?.[0],
      maxLen
    ) || 'Adsız sertifika'
  );
}

function certIssuer(cert: Certificate, maxLen: number): string {
  return (
    sanitizeCertText(
      cert.issuerName || cert.issuer?.commonName || cert.issuer?.organizations?.[0],
      maxLen
    ) || 'Bilinmeyen düzenleyici'
  );
}

function extractHttpsHost(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' || !parsed.hostname) return null;
    return parsed.host.toLowerCase();
  } catch {
    return null;
  }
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
  offset: number
): { options: Electron.MessageBoxOptions; page: Certificate[]; hasMore: boolean } {
  const page = certificates.slice(offset, offset + CERTS_PER_DIALOG);
  const hasMore = certificates.length > CERTS_PER_DIALOG;

  const message = embedderHost
    ? `${formatSiteForPrompt(requestHost)} (${formatSiteForPrompt(embedderHost)} sayfasının içinde) sizden istemci sertifikası istiyor`
    : `${formatSiteForPrompt(requestHost)} sizden istemci sertifikası istiyor`;

  const lines = [
    'Bir istemci sertifikası göndermek siteye adınızı veya kimliğinizi gösterebilir. Orbit bu seçimi kaydetmez.',
    '',
  ];
  if (hasMore) {
    lines.push(`Sertifikalar (${offset + 1}–${offset + page.length} / ${certificates.length}):`);
  }
  page.forEach((cert, i) => {
    const index = offset + i + 1;
    lines.push(`${index}. ${certSubject(cert, MAX_DETAIL_NAME_LEN)}`);
    lines.push(
      `   Düzenleyen: ${certIssuer(cert, MAX_DETAIL_NAME_LEN)} · Geçerlilik sonu: ${formatCertExpiry(cert.validExpiry)}`
    );
  });

  const buttons = [
    'Sertifika gönderme',
    ...page.map((cert, i) => `${offset + i + 1}. ${certSubject(cert, MAX_BUTTON_NAME_LEN)}`),
  ];
  if (hasMore) {
    buttons.push('Diğerleri…');
  }

  return {
    page,
    hasMore,
    options: {
      type: 'question',
      title: 'İstemci Sertifikası İsteği',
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

  const declinedUntil = new Map<number, number>();
  const isInCooldown = (wcId: number): boolean => now() < (declinedUntil.get(wcId) ?? 0);
  const recordDecline = (wcId: number): void => {
    const current = now();
    for (const [id, until] of declinedUntil) {
      if (until <= current) declinedUntil.delete(id);
    }
    declinedUntil.set(wcId, current + cooldownMs);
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
        offset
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
      for (const req of settled) {
        if (!req.wc.isDestroyed()) {
          recordDecline(req.wc.id);
        }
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

    const requestHost = extractHttpsHost(url);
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
