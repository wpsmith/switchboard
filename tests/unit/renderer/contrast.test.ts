// Light and dark palettes (spec 6.11): every colour in styles.css comes from a variable, and the text/background
// pairs used for body text meet WCAG AA (4.5:1) in both palettes. Reads the real styles.css; no mocks.
import { describe, expect, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const CSS = fs.readFileSync(path.resolve(import.meta.dirname, '../../../src/renderer/styles.css'), 'utf8');

/** The custom properties declared in the first `:root { … }` at or after `from`. */
function rootVars(from: number): Record<string, string> {
  const start = CSS.indexOf(':root {', from);
  if (start < 0) return {};
  const body = CSS.slice(start, CSS.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

const DARK_AT = CSS.indexOf('@media (prefers-color-scheme: dark)');
const light = rootVars(0);
const dark = { ...light, ...(DARK_AT < 0 ? {} : rootVars(DARK_AT)) };

function luminance(hex: string): number {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? [...h].map((c) => c + c).join('') : h;
  const [r, g, b] = [0, 2, 4]
    .map((i) => parseInt(full.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// [text, background]
const PAIRS: [string, string][] = [
  ['ink', 'page'], ['ink', 'win'], ['ink-2', 'win'], ['ink-2', 'side'], ['teal', 'win'],
  ['ink-3', 'win'], ['ink-3', 'side'], ['ink-3', 'fill'], // timestamps, group headings, paths, the stepper (final review must-fix)
  ['late', 'late-soft'], ['wait', 'wait-soft'], ['on-teal', 'teal'], ['on-teal', 'wait'], ['on-teal', 'late'], // on-teal on wait and late: the sidebar toggle's badge
  ['teal', 'teal-soft']
];

test('styles.css has a dark palette', () => {
  expect(DARK_AT).toBeGreaterThan(0);
  expect(Object.keys(rootVars(DARK_AT)).length).toBeGreaterThan(0);
});

describe.each([['light', light], ['dark', dark]] as const)('%s palette', (_name, vars) => {
  test.each(PAIRS)('--%s on --%s meets 4.5:1', (fg, bg) => {
    expect(vars[fg], `--${fg}`).toMatch(/^#[0-9a-f]{3,6}$/i);
    expect(vars[bg], `--${bg}`).toMatch(/^#[0-9a-f]{3,6}$/i);
    expect(contrast(vars[fg], vars[bg])).toBeGreaterThanOrEqual(4.5);
  });
});

test('the dark palette differs from the light one for every pair colour', () => {
  for (const v of new Set(PAIRS.flat())) expect(dark[v], `--${v}`).not.toBe(light[v]);
});

test('no literal colours outside the variable definitions', () => {
  const rest = CSS.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[\w-]+\s*:[^;]+;/g, '');
  expect(rest.match(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(|(?<![\w-])(?:white|black)(?![\w-])/gi) ?? []).toEqual([]);
});

// Additional palette tests
import { PALETTES, TOKENS } from '../../../src/shared/appearance';
import { contrast as contrastFn, cvdGap, CVD_MIN, type Cvd } from '../../../src/renderer/colour';

test('styles.css :root is palette 1, light and dark', () => {
  for (const t of TOKENS) {
    expect(light[t]).toBe(PALETTES[0].light[t]);
    expect(dark[t]).toBe(PALETTES[0].dark[t]);
  }
});

describe.each(
  PALETTES.flatMap((p) => [['light', p] as const, ['dark', p] as const])
)('%s %s', (mode, p) => {
  test.each(PAIRS)('--%s on --%s meets the bar', (fg, bg) => {
    const v = p[mode];
    const bar = p.id === 'contrast' ? 7 : 4.5;
    expect(contrastFn(v[fg], v[bg])).toBeGreaterThanOrEqual(bar);
  });
});

test.each(PALETTES)('%s keeps accent, waiting and late apart', (p) => {
  for (const mode of ['light', 'dark'] as const) {
    const v = p[mode];
    for (const kind of ['protanopia', 'deuteranopia', 'tritanopia'] as Cvd[]) {
      expect(cvdGap(v, kind)).toBeGreaterThanOrEqual(CVD_MIN[kind]);
    }
    expect(cvdGap(v, null)).toBeGreaterThanOrEqual(0.06);
  }
});

test("today's light waiting and late collide for deuteranopia", () => {
  expect(cvdGap({ teal: '#0E7C74', wait: '#996102', late: '#BA3E0C' }, 'deuteranopia')).toBeLessThan(0.01);
});

test('the mark and the panel tile use the mark tokens', () => {
  expect(CSS).toMatch(/\.mark \.cable \{ stroke: var\(--mark-accent\)/);
  expect(CSS).toMatch(/\.mark \.plug \{ fill: var\(--mark-accent\)/);
  expect(CSS).toMatch(/\.mark \.wait \{ fill: var\(--mark-dot\)/);
  expect(CSS).toMatch(/\.ntf \.ic \{[^}]*background: var\(--brand-tile\)/);
});
