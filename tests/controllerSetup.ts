import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BaseWindow as ElectronWindow, Input } from 'electron';
import { BaseWindow, stub, type StubWebContents } from './electronStub';
import { BrowserController } from '../src/main/browserController';
import { createInitialState, StorageEngine } from '../src/main/storage';
import type { AuthPromptRequest, BookmarkItem, ScreenShareRequest, Tab } from '../src/shared/types';

export const tick = () => new Promise((resolve) => setImmediate(resolve));

/** A controller on the Electron stub and a temporary profile. */
export function setup() {
  stub.reset();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-controller-'));
  stub.userData = dataDir;
  const storage = new StorageEngine(dataDir);
  const log = {
    toasts: [] as string[],
    shortcuts: [] as string[],
    bookmarks: [] as BookmarkItem[][],
    shellFocus: 0,
    shellVisualZoom: [] as Array<[number, number]>,
    auth: [] as AuthPromptRequest[],
    shares: [] as ScreenShareRequest[],
    cancelledShares: [] as string[],
  };
  const win = new BaseWindow();
  const c = new BrowserController(
    win as unknown as ElectronWindow,
    storage,
    createInitialState(),
    {
      onStateBroadcast: () => undefined,
      onBookmarksChanged: (b) => void log.bookmarks.push(b),
      onFocusShell: () => void log.shellFocus++,
      onShellVisualZoomLimits: (min, max) => void log.shellVisualZoom.push([min, max]),
      onShortcut: (a) => void log.shortcuts.push(a),
      onToast: (m) => void log.toasts.push(m),
      onFindResult: () => undefined,
      onAuthRequired: (req) => void log.auth.push(req),
      onAuthCancelled: () => undefined,
      onScreenShareRequested: (req) => void log.shares.push(req),
      onScreenShareCancelled: (id) => void log.cancelledShares.push(id),
    }
  );
  const open = (url: string, wsId?: string): { tab: Tab; wc: StubWebContents } => {
    const tab = c.createTab(wsId, url, true);
    return { tab, wc: stub.views[stub.views.length - 1].webContents };
  };
  const hasTab = (id: string) => c.getState().tabs.some((t) => t.id === id);
  const cleanup = () => {
    c.dispose();
    fs.rmSync(dataDir, { recursive: true, force: true });
  };
  return { c, win, storage, log, open, hasTab, cleanup };
}

export function key(k: string, mods: Partial<Input> = {}): Input {
  return {
    type: 'keyDown', key: k, code: '', control: true, shift: false, alt: false, meta: false,
    ...mods,
  } as Input;
}
