import React, { useMemo } from 'react';
import { Monitor, Moon, Palette, Sun } from 'lucide-react';
import type { MessageKey } from '../../../shared/i18n';
import type { ThemeMode, Workspace, WorkspaceAppearance } from '../../../shared/types';
import { computeCustomThemeVars, getPaletteLabel, RITIM_PALETTES } from '../../../shared/themeModel';
import { ZOOM_STEPS } from '../../../shared/zoom';
import { useResolvedThemeMode } from '../../hooks';
import { useI18n } from '../../i18n';
import { Switch } from '../Switch';
import { WorkspaceIcon } from '../WorkspaceIcon';
import { RemovableChips, SettingGroup, SettingRow, useSettings } from './parts';

const MODES: ReadonlyArray<{ id: ThemeMode; labelKey: MessageKey; Icon: typeof Moon }> = [
  { id: 'dark', labelKey: 'wsModal.modeDark', Icon: Moon },
  { id: 'light', labelKey: 'wsModal.modeLight', Icon: Sun },
  { id: 'system', labelKey: 'wsModal.modeSystem', Icon: Monitor },
];

interface AppearanceSectionProps {
  workspace: Workspace;
  onOpenThemeStudio: () => void;
}

export const AppearanceSection: React.FC<AppearanceSectionProps> = ({ workspace, onOpenThemeStudio }) => {
  const { lang, t } = useI18n();
  const { settings, update, run } = useSettings();
  const { appearance } = workspace;
  const { customTheme } = appearance;
  const resolvedMode = useResolvedThemeMode(appearance.mode);
  const customVars = useMemo(
    () => (customTheme.enabled ? computeCustomThemeVars(customTheme) : undefined),
    [customTheme]
  );
  const themeLabel =
    customTheme.enabled && (customTheme.bg || customTheme.paper)
      ? t('settings.appearance.studioTitle')
      : getPaletteLabel(appearance.palette, lang);
  const modeLabel = t(resolvedMode === 'dark' ? 'wsModal.modeDark' : 'wsModal.modeLight');

  const percent = (zoom: number) => {
    const value = Math.round(zoom * 100);
    return lang === 'tr' ? `%${value}` : `${value}%`;
  };

  const setAppearance = (next: WorkspaceAppearance) =>
    void run(t('settings.appearance.themeSaveErr'), () =>
      window.orbit.updateWorkspace({ id: workspace.id, appearance: next })
    );

  const zoomedSites = Object.entries(settings.siteZoomFactors).sort(([a], [b]) => a.localeCompare(b));
  const removeSiteZoom = (host: string) => {
    const { [host]: _removed, ...siteZoomFactors } = settings.siteZoomFactors;
    update({ siteZoomFactors });
  };

  return (
    <>
      <SettingGroup
        title={t('settings.appearance.themeGroup')}
        desc={t('settings.appearance.themeGroupDesc', { name: workspace.name })}
      >
        <div className="st-preview-wrap">
          <div
            className="ws-theme-preview"
            data-palette={appearance.palette}
            data-theme={resolvedMode}
            data-custom-theme={customTheme.enabled ? '1' : undefined}
            style={customVars as React.CSSProperties | undefined}
            aria-hidden="true"
          >
            <div className="ws-preview-chrome">
              <span className="ws-preview-dots">
                <i />
                <i />
                <i />
              </span>
              <span className="ws-preview-badge">
                {themeLabel} · {modeLabel}
              </span>
            </div>
            <div className="ws-preview-body">
              <div className="ws-preview-sidebar">
                <div className="ws-preview-url" />
                <div className="ws-preview-tab active">
                  <span className="ws-preview-tab-dot" />
                  <span className="ws-preview-bar" />
                </div>
                <div className="ws-preview-tab">
                  <span className="ws-preview-bar short" />
                </div>
                <div className="ws-preview-ws">
                  <WorkspaceIcon
                    iconType={workspace.iconType}
                    icon={workspace.icon}
                    color={workspace.iconColor}
                    size={12}
                  />
                  <span>{workspace.name}</span>
                </div>
              </div>
              <div className="ws-preview-viewport">
                <div className="ws-preview-search">
                  <span className="ws-preview-bar" />
                  <span className="ws-preview-pill" />
                </div>
                <div className="ws-preview-cards">
                  <span className="ws-preview-tile" />
                  <span className="ws-preview-tile" />
                  <span className="ws-preview-tile" />
                </div>
              </div>
            </div>
          </div>
        </div>
        <SettingRow title={t('settings.appearance.colorMode')} keywords={t('settings.appearance.colorModeKw')}>
          <div className="segmented" role="group" aria-label={t('settings.appearance.colorMode')}>
            {MODES.map(({ id, labelKey, Icon }) => (
              <button
                key={id}
                type="button"
                className={appearance.mode === id ? 'selected' : ''}
                aria-pressed={appearance.mode === id}
                onClick={() =>
                  setAppearance({ ...appearance, mode: id, customTheme: { ...customTheme, bg: null, paper: null } })
                }
              >
                <Icon size={12} /> {t(labelKey)}
              </button>
            ))}
          </div>
        </SettingRow>
        <SettingRow
          title={t('settings.appearance.palette')}
          keywords={t('settings.appearance.paletteKw', {
            names: RITIM_PALETTES.map((p) => getPaletteLabel(p.id, lang)).join(' '),
          })}
          below={
            <div className="palette-grid">
              {RITIM_PALETTES.map((p) => {
                const isLight = resolvedMode === 'light';
                const selected = appearance.palette === p.id && !customTheme.bg && !customTheme.paper;
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={`palette-card ${selected ? 'selected' : ''}`}
                    aria-pressed={selected}
                    onClick={() =>
                      setAppearance({
                        ...appearance,
                        palette: p.id,
                        customTheme: { ...customTheme, bg: null, paper: null, accent: null },
                      })
                    }
                  >
                    <span className="palette-swatch" style={{ background: isLight ? p.swatchLight : p.swatchDark }}>
                      <span
                        className="palette-swatch-accent"
                        style={{ background: isLight ? p.accentLight : p.accentDark }}
                      />
                    </span>
                    <span>{getPaletteLabel(p.id, lang)}</span>
                  </button>
                );
              })}
            </div>
          }
        />
        <SettingRow
          title={t('settings.appearance.studioTitle')}
          desc={t('settings.appearance.studioDesc')}
          keywords={t('settings.appearance.studioKw')}
        >
          <button type="button" className="btn sm" onClick={onOpenThemeStudio}>
            <Palette size={13} /> {t('settings.appearance.openStudio')}
          </button>
        </SettingRow>
      </SettingGroup>

      <SettingGroup title={t('settings.appearance.windowGroup')}>
        <SettingRow
          title={t('settings.appearance.autoHideTitle')}
          desc={t('settings.appearance.autoHideDesc')}
          keywords={t('settings.appearance.autoHideKw')}
        >
          <Switch
            checked={settings.sidebarAutoHide}
            label={t('settings.appearance.autoHideTitle')}
            onChange={(sidebarAutoHide) => update({ sidebarAutoHide })}
          />
        </SettingRow>
        <SettingRow
          title={t('settings.appearance.zoomTitle')}
          desc={t('settings.appearance.zoomDesc')}
          keywords={t('settings.appearance.zoomKw')}
        >
          <select
            className="select-input"
            value={settings.defaultZoom}
            aria-label={t('settings.appearance.zoomTitle')}
            onChange={(e) => update({ defaultZoom: Number(e.target.value) })}
          >
            {(ZOOM_STEPS.includes(settings.defaultZoom) ? ZOOM_STEPS : [settings.defaultZoom, ...ZOOM_STEPS]).map((z) => (
              <option key={z} value={z}>
                {percent(z)}
              </option>
            ))}
          </select>
        </SettingRow>
        {zoomedSites.length > 0 && (
          <SettingRow
            title={t('settings.appearance.siteZoomsTitle')}
            desc={t('settings.appearance.siteZoomsDesc')}
            keywords="zoom"
            below={
              <RemovableChips
                items={zoomedSites.map(([host, zoom]) => ({ id: host, label: `${host} ${percent(zoom)}` }))}
                removeLabel={(label) => t('settings.appearance.removeSiteZoom', { label })}
                onRemove={removeSiteZoom}
              />
            }
          />
        )}
      </SettingGroup>
    </>
  );
};
