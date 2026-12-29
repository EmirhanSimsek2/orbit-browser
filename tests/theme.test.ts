import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { BrowserState, CustomThemeConfig, SuggestionItem, Tab } from '../src/shared/types';
import {
  computeCustomThemeVars,
  contrastRatio,
  DEFAULT_CUSTOM_THEME,
  deriveSurfaces,
  minReadableGlassOpacity,
  mixHex,
  RITIM_PALETTES,
  STUDIO_PRESETS,
} from '../src/shared/themeModel';
import { bookmarkUrlKey as bookmarkKey } from '../src/shared/urlKey';
import { describeTabError } from '../src/renderer/netErrors';
import { shareState } from '../src/renderer/stateSharing';
import { completionText, moveSelection } from '../src/renderer/suggestionNav';
import { resolveThemeMode } from '../src/renderer/themeDom';

const AA_TEXT = 4.5;
const AA_NON_TEXT = 3;

function assertContrast(label: string, fg: string, bg: string, min: number): void {
  const ratio = contrastRatio(fg, bg);
  assert.ok(ratio >= min, `${label}: ${fg} on ${bg} is ${ratio.toFixed(2)}, needs ${min}`);
}

// --- Palette tokens in styles.css ---

const css = fs
  .readFileSync(path.join(process.cwd(), 'src/renderer/styles.css'), 'utf8')
  .replace(/\r\n/g, '\n');

function readTokens(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  assert.notEqual(start, -1, `styles.css has no block for ${selector}`);
  const block = css.slice(start, css.indexOf('}', start));
  const tokens: Record<string, string> = {};
  for (const match of block.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\b/g)) tokens[match[1]] = match[2];
  return tokens;
}

function paletteTokens(palette: string, mode: 'light' | 'dark'): Record<string, string> {
  const base = `:root[data-palette='${palette}']`;
  const light = readTokens(base);
  return mode === 'light' ? light : { ...light, ...readTokens(`${base}[data-theme='dark']`) };
}

test('Palettes: text tokens reach AA in all 7 palettes, light and dark', () => {
  assert.equal(RITIM_PALETTES.length, 7);
  for (const { id } of RITIM_PALETTES) {
    for (const mode of ['light', 'dark'] as const) {
      const t = paletteTokens(id, mode);
      const pairs: Array<[fg: string, bg: string]> = [];
      // progress-track is the background of unselected segmented buttons, light the one of selected rows
      for (const bg of ['bg', 'sidebar', 'paper', 'field-bg', 'light', 'progress-track']) {
        pairs.push(['ink', bg], ['muted', bg]);
      }
      for (const bg of ['bg', 'sidebar', 'paper', 'field-bg', 'light']) pairs.push(['accent', bg]);
      for (const bg of ['bg', 'paper', 'field-bg']) pairs.push(['danger-text', bg]);
      pairs.push(['accent-ink', 'accent'], ['accent-ink', 'accent-hover']);
      for (const [fg, bg] of pairs) {
        assert.ok(t[fg] && t[bg], `${id}/${mode} misses --${fg} or --${bg}`);
        assertContrast(`${id}/${mode} ${fg} on ${bg}`, t[fg], t[bg], AA_TEXT);
      }
      for (const bg of ['bg', 'sidebar', 'paper', 'field-bg']) {
        assertContrast(`${id}/${mode} focus ring on ${bg}`, t.ring, t[bg], AA_NON_TEXT);
      }
    }
  }
});

function settingsThemeTokens(mode: 'light' | 'dark'): Record<string, string> {
  const light = readTokens('.app-shell.is-settings-open,\n.settings-page');
  return mode === 'light'
    ? light
    : { ...light, ...readTokens(":root[data-theme='dark'] .app-shell.is-settings-open,\n:root[data-theme='dark'] .settings-page") };
}

