import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  Clock,
  CornerDownLeft,
  Globe,
  Layers,
  Search,
  Terminal,
} from 'lucide-react';
import type { SearchEngineId, SuggestionItem, Workspace } from '../../shared/types';
import { useSuggestions } from '../useSuggestions';

export interface PaletteCommand {
  id: string;
  label: string;
  hint?: string;
  keywords?: string;
  run: () => void;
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
  const [value, setValue] = useState(initialValue);
  const [selectedIdx, setSelectedIdx] = useState(-1);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const isCommandMode = value.trimStart().startsWith('>');
  const commandQuery = isCommandMode ? value.trimStart().slice(1).trim().toLocaleLowerCase('tr') : '';

  const suggestions = useSuggestions(value, workspace.id, !isCommandMode);

  const filteredCommands = useMemo(() => {
    if (!isCommandMode) return [];
    if (!commandQuery) return commands;
    return commands.filter((cmd) => {
      const hay = `${cmd.label} ${cmd.keywords || ''} ${cmd.hint || ''}`.toLocaleLowerCase('tr');
      return hay.includes(commandQuery);
    });
  }, [isCommandMode, commandQuery, commands]);

  const listCount = isCommandMode ? filteredCommands.length : suggestions.length;

  useEffect(() => {
    inputRef.current?.focus();
    if (initialValue.startsWith('>')) {
      const len = initialValue.length;
      inputRef.current?.setSelectionRange(len, len);
    } else {
      inputRef.current?.select();
    }
  }, [initialValue]);

  useEffect(() => {
    if (isCommandMode) {
      setSelectedIdx(filteredCommands.length > 0 ? 0 : -1);
    } else {
      setSelectedIdx(suggestions.length > 0 && value.trim().length > 0 ? 0 : -1);
    }
  }, [isCommandMode, filteredCommands.length, suggestions, value]);

  const submitTarget = (input: string) => {
    if (mode === 'new-tab') {
      onOpenInNewTab(input);
    } else {
      onNavigate(input);
    }
  };

  const executeSuggestion = (item: SuggestionItem) => {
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
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (listCount > 0) setSelectedIdx((i) => (i + 1) % listCount);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (listCount > 0) setSelectedIdx((i) => (i <= 0 ? listCount - 1 : i - 1));
      return;
    }
    if (e.key === 'Tab' && !isCommandMode && selectedIdx >= 0 && suggestions[selectedIdx]) {
      e.preventDefault();
      const s = suggestions[selectedIdx];
      setValue(s.url || s.query || s.title);
    }
  };

  const renderIcon = (item: SuggestionItem) => {
    if (item.favicon) return <img className="suggest-favicon" src={item.favicon} alt="" />;
    if (item.kind === 'tab') return <Layers size={14} />;
    if (item.kind === 'bookmark') return <Bookmark size={14} />;
    if (item.kind === 'history') return <Clock size={14} />;
    if (item.kind === 'shortcut') return <Bookmark size={14} />;
    if (item.kind === 'url') return <Globe size={14} />;
    return <Search size={14} />;
  };

  const badgeText = (item: SuggestionItem): string | null => {
    if (item.kind === 'tab') return 'Sekmeye geç';
    if (item.kind === 'bookmark') return 'Yer İmi';
    if (item.kind === 'history') return 'Geçmiş';
    if (item.kind === 'shortcut') return 'Kısayol';
    if (item.kind === 'url') return 'Git';
    return null;
  };

  return (
    <div className="omnibar-overlay" onMouseDown={onClose}>
      <div className="omnibar-dim" />

      <div className="omnibar-box" onMouseDown={(e) => e.stopPropagation()}>
        <form className="omnibar-input-row" onSubmit={handleSubmit}>
          {isCommandMode ? (
            <Terminal size={16} className="omnibar-search-ico" style={{ color: 'var(--accent)' }} />
          ) : (
            <Search size={16} className="omnibar-search-ico" />
          )}
          <input
            ref={inputRef}
            className="omnibar-field"
            value={value}
            placeholder={
              isCommandMode
                ? 'Komut ara (ör. split, uyut, tema, gizle)...'
                : mode === 'new-tab'
                  ? `${ENGINE_NAMES[searchEngine]} ile ara veya adres gir (Yeni sekme)...`
                  : `${workspace.name} alanında ara, adres yaz veya komut için ">" yaz...`
            }
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={handleKeyDown}
          />
          <span className="omnibar-enter-hint">
            <CornerDownLeft size={12} />
          </span>
        </form>

        {isCommandMode ? (
          <div className="suggest-list" role="listbox">
            {filteredCommands.length === 0 ? (
              <div className="suggest-empty">Eşleşen komut bulunamadı.</div>
            ) : (
              filteredCommands.map((cmd, idx) => (
                <button
                  key={cmd.id}
                  type="button"
                  role="option"
                  aria-selected={idx === selectedIdx}
                  className={`suggest-row ${idx === selectedIdx ? 'active' : ''}`}
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    executeCommand(cmd);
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
            <div className="suggest-list" role="listbox">
              {suggestions.map((item, idx) => {
                const badge = badgeText(item);
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={idx === selectedIdx}
                    className={`suggest-row ${idx === selectedIdx ? 'active' : ''}`}
                    onMouseEnter={() => setSelectedIdx(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      executeSuggestion(item);
                    }}
                  >
                    <span className="suggest-ico">{renderIcon(item)}</span>
                    <span className="suggest-text">
                      <span className="suggest-title">{item.title}</span>
                      {item.subtitle && <span className="suggest-sub">— {item.subtitle}</span>}
                    </span>
                    {badge && <span className="suggest-badge">{badge}</span>}
                  </button>
                );
              })}
            </div>
          )
        )}
      </div>
    </div>
  );
};
