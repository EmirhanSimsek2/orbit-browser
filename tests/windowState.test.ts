import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { leaveRestoredFullscreen, rememberMaximizedBeforeFullscreen } from '../src/main/windowState';

/** Like Electron on Windows: a fullscreen window is not maximized, and leaving fullscreen brings that back. */
function fakeWindow(fullscreen: boolean, maximizedBefore = false) {
  let restored: () => void = () => undefined;
  let maximized = !fullscreen && maximizedBefore;
  return {
    isDestroyed: () => false,
    isFullScreen: () => fullscreen,
    setFullScreen: (on: boolean) => {
      if (fullscreen && !on) maximized = maximizedBefore;
      fullscreen = on;
    },
    isMaximized: () => maximized,
    maximize: () => void (maximized = true),
    once: (_event: 'persisted-state-restored', listener: () => void) => void (restored = listener),
    /** Electron may apply the saved state after the constructor. */
    restoreFullscreen: () => {
      fullscreen = true;
      restored();
    },
  };
}

test('window state: closed in fullscreen, Orbit starts as it was before, once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-window-'));
  const marker = path.join(dir, 'marker');
  /** Electron itself brings back only the fullscreen, so the new window does not know it was maximized. */
  const restart = (fullscreen = true) => {
    const win = fakeWindow(fullscreen);
    leaveRestoredFullscreen(win, marker);
    assert.equal(win.isFullScreen(), false);
    assert.equal(fs.existsSync(marker), false, 'the marker counts once');
    return win;
  };
  try {
    rememberMaximizedBeforeFullscreen(fakeWindow(true, true), marker);
    assert.equal(restart().isMaximized(), true);
    assert.equal(restart().isMaximized(), false);

    // The saved state arrives late
    rememberMaximizedBeforeFullscreen(fakeWindow(true, true), marker);
    const late = restart(false);
    assert.equal(late.isMaximized(), false);
    late.restoreFullscreen();
    assert.equal(late.isFullScreen(), false);
    assert.equal(late.isMaximized(), true);

    // Not maximized before the fullscreen, or not in fullscreen at all: Electron's own record is right
    for (const win of [fakeWindow(true, false), fakeWindow(false, true)]) {
      rememberMaximizedBeforeFullscreen(win, marker);
      assert.equal(fs.existsSync(marker), false);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('window state: an unwritable marker never stops the window from closing', (t) => {
  t.mock.method(console, 'error', () => undefined);
  const missing = path.join(os.tmpdir(), 'orbit-window-missing', 'marker');
  assert.doesNotThrow(() => rememberMaximizedBeforeFullscreen(fakeWindow(true, true), missing));
});
