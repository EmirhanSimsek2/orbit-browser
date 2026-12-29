import { DEFAULT_UI_LANGUAGE, t, type MessageKey } from './i18n';
import type {
  AmbientMode,
  AmbientStop,
  CustomThemeConfig,
  RitimPaletteId,
  ThemeMode,
  UiLanguage,
  WorkspaceAppearance,
  WorkspaceShortcut,
} from './types';

export const MAX_AMBIENT_STOPS = 3;
export const MAX_THEME_TEMPLATES = 24;
/** Shortcut cards one workspace may keep on its new tab page. */
export const MAX_SHORTCUTS = 50;

export interface RitimPaletteMeta {
  id: RitimPaletteId;
  label: string;
  swatchDark: string;
  swatchLight: string;
  accentDark: string;
  accentLight: string;
}

export const RITIM_PALETTES: readonly RitimPaletteMeta[] = [
  {
    id: 'youtube',
    label: 'Matte Neutral',
    swatchDark: '#0f0f0f',
    swatchLight: '#f9f9f9',
    accentDark: '#f1f1f1',
    accentLight: '#272727',
  },
  {
    id: 'forest',
    label: 'Forest',
    swatchDark: '#292e2b',
    swatchLight: '#f1f3f0',
    accentDark: '#a4c5ac',
    accentLight: '#486b51',
  },
  {
    id: 'ocean',
    label: 'Ocean',
    swatchDark: '#111a29',
    swatchLight: '#f2f6fc',
    accentDark: '#87b8ff',
    accentLight: '#235db6',
  },
  {
    id: 'lavender',
    label: 'Lavender',
    swatchDark: '#2d2932',
    swatchLight: '#f2f0f5',
    accentDark: '#b9a9d0',
    accentLight: '#6a587f',
  },
  {
    id: 'amber',
    label: 'Amber',
    swatchDark: '#302c28',
    swatchLight: '#f4f1ed',
    accentDark: '#cdb293',
    accentLight: '#7a6248',
  },
  {
    id: 'vscode',
    label: 'VS Code',
    swatchDark: '#282c34',
    swatchLight: '#f3f3f3',
    accentDark: '#75beff',
    accentLight: '#005a9e',
  },
  {
    id: 'night',
    label: 'Night',
    swatchDark: '#12121f',
    swatchLight: '#f1f1f8',
    accentDark: '#9d9bff',
    accentLight: '#5551c9',
  },
];

export const LUCIDE_WORKSPACE_ICONS = [
  { id: 'compass', label: 'Explore' },
  { id: 'home', label: 'Personal' },
  { id: 'briefcase', label: 'Work' },
  { id: 'mail', label: 'Mail' },
  { id: 'inbox', label: 'Inbox' },
  { id: 'message-circle', label: 'Chat' },
  { id: 'book-open', label: 'Research' },
  { id: 'graduation-cap', label: 'Academic' },
  { id: 'code-2', label: 'Development' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'database', label: 'Data' },
  { id: 'cpu', label: 'System' },
  { id: 'layers', label: 'Projects' },
  { id: 'rocket', label: 'Launch' },
  { id: 'sparkles', label: 'Creative' },
  { id: 'pen-tool', label: 'Design' },
  { id: 'calendar', label: 'Calendar' },
  { id: 'file-text', label: 'Notes' },
  { id: 'folder', label: 'Archive' },
  { id: 'bookmark', label: 'Reading' },
  { id: 'shopping-bag', label: 'Shopping' },
  { id: 'credit-card', label: 'Finance' },
  { id: 'trending-up', label: 'Analytics' },
  { id: 'users', label: 'Team' },
  { id: 'globe', label: 'Web' },
  { id: 'music', label: 'Music' },
  { id: 'headphones', label: 'Audio' },
  { id: 'film', label: 'Video' },
  { id: 'camera', label: 'Photo' },
  { id: 'gamepad-2', label: 'Gaming' },
  { id: 'coffee', label: 'Daily' },
  { id: 'heart', label: 'Favorite' },
  { id: 'star', label: 'Important' },
  { id: 'flame', label: 'Focus' },
  { id: 'zap', label: 'Fast' },
  { id: 'shield', label: 'Private' },
  { id: 'lock', label: 'Vault' },
  { id: 'wrench', label: 'Tools' },
  { id: 'sun', label: 'Day' },
  { id: 'moon', label: 'Night' },
] as const;

