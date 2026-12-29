import React, { useEffect } from 'react';
import { Bookmark, Clock, Globe, Layers, Search } from 'lucide-react';
import type { MessageKey } from '../../shared/i18n';
import type { SuggestionItem } from '../../shared/types';
import { useI18n } from '../i18n';

const BADGE_KEYS: Partial<Record<SuggestionItem['kind'], MessageKey>> = {
  tab: 'suggest.tab',
  bookmark: 'suggest.bookmark',
  history: 'suggest.history',
  shortcut: 'suggest.shortcut',
  url: 'suggest.url',
};

function SuggestionIcon({ item }: { item: SuggestionItem }) {
  if (item.favicon) return <img className="suggest-favicon" src={item.favicon} alt="" />;
  if (item.kind === 'tab') return <Layers size={14} />;
  if (item.kind === 'bookmark' || item.kind === 'shortcut') return <Bookmark size={14} />;
  if (item.kind === 'history') return <Clock size={14} />;
  if (item.kind === 'url') return <Globe size={14} />;
  return <Search size={14} />;
}

/** DOM id of the option at `index`, for the combobox's aria-activedescendant. */
export function optionId(listId: string, index: number): string {
  return `${listId}-option-${index}`;
}

/** Keeps the keyboard selection visible inside a scrolling list. */
export function useScrollToOption(listId: string, index: number): void {
  useEffect(() => {
    if (index >= 0) document.getElementById(optionId(listId, index))?.scrollIntoView({ block: 'nearest' });
  }, [listId, index]);
}

interface SuggestionListProps {
  id: string;
  className: string;
  items: SuggestionItem[];
  selectedIdx: number;
  onPick: (item: SuggestionItem) => void;
}

/**
 * Hovering deliberately does not select: the list opens under a resting mouse pointer, and Enter must then still
 * act on the typed text.
 */
export const SuggestionList: React.FC<SuggestionListProps> = ({
  id,
  className,
  items,
  selectedIdx,
  onPick,
}) => {
  const { t } = useI18n();
  useScrollToOption(id, selectedIdx);
  return (
    <div className={className} role="listbox" id={id} aria-label={t('suggest.ariaLabel')}>
      {items.map((item, idx) => {
        const badgeKey = BADGE_KEYS[item.kind];
        return (
          <button
            key={item.id}
            id={optionId(id, idx)}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={idx === selectedIdx}
            className={`suggest-row ${idx === selectedIdx ? 'active' : ''}`}
            onMouseDown={(e) => {
              e.preventDefault();
              if (e.button === 0) onPick(item);
            }}
          >
            <span className="suggest-ico">
              <SuggestionIcon item={item} />
            </span>
            <span className="suggest-text">
              <span className="suggest-title">{item.title}</span>
              {item.subtitle && <span className="suggest-sub">— {item.subtitle}</span>}
            </span>
            {badgeKey && <span className="suggest-badge">{t(badgeKey)}</span>}
          </button>
        );
      })}
    </div>
  );
};
