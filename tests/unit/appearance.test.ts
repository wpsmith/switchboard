import { describe, expect, test } from 'vitest';
import { PALETTES, TOKENS } from '../../src/shared/appearance';

test('ten palettes, in order, each mode holding exactly the 59 tokens', () => {
  expect(PALETTES.map((p) => p.id)).toEqual(['switchboard', 'paper', 'slate', 'contrast', 'solar', 'forest', 'dusk', 'graphite', 'rose', 'ocean']);
  expect(TOKENS).toHaveLength(59);
  for (const p of PALETTES) for (const m of ['light', 'dark'] as const) expect(Object.keys(p[m]).sort()).toEqual([...TOKENS].sort());
});