export function getPaletteLabel(id: RitimPaletteId, lang: UiLanguage = DEFAULT_UI_LANGUAGE): string {
  return t(lang, `palette.${id}` as MessageKey);
}

export function getWorkspaceIconLabel(id: string, lang: UiLanguage = DEFAULT_UI_LANGUAGE): string {
  const key = `icon.${id}` as MessageKey;
  return LUCIDE_WORKSPACE_ICONS.some((icon) => icon.id === id) ? t(lang, key) : id;
}

export function getStudioPresetLabel(id: string, lang: UiLanguage = DEFAULT_UI_LANGUAGE): string {
  const key = `preset.${id}` as MessageKey;
  return STUDIO_PRESETS.some((preset) => preset.id === id) ? t(lang, key) : id;
}

export const OPTIONAL_EMOJIS = [
  '✉️',
  '📬',
  '💬',
  '💼',
  '🏠',
  '🌿',
  '📚',
  '🎓',
  '💻',
  '🚀',
  '⚡',
  '🎨',
  '🧪',
  '🛠️',
  '📅',
  '📝',
  '🗂️',
  '🔍',
  '💡',
  '🎯',
  '📈',
  '💳',
  '🛍️',
  '🌍',
  '🧭',
  '🎵',
  '🎧',
  '🎬',
  '📷',
  '🎮',
  '☕',
  '🧠',
  '🔒',
  '🛡️',
  '❤️',
  '⭐',
  '🔥',
  '☀️',
  '🌙',
  '✈️',
] as const;

export const ICON_COLOR_SWATCHES = [
  '#a4c5ac',
  '#34d399',
  '#2dd4bf',
  '#60a5fa',
  '#818cf8',
  '#c084fc',
  '#f472b6',
  '#fb7185',
  '#fb923c',
  '#facc15',
  '#d4d4d8',
  '#f8fafc',
] as const;

export const STUDIO_SWATCHES = [
  '#f5efe6',
  '#f472b6',
  '#a855f7',
  '#ef4444',
  '#f97316',
  '#eab308',
  '#22c55e',
  '#10b981',
  '#06b6d4',
  '#3b82f6',
  '#6366f1',
  '#8b5cf6',
  '#ec4899',
  '#14b8a6',
  '#94a3b8',
  '#e2e8f0',
] as const;

export const DEFAULT_CUSTOM_THEME: CustomThemeConfig = {
  enabled: false,
  stops: [
    { id: 's1', color: '#486b51', x: 24, y: 26, strength: 100 },
    { id: 's2', color: '#3b82f6', x: 76, y: 72, strength: 100 },
  ],
  ambientMode: 'mesh',
  ambientOpacity: 36,
  angle: 135,
  accent: null,
  accentFromOrb: false,
  bg: null,
  paper: null,
  glassOpacity: 62,
  glassBlur: 20,
  radius: 18,
  grain: 14,
};

export interface StudioPreset {
  id: string;
  label: string;
  palette: RitimPaletteId;
  mode: ThemeMode;
  config: CustomThemeConfig;
}

