import React from 'react';
import { Monitor, Moon, Palette, Sun } from 'lucide-react';
import type { ThemeMode, Workspace, WorkspaceAppearance } from '../../../shared/types';
import { RITIM_PALETTES } from '../../../shared/themeModel';
import { ZOOM_STEPS } from '../../../shared/zoom';
import { useResolvedThemeMode } from '../../hooks';
import { Switch } from '../Switch';
import { RemovableChips, SettingGroup, SettingRow, useSettings } from './parts';

const MODES: ReadonlyArray<{ id: ThemeMode; label: string; Icon: typeof Moon }> = [
  { id: 'dark', label: 'Koyu', Icon: Moon },
  { id: 'light', label: 'Açık', Icon: Sun },
  { id: 'system', label: 'Sistem', Icon: Monitor },
];

const percent = (zoom: number) => `%${Math.round(zoom * 100)}`;

interface AppearanceSectionProps {
  workspace: Workspace;
  onOpenThemeStudio: () => void;
}

export const AppearanceSection: React.FC<AppearanceSectionProps> = ({ workspace, onOpenThemeStudio }) => {
  const { settings, update, run } = useSettings();
  const { appearance } = workspace;
  const { customTheme } = appearance;
  const resolvedMode = useResolvedThemeMode(appearance.mode);

  const setAppearance = (next: WorkspaceAppearance) =>
    void run('Tema kaydedilemedi.', () => window.orbit.updateWorkspace({ id: workspace.id, appearance: next }));

  const zoomedSites = Object.entries(settings.siteZoomFactors).sort(([a], [b]) => a.localeCompare(b));
  const removeSiteZoom = (host: string) => {
    const { [host]: _removed, ...siteZoomFactors } = settings.siteZoomFactors;
    update({ siteZoomFactors });
  };

  return (
    <>
      <SettingGroup title="Tema" desc={`Her alanın kendi teması vardır. Burada “${workspace.name}” alanını düzenliyorsunuz.`}>
        <SettingRow title="Renk modu" keywords="koyu açık karanlık gece dark light sistem tema">
          <div className="segmented" role="group" aria-label="Renk modu">
            {MODES.map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                className={appearance.mode === id ? 'selected' : ''}
                aria-pressed={appearance.mode === id}
                onClick={() =>
                  setAppearance({ ...appearance, mode: id, customTheme: { ...customTheme, bg: null, paper: null } })
                }
              >
                <Icon size={12} /> {label}
              </button>
            ))}
          </div>
        </SettingRow>
        <SettingRow
          title="Renk paleti"
          keywords={`tema renk ${RITIM_PALETTES.map((p) => p.label).join(' ')}`}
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
                    <span>{p.label}</span>
                  </button>
                );
              })}
            </div>
          }
        />
        <SettingRow
          title="Tema Stüdyosu"
          desc="Ortam ışığı, buzlu cam, özel renkler ve kayıtlı şablonlar."
          keywords="özelleştir theme studio şablon alan simge"
        >
          <button type="button" className="btn sm" onClick={onOpenThemeStudio}>
            <Palette size={13} /> Stüdyoyu aç
          </button>
        </SettingRow>
      </SettingGroup>

      <SettingGroup title="Pencere ve sayfalar">
        <SettingRow
          title="Kenar çubuğunu otomatik gizle"
          desc="Tüm genişlik sayfaya kalır. Fareyi sol kenara yaklaştırınca kenar çubuğu açılır."
          keywords="odak modu sidebar yan menü"
        >
          <Switch
            checked={settings.sidebarAutoHide}
            label="Kenar çubuğunu otomatik gizle"
            onChange={(sidebarAutoHide) => update({ sidebarAutoHide })}
          />
        </SettingRow>
        <SettingRow
          title="Varsayılan sayfa yakınlaştırması"
          desc="Kendi ayarı olmayan tüm sitelerde kullanılır."
          keywords="zoom yazı boyutu büyüt küçült"
        >
          <select
            className="select-input"
            value={settings.defaultZoom}
            aria-label="Varsayılan sayfa yakınlaştırması"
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
            title="Siteye özel yakınlaştırmalar"
            desc="Kaldırdığınız site varsayılan yakınlaştırmaya döner."
            keywords="zoom"
            below={
              <RemovableChips
                items={zoomedSites.map(([host, zoom]) => ({ id: host, label: `${host} ${percent(zoom)}` }))}
                removeLabel={(label) => `${label} yakınlaştırmasını kaldır`}
                onRemove={removeSiteZoom}
              />
            }
          />
        )}
      </SettingGroup>
    </>
  );
};
