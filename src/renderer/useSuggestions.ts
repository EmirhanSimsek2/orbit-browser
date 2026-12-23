import { useEffect, useRef, useState } from 'react';
import type { SuggestionItem } from '../shared/types';

const REMOTE_DEBOUNCE_MS = 90;

interface SuggestionResult {
  key: string;
  items: SuggestionItem[];
}

const EMPTY: SuggestionResult = { key: '', items: [] };

/**
 * Local suggestions appear at once, then the remote list replaces them. Items of the previous query stay visible
 * for the few milliseconds until the new ones arrive, but `fresh` is false and callers must not run them.
 */
export function useSuggestions(
  query: string,
  workspaceId: string,
  enabled: boolean
): { items: SuggestionItem[]; fresh: boolean } {
  const [result, setResult] = useState<SuggestionResult>(EMPTY);
  const reqIdRef = useRef(0);
  const key = `${workspaceId}\n${query}`;

  useEffect(() => {
    const reqId = ++reqIdRef.current;
    if (!enabled) {
      setResult(EMPTY);
      return;
    }

    let remoteApplied = false;
    void window.orbit
      .getSuggestions(query, workspaceId, false)
      .catch((): SuggestionItem[] => [])
      .then((items) => {
        if (reqId === reqIdRef.current && !remoteApplied) setResult({ key, items });
      });

    // Main never sends queries shorter than two characters to the search engine
    if (query.trim().length < 2) return;
    const timer = window.setTimeout(() => {
      window.orbit
        .getSuggestions(query, workspaceId, true)
        .then((items) => {
          if (reqId !== reqIdRef.current) return;
          remoteApplied = true;
          setResult({ key, items });
        })
        .catch(() => undefined); // the local list stays
    }, REMOTE_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [query, workspaceId, enabled, key]);

  const fresh = enabled && result.key === key;
  return { items: enabled ? result.items : EMPTY.items, fresh };
}