export const STUDIO_PRESETS: readonly StudioPreset[] = [
  {
    id: 'obsidian-pure',
    label: 'Pure Obsidian',
    palette: 'youtube',
    mode: 'dark',
    config: {
      enabled: true,
      stops: [{ id: 's1', color: '#94a3b8', x: 50, y: 18, strength: 100 }],
      ambientMode: 'mesh',
      ambientOpacity: 16,
      angle: 180,
      accent: '#f1f5f9',
      accentFromOrb: false,
      bg: '#0b0b0d',
      paper: '#161619',
      glassOpacity: 68,
      glassBlur: 22,
      radius: 16,
      grain: 10,
    },
  },
  {
    id: 'matcha-mist',
    label: 'Matcha Mist',
    palette: 'forest',
    mode: 'dark',
    config: {
      enabled: true,
      stops: [
        { id: 's1', color: '#3c8c6c', x: 24, y: 24, strength: 100 },
        { id: 's2', color: '#34d399', x: 76, y: 70, strength: 90 },
        { id: 's3', color: '#ceab45', x: 72, y: 20, strength: 60 },
      ],
      ambientMode: 'aurora',
      ambientOpacity: 38,
      angle: 120,
      accent: '#86c5a3',
      accentFromOrb: false,
      bg: '#0e1411',
      paper: '#161f1b',
      glassOpacity: 62,
      glassBlur: 20,
      radius: 18,
      grain: 16,
    },
  },
  {
    id: 'zen-aurora',
    label: 'Zen Aurora',
    palette: 'ocean',
    mode: 'dark',
    config: {
      enabled: true,
      stops: [
        { id: 's1', color: '#10b981', x: 20, y: 22, strength: 100 },
        { id: 's2', color: '#06b6d4', x: 78, y: 32, strength: 100 },
        { id: 's3', color: '#6366f1', x: 52, y: 84, strength: 85 },
      ],
      ambientMode: 'mesh',
      ambientOpacity: 44,
      angle: 135,
      accent: '#6ee7b7',
      accentFromOrb: false,
      bg: '#0b1014',
      paper: '#131b22',
      glassOpacity: 58,
      glassBlur: 22,
      radius: 20,
      grain: 18,
    },
  },
  {
    id: 'cyber-ocean',
    label: 'Deep Ocean',
    palette: 'ocean',
    mode: 'dark',
    config: {
      enabled: true,
      stops: [
        { id: 's1', color: '#3b82f6', x: 18, y: 26, strength: 100 },
        { id: 's2', color: '#22d3ee', x: 80, y: 74, strength: 90 },
      ],
      ambientMode: 'mesh',
      ambientOpacity: 42,
      angle: 150,
      accent: '#7db4ff',
      accentFromOrb: false,
      bg: '#09111d',
      paper: '#111e30',
      glassOpacity: 60,
      glassBlur: 24,
      radius: 20,
      grain: 14,
    },
  },
  {
    id: 'midnight-rose',
    label: 'Midnight Rose',
    palette: 'lavender',
    mode: 'dark',
    config: {
      enabled: true,
      stops: [
        { id: 's1', color: '#f43f5e', x: 22, y: 28, strength: 90 },
        { id: 's2', color: '#8b5cf6', x: 78, y: 68, strength: 100 },
        { id: 's3', color: '#3b82f6', x: 42, y: 86, strength: 80 },
      ],
      ambientMode: 'mesh',
      ambientOpacity: 40,
      angle: 140,
      accent: '#d8b4fe',
      accentFromOrb: false,
      bg: '#100d14',
      paper: '#1a1522',
      glassOpacity: 62,
      glassBlur: 22,
      radius: 20,
      grain: 16,
    },
  },
  {
    id: 'warm-paper',
    label: 'Warm Paper',
    palette: 'amber',
    mode: 'light',
    config: {
      enabled: true,
      stops: [
        { id: 's1', color: '#d6bfa2', x: 22, y: 24, strength: 90 },
        { id: 's2', color: '#e6d5bc', x: 78, y: 76, strength: 85 },
      ],
      ambientMode: 'mesh',
      ambientOpacity: 32,
      angle: 130,
      accent: '#7a6248',
      accentFromOrb: false,
      bg: '#f5f1eb',
      paper: '#fbf9f5',
      glassOpacity: 74,
      glassBlur: 18,
      radius: 18,
      grain: 12,
    },
  },
];

export const DEFAULT_SHORTCUTS: WorkspaceShortcut[] = [
  { id: 'sc-gh', title: 'GitHub', url: 'https://github.com' },
  { id: 'sc-yt', title: 'YouTube', url: 'https://www.youtube.com' },
  { id: 'sc-gm', title: 'Gmail', url: 'https://mail.google.com' },
  { id: 'sc-wk', title: 'Wikipedia', url: 'https://tr.wikipedia.org' },
];