test('Settings theme: dedicated light and dark tokens reach AA and stay distinct from workspace palettes', () => {
  const requiredOverrideTokens = [
    'bg', 'paper', 'sidebar', 'ink', 'muted', 'line',
    'accent', 'accent-ink', 'light', 'field-bg',
    'accent-line', 'accent-hover', 'ring', 'progress-track',
    'danger', 'danger-text',
  ];
  for (const mode of ['light', 'dark'] as const) {
    const t = settingsThemeTokens(mode);
    for (const key of requiredOverrideTokens) {
      assert.ok(t[key], `settings/${mode} defines --${key}`);
    }
    const pairs: Array<[fg: string, bg: string]> = [];
    for (const bg of ['bg', 'sidebar', 'paper', 'field-bg', 'light', 'progress-track']) {
      pairs.push(['ink', bg], ['muted', bg]);
    }
    for (const bg of ['bg', 'sidebar', 'paper', 'field-bg', 'light']) pairs.push(['accent', bg]);
    for (const bg of ['bg', 'paper', 'field-bg']) pairs.push(['danger-text', bg]);
    pairs.push(['accent-ink', 'accent'], ['accent-ink', 'accent-hover']);
    for (const [fg, bg] of pairs) {
      assertContrast(`settings/${mode} ${fg} on ${bg}`, t[fg], t[bg], AA_TEXT);
    }
    for (const bg of ['bg', 'sidebar', 'paper', 'field-bg']) {
      assertContrast(`settings/${mode} focus ring on ${bg}`, t.ring, t[bg], AA_NON_TEXT);
    }
    // Text stays AA even over the subtle top radial accent wash on .st-main / .st-nav
    const washBg = mixHex(t.bg, t.accent, 0.09);
    for (const fg of ['ink', 'muted', 'accent', 'danger-text'] as const) {
      assertContrast(`settings/${mode} ${fg} on accent wash`, t[fg], washBg, AA_TEXT);
    }
    // Dedicated palette does not duplicate any workspace palette's background or accent
    for (const { id } of RITIM_PALETTES) {
      const ws = paletteTokens(id, mode);
      assert.notEqual(t.accent, ws.accent, `settings/${mode} accent differs from ${id}`);
      assert.notEqual(t.bg, ws.bg, `settings/${mode} bg differs from ${id}`);
    }
  }
  assert.match(css, /:root\[data-custom-theme='1'\] \.app-shell\.is-settings-open::before/);
});

