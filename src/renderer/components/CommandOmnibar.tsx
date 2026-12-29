import React, { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CornerDownLeft, Search, Terminal } from 'lucide-react';
import type { SearchEngineId, SuggestionItem, Workspace } from '../../shared/types';
import { matchesSearch } from '../../shared/text';
import { useI18n } from '../i18n';
import { completionText, moveSelection } from '../suggestionNav';
import { useSuggestions } from '../useSuggestions';
import { Dialog } from './Dialog';
import { optionId, SuggestionList, useScrollToOption } from './SuggestionList';

export interface PaletteCommand {
  id: string;
  label: string;
  hint?: string;
  keywords?: string;
  run: () => void;
}

export function filterPaletteCommands(commands: PaletteCommand[], query: string): PaletteCommand[] {
  if (!query.trim()) return commands;
  return commands.filter((cmd) => matchesSearch(query, [cmd.label, cmd.keywords, cmd.hint]));
}

const ENGINE_NAMES: Record<SearchEngineId, string> = {
  google: 'Google',
  duckduckgo: 'DuckDuckGo',
  bing: 'Bing',
  perplexity: 'Perplexity',
};

interface CommandOmnibarProps {
  workspace: Workspace;
  mode: 'navigate' | 'new-tab';
  searchEngine: SearchEngineId;
  initialValue: string;
  commands: PaletteCommand[];
  onClose: () => void;
  onNavigate: (input: string) => void;
  onOpenInNewTab: (input: string) => void;
  onActivateTab: (tabId: string) => void;
}

export const CommandOmnibar: React.FC<CommandOmnibarProps> = ({
  workspace,
  mode,
  searchEngine,
  initialValue,
  commands,
  onClose,
  onNavigate,
  onOpenInNewTab,
  onActivateTab,
}) => {
  const { t } = useI18n();
  const [value, setValue] = useState(initialValue);
  // Tracked by id so the user's pick survives when remote suggestions reorder the list
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const listId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);

  const isCommandMode = value.trimStart().startsWith('>');
  const commandQuery = isCommandMode ? value.trimStart().slice(1).trim() : '';

  const { items: suggestions, fresh } = useSuggestions(value, workspace.id, !isCommandMode);

  const filteredCommands = useMemo(
    () => (isCommandMode ? filterPaletteCommands(commands, commandQuery) : []),
    [isCommandMode, commandQuery, commands]
  );

  // A command always has a selection (the first match); suggestions have none until the user picks one,
  // so Enter acts on exactly what was typed.
  const selectedCommandIdx = Math.max(0, filteredCommands.findIndex((c) => c.id === selectedId));
  const selectedIdx = isCommandMode
    ? filteredCommands.length > 0
      ? selectedCommandIdx
      : -1
    : fresh
      ? suggestions.findIndex((s) => s.id === selectedId)
      : -1;
  const optionCount = isCommandMode ? filteredCommands.length : suggestions.length;
  useScrollToOption(listId, isCommandMode ? selectedIdx : -1);

  const changeValue = (next: string) => {
    setValue(next);
    setSelectedId(null);
  };

  // Before the first key can arrive: a late select() would swallow what was already typed
  useLayoutEffect(() => {
    inputRef.current?.focus();
    if (initialValue.startsWith('>')) {
      const len = initialValue.length;
      inputRef.current?.setSelectionRange(len, len);
    } else {
      inputRef.current?.select();
    }
  }, [initialValue]);

  const submitTarget = (input: string) => {
    if (mode === 'new-tab') {
      onOpenInNewTab(input);
    } else {
      onNavigate(input);
    }
  };

  const executeSuggestion = (item: SuggestionItem) => {
    if (!fresh) return; // the row still belongs to the previous query
    if (item.kind === 'tab' && item.tabId) {
      onActivateTab(item.tabId);
    } else if (item.url) {
      submitTarget(item.url);
    } else if (item.query) {
      submitTarget(item.query);
    }
    onClose();
  };

  const executeCommand = (cmd: PaletteCommand) => {
    onClose();
    cmd.run();
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isCommandMode) {
      if (selectedIdx >= 0 && filteredCommands[selectedIdx]) {
        executeCommand(filteredCommands[selectedIdx]);
      }
      return;
    }
    if (selectedIdx >= 0 && suggestions[selectedIdx]) {
      executeSuggestion(suggestions[selectedIdx]);
      return;
    }
    if (value.trim()) {
      submitTarget(value.trim());
    }
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const dir = e.key === 'ArrowDown' ? 1 : -1;
      if (isCommandMode) {
        const ids = filteredCommands.map((c) => c.id);
        setSelectedId(moveSelection(ids, ids[selectedIdx] ?? null, dir, false));
      } else if (fresh) {
        setSelectedId(moveSelection(suggestions.map((s) => s.id), selectedId, dir, true));
      }
      return;
    }
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault(); // the field is the only stop in this dialog
      const text = !isCommandMode && fresh && value.trim() ? completionText(suggestions, selectedId) : null;
      if (text) changeValue(text);
    }
  };

  return (
    <Dialog
      label={t('omnibar.dialogLabel')}
      backdropClassName="omnibar-overlay"
      cardClassName="omnibar-box"
      onClose={onClose}
    >
      <form className="omnibar-input-row" onSubmit={handleSubmit}>
        {isCommandMode ? (
          <Terminal size={16} className="omnibar-search-ico" style={{ color: 'var(--accent)' }} />
        ) : (
          <Search size={16} className="omnibar-search-ico" />
        )}
        <input
          ref={inputRef}
          className="omnibar-field"
          data-autofocus
          role="combobox"
          aria-label={t(isCommandMode ? 'omnibar.cmdAria' : 'omnibar.searchAria')}
          aria-autocomplete="list"
          aria-expanded={optionCount > 0}
          aria-controls={listId}
          aria-activedescendant={selectedIdx >= 0 ? optionId(listId, selectedIdx) : undefined}
          autoComplete="off"
          spellCheck={false}
          value={value}
          placeholder={
            isCommandMode
              ? t('omnibar.cmdPh')
              : mode === 'new-tab'
                ? t('omnibar.newTabPh', { engine: ENGINE_NAMES[searchEngine] })
                : t('omnibar.wsPh', { workspace: workspace.name })
          }
          onChange={(e) => changeValue(e.target.value)}
          onKeyDown={handleKeyDown}
        />
        <span className="omnibar-enter-hint">
          <CornerDownLeft size={12} />
        </span>
      </form>

      {isCommandMode ? (
        <div className="suggest-list" role="listbox" id={listId} aria-label={t('omnibar.cmdsAria')}>
          {filteredCommands.length === 0 ? (
            <div className="suggest-empty">{t('omnibar.noCmd')}</div>
          ) : (
            filteredCommands.map((cmd, idx) => (
              <button
                key={cmd.id}
                id={optionId(listId, idx)}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={idx === selectedIdx}
                className={`suggest-row ${idx === selectedIdx ? 'active' : ''}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  if (e.button === 0) executeCommand(cmd);
                }}
              >
                <span className="suggest-ico">
                  <Terminal size={13} />
                </span>
                <span className="suggest-text">
                  <span className="suggest-title">{cmd.label}</span>
                </span>
                {cmd.hint && <span className="suggest-badge">{cmd.hint}</span>}
              </button>
            ))
          )}
        </div>
      ) : (
        suggestions.length > 0 && (
          <SuggestionList
            id={listId}
            className="suggest-list"
            items={suggestions}
            selectedIdx={selectedIdx}
            onPick={executeSuggestion}
          />
        )
      )}
    </Dialog>
  );
};