export function createDefaultAppearance(
  palette: RitimPaletteId = 'youtube',
  mode: ThemeMode = 'dark'
): WorkspaceAppearance {
  return {
    palette,
    mode,
    customTheme: {
      ...DEFAULT_CUSTOM_THEME,
      stops: DEFAULT_CUSTOM_THEME.stops.map((s) => ({ ...s })),
    },
  };
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

export function isValidHex(value: unknown): value is string {
  return typeof value === 'string' && HEX_RE.test(value);
}

function clamp(n: number, min: number, max: number, fallback: number): number {
  return typeof n === 'number' && Number.isFinite(n)
    ? Math.min(max, Math.max(min, Math.round(n)))
    : fallback;
}

export function stopStrength(stop: AmbientStop): number {
  const n = stop.strength;
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(100, Math.max(0, Math.round(n))) : 100;
}

export function normalizeCustomTheme(raw: unknown): CustomThemeConfig {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_CUSTOM_THEME,
      stops: DEFAULT_CUSTOM_THEME.stops.map((s) => ({ ...s })),
    };
  }
  const o = raw as Record<string, unknown>;
  const rawStops = Array.isArray(o.stops) ? o.stops : [];
  const stops: AmbientStop[] = [];
  for (let i = 0; i < rawStops.length && stops.length < MAX_AMBIENT_STOPS; i++) {
    const s = rawStops[i] as Record<string, unknown> | null;
    if (!s || typeof s !== 'object' || !isValidHex(s.color)) continue;
    stops.push({
      id: typeof s.id === 'string' && s.id.trim() ? s.id.trim().slice(0, 16) : `s${i + 1}`,
      color: s.color.toLowerCase(),
      x: clamp(Number(s.x), 0, 100, 50),
      y: clamp(Number(s.y), 0, 100, 50),
      strength:
        s.strength === undefined || s.strength === null
          ? 100
          : clamp(Number(s.strength), 0, 100, 100),
    });
  }
  const safeStops =
    stops.length > 0 ? stops : DEFAULT_CUSTOM_THEME.stops.map((s) => ({ ...s }));
  const ambientMode: AmbientMode =
    o.ambientMode === 'aurora' || o.ambientMode === 'linear' || o.ambientMode === 'mesh'
      ? o.ambientMode
      : 'mesh';
  return {
    enabled: Boolean(o.enabled),
    stops: safeStops,
    ambientMode,
    ambientOpacity: clamp(Number(o.ambientOpacity), 0, 100, DEFAULT_CUSTOM_THEME.ambientOpacity),
    angle: clamp(Number(o.angle), 0, 360, DEFAULT_CUSTOM_THEME.angle),
    accent: isValidHex(o.accent) ? o.accent.toLowerCase() : null,
    accentFromOrb: Boolean(o.accentFromOrb),
    bg: isValidHex(o.bg) ? o.bg.toLowerCase() : null,
    paper: isValidHex(o.paper) ? o.paper.toLowerCase() : null,
    glassOpacity: clamp(Number(o.glassOpacity), 25, 95, DEFAULT_CUSTOM_THEME.glassOpacity),
    glassBlur: clamp(Number(o.glassBlur), 0, 40, DEFAULT_CUSTOM_THEME.glassBlur),
    radius: clamp(Number(o.radius), 8, 32, DEFAULT_CUSTOM_THEME.radius),
    grain: clamp(Number(o.grain), 0, 100, DEFAULT_CUSTOM_THEME.grain),
  };
}

const VALID_PALETTES = new Set<string>(RITIM_PALETTES.map((p) => p.id));

