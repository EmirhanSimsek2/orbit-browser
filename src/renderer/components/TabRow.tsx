import React, { memo } from 'react';
import { Columns2, Globe, Loader2, Mic, MonitorUp, Moon, Video, Volume2, VolumeX, X } from 'lucide-react';
import { describeMediaGrants } from '../../shared/mediaGrants';
import type { Tab } from '../../shared/types';
import { useI18n } from '../i18n';

/** Shows that the open page was given the camera, microphone or screen; a click asks to take it back. */
export const MediaAccessButton: React.FC<{ tab: Tab; className: string }> = ({ tab, className }) => {
  const { lang, t } = useI18n();
  const grants = tab.mediaGrants ?? [];
  if (grants.length === 0) return null;
  const camera = grants.some((g) => g.kind === 'camera');
  const screen = grants.some((g) => g.kind === 'screen');
  const sites = Array.from(new Set(grants.map((g) => g.origin))).join(', ');
  // Electron does not report live capture, so this must not claim that the device is in use
  const label = t('tab.mediaGranted', { devices: describeMediaGrants(grants, lang), sites });
  return (
    <button
      type="button"
      className={className}
      aria-label={t('tab.mediaRevokeAria', { label })}
      title={t('tab.mediaRevokeTitle', { label })}
      onClick={(e) => {
        e.stopPropagation();
        void window.orbit.revokeMediaAccess(tab.id);
      }}
    >
      {screen ? <MonitorUp size={12} /> : camera ? <Video size={12} /> : <Mic size={12} />}
    </button>
  );
};

interface TabRowProps {
  tab: Tab;
  collapsed: boolean;
  indented: boolean;
  isActive: boolean;
  /** The only row of the list that the Tab key stops at; arrow keys move on from there. */
  isTabStop: boolean;
  isInSplit: boolean;
  isDragOver: boolean;
  // Handlers must keep a stable identity, otherwise memo() is pointless
  onDragStart: (tab: Tab, e: React.DragEvent) => void;
  onDragOver: (tab: Tab, e: React.DragEvent) => void;
  onDragLeave: (tab: Tab) => void;
  onDrop: (tab: Tab, e: React.DragEvent) => void;
  onDragEnd: () => void;
}

export const TabRow = memo<TabRowProps>(function TabRow({
  tab,
  collapsed,
  indented,
  isActive,
  isTabStop,
  isInSplit,
  isDragOver,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onDragEnd,
}) {
  const { t } = useI18n();
  const title = !tab.url ? t('common.newTab') : tab.title || t('common.newTab');
  return (
    // The row takes the mouse; .tab-main is the tab for keyboard and screen readers, so no button sits inside it
    <div
      draggable
      className={`tab-row ${collapsed ? 'collapsed-row' : ''} ${indented && !collapsed ? 'indented' : ''} ${isActive ? 'active' : ''} ${tab.sleeping ? 'sleeping' : ''} ${isDragOver ? 'drag-over' : ''}`}
      title={`${title}${tab.url ? `\n${tab.url}` : ''}${tab.sleeping ? `\n${t('tab.sleepingTooltip')}` : ''}`}
      onDragStart={(e) => onDragStart(tab, e)}
      onDragOver={(e) => onDragOver(tab, e)}
      onDragLeave={() => onDragLeave(tab)}
      onDrop={(e) => onDrop(tab, e)}
      onDragEnd={onDragEnd}
      onClick={() => void window.orbit.activateTab(tab.id)}
      onAuxClick={(e) => {
        if (e.button === 1) {
          e.preventDefault();
          void window.orbit.closeTab(tab.id);
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        void window.orbit.showTabContextMenu(tab.id);
      }}
    >
      <div
        className="tab-main"
        role="tab"
        aria-selected={isActive}
        aria-label={tab.sleeping && tab.url ? t('tab.sleepingAria', { title }) : title}
        aria-keyshortcuts="Delete"
        tabIndex={isTabStop ? 0 : -1}
        onKeyDown={(e) => {
          if (e.key === 'Delete') {
            void window.orbit.closeTab(tab.id);
          } else if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            void window.orbit.activateTab(tab.id);
          }
        }}
      >
        {tab.loading ? (
          <Loader2 size={14} className="spin" />
        ) : tab.favicon ? (
          <img className="tab-favicon" src={tab.favicon} alt="" />
        ) : (
          <Globe size={14} />
        )}
        {!collapsed && <span className="tab-label">{title}</span>}
      </div>

      {collapsed ? (
        <button
          type="button"
          className="tab-tile-close"
          draggable={false}
          aria-label={t('tab.closeAria', { title })}
          tabIndex={isTabStop ? 0 : -1}
          title={t('tab.closeTitle')}
          onDragStart={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            void window.orbit.closeTab(tab.id);
          }}
        >
          <X size={10} />
        </button>
      ) : (
        <div className="tab-actions">
          {isInSplit && (
            <span title={t('tab.inSplitTitle')} style={{ color: 'var(--accent)', display: 'inline-flex' }}>
              <Columns2 size={11} />
            </span>
          )}
          {tab.sleeping && tab.url && (
            <span title={t('tab.sleepingTitle')} style={{ display: 'inline-flex' }}>
              <Moon size={11} />
            </span>
          )}
          <MediaAccessButton tab={tab} className="tab-mini visible is-accent" />
          {(tab.audible || tab.muted) && (
            <button
              type="button"
              className="tab-mini visible"
              aria-label={t(tab.muted ? 'tab.unmuteAria' : 'tab.muteAria')}
              title={t(tab.muted ? 'tab.unmuteTitle' : 'tab.muteTitle')}
              onClick={(e) => {
                e.stopPropagation();
                void window.orbit.toggleMuteTab(tab.id);
              }}
            >
              {tab.muted ? <VolumeX size={12} /> : <Volume2 size={12} />}
            </button>
          )}
          <button
            type="button"
            className="tab-mini"
            aria-label={t('tab.closeAria', { title })}
            tabIndex={isTabStop ? 0 : -1}
            title={t('tab.closeTitle')}
            onClick={(e) => {
              e.stopPropagation();
              void window.orbit.closeTab(tab.id);
            }}
          >
            <X size={12} />
          </button>
        </div>
      )}
    </div>
  );
});
