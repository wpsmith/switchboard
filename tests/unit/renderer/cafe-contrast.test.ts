// Café CSS colour and contrast checks (spec 6.3 A9). No Testcontainers: reads CSS files.
import { expect, test } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PALETTES } from '../../../src/shared/appearance';
import { contrast } from '../../../src/renderer/colour';

// Allow list per file: literals pinned by the design
const ALLOW: Record<string, string[]> = {
  'cafe.css': ['#F3E2CA', '#E9D2B4', '#DCC2A0', '#2A221E', '#0C0A09', '#F1ECE0'], // stage gradient (light and dark); the line sign's chalk (DA9)
  'overlay.css': ['#1B1407', '#C9B48F', '#FFF8E4', '#2B211C', '#B4493F', '#FFF2CC'], // dark ask mark text; the machine note's paper, ink and pin (DA8)
  // the dialogue frame (DA4): its fill, ink, quiet ink and border, light and dark; the name plate; the portrait's ground
  'dialogue.css': ['rgba(255,250,243,.97)', 'rgba(36,30,26,.97)', '#2B211C', '#6A5A50', '#F1E6D6', '#C9B8A4', '#8A7A66', '#0E7C74', '#FFFFFF', '#F3E2CA', '#E9D2B4', '#6B4129', '#4A3B32', '#E9DCC8'],
};

function glob(pattern: string): string[] {
  const dir = join(process.cwd(), 'src/renderer/cafe');
  const files = readdirSync(dir).filter(f => f.endsWith('.css'));
  return files.map(f => join(dir, f));
}

function read(path: string): string {
  return readFileSync(path, 'utf-8');
}

test('Café CSS uses only palette variables for colour', () => {
  for (const f of glob('*.css')) {
    const content = read(f);
    const basename = f.split('/').pop()!;
    const allowed = ALLOW[basename] || [];

    // Find all colour literals: #hex, rgb(), rgba(), hsl(), hsla()
    const colorPattern = /(?<![\w-])(#[0-9a-f]{3,8}\b|rgba?\([^)]+\)|hsla?\([^)]+\))/gi;
    const matches = content.match(colorPattern) || [];

    for (const match of matches) {
      const upper = match.toUpperCase();
      if (!allowed.some(a => upper.includes(a.toUpperCase()))) {
        expect.fail(`${basename} uses literal colour ${match}, which is not in the ALLOW list`);
      }
    }
  }
});

// [text, background, mode]: a palette token (any palette, in `mode`) or a literal. The frame's fills are their opaque
// near-equivalents (.97 alpha over the scene).
const FRAME = { light: '#FFFAF3', dark: '#241E1A' };
/** styles.css's --panel (one for every palette): rgba(250,250,251,.97) and rgba(36,40,46,.97). */
const PANEL = { light: '#FAFAFB', dark: '#24282E' };
type Mode = 'light' | 'dark';
const PAIRS: Array<[string, string, Mode]> = [
  // the dialogue (DA4): its ink and quiet ink on the frame, the plate, the kind line, a focused choice
  ['#2B211C', FRAME.light, 'light'], ['#6A5A50', FRAME.light, 'light'], ['#F1E6D6', FRAME.dark, 'dark'], ['#C9B8A4', FRAME.dark, 'dark'],
  ['#FFFFFF', '#0E7C74', 'light'], ['#FFFFFF', '#0E7C74', 'dark'],
  ['wait', FRAME.light, 'light'], ['late', FRAME.light, 'light'], ['wait', FRAME.dark, 'dark'], ['late', FRAME.dark, 'dark'],
  ['#2B211C', 'teal-soft', 'light'], ['#F1E6D6', 'teal-soft', 'dark'], ['teal', 'teal-soft', 'light'], ['teal', 'teal-soft', 'dark'],
  // the quest log (DA5): names, times and kind lines on the panel, the numbered circle; the kind bubble on --win
  ...(['light', 'dark'] as const).flatMap((m): Array<[string, string, Mode]> => [
    ['ink', PANEL[m], m], ['ink-2', PANEL[m], m], ['ink-3', PANEL[m], m], ['wait', 'wait-soft', m], ['wait', PANEL[m], m], ['ink-3', 'win', m]
  ])
];

const colour = (v: string, tokens: Record<string, string>) => (v.startsWith('#') ? v : tokens[v]!);
test.each(PAIRS)('%s on %s (%s) is at least 4.5:1 in every palette', (fg, bg, mode) => {
  for (const p of PALETTES) {
    const ratio = contrast(colour(fg, p[mode]), colour(bg, p[mode]));
    expect(ratio, `${p.id} ${mode}: ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  }
});
