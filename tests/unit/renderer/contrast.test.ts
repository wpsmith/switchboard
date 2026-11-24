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
  ['late', 'late-soft'], ['wait', 'wait-soft'], ['on-teal', 'teal'], ['on-teal', 'wait'], ['on-teal', 'late'] // on-teal on wait and late: the sidebar toggle's badge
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