test('Styles: tab labels, eyebrows and inputs are not dimmed or stripped of their focus ring', () => {
  const rule = (selector: string) => {
    const start = css.indexOf(`\n${selector} {`);
    return start === -1 ? '' : css.slice(start, css.indexOf('}', start));
  };
  for (const selector of ['.tab-row.sleeping', '.nav-eyebrow', '.url-text.is-placeholder']) {
    assert.doesNotMatch(rule(selector), /opacity/, selector);
  }
  assert.doesNotMatch(css, /\.(text|select)-input:focus[^{]*\{[^}]*outline:\s*none/);
});

// --- Theme Studio surfaces ---

function customTheme(patch: Partial<CustomThemeConfig>): CustomThemeConfig {
  return { ...DEFAULT_CUSTOM_THEME, enabled: true, accent: null, accentFromOrb: false, ...patch };
}

function assertReadableVars(label: string, vars: Record<string, string>): void {
  for (const surface of ['--bg', '--sidebar', '--paper', '--field-bg', '--light', '--progress-track']) {
    assert.match(vars[surface] ?? '', /^#[0-9a-f]{6}$/, `${label} sets ${surface}`);
    assertContrast(`${label} ink on ${surface}`, vars['--ink'], vars[surface], AA_TEXT);
    assertContrast(`${label} muted on ${surface}`, vars['--muted'], vars[surface], AA_TEXT);
  }
}

test('Theme Studio: only a dark background chosen', () => {
  const vars = computeCustomThemeVars(customTheme({ bg: '#0f0f0f' }));
  assert.equal(vars['--bg'], '#0f0f0f');
  assertReadableVars('dark bg', vars);
});

test('Theme Studio: only a light background chosen', () => {
  const vars = computeCustomThemeVars(customTheme({ bg: '#faf7f3' }));
  assert.equal(vars['--bg'], '#faf7f3');
  assertReadableVars('light bg', vars);
});

test('Theme Studio: only a dark card chosen', () => {
  const vars = computeCustomThemeVars(customTheme({ paper: '#1c1c1c' }));
  assert.equal(vars['--paper'], '#1c1c1c');
  assertReadableVars('dark paper', vars);
});

test('Theme Studio: only a light card chosen', () => {
  const vars = computeCustomThemeVars(customTheme({ paper: '#ffffff' }));
  assert.equal(vars['--paper'], '#ffffff');
  assertReadableVars('light paper', vars);
});

test('Theme Studio: mid-tones, mixed pairs, accents and presets stay readable', () => {
  const choices = ['#000000', '#ffffff', '#767676', '#777777', '#808080', '#c0392b', '#2e7d32', '#ffeb3b', '#1a237e'];
  for (const color of choices) {
    for (const accent of [null, '#ffd400', '#1b1464']) {
      assertReadableVars(`bg ${color}`, computeCustomThemeVars(customTheme({ bg: color, accent })));
      assertReadableVars(`paper ${color}`, computeCustomThemeVars(customTheme({ paper: color, accent })));
    }
    for (const paper of choices) {
      assertReadableVars(`${color}+${paper}`, computeCustomThemeVars(customTheme({ bg: color, paper })));
    }
  }
  for (const preset of STUDIO_PRESETS) {
    if (preset.config.bg || preset.config.paper) {
      assertReadableVars(preset.id, computeCustomThemeVars(preset.config));
    }
  }
  assert.equal(deriveSurfaces(null, null), null);
  assert.equal(computeCustomThemeVars(customTheme({}))['--ink'], undefined);
});

test('Theme Studio: text on glass stays readable over any ambient color when no surface is chosen', () => {
  const modes = ['mesh', 'linear', 'aurora'] as const;
  const stop = (color: string) => ({ id: color, color, x: 50, y: 50, strength: 100 });
  for (const ambientMode of modes) {
    for (const ambientOpacity of [0, 36, 60, 100]) {
      for (const color of ['#000000', '#ffffff']) {
        for (const count of [1, 3]) {
          const config = customTheme({
            ambientMode, ambientOpacity, glassOpacity: 25, stops: Array.from({ length: count }, () => stop(color)),
          });
          const vars = computeCustomThemeVars(config);
          const glass = parseFloat(vars['--custom-glass-opacity']) / 100;
          const lift = parseFloat(vars['--custom-muted-ink-mix']) / 100;
          const alphas = [...vars['--custom-ambient-bg'].matchAll(/#[0-9a-f]{6} (\d+)%/g)].map((m) => Number(m[1]) / 100);
          for (const { id } of RITIM_PALETTES) {
            for (const mode of ['light', 'dark'] as const) {
              const t = paletteTokens(id, mode);
              const muted = mixHex(t.muted, t.ink, lift);
              const layers = ambientMode === 'linear' ? alphas.slice(0, 1) : alphas;
              const back = layers.reduce((under, alpha) => mixHex(under, color, alpha), t.bg);
              const card = mixHex(back, t.paper, glass);
              const label = `${id}/${mode} ${ambientMode} ${ambientOpacity} ${count}x${color}`;
              assertContrast(`${label} ink`, t.ink, card, AA_TEXT);
              assertContrast(`${label} muted`, muted, card, AA_TEXT);
            }
          }
        }
      }
    }
  }
});

test('Theme Studio: the glass slider is raised only when it has to be', () => {
  const vars = (patch: Partial<CustomThemeConfig>) => computeCustomThemeVars(customTheme(patch));
  assert.equal(minReadableGlassOpacity(customTheme({ ambientOpacity: 0 })), 0);
  assert.equal(vars({ ambientOpacity: 0, glassOpacity: 30 })['--custom-glass-opacity'], '30%');
  assert.equal(vars({ glassOpacity: 95 })['--custom-glass-opacity'], '95%');
  // An own surface brings its own text colors
  const own = vars({ bg: '#0f0f0f', ambientOpacity: 100, glassOpacity: 30 });
  assert.equal(own['--custom-glass-opacity'], '30%');
  assert.equal(own['--custom-muted-ink-mix'], undefined);
  assert.match(css, /--muted-on-glass: color-mix\(in srgb, var\(--muted\), var\(--ink\) var\(--custom-muted-ink-mix, 0%\)\)/);
  assert.match(css, /data-custom-theme='1'\] body \{\n  --muted: var\(--muted-on-glass\)/);
});

// --- Pure renderer helpers ---

test('Omnibar selection: nothing is selected until the user moves, and the typed text is part of the cycle', () => {
  const ids = ['a', 'b', 'c'];
  assert.equal(moveSelection(ids, null, 1, true), 'a');
  assert.equal(moveSelection(ids, 'a', -1, true), null);
  assert.equal(moveSelection(ids, 'c', 1, true), null);
  assert.equal(moveSelection(ids, null, -1, true), 'c');
  assert.equal(moveSelection(ids, 'gone', 1, true), 'a');
  assert.equal(moveSelection([], null, 1, true), null);
  // Command mode always keeps a selection
  assert.equal(moveSelection(ids, 'a', -1, false), 'c');
  assert.equal(moveSelection(ids, 'c', 1, false), 'a');
});

test('Omnibar completion: selected suggestion, else the first, else nothing', () => {
  const items: SuggestionItem[] = [
    { id: 'h', kind: 'history', title: 'GitHub', url: 'https://github.com' },
    { id: 's', kind: 'search', title: 'git nedir', query: 'git nedir' },
  ];
  assert.equal(completionText(items, null), 'https://github.com');
  assert.equal(completionText(items, 's'), 'git nedir');
  assert.equal(completionText(items, 'gone'), 'https://github.com');
  assert.equal(completionText([], null), null);
});

test('bookmarkKey: ignores host case and trailing slashes but keeps path case', () => {
  assert.equal(bookmarkKey('HTTPS://Example.COM/'), bookmarkKey('https://example.com'));
  assert.equal(bookmarkKey('https://example.com/Doc/'), 'https://example.com/Doc');
  assert.notEqual(bookmarkKey('https://example.com/Doc'), bookmarkKey('https://example.com/doc'));
  assert.notEqual(bookmarkKey('https://example.com/a?v=Ab'), bookmarkKey('https://example.com/a?v=aB'));
});

test('describeTabError: known codes are explained in the active language, the rest keep their description', () => {
  const known = describeTabError({
    kind: 'load-failed',
    code: -105,
    description: 'ERR_NAME_NOT_RESOLVED',
    url: 'https://x.invalid',
  });
  assert.match(known.text, /No site was found/);
  assert.equal(known.code, 'ERR_NAME_NOT_RESOLVED (-105)');
  const knownTr = describeTabError(
    {
      kind: 'load-failed',
      code: -105,
      description: 'ERR_NAME_NOT_RESOLVED',
      url: 'https://x.invalid',
    },
    'tr'
  );
  assert.match(knownTr.text, /site bulunamadı/);
  const unknown = describeTabError({ kind: 'load-failed', code: -9999, description: 'ERR_X', url: '' });
  assert.deepEqual(unknown, { text: 'ERR_X', code: '-9999' });
  const crash = describeTabError({ kind: 'crashed', description: 'Tab closed', url: '' });
  assert.deepEqual(crash, { text: 'Tab closed', code: null });
});

test('shareState: unchanged tabs keep their identity, changed ones are replaced', () => {
  const tab = (id: string, title: string) => ({ id, title, url: '' }) as Tab;
  const make = (tabs: Tab[]) =>
    ({
      tabs,
      workspaces: [],
      folders: [],
      themeTemplates: [],
      downloads: [],
      passwordOffers: [],
      settings: { siteZoomFactors: { a: 1 } },
    }) as unknown as BrowserState;
  const prev = make([tab('1', 'A'), tab('2', 'B')]);

  const same = shareState(prev, make([tab('1', 'A'), tab('2', 'B')]));
  assert.equal(same.tabs, prev.tabs);
  assert.equal(same.settings, prev.settings);

  const changed = shareState(prev, make([tab('1', 'A'), tab('2', 'C')]));
  assert.equal(changed.tabs[0], prev.tabs[0]);
  assert.notEqual(changed.tabs[1], prev.tabs[1]);
  assert.equal(changed.tabs[1].title, 'C');

  const reordered = shareState(prev, make([tab('2', 'B'), tab('1', 'A')]));
  assert.deepEqual(reordered.tabs.map((t) => t.id), ['2', '1']);
});

test('resolveThemeMode: explicit modes stay fixed and system follows prefersDark', () => {
  assert.equal(resolveThemeMode('dark', false), 'dark');
  assert.equal(resolveThemeMode('dark', true), 'dark');
  assert.equal(resolveThemeMode('light', false), 'light');
  assert.equal(resolveThemeMode('light', true), 'light');
  assert.equal(resolveThemeMode('system', true), 'dark');
  assert.equal(resolveThemeMode('system', false), 'light');
});
