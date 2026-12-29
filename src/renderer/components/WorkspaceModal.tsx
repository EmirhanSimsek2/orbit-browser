import React, { useEffect, useId, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import {
  BookmarkPlus,
  Check,
  EyeOff,
  Minus,
  Monitor,
  Moon,
  Palette,
  Plus,
  RotateCcw,
  ShieldCheck,
  Shuffle,
  Sliders,
  Sparkles,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AmbientMode,
  AmbientStop,
  CustomThemeConfig,
  SavedThemeTemplate,
  ThemeMode,
  Workspace,
  WorkspaceAppearance,
  WorkspaceIconType,
} from '../../shared/types';
import {
  buildAmbientBackground,
  createDefaultAppearance,
  DEFAULT_CUSTOM_THEME,
  generateHarmoniousStops,
  getPaletteLabel,
  getStudioPresetLabel,
  getWorkspaceIconLabel,
  ICON_COLOR_SWATCHES,
  LUCIDE_WORKSPACE_ICONS,
  MAX_AMBIENT_STOPS,
  minReadableGlassOpacity,
  OPTIONAL_EMOJIS,
  RITIM_PALETTES,
  rotateStops,
  stopStrength,
  STUDIO_PRESETS,
  STUDIO_SWATCHES,
} from '../../shared/themeModel';
import { trimIcon } from '../../shared/text';
import { useActionRunner, useResolvedThemeMode } from '../hooks';
import { useI18n } from '../i18n';
import { Dialog } from './Dialog';
import { handleTabListKeys } from '../tabListKeys';
import { Switch } from './Switch';
import { WorkspaceIcon } from './WorkspaceIcon';

interface WorkspaceModalProps {
  mode: 'create' | 'edit';
  workspace?: Workspace;
  canDelete: boolean;
  themeTemplates: SavedThemeTemplate[];
  onClose: () => void;
  onPreviewAppearance: (appearance: WorkspaceAppearance | null) => void;
  onSave: (data: {
    name: string;
    iconType: WorkspaceIconType;
    icon: string;
    iconColor: string | null;
    isolated: boolean;
    ephemeral?: boolean;
    appearance: WorkspaceAppearance;
  }) => Promise<boolean>; // false: the user cancelled in main, keep editing
  onDelete?: (id: string) => Promise<boolean>;
  onClearSession?: (id: string) => Promise<void>;
  onClearPermissions?: (id: string) => Promise<void>;
  onSaveTemplate: (
    name: string,
    appearance: WorkspaceAppearance
  ) => Promise<{ ok: boolean; error?: string }>;
  onDeleteTemplate: (templateId: string) => Promise<void>;
  onToast: (msg: string) => void;
}

export const WorkspaceModal: React.FC<WorkspaceModalProps> = ({
  mode,
  workspace,
  canDelete,
  themeTemplates,
  onClose,
  onPreviewAppearance,
  onSave,
  onDelete,
  onClearSession,
  onClearPermissions,
  onSaveTemplate,
  onDeleteTemplate,
  onToast,
}) => {
  const { lang, t } = useI18n();
  const [activeTab, setActiveTab] = useState<'general' | 'theme'>(mode === 'edit' ? 'theme' : 'general');
  const [name, setName] = useState(workspace?.name || '');
  const [iconType, setIconType] = useState<WorkspaceIconType>(workspace?.iconType || 'lucide');
  const [icon, setIcon] = useState(workspace?.icon || 'compass');
  const [iconColor, setIconColor] = useState<string | null>(workspace?.iconColor ?? null);
  const [isolated, setIsolated] = useState(workspace?.isolated ?? true);
  const [ephemeral, setEphemeral] = useState(Boolean(workspace?.ephemeral));
  const [appearance, setAppearance] = useState<WorkspaceAppearance>(() =>
    workspace?.appearance
      ? {
          ...workspace.appearance,
          customTheme: {
            ...workspace.appearance.customTheme,
            stops: workspace.appearance.customTheme.stops.map((s) => ({ ...s })),
          },
        }
      : createDefaultAppearance('youtube', 'dark')
  );
  const [dirty, setDirty] = useState(false);

  const [selectedOrbIdx, setSelectedOrbIdx] = useState(0);
  const [templateName, setTemplateName] = useState('');
  const [saving, setSaving] = useState(false);
  const { error, setError, run } = useActionRunner();
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const resolvedMode = useResolvedThemeMode(appearance.mode);
  const fieldId = useId();

  const padRef = useRef<HTMLDivElement | null>(null);
  const dialRef = useRef<HTMLDivElement | null>(null);
  const draggingOrbRef = useRef<number | null>(null);
  const draggingDialRef = useRef(false);
  const dialStartRef = useRef<{ angle: number; stops: AmbientStop[] } | null>(null);
  const rafRef = useRef<number | null>(null);
  const pendingDragRef = useRef<(() => void) | null>(null);

  const pct = (value: number) => (lang === 'tr' ? `%${value}` : `${value}%`);

  // Live preview the workspace appearance across the whole browser chrome
  useEffect(() => {
    onPreviewAppearance(appearance);
  }, [appearance, onPreviewAppearance]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      onPreviewAppearance(null);
    };
  }, [onPreviewAppearance]);

  // Escape and the backdrop answer an open question with "keep editing"
  const tryClose = () => {
    if (confirmDiscard) setConfirmDiscard(false);
    else if (dirty) setConfirmDiscard(true);
    else onClose();
  };

  const scheduleDrag = (fn: () => void) => {
    pendingDragRef.current = fn;
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      const move = pendingDragRef.current;
      pendingDragRef.current = null;
      move?.();
    });
  };

  const ct = appearance.customTheme;
  const minGlassOpacity = minReadableGlassOpacity(ct);
  const safeIdx = Math.min(selectedOrbIdx, Math.max(0, ct.stops.length - 1));
  const activeStop = ct.stops[safeIdx] ?? ct.stops[0];

  const updateCustomTheme = (patch: Partial<CustomThemeConfig>) => {
    setDirty(true);
    setAppearance((prev) => ({
      ...prev,
      customTheme: { ...prev.customTheme, enabled: true, ...patch },
    }));
  };

  const updateStop = (index: number, patch: Partial<AmbientStop>) => {
    setDirty(true);
    setAppearance((prev) => ({
      ...prev,
      customTheme: {
        ...prev.customTheme,
        enabled: true,
        stops: prev.customTheme.stops.map((s, i) => (i === index ? { ...s, ...patch } : s)),
      },
    }));
  };

  const addStop = () => {
    if (ct.stops.length >= MAX_AMBIENT_STOPS) return;
    const fallbacks = ['#6366f1', '#10b981', '#f97316'];
    const nextStops: AmbientStop[] = [
      ...ct.stops,
      {
        id: `s${Date.now().toString(36).slice(-4)}`,
        color: fallbacks[ct.stops.length % fallbacks.length],
        x: ct.stops.length === 1 ? 76 : 50,
        y: ct.stops.length === 1 ? 72 : 82,
        strength: 100,
      },
    ];
    setSelectedOrbIdx(nextStops.length - 1);
    updateCustomTheme({ stops: nextStops });
  };

  const removeStop = () => {
    if (ct.stops.length <= 1) return;
    const nextStops = ct.stops.filter((_, i) => i !== safeIdx);
    setSelectedOrbIdx(Math.max(0, safeIdx - 1));
    updateCustomTheme({ stops: nextStops });
  };

  const moveOrbToPointer = (clientX: number, clientY: number, orbIndex: number) => {
    const pad = padRef.current;
    if (!pad) return;
    const rect = pad.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.max(4, Math.min(96, Math.round(((clientX - rect.left) / rect.width) * 100)));
    const y = Math.max(6, Math.min(94, Math.round(((clientY - rect.top) / rect.height) * 100)));
    updateStop(orbIndex, { x, y });
  };

  const handlePadPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    draggingOrbRef.current = safeIdx;
    moveOrbToPointer(e.clientX, e.clientY, safeIdx);
  };

  const handleOrbPointerDown = (idx: number, e: ReactPointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    setSelectedOrbIdx(idx);
    draggingOrbRef.current = idx;
    padRef.current?.setPointerCapture?.(e.pointerId);
  };

  const handlePadPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const orb = draggingOrbRef.current;
    if (orb === null) return;
    const { clientX, clientY } = e;
    scheduleDrag(() => moveOrbToPointer(clientX, clientY, orb));
  };

  const handlePadPointerEnd = () => {
    draggingOrbRef.current = null;
  };

  const updateAngleFromPointer = (clientX: number, clientY: number) => {
    const el = dialRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const rad = Math.atan2(clientY - cy, clientX - cx);
    const deg = (Math.round((rad * 180) / Math.PI) + 450) % 360;
    const start = dialStartRef.current;
    if (start && ct.ambientMode === 'mesh') {
      updateCustomTheme({ angle: deg, stops: rotateStops(start.stops, deg - start.angle) });
    } else {
      updateCustomTheme({ angle: deg });
    }
  };

  const handleSaveTemplateClick = async () => {
    const clean = templateName.trim();
    if (!clean) {
      onToast(t('ctrl.templateNameRequired'));
      return;
    }
    await run(t('wsModal.saveTemplateErr'), async () => {
      const res = await onSaveTemplate(clean, appearance);
      if (!res.ok) {
        setError(res.error ? t('wsModal.saveTemplateErrDetail', { error: res.error }) : t('wsModal.saveTemplateErr'));
        return;
      }
      setTemplateName('');
      onToast(t('wsModal.templateSavedToast', { name: clean }));
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setConfirmDiscard(false);
    await run(t('wsModal.saveWsErr'), async () => {
      const saved = await onSave({
        name: name.trim() || t(ephemeral ? 'common.privateWorkspace' : 'common.newWorkspace'),
        iconType,
        icon: icon || 'compass',
        iconColor: iconType === 'lucide' ? iconColor : null,
        isolated: ephemeral ? true : isolated,
        ephemeral: mode === 'create' ? ephemeral : undefined,
        appearance,
      });
      if (saved) onClose();
    });
    setSaving(false);
  };

  const handleDialKey = (e: React.KeyboardEvent) => {
    const delta =
      e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 5 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -5 : 0;
    if (!delta) return;
    e.preventDefault();
    updateCustomTheme({
      angle: (ct.angle + delta + 360) % 360,
      ...(ct.ambientMode === 'mesh' ? { stops: rotateStops(ct.stops, delta) } : {}),
    });
  };

  const handleOrbKey = (idx: number, e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 10 : 2;
    const dx = e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0;
    const dy = e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0;
    if (!dx && !dy) return;
    e.preventDefault();
    const stop = ct.stops[idx];
    setSelectedOrbIdx(idx);
    updateStop(idx, {
      x: Math.max(4, Math.min(96, stop.x + dx)),
      y: Math.max(6, Math.min(94, stop.y + dy)),
    });
  };

  const padPreview = buildAmbientBackground({ ...ct, enabled: true });

  return (
    <Dialog
      label={
        mode === 'create'
          ? t('wsModal.createAria')
          : t('wsModal.editAria', { name: workspace?.name || t('wsModal.fallbackName') })
      }
      onClose={tryClose}
      onSubmit={(e) => void handleSubmit(e)}
    >
      <div className="modal-head">
        <h2>
          <WorkspaceIcon iconType={iconType} icon={icon} color={iconColor} size={18} />
          {mode === 'create' ? t('common.newWorkspace') : workspace?.name || t('wsModal.fallbackName')}
        </h2>
        <button
          type="button"
          className="micro-btn"
          aria-label={t('wsModal.closeAria')}
          title={t('drawer.closeTitle')}
          onClick={tryClose}
        >
          <X size={16} />
        </button>
      </div>

      <div className="modal-tabs" role="tablist" onKeyDown={(e) => handleTabListKeys(e, true)}>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'general'}
          tabIndex={activeTab === 'general' ? 0 : -1}
          className={`modal-tab ${activeTab === 'general' ? 'active' : ''}`}
          onClick={() => setActiveTab('general')}
        >
          <Sliders size={14} /> {t('wsModal.tabGeneral')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'theme'}
          tabIndex={activeTab === 'theme' ? 0 : -1}
          className={`modal-tab ${activeTab === 'theme' ? 'active' : ''}`}
          onClick={() => setActiveTab('theme')}
        >
          <Palette size={14} /> {t('wsModal.tabTheme')}
        </button>
      </div>

      {error && (
        <div className="modal-note" role="alert">
          {error}
        </div>
      )}

      <div className="modal-body">
        {activeTab === 'general' ? (
          <>
            <div className="field">
              <label className="field-label" htmlFor={`${fieldId}-name`}>
                {t('wsModal.nameLabel')}
              </label>
              <input
                id={`${fieldId}-name`}
                className="text-input"
                data-autofocus
                value={name}
                onChange={(e) => {
                  setDirty(true);
                  setName(e.target.value);
                }}
                placeholder={t('wsModal.namePh')}
              />
            </div>

            <div className="field">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span className="field-label">{t('wsModal.iconLabel')}</span>
                <div className="segmented">
                  <button
                    type="button"
                    className={iconType === 'lucide' ? 'selected' : ''}
                    aria-pressed={iconType === 'lucide'}
                    onClick={() => {
                      setDirty(true);
                      setIconType('lucide');
                      if (!LUCIDE_WORKSPACE_ICONS.some((i) => i.id === icon)) setIcon('compass');
                    }}
                  >
                    {t('wsModal.iconSimple')}
                  </button>
                  <button
                    type="button"
                    className={iconType === 'emoji' ? 'selected' : ''}
                    aria-pressed={iconType === 'emoji'}
                    onClick={() => {
                      setDirty(true);
                      setIconType('emoji');
                      if (LUCIDE_WORKSPACE_ICONS.some((i) => i.id === icon)) setIcon('🌿');
                    }}
                  >
                    {t('wsModal.iconEmoji')}
                  </button>
                </div>
              </div>

              {iconType === 'lucide' ? (
                <>
                  <div className="icon-grid">
                    {LUCIDE_WORKSPACE_ICONS.map((item) => {
                      const isSel = icon === item.id;
                      const iconLabel = getWorkspaceIconLabel(item.id, lang);
                      return (
                        <button
                          key={item.id}
                          type="button"
                          className={`icon-choice ${isSel ? 'selected' : ''}`}
                          aria-label={iconLabel}
                          aria-pressed={isSel}
                          title={iconLabel}
                          onClick={() => {
                            setDirty(true);
                            setIcon(item.id);
                          }}
                        >
                          <WorkspaceIcon
                            iconType="lucide"
                            icon={item.id}
                            color={isSel ? iconColor : undefined}
                            size={16}
                          />
                        </button>
                      );
                    })}
                  </div>

                  <div className="icon-color-bar">
                    <span className="field-label">{t('wsModal.iconColor')}</span>
                    <div className="ts-swatches">
                      <button
                        type="button"
                        className={`btn sm ${iconColor === null ? 'primary' : ''}`}
                        style={{ height: 24, padding: '0 9px', fontSize: 11 }}
                        title={t('wsModal.autoTitle')}
                        onClick={() => {
                          setDirty(true);
                          setIconColor(null);
                        }}
                      >
                        {t('wsModal.auto')}
                      </button>
                      {ICON_COLOR_SWATCHES.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          className={`ts-swatch ${iconColor === hex ? 'selected' : ''}`}
                          style={{ background: hex }}
                          aria-label={t('wsModal.iconColorAria', { hex })}
                          aria-pressed={iconColor === hex}
                          title={hex}
                          onClick={() => {
                            setDirty(true);
                            setIconColor(hex);
                          }}
                        >
                          {iconColor === hex && <Check size={11} style={{ color: '#000' }} />}
                        </button>
                      ))}
                      <label className="ts-swatch ts-swatch-custom" title={t('wsModal.customIconColorTitle')}>
                        <Plus size={11} />
                        <input
                          type="color"
                          aria-label={t('wsModal.customIconColorAria')}
                          value={iconColor || '#a4c5ac'}
                          onChange={(e) => {
                            setDirty(true);
                            setIconColor(e.target.value);
                          }}
                        />
                      </label>
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className="icon-grid">
                    {OPTIONAL_EMOJIS.map((em) => (
                      <button
                        key={em}
                        type="button"
                        className={`icon-choice ${icon === em ? 'selected' : ''}`}
                        aria-pressed={icon === em}
                        onClick={() => {
                          setDirty(true);
                          setIcon(em);
                        }}
                      >
                        {em}
                      </button>
                    ))}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
                    <span className="field-label">{t('wsModal.customEmoji')}</span>
                    <input
                      className="text-input"
                      style={{ width: 92, height: 30, textAlign: 'center' }}
                      value={icon}
                      aria-label={t('wsModal.customEmojiAria')}
                      placeholder="✨"
                      onChange={(e) => {
                        setDirty(true);
                        setIcon(trimIcon(e.target.value));
                      }}
                    />
                  </div>
                </>
              )}
            </div>

            <div className="setting-row">
              <div>
                <div className="setting-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <ShieldCheck size={14} style={{ color: 'var(--accent)' }} />
                  {t('wsModal.isolatedTitle')}
                </div>
                <div className="setting-desc">{t('wsModal.isolatedDesc')}</div>
              </div>
              <Switch
                checked={isolated || ephemeral}
                disabled={ephemeral}
                label={t('wsModal.isolatedAria')}
                onChange={() => {
                  setDirty(true);
                  setIsolated((v) => !v);
                }}
              />
            </div>

            {mode === 'create' && (
              <div className="setting-row">
                <div>
                  <div className="setting-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <EyeOff size={14} style={{ color: 'var(--accent)' }} />
                    {t('wsModal.privateTitle')}
                  </div>
                  <div className="setting-desc">{t('wsModal.privateDesc')}</div>
                </div>
                <Switch
                  checked={ephemeral}
                  label={t('wsModal.privateAria')}
                  onChange={(next) => {
                    setDirty(true);
                    setEphemeral(next);
                    if (next) {
                      setIsolated(true);
                      if (!name.trim()) setName(t('common.privateWorkspace'));
                      if (icon === 'compass') setIcon('eye-off');
                    }
                  }}
                />
              </div>
            )}

            {mode === 'edit' && workspace && onClearPermissions && (
              <div className="setting-row">
                <div>
                  <div className="setting-title">{t('wsModal.resetPermsTitle')}</div>
                  <div className="setting-desc">{t('wsModal.resetPermsDesc')}</div>
                </div>
                <button
                  type="button"
                  className="btn sm"
                  onClick={() =>
                    void run(t('wsModal.resetPermsErr'), () => onClearPermissions(workspace.id))
                  }
                >
                  {t('common.reset')}
                </button>
              </div>
            )}

            {mode === 'edit' && workspace && onClearSession && (
              <div className="setting-row">
                <div>
                  <div className="setting-title">
                    {t(isolated ? 'wsModal.clearIsoTitle' : 'wsModal.clearSharedTitle')}
                  </div>
                  <div className="setting-desc">
                    {t(isolated ? 'wsModal.clearIsoDesc' : 'wsModal.clearSharedDesc')}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn sm"
                  onClick={() =>
                    void run(t('wsModal.clearSessionErr'), () => onClearSession(workspace.id))
                  }
                >
                  {t('wsModal.clearEllipsis')}
                </button>
              </div>
            )}
          </>
        ) : (
          <>
            {/* Saved Theme Templates Library */}
            <div className="field">
              <span className="field-label">{t('wsModal.savedTemplates')}</span>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <input
                  className="text-input"
                  style={{ flex: '1 1 200px', height: 34 }}
                  aria-label={t('wsModal.templateNameAria')}
                  placeholder={t('wsModal.templateNamePh')}
                  value={templateName}
                  onChange={(e) => setTemplateName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleSaveTemplateClick();
                    }
                  }}
                />
                <button type="button" className="btn sm" onClick={() => void handleSaveTemplateClick()}>
                  <BookmarkPlus size={13} /> {t('wsModal.saveTemplateBtn')}
                </button>
              </div>
              {themeTemplates.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                  {themeTemplates.map((tpl) => (
                    <div key={tpl.id} className="template-chip">
                      <button
                        type="button"
                        className="apply"
                        onClick={() => {
                          setDirty(true);
                          setAppearance({
                            ...tpl.appearance,
                            customTheme: {
                              ...tpl.appearance.customTheme,
                              stops: tpl.appearance.customTheme.stops.map((s) => ({ ...s })),
                            },
                          });
                          onToast(t('wsModal.templateAppliedToast', { name: tpl.name }));
                        }}
                      >
                        <Sparkles size={11} style={{ color: 'var(--accent)' }} />
                        <span>{tpl.name}</span>
                      </button>
                      <button
                        type="button"
                        className="del"
                        aria-label={t('wsModal.deleteTemplateAria', { name: tpl.name })}
                        title={t('wsModal.deleteTemplateTitle')}
                        onClick={() =>
                          void run(t('wsModal.deleteTemplateErr'), () => onDeleteTemplate(tpl.id))
                        }
                      >
                        <X size={11} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Mode + 7 Calm Ritim Palettes */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
              <span className="field-label">{t('wsModal.paletteAndMode')}</span>
              <div className="segmented">
                {(
                  [
                    { id: 'dark', label: t('wsModal.modeDark'), Icon: Moon },
                    { id: 'light', label: t('wsModal.modeLight'), Icon: Sun },
                    { id: 'system', label: t('wsModal.modeSystem'), Icon: Monitor },
                  ] as const
                ).map(({ id, label, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    className={appearance.mode === id ? 'selected' : ''}
                    aria-pressed={appearance.mode === id}
                    onClick={() => {
                      setDirty(true);
                      setAppearance((prev) => ({
                        ...prev,
                        mode: id as ThemeMode,
                        customTheme: { ...prev.customTheme, bg: null, paper: null },
                      }));
                    }}
                  >
                    <Icon size={12} /> {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="palette-grid">
              {RITIM_PALETTES.map((p) => {
                const isLight = resolvedMode === 'light';
                const selected = appearance.palette === p.id && !ct.bg && !ct.paper;
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={`palette-card ${selected ? 'selected' : ''}`}
                    aria-pressed={selected}
                    onClick={() => {
                      setDirty(true);
                      setAppearance((prev) => ({
                        ...prev,
                        palette: p.id,
                        customTheme: { ...prev.customTheme, bg: null, paper: null, accent: null },
                      }));
                    }}
                  >
                    <span
                      className="palette-swatch"
                      style={{ background: isLight ? p.swatchLight : p.swatchDark }}
                    >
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

            {/* Optional Ritim Theme Studio */}
            <div className="setting-row">
              <div>
                <div className="setting-title">{t('wsModal.studioTitle')}</div>
                <div className="setting-desc">{t('wsModal.studioDesc')}</div>
              </div>
              <Switch
                checked={ct.enabled}
                label={t('wsModal.studioAria')}
                onChange={() => {
                  setDirty(true);
                  setAppearance((prev) => ({
                    ...prev,
                    customTheme: { ...prev.customTheme, enabled: !prev.customTheme.enabled },
                  }));
                }}
              />
            </div>

            {ct.enabled && (
              <>
                <div className="ts-presets">
                  {STUDIO_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className="ts-preset-chip"
                      onClick={() => {
                        setDirty(true);
                        setSelectedOrbIdx(0);
                        setAppearance({
                          palette: preset.palette,
                          mode: preset.mode,
                          customTheme: {
                            ...preset.config,
                            stops: preset.config.stops.map((s) => ({ ...s })),
                          },
                        });
                      }}
                    >
                      <span className="ts-dots">
                        {preset.config.stops.map((s) => (
                          <i key={s.id} style={{ background: s.color }} />
                        ))}
                      </span>
                      <span>{getStudioPresetLabel(preset.id, lang)}</span>
                    </button>
                  ))}
                  <button
                    type="button"
                    className="ts-preset-chip"
                    onClick={() => {
                      setDirty(true);
                      setAppearance((prev) => ({
                        ...prev,
                        customTheme: {
                          ...DEFAULT_CUSTOM_THEME,
                          stops: DEFAULT_CUSTOM_THEME.stops.map((s) => ({ ...s })),
                          enabled: false,
                        },
                      }));
                    }}
                  >
                    <RotateCcw size={12} /> {t('common.reset')}
                  </button>
                </div>

                <div className="ts-layout">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div
                      ref={padRef}
                      className="ts-pad"
                      style={{ '--pad-preview': padPreview } as CSSProperties}
                      onPointerDown={handlePadPointerDown}
                      onPointerMove={handlePadPointerMove}
                      onPointerUp={handlePadPointerEnd}
                      onPointerCancel={handlePadPointerEnd}
                    >
                      <div className="ts-pad-modes">
                        {(
                          [
                            { id: 'mesh', label: t('wsModal.modeMesh') },
                            { id: 'aurora', label: t('wsModal.modeAurora') },
                            { id: 'linear', label: t('wsModal.modeLinear') },
                          ] as { id: AmbientMode; label: string }[]
                        ).map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            className={ct.ambientMode === m.id ? 'selected' : ''}
                            aria-pressed={ct.ambientMode === m.id}
                            onClick={() => updateCustomTheme({ ambientMode: m.id })}
                          >
                            {m.label}
                          </button>
                        ))}
                      </div>

                      {ct.stops.map((stop, idx) => (
                        <button
                          key={stop.id}
                          type="button"
                          className={`ts-orb ${idx === safeIdx ? 'is-selected' : ''}`}
                          style={{
                            left: `${stop.x}%`,
                            top: `${stop.y}%`,
                            ['--orb-color' as string]: stop.color,
                          }}
                          aria-label={t('wsModal.orbAria', { n: idx + 1, x: stop.x, y: stop.y })}
                          aria-pressed={idx === safeIdx}
                          title={t('wsModal.orbTitle', { n: idx + 1 })}
                          onClick={() => setSelectedOrbIdx(idx)}
                          onKeyDown={(e) => handleOrbKey(idx, e)}
                          onPointerDown={(e) => handleOrbPointerDown(idx, e)}
                        />
                      ))}

                      <div className="ts-pad-actions">
                        <button
                          type="button"
                          className="micro-btn"
                          aria-label={t('wsModal.addOrb')}
                          title={t('wsModal.addOrb')}
                          disabled={ct.stops.length >= MAX_AMBIENT_STOPS}
                          onClick={addStop}
                        >
                          <Plus size={13} />
                        </button>
                        <button
                          type="button"
                          className="micro-btn"
                          aria-label={t('wsModal.removeOrb')}
                          title={t('wsModal.removeOrb')}
                          disabled={ct.stops.length <= 1}
                          onClick={removeStop}
                        >
                          <Minus size={13} />
                        </button>
                        <button
                          type="button"
                          className="micro-btn"
                          aria-label={t('wsModal.harmonious')}
                          title={t('wsModal.harmonious')}
                          onClick={() =>
                            updateCustomTheme({ stops: generateHarmoniousStops(ct.stops.length) })
                          }
                        >
                          <Shuffle size={12} />
                        </button>
                      </div>
                    </div>

                    <div className="ts-swatches">
                      {STUDIO_SWATCHES.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          className={`ts-swatch ${activeStop?.color === hex ? 'selected' : ''}`}
                          aria-label={t('wsModal.orbColorAria', { hex })}
                          aria-pressed={activeStop?.color === hex}
                          style={{ background: hex }}
                          onClick={() => updateStop(safeIdx, { color: hex })}
                        >
                          {activeStop?.color === hex && <Check size={11} style={{ color: '#000' }} />}
                        </button>
                      ))}
                      <label className="ts-swatch ts-swatch-custom" title={t('wsModal.customColor')}>
                        <Plus size={11} />
                        <input
                          type="color"
                          aria-label={t('wsModal.customLightColorAria')}
                          value={activeStop?.color || '#486b51'}
                          onChange={(e) => updateStop(safeIdx, { color: e.target.value })}
                        />
                      </label>
                    </div>

                    <div className="ts-dial-row">
                      <div
                        ref={dialRef}
                        className="ts-dial"
                        role="slider"
                        aria-label={t('wsModal.angleAria')}
                        aria-valuemin={0}
                        aria-valuemax={360}
                        aria-valuenow={ct.angle}
                        aria-valuetext={t('wsModal.angleValueText', { angle: ct.angle })}
                        tabIndex={0}
                        title={t('wsModal.angleTitle', { angle: ct.angle })}
                        onKeyDown={handleDialKey}
                        onPointerDown={(e) => {
                          draggingDialRef.current = true;
                          dialStartRef.current = {
                            angle: ct.angle,
                            stops: ct.stops.map((s) => ({ ...s })),
                          };
                          e.currentTarget.setPointerCapture?.(e.pointerId);
                          updateAngleFromPointer(e.clientX, e.clientY);
                        }}
                        onPointerMove={(e) => {
                          if (!draggingDialRef.current) return;
                          const { clientX, clientY } = e;
                          scheduleDrag(() => updateAngleFromPointer(clientX, clientY));
                        }}
                        onPointerUp={() => {
                          draggingDialRef.current = false;
                          dialStartRef.current = null;
                        }}
                        onPointerCancel={() => {
                          draggingDialRef.current = false;
                          dialStartRef.current = null;
                        }}
                      >
                        <span
                          className="ts-dial-needle"
                          style={{ transform: `translate(-50%, 0) rotate(${ct.angle + 180}deg)` }}
                        />
                      </div>

                      <div className="ts-slider-row" style={{ flex: 1 }}>
                        <div className="ts-slider-head">
                          <span>{t('wsModal.orbStrength')}</span>
                          <span>{pct(stopStrength(activeStop))}</span>
                        </div>
                        <input
                          type="range"
                          aria-label={t('wsModal.orbStrength')}
                          min={0}
                          max={100}
                          value={stopStrength(activeStop)}
                          onChange={(e) => updateStop(safeIdx, { strength: Number(e.target.value) })}
                        />
                      </div>
                    </div>
                  </div>

                  <div className="ts-controls">
                    <div className="ts-slider-row">
                      <div className="ts-slider-head">
                        <span>{t('wsModal.ambientOpacity')}</span>
                        <span>{pct(ct.ambientOpacity)}</span>
                      </div>
                      <input
                        type="range"
                        aria-label={t('wsModal.ambientOpacity')}
                        min={0}
                        max={100}
                        value={ct.ambientOpacity}
                        onChange={(e) => updateCustomTheme({ ambientOpacity: Number(e.target.value) })}
                      />
                    </div>

                    <div className="ts-slider-row">
                      <div className="ts-slider-head">
                        <span>{t('wsModal.glassOpacity')}</span>
                        <span>
                          {pct(ct.glassOpacity)}
                          {ct.glassOpacity < minGlassOpacity &&
                            t('wsModal.glassMinNote', { min: minGlassOpacity })}
                        </span>
                      </div>
                      <input
                        type="range"
                        aria-label={t('wsModal.glassOpacity')}
                        min={25}
                        max={95}
                        value={ct.glassOpacity}
                        onChange={(e) => updateCustomTheme({ glassOpacity: Number(e.target.value) })}
                      />
                    </div>

                    <div className="ts-slider-row">
                      <div className="ts-slider-head">
                        <span>{t('wsModal.blur')}</span>
                        <span>{ct.glassBlur} px</span>
                      </div>
                      <input
                        type="range"
                        aria-label={t('wsModal.blur')}
                        min={0}
                        max={40}
                        value={ct.glassBlur}
                        onChange={(e) => updateCustomTheme({ glassBlur: Number(e.target.value) })}
                      />
                    </div>

                    <div className="ts-slider-row">
                      <div className="ts-slider-head">
                        <span>{t('wsModal.radius')}</span>
                        <span>{ct.radius} px</span>
                      </div>
                      <input
                        type="range"
                        aria-label={t('wsModal.radius')}
                        min={8}
                        max={28}
                        value={ct.radius}
                        onChange={(e) => updateCustomTheme({ radius: Number(e.target.value) })}
                      />
                    </div>

                    <div className="ts-slider-row">
                      <div className="ts-slider-head">
                        <span>{t('wsModal.grain')}</span>
                        <span>{pct(ct.grain)}</span>
                      </div>
                      <input
                        type="range"
                        aria-label={t('wsModal.grain')}
                        min={0}
                        max={100}
                        value={ct.grain}
                        onChange={(e) => updateCustomTheme({ grain: Number(e.target.value) })}
                      />
                    </div>

                    <div className="ts-color-picks">
                      <label className="ts-color-pill">
                        <span>{t('wsModal.accent')}</span>
                        <input
                          type="color"
                          value={ct.accent || '#486b51'}
                          onChange={(e) =>
                            updateCustomTheme({ accent: e.target.value, accentFromOrb: false })
                          }
                        />
                      </label>
                      <label className="ts-color-pill">
                        <span>{t('wsModal.background')}</span>
                        <input
                          type="color"
                          value={ct.bg || '#0f0f0f'}
                          onChange={(e) => updateCustomTheme({ bg: e.target.value })}
                        />
                      </label>
                      <label className="ts-color-pill">
                        <span>{t('wsModal.card')}</span>
                        <input
                          type="color"
                          value={ct.paper || '#1c1c1c'}
                          onChange={(e) => updateCustomTheme({ paper: e.target.value })}
                        />
                      </label>
                    </div>
                  </div>
                </div>
              </>
            )}
          </>
        )}
      </div>

      {confirmDiscard && (
        <div className="modal-foot" role="alertdialog" aria-label={t('wsModal.discardAria')}>
          <span>{t('wsModal.discardPrompt')}</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn sm" autoFocus onClick={() => setConfirmDiscard(false)}>
              {t('wsModal.keepEditing')}
            </button>
            <button type="button" className="btn danger sm" onClick={onClose}>
              {t('wsModal.discardChanges')}
            </button>
          </div>
        </div>
      )}

      <div className="modal-foot" hidden={confirmDiscard}>
        <div>
          {mode === 'edit' && workspace && canDelete && onDelete && (
            <button
              type="button"
              className="btn danger sm"
              onClick={() =>
                void run(t('wsModal.deleteWsErr'), async () => {
                  if (await onDelete(workspace.id)) onClose();
                })
              }
            >
              <Trash2 size={13} /> {t('wsModal.deleteWsBtn')}
            </button>
          )}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="btn" onClick={tryClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={saving}>
            {t(mode === 'create' ? 'wsModal.createBtn' : 'common.save')}
          </button>
        </div>
      </div>
    </Dialog>
  );
};