export function normalizeAppearance(raw: unknown): WorkspaceAppearance {
  if (!raw || typeof raw !== 'object') return createDefaultAppearance();
  const o = raw as Record<string, unknown>;
  const palette: RitimPaletteId =
    typeof o.palette === 'string' && VALID_PALETTES.has(o.palette)
      ? (o.palette as RitimPaletteId)
      : 'youtube';
  const mode: ThemeMode =
    o.mode === 'light' || o.mode === 'dark' || o.mode === 'system' ? o.mode : 'dark';
  return {
    palette,
    mode,
    customTheme: normalizeCustomTheme(o.customTheme),
  };
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(hexA: string, hexB: string): number {
  const la = relativeLuminance(hexA);
  const lb = relativeLuminance(hexB);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

export function pickContrastInk(bgHex: string): '#000000' | '#ffffff' {
  const darkContrast = contrastRatio(bgHex, '#000000');
  const lightContrast = contrastRatio(bgHex, '#ffffff');
  return darkContrast >= lightContrast ? '#000000' : '#ffffff';
}

const TEXT_DARK = { ink: '#18181b', muted: '#52525b' };
const TEXT_LIGHT = { ink: '#f1f5f9', muted: '#a1a1aa' };
const AA = 4.5;

export function mixHex(a: string, b: string, t: number): string {
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  return `#${ca
    .map((v, i) => Math.round(v * (1 - t) + cb[i] * t).toString(16).padStart(2, '0'))
    .join('')}`;
}

export function deriveReadableText(
  bg: string | null,
  paper: string | null
): { ink: string; muted: string; paper: string | null } | null {
  const primary = bg ?? paper;
  if (!primary) return null;
  const side =
    contrastRatio(primary, TEXT_DARK.ink) >= contrastRatio(primary, TEXT_LIGHT.ink)
      ? TEXT_DARK
      : TEXT_LIGHT;
  const ink = contrastRatio(primary, side.ink) >= AA ? side.ink : pickContrastInk(primary);
  let surface = paper;
  if (bg && paper && contrastRatio(paper, ink) < AA) {
    for (let step = 1; step <= 10; step++) {
      surface = mixHex(paper, bg, step / 10);
      if (contrastRatio(surface, ink) >= AA) break;
    }
  }
  const surfaces = surface ? [primary, surface] : [primary];
  const muted = surfaces.every((c) => contrastRatio(c, side.muted) >= AA) ? side.muted : ink;
  return { ink, muted, paper: surface };
}

/** Mixes `base` toward `toward`, backing off until `ink` stays AA on the result (`base` itself is the floor). */
function readableMix(base: string, toward: string, amount: number, ink: string): string {
  for (let t = amount; t > 0.01; t *= 0.7) {
    const mixed = mixHex(base, toward, t);
    if (contrastRatio(mixed, ink) >= AA) return mixed;
  }
  return base;
}

export interface DerivedSurfaces {
  ink: string;
  muted: string;
  bg: string;
  sidebar: string;
  paper: string;
  field: string;
  light: string;
  track: string;
}

/**
 * Builds the full surface set from the chosen background and/or card color. A missing one is derived from the
 * other, because the palette's own surface may be on the opposite side of the light/dark split.
 */
export function deriveSurfaces(
  bgChoice: string | null,
  paperChoice: string | null,
  accent: string | null = null
): DerivedSurfaces | null {
  const text = deriveReadableText(bgChoice, paperChoice);
  if (!text) return null;
  const { ink } = text;
  const darkInk = relativeLuminance(ink) < 0.5;
  const away = darkInk ? '#ffffff' : '#000000';

  const bg = bgChoice ?? readableMix(text.paper!, '#000000', darkInk ? 0.05 : 0.3, ink);
  const paper = text.paper ?? readableMix(bgChoice!, '#ffffff', darkInk ? 0.45 : 0.06, ink);
  const surfaces = {
    bg,
    sidebar: readableMix(bg, ink, 0.08, ink),
    paper,
    field: mixHex(paper, away, 0.18),
    light: accent ? readableMix(paper, accent, 0.16, ink) : readableMix(paper, ink, 0.1, ink),
    track: readableMix(bg, ink, 0.13, ink),
  };

  const preferredMuted = darkInk ? TEXT_DARK.muted : TEXT_LIGHT.muted;
  let muted = ink;
  for (let step = 0; step < 10; step++) {
    const candidate = mixHex(preferredMuted, ink, step / 10);
    if (Object.values(surfaces).every((c) => contrastRatio(c, candidate) >= AA)) {
      muted = candidate;
      break;
    }
  }
  return { ink, muted, ...surfaces };
}

export function hslToHex(h: number, s: number, l: number): string {
  const hn = ((h % 360) + 360) % 360;
  const sn = Math.max(0, Math.min(100, s)) / 100;
  const ln = Math.max(0, Math.min(100, l)) / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = ln - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hn < 60) [r, g, b] = [c, x, 0];
  else if (hn < 120) [r, g, b] = [x, c, 0];
  else if (hn < 180) [r, g, b] = [0, c, x];
  else if (hn < 240) [r, g, b] = [0, x, c];
  else if (hn < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const toHex = (v: number) => Math.round((v + m) * 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function generateHarmoniousStops(count: number, seedHue?: number): AmbientStop[] {
  const n = Math.max(1, Math.min(MAX_AMBIENT_STOPS, count));
  const base = seedHue !== undefined ? seedHue : Math.floor(Math.random() * 360);
  const spread = n === 3 ? 52 : 68;
  const coords: [number, number][] = [
    [20 + Math.floor(Math.random() * 20), 18 + Math.floor(Math.random() * 22)],
    [62 + Math.floor(Math.random() * 24), 58 + Math.floor(Math.random() * 24)],
    [34 + Math.floor(Math.random() * 36), 72 + Math.floor(Math.random() * 18)],
  ];
  const out: AmbientStop[] = [];
  for (let i = 0; i < n; i++) {
    out.push({
      id: `s${i + 1}`,
      color: hslToHex(base + i * spread, 64, 52),
      x: coords[i][0],
      y: coords[i][1],
      strength: 100,
    });
  }
  return out;
}

export function rotateStops(stops: AmbientStop[], deltaDeg: number): AmbientStop[] {
  const rad = (deltaDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return stops.map((s) => {
    const dx = s.x - 50;
    const dy = s.y - 50;
    return {
      ...s,
      x: Math.max(4, Math.min(96, Math.round(50 + dx * cos - dy * sin))),
      y: Math.max(6, Math.min(94, Math.round(50 + dx * sin + dy * cos))),
    };
  });
}

/** Peak alpha (%) of each layer of the ambient background: one per stop, plus the aurora's linear sweep. */
function ambientAlphas(config: CustomThemeConfig): { stops: number[]; sweep: number } {
  if (!config.enabled || config.ambientOpacity <= 0) return { stops: [], sweep: 0 };
  const strength = Math.round(config.ambientOpacity * 0.56);
  const scaled = (alpha: number, s: AmbientStop) => Math.round((alpha * stopStrength(s)) / 100);
  const peak =
    config.ambientMode === 'linear'
      ? strength
      : config.ambientMode === 'aurora'
        ? Math.min(68, strength + 8)
        : Math.min(72, strength + 10);
  const [first] = config.stops;
  return {
    stops: config.stops.map((s) => scaled(peak, s)),
    sweep: config.ambientMode === 'aurora' && first ? scaled(Math.round(strength * 0.32), first) : 0,
  };
}

export function buildAmbientBackground(config: CustomThemeConfig): string {
  const { stops: alphas, sweep: sweepAlpha } = ambientAlphas(config);
  if (alphas.length === 0) return 'none';
  if (config.ambientMode === 'linear') {
    const parts = config.stops.map((s, idx) => {
      const pct = config.stops.length === 1 ? 50 : Math.round((idx / (config.stops.length - 1)) * 100);
      return `color-mix(in srgb, ${s.color} ${alphas[idx]}%, transparent) ${pct}%`;
    });
    if (parts.length === 1) parts.push('transparent 100%');
    return `linear-gradient(${config.angle}deg, ${parts.join(', ')})`;
  }
  if (config.ambientMode === 'aurora') {
    const rads = config.stops.map(
      (s, idx) =>
        `radial-gradient(ellipse 68% 44% at ${s.x}% ${s.y}%, color-mix(in srgb, ${s.color} ${alphas[idx]}%, transparent) 0%, transparent 70%)`
    );
    const sweep = `linear-gradient(${config.angle}deg, color-mix(in srgb, ${config.stops[0].color} ${sweepAlpha}%, transparent), transparent 65%)`;
    return [...rads, sweep].join(', ');
  }
  return config.stops
    .map(
      (s, idx) =>
        `radial-gradient(circle at ${s.x}% ${s.y}%, color-mix(in srgb, ${s.color} ${alphas[idx]}%, transparent) 0%, transparent 56%)`
    )
    .join(', ');
}

/** Share of the ink mixed into secondary text on the palette's own surfaces, which leave it little spare contrast. */
const MUTED_INK_MIX = 50;
/**
 * How much of any color may shine through a glass card before that text falls below AA. Measured over all
 * palettes, light and dark; tests/theme.test.ts checks it against the tokens in styles.css.
 */
const MAX_GLASS_LEAK = 0.15;

/**
 * Lowest glass opacity (%) that keeps text readable whatever the ambient colors are. With an own background or
 * card color deriveSurfaces() picks the text for it, so the slider is left alone.
 */
export function minReadableGlassOpacity(config: CustomThemeConfig): number {
  if (isValidHex(config.bg) || isValidHex(config.paper)) return 0;
  const { stops, sweep } = ambientAlphas(config);
  // A linear gradient shows one stop at a time; the other layers may overlap
  const cover =
    config.ambientMode === 'linear'
      ? Math.max(0, ...stops) / 100
      : 1 - [...stops, sweep].reduce((clear, alpha) => clear * (1 - alpha / 100), 1);
  return cover > MAX_GLASS_LEAK ? Math.ceil((1 - MAX_GLASS_LEAK / cover) * 100) : 0;
}

export const CUSTOM_CSS_VAR_KEYS = [
  '--custom-ambient-bg',
  '--custom-muted-ink-mix',
  '--custom-glass-opacity',
  '--custom-glass-strong-opacity',
  '--custom-glass-blur',
  '--custom-radius',
  '--custom-grain-opacity',
  '--accent',
  '--accent-ink',
  '--accent-hover',
  '--accent-line',
  '--light',
  '--ring',
  '--bg',
  '--sidebar',
  '--paper',
  '--field-bg',
  '--line',
  '--ink',
  '--muted',
  '--progress-track',
] as const;

export function computeCustomThemeVars(config: CustomThemeConfig): Record<string, string> {
  if (!config.enabled) return {};
  const vars: Record<string, string> = {};
  vars['--custom-ambient-bg'] = buildAmbientBackground(config);
  const glassOpacity = Math.max(config.glassOpacity, minReadableGlassOpacity(config));
  vars['--custom-glass-opacity'] = `${glassOpacity}%`;
  vars['--custom-glass-strong-opacity'] = `${Math.min(96, glassOpacity + 24)}%`;
  vars['--custom-glass-blur'] = `${config.glassBlur}px`;
  vars['--custom-radius'] = `${config.radius}px`;
  vars['--custom-grain-opacity'] = ((config.grain / 100) * 0.075).toFixed(3);

  const effectiveAccent = config.accentFromOrb ? (config.stops[0]?.color ?? null) : config.accent;
  if (effectiveAccent && isValidHex(effectiveAccent)) {
    const accentInk = pickContrastInk(effectiveAccent);
    vars['--accent'] = effectiveAccent;
    vars['--accent-ink'] = accentInk;
    vars['--accent-hover'] = `color-mix(in srgb, ${effectiveAccent} 84%, ${accentInk})`;
    vars['--accent-line'] = `color-mix(in srgb, ${effectiveAccent} 48%, var(--line))`;
    vars['--light'] = `color-mix(in srgb, ${effectiveAccent} 16%, var(--paper))`;
    vars['--ring'] = effectiveAccent;
  }

  const surfaces = deriveSurfaces(
    isValidHex(config.bg) ? config.bg : null,
    isValidHex(config.paper) ? config.paper : null,
    isValidHex(effectiveAccent) ? effectiveAccent : null
  );
  if (surfaces) {
    vars['--bg'] = surfaces.bg;
    vars['--sidebar'] = surfaces.sidebar;
    vars['--paper'] = surfaces.paper;
    vars['--field-bg'] = surfaces.field;
    vars['--light'] = surfaces.light;
    vars['--ink'] = surfaces.ink;
    vars['--muted'] = surfaces.muted;
    vars['--line'] = mixHex(surfaces.bg, surfaces.ink, 0.15);
    vars['--progress-track'] = surfaces.track;
  } else {
    vars['--custom-muted-ink-mix'] = `${MUTED_INK_MIX}%`;
  }

  return vars;
}

export function getWorkspaceAccentPreview(appearance: WorkspaceAppearance): string {
  const ct = appearance.customTheme;
  if (ct.enabled) {
    if (ct.accentFromOrb && ct.stops[0]?.color) return ct.stops[0].color;
    if (ct.accent) return ct.accent;
  }
  const meta = RITIM_PALETTES.find((p) => p.id === appearance.palette) ?? RITIM_PALETTES[0];
  return appearance.mode === 'light' ? meta.accentLight : meta.accentDark;
}
