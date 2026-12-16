import { useEffect, useRef, useState } from 'react';
import type { SuggestionItem } from '../shared/types';

export function useSuggestions(query: string, workspaceId: string, enabled: boolean) {
  const [items, setItems] = useState<SuggestionItem[]>([]);
  const reqIdRef = useRef(0);

  useEffect(() => {
    if (!enabled) {
      setItems([]);
      return;
    }

    const reqId = ++reqIdRef.current;
    const delay = query.trim().length < 2 ? 0 : 90;

    const timer = window.setTimeout(() => {
      void window.orbit
        .getSuggestions(query, workspaceId)
        .then((res) => {
          if (reqId === reqIdRef.current) {
            setItems(res);
          }
        })
        .catch(() => {
          if (reqId === reqIdRef.current) {
            setItems([]);
          }
        });
    }, delay);

    return () => window.clearTimeout(timer);
  }, [query, workspaceId, enabled]);

  return items;
}
