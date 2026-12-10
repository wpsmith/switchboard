// Café CSS colour and contrast checks (spec 6.3 A9). No Testcontainers: reads CSS files.
import { expect, test } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Allow list per file: literals pinned by the design
const ALLOW: Record<string, string[]> = {
  'cafe.css': ['#F3E2CA', '#E9D2B4', '#DCC2A0', '#2A221E', '#0C0A09', '#F1ECE0'], // stage gradient (light and dark); the line sign's chalk (DA9)
  'overlay.css': ['#1B1407', '#C9B48F', '#FFF8E4', '#2B211C', '#B4493F', '#FFF2CC'], // dark ask mark text; the machine note's paper, ink and pin (DA8)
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

// PAIRS will be populated by T2.8 with foreground/background pairs to check
const PAIRS: Array<[string, string]> = [];

// Palettes will be provided when T2.8 adds the contrast checking infrastructure
test.skip.each(PAIRS)('%s on %s is at least 4.5:1 in every palette, light and dark', (fg, bg) => {
  // Will be implemented when contrast helper is available
});
