import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ThemeMode } from '../shared/types';
import { ipcErrorText } from './ipcError';
import { resolveThemeMode, SYSTEM_DARK_MEDIA_QUERY, systemPrefersDark } from './themeDom';

/** A callback whose identity never changes but which always runs the latest closure (for memoised children). */
export function useStableCallback<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn);
  useLayoutEffect(() => {
    ref.current = fn;
  });
  return useCallback((...args: A) => ref.current(...args), []);
}

/** Runs the actions of a dialog; a rejected call becomes a visible message instead of an unhandled rejection. */
export function useActionRunner() {
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (failure: string, action: () => Promise<unknown>) => {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(ipcErrorText(failure, err));
    }
  }, []);
  return { error, setError, run };
}

/** Main batches state broadcasts (~16 ms), so an update can resolve just before its new state arrives. */
const BROADCAST_GRACE_MS = 60;

/** Shows a local value while dragging and until the main process has confirmed it, so the UI never jumps back. */
export function useOptimisticNumber() {
  const [local, setLocal] = useState<number | null>(null);
  const seqRef = useRef(0);

  const preview = useCallback((value: number) => {
    seqRef.current++;
    setLocal(value);
  }, []);

  const commit = useCallback((value: number, update: Promise<unknown>) => {
    const seq = ++seqRef.current;
    setLocal(value);
    void update
      .catch(() => undefined)
      .then(() =>
        window.setTimeout(() => {
          if (seq === seqRef.current) setLocal(null);
        }, BROADCAST_GRACE_MS)
      );
  }, []);

  return { local, preview, commit };
}

/** Resolves `mode` to `'dark' | 'light'` and tracks OS theme changes while `'system'` is active. */
export function useResolvedThemeMode(mode: ThemeMode): 'dark' | 'light' {
  const [prefersDark, setPrefersDark] = useState(systemPrefersDark);

  useEffect(() => {
    if (mode !== 'system') return;
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(SYSTEM_DARK_MEDIA_QUERY);
    setPrefersDark(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setPrefersDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [mode]);

  return resolveThemeMode(mode, prefersDark);
}
