import React, { useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Folder, Pencil, X } from 'lucide-react';
import type { TabFolder } from '../../shared/types';
import { useI18n } from '../i18n';

interface FolderRowProps {
  folder: TabFolder;
  tabCount: number;
  isDropTarget: boolean;
  onDragOver: (e: React.DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (e: React.DragEvent) => void;
}

/** Header of a tab folder: opens and closes it, renames it in place and removes it. */
export const FolderRow: React.FC<FolderRowProps> = ({ folder, tabCount, isDropTarget, onDragOver, onDragLeave, onDrop }) => {
  const { t } = useI18n();
  const [draft, setDraft] = useState<string | null>(null);
  const toggleRef = useRef<HTMLButtonElement | null>(null);

  const finish = (save: boolean, refocus: boolean) => {
    const name = draft?.trim();
    setDraft(null);
    if (save && name && name !== folder.name) void window.orbit.updateFolder(folder.id, { name });
    if (refocus) requestAnimationFrame(() => toggleRef.current?.focus());
  };

  return (
    <div
      className={`folder-row ${isDropTarget ? 'drag-over-folder' : ''}`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {draft !== null ? (
        <input
          autoFocus
          className="find-input"
          aria-label={t('folder.renameAria', { name: folder.name })}
          maxLength={36}
          value={draft}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => finish(true, false)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== 'Escape') return;
            e.preventDefault();
            e.stopPropagation();
            finish(e.key === 'Enter', true);
          }}
        />
      ) : (
        <button
          type="button"
          ref={toggleRef}
          className="folder-toggle"
          aria-expanded={!folder.collapsed}
          aria-label={t('folder.toggleAria', { name: folder.name, count: tabCount })}
          aria-keyshortcuts="F2"
          title={t('folder.toggleTitle', { name: folder.name })}
          onClick={() => void window.orbit.updateFolder(folder.id, { collapsed: !folder.collapsed })}
          onDoubleClick={() => setDraft(folder.name)}
          onKeyDown={(e) => {
            if (e.key === 'F2') setDraft(folder.name);
          }}
        >
          {folder.collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
          <Folder size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
          <span className="folder-name">{folder.name}</span>
          <span className="folder-count">{tabCount}</span>
        </button>
      )}
      {draft === null && (
        <button
          type="button"
          className="tab-mini"
          aria-label={t('folder.renameBtnAria', { name: folder.name })}
          title={t('folder.renameBtnTitle')}
          onClick={() => setDraft(folder.name)}
        >
          <Pencil size={11} />
        </button>
      )}
      <button
        type="button"
        className="tab-mini"
        aria-label={t('folder.deleteAria', { name: folder.name })}
        title={t('folder.deleteTitle')}
        onClick={() => void window.orbit.deleteFolder(folder.id)}
      >
        <X size={11} />
      </button>
    </div>
  );
};
