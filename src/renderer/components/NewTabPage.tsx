import React, { useEffect, useId, useState } from 'react';
import { Palette, Plus, Search, Shield, ShieldCheck, X } from 'lucide-react';
import type { SuggestionItem, Workspace, WorkspaceShortcut } from '../../shared/types';
import { useI18n } from '../i18n';
import { WorkspaceIcon } from './WorkspaceIcon';
import { optionId, SuggestionList } from './SuggestionList';
import { completionText, moveSelection } from '../suggestionNav';
import { checkShortcutUrl } from '../shortcutInput';
import { ipcErrorText } from '../ipcError';
import { useSuggestions } from '../useSuggestions';
import { hostLabel } from '../labels';

interface NewTabPageProps {
  workspace: Workspace;
  onNavigate: (input: string) => void;
  onActivateTab: (tabId: string) => void;
  onEditWorkspace: () => void;
  onUpdateShortcuts: (shortcuts: WorkspaceShortcut[]) => Promise<void>;
}

export const NewTabPage: React.FC<NewTabPageProps> = ({
  workspace,
  onNavigate,
  onActivateTab,
  onEditWorkspace,
  onUpdateShortcuts,
}) => {
  const { lang, locale, t } = useI18n();
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const listId = useId();
  const [now, setNow] = useState(() => new Date());
  const [adding, setAdding] = useState(false);
  const [scTitle, setScTitle] = useState('');
  const [scUrl, setScUrl] = useState('');
  const [scError, setScError] = useState<string | null>(null);
  const scErrorId = useId();

  const showDropdown = focused && query.trim().length > 0;
  const { items: suggestions, fresh } = useSuggestions(query, workspace.id, showDropdown);
  const selectedIdx = fresh ? suggestions.findIndex((s) => s.id === selectedId) : -1;

  const changeQuery = (next: string) => {
    setQuery(next);
    setSelectedId(null);
  };

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const executeItem = (item: SuggestionItem) => {
    if (!fresh) return; // the row still belongs to the previous query
    if (item.kind === 'tab' && item.tabId) {
      onActivateTab(item.tabId);
    } else if (item.url) {
      onNavigate(item.url);
    } else if (item.query) {
      onNavigate(item.query);
    }
  };

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedIdx >= 0 && suggestions[selectedIdx]) {
      executeItem(suggestions[selectedIdx]);
      return;
    }
    if (!query.trim()) return;
    onNavigate(query.trim());
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!showDropdown || suggestions.length === 0 || e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!fresh) return;
      const dir = e.key === 'ArrowDown' ? 1 : -1;
      setSelectedId(moveSelection(suggestions.map((s) => s.id), selectedId, dir, true));
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setSelectedId(null);
      setFocused(false);
    } else if (e.key === 'Tab' && !e.shiftKey && fresh) {
      // Once there is nothing left to complete, Tab moves on as usual
      const text = completionText(suggestions, selectedId);
      if (text && text !== query) {
        e.preventDefault();
        changeQuery(text);
      }
    }
  };

  const handleAddShortcut = async (e: React.FormEvent) => {
    e.preventDefault();
    const check = checkShortcutUrl(scUrl, workspace.shortcuts.length, lang);
    if (!check.ok) {
      setScError(check.error);
      return;
    }
    const title = scTitle.trim() || hostLabel(check.url);
    const next: WorkspaceShortcut[] = [
      ...workspace.shortcuts,
      { id: `sc-${Date.now().toString(36)}`, title, url: check.url },
    ];
    setScError(null);
    try {
      await onUpdateShortcuts(next);
    } catch (err) {
      setScError(ipcErrorText(t('newtab.saveShortcutErr'), err));
      return;
    }
    setScTitle('');
    setScUrl('');
    setAdding(false);
  };

  const handleRemoveShortcut = async (id: string) => {
    setScError(null);
    try {
      await onUpdateShortcuts(workspace.shortcuts.filter((s) => s.id !== id));
    } catch (err) {
      setScError(ipcErrorText(t('newtab.removeShortcutErr'), err));
    }
  };

  const timeStr = now.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  const dateStr = now.toLocaleDateString(locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });

  return (
    <div className="newtab-canvas">
      <div className="newtab-inner">
        <div className="newtab-header">
          <div>
            <div className="newtab-eyebrow">
              <WorkspaceIcon
                iconType={workspace.iconType}
                icon={workspace.icon}
                color={workspace.iconColor}
                size={12}
              />
              <span>
                {workspace.ephemeral
                  ? t('newtab.privateLabel')
                  : workspace.isolated
                    ? t('newtab.isolatedLabel')
                    : t('newtab.sharedLabel')}
              </span>
              <span>·</span>
              <button type="button" className="newtab-theme-link" onClick={onEditWorkspace}>
                <Palette size={11} /> {t('newtab.themeBtn')}
              </button>
            </div>
            <h1 className="newtab-title">{workspace.name}</h1>
          </div>

          <div className="newtab-clock">
            <div className="newtab-time">{timeStr}</div>
            <div className="newtab-date">{dateStr}</div>
          </div>
        </div>

        <div className="newtab-search-wrap">
          <form className="newtab-search" onSubmit={handleSearch}>
            <Search size={16} />
            <input
              autoFocus
              role="combobox"
              aria-label={t('newtab.searchAria')}
              aria-autocomplete="list"
              aria-expanded={showDropdown && suggestions.length > 0}
              aria-controls={listId}
              aria-activedescendant={selectedIdx >= 0 ? optionId(listId, selectedIdx) : undefined}
              autoComplete="off"
              spellCheck={false}
              value={query}
              onFocus={() => setFocused(true)}
              onBlur={() => window.setTimeout(() => setFocused(false), 140)}
              onChange={(e) => {
                changeQuery(e.target.value);
                setFocused(true);
              }}
              onKeyDown={handleKeyDown}
              placeholder={t('newtab.searchPlaceholder')}
            />
            <span title={workspace.isolated ? t('newtab.isolatedTooltip') : t('newtab.sharedLabel')}>
              {workspace.isolated ? <ShieldCheck size={13} /> : <Shield size={13} />}
            </span>
          </form>

          {showDropdown && suggestions.length > 0 && (
            <SuggestionList
              id={listId}
              className="newtab-dropdown"
              items={suggestions}
              selectedIdx={selectedIdx}
              onPick={executeItem}
            />
          )}
        </div>

        <div className="shortcuts-section">
          <div className="shortcuts-head">
            <span>{t('newtab.quickAccess')}</span>
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                setAdding((v) => !v);
                setScError(null);
              }}
            >
              <Plus size={12} /> {adding ? t('common.close') : t('newtab.addShortcut')}
            </button>
          </div>

          {adding && (
            <form className="shortcut-add-form" onSubmit={handleAddShortcut}>
              <input
                className="text-input"
                style={{ flex: '1 1 130px', height: 32 }}
                aria-label={t('newtab.shortcutTitleAria')}
                placeholder={t('newtab.shortcutTitlePh')}
                value={scTitle}
                onChange={(e) => setScTitle(e.target.value)}
              />
              <input
                className="text-input"
                style={{ flex: '2 1 200px', height: 32 }}
                aria-label={t('newtab.shortcutUrlAria')}
                placeholder={t('newtab.shortcutUrlPh')}
                aria-invalid={Boolean(scError)}
                aria-describedby={scError ? scErrorId : undefined}
                value={scUrl}
                onChange={(e) => {
                  setScUrl(e.target.value);
                  setScError(null);
                }}
              />
              <button type="submit" className="btn primary sm">
                {t('newtab.addBtn')}
              </button>
            </form>
          )}
          {scError && (
            <div id={scErrorId} className="shortcut-error" role="alert">
              {scError}
            </div>
          )}

          {workspace.shortcuts.length > 0 && (
            <div className="shortcuts-grid">
              {workspace.shortcuts.map((sc) => (
                <div key={sc.id} className="shortcut-card">
                  <button type="button" className="shortcut-open" onClick={() => onNavigate(sc.url)}>
                    <span className="shortcut-title">{sc.title}</span>
                    <span className="shortcut-host">{hostLabel(sc.url)}</span>
                  </button>
                  <button
                    type="button"
                    className="shortcut-remove"
                    aria-label={t('newtab.removeShortcutAria', { title: sc.title })}
                    title={t('newtab.removeShortcutTitle')}
                    onClick={() => void handleRemoveShortcut(sc.id)}
                  >
                    <X size={11} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
