import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IpcMain, IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron';

export function normalizeFilePathForCompare(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** True only for the shell's own index.html. `allowedPath` comes from normalizeFilePathForCompare(). */
export function isAllowedRendererUrl(rawUrl: string | undefined, allowedPath: string): boolean {
  if (!rawUrl || !allowedPath) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'file:') return false;
    return normalizeFilePathForCompare(fileURLToPath(parsed)) === allowedPath;
  } catch {
    return false;
  }
}

/**
 * Only the top frame of the shell window may call main. A call whose frame is already gone is refused
 * too: the window's current address says nothing about the document that sent it.
 */
export function isTrustedSender(
  event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>,
  shell: WebContents | null,
  allowedPath: string
): boolean {
  if (!shell || event.sender !== shell) return false;
  const frame = event.senderFrame;
  if (!frame || frame.parent) return false;
  return isAllowedRendererUrl(frame.url, allowedPath);
}

/**
 * Web pages are never trusted, but their preload reports login forms. Only the top frame may do so,
 * and `senderFrame.origin` (never the message) says which site is speaking.
 */
export function isTopFrameOf(
  event: Pick<IpcMainEvent, 'sender' | 'senderFrame'>,
  page: WebContents
): boolean {
  return event.sender === page && Boolean(event.senderFrame) && !event.senderFrame?.parent;
}

/** Returns `handleSecure`, the only way to register an IPC handler. */
export function createHandleSecure(
  ipc: Pick<IpcMain, 'handle'>,
  isTrusted: (event: IpcMainInvokeEvent) => boolean
) {
  return function handleSecure<Args extends unknown[], Result>(
    channel: string,
    handler: (...args: Args) => Result
  ): void {
    ipc.handle(channel, (event, ...args) => {
      if (!isTrusted(event)) {
        throw new Error(`Untrusted IPC sender blocked on channel ${channel}`);
      }
      return handler(...(args as Args));
    });
  };
}

// The types of IPC arguments are only promises of the renderer, so check them where a wrong one does harm

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string') throw new TypeError(`Invalid IPC argument: ${name} must be a string`);
  return value;
}
