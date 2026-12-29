import fs from 'node:fs';
import type { BrowserWindow } from 'electron';

type FullscreenWindow = Pick<BrowserWindow, 'isDestroyed' | 'isFullScreen' | 'setFullScreen' | 'isMaximized' | 'maximize'>;

/**
 * Electron saves a window closed in fullscreen as "fullscreen, not maximized", and too late to correct it while the
 * window closes. So the close leaves an empty marker file when the window was maximized before.
 */
export function rememberMaximizedBeforeFullscreen(win: FullscreenWindow, markerPath: string): void {
  if (win.isDestroyed() || !win.isFullScreen()) return;
  win.setFullScreen(false);
  if (!win.isMaximized()) return;
  try {
    fs.writeFileSync(markerPath, '');
  } catch (err) {
    console.error('[WindowState] Could not remember the maximized window:', err);
  }
}

/** Orbit never starts in fullscreen: a window saved in it comes back as it was before. The marker counts once. */
export function leaveRestoredFullscreen(
  win: FullscreenWindow & { once(event: 'persisted-state-restored', listener: () => void): unknown },
  markerPath: string
): void {
  const maximized = fs.existsSync(markerPath);
  try {
    fs.rmSync(markerPath, { force: true });
  } catch (err) {
    console.error('[WindowState] Could not remove the marker file:', err);
  }
  const leave = () => {
    if (win.isDestroyed() || !win.isFullScreen()) return;
    win.setFullScreen(false);
    if (maximized) win.maximize();
  };
  leave();
  win.once('persisted-state-restored', leave);
}
