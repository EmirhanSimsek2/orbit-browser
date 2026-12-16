import React, { useEffect, useState } from 'react';
import {
  Bookmark,
  Clock,
  Globe,
  Layers,
  Palette,
  Plus,
  Search,
  Shield,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { SuggestionItem, Workspace, WorkspaceShortcut } from '../../shared/types';
import { WorkspaceIcon } from './WorkspaceIcon';
import { useSuggestions } from '../useSuggestions';

interface NewTabPageProps {
  workspace: Workspace;
  onNavigate: (input: string) => void;
  onActivateTab: (tabId: string) => void;
  onEditWorkspace: () => void;
  onUpdateShortcuts: (shortcuts: WorkspaceShortcut[]) => Promise<void>;
}

function formatHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export const NewTabPage: React.FC<NewTabPageProps> = ({
  workspace,
  onNavigate,
  onActivateTab,
  onEditWorkspace,
  onUpdateShortcuts,
}) => {
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState(-1);
  const [now, setNow] = useState(() => new Date());
  const [adding, setAdding] = useState(false);
  const [scTitle, setScTitle] = useState('');
  const [scUrl, setScUrl] = useState('');

  const showDropdown = focused && query.trim().length > 0;
  const suggestions = useSuggestions(query, workspace.id, showDropdown);

  useEffect(() => {
    setSelectedIdx(-1);
  }, [query]);

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const executeItem = (item: SuggestionItem) => {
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
    if (!showDropdown || suggestions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIdx((i) => (i + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIdx((i) => (i <= 0 ? suggestions.length - 1 : i - 1));
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setFocused(false);
    } else if (e.key === 'Tab' && selectedIdx >= 0 && suggestions[selectedIdx]) {
      e.preventDefault();
      const s = suggestions[selectedIdx];
      setQuery(s.url || s.query || s.title);
    }
  };

  const handleAddShortcut = async (e: React.FormEvent) => {
    e.preventDefault();
    const rawUrl = scUrl.trim();
    if (!rawUrl) return;
    const normalized = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
    const title = scTitle.trim() || formatHost(normalized);
    const next: WorkspaceShortcut[] = [
      ...workspace.shortcuts,
      { id: `sc-${Date.now().toString(36)}`, title, url: normalized },
    ];
    await onUpdateShortcuts(next);
    setScTitle('');
    setScUrl('');
    setAdding(false);
  };

  const handleRemoveShortcut = async (id: string) => {
    await onUpdateShortcuts(workspace.shortcuts.filter((s) => s.id !== id));
  };

  const renderSuggestIcon = (item: SuggestionItem) => {
    if (item.favicon) return <img className="suggest-favicon" src={item.favicon} alt="" />;
    if (item.kind === 'tab') return <Layers size={14} />;
    if (item.kind === 'bookmark') return <Bookmark size={14} />;
    if (item.kind === 'history') return <Clock size={14} />;
    if (item.kind === 'shortcut') return <Bookmark size={14} />;
    if (item.kind === 'url') return <Globe size={14} />;
    return <Search size={14} />;
  };

  const timeStr = now.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
  const dateStr = now.toLocaleDateString('tr-TR', {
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
                  ? 'Gizli geçici alan (RAM)'
                  : workspace.isolated
                    ? 'İzole alan'
                    : 'Ortak oturum'}
              </span>
              <span>·</span>
              <button type="button" className="newtab-theme-link" onClick={onEditWorkspace}>
                <Palette size={11} /> Tema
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
              value={query}
              onFocus={() => setFocused(true)}
              onBlur={() => window.setTimeout(() => setFocused(false), 140)}
              onChange={(e) => {
                setQuery(e.target.value);
                setFocused(true);
              }}
              onKeyDown={handleKeyDown}
              placeholder="Web'de ara veya bir adres yaz..."
            />
            <span
              title={
                workspace.isolated
                  ? 'Çerez ve girişler yalnızca bu workspace içinde kalır'
                  : 'Ortak oturum'
              }
            >
              {workspace.isolated ? <ShieldCheck size={13} /> : <Shield size={13} />}
            </span>
          </form>

          {showDropdown && suggestions.length > 0 && (
            <div className="newtab-dropdown" role="listbox">
              {suggestions.map((item, idx) => (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={idx === selectedIdx}
                  className={`suggest-row ${idx === selectedIdx ? 'active' : ''}`}
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    executeItem(item);
                  }}
                >
                  <span className="suggest-ico">{renderSuggestIcon(item)}</span>
                  <span className="suggest-text">
                    <span className="suggest-title">{item.title}</span>
                    {item.subtitle && <span className="suggest-sub">— {item.subtitle}</span>}
                  </span>
                  {item.kind === 'tab' && <span className="suggest-badge">Sekmeye geç</span>}
                  {item.kind === 'bookmark' && <span className="suggest-badge">Yer İmi</span>}
                  {item.kind === 'history' && <span className="suggest-badge">Geçmiş</span>}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="shortcuts-section">
          <div className="shortcuts-head">
            <span>Hızlı erişim</span>
            <button type="button" className="btn sm" onClick={() => setAdding((v) => !v)}>
              <Plus size={12} /> {adding ? 'Kapat' : 'Kısayol ekle'}
            </button>
          </div>

          {adding && (
            <form className="shortcut-add-form" onSubmit={handleAddShortcut}>
              <input
                className="text-input"
                style={{ flex: '1 1 130px', height: 32 }}
                placeholder="Başlık (ör. Notion)"
                value={scTitle}
                onChange={(e) => setScTitle(e.target.value)}
              />
              <input
                className="text-input"
                style={{ flex: '2 1 200px', height: 32 }}
                placeholder="Adres (ör. notion.so)"
                value={scUrl}
                onChange={(e) => setScUrl(e.target.value)}
              />
              <button type="submit" className="btn primary sm">
                Ekle
              </button>
            </form>
          )}

          {workspace.shortcuts.length > 0 && (
            <div className="shortcuts-grid">
              {workspace.shortcuts.map((sc) => (
                <div
                  key={sc.id}
                  className="shortcut-card"
                  role="button"
                  tabIndex={0}
                  onClick={() => onNavigate(sc.url)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onNavigate(sc.url);
                    }
                  }}
                >
                  <div className="shortcut-title">{sc.title}</div>
                  <div className="shortcut-host">{formatHost(sc.url)}</div>
                  <button
                    type="button"
                    className="shortcut-remove"
                    title="Kısayolu kaldır"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleRemoveShortcut(sc.id);
                    }}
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
