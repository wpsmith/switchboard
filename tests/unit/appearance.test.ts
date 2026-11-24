import { describe, expect, test } from 'vitest';
import { PALETTES, TOKENS, appearanceOf, resolvePalette, customToPalette, customPalettes, paletteCss, customId, isColour } from '../../src/shared/appearance';

test('ten palettes, in order, each mode holding exactly the 59 tokens', () => {
  expect(PALETTES.map((p) => p.id)).toEqual(['switchboard', 'paper', 'slate', 'contrast', 'solar', 'forest', 'dusk', 'graphite', 'rose', 'ocean']);
  expect(TOKENS).toHaveLength(59);
  for (const p of PALETTES) for (const m of ['light', 'dark'] as const) expect(Object.keys(p[m]).sort()).toEqual([...TOKENS].sort());
});

describe('appearanceOf', () => {
  test('defaults', () => {
    expect(appearanceOf({})).toEqual({ palette: 'switchboard', mode: 'system', markFollowsAccent: true, customPalettes: [] });
  });

  test('coerces invalid customPalettes to empty array', () => {
    expect(appearanceOf({ appearance: { customPalettes: {} as never } })).toEqual(
      expect.objectContaining({ customPalettes: [] })
    );
  });
});

describe('resolvePalette', () => {
  test('unknown palette id falls back to PALETTES[0]', () => {
    const a = { palette: 'nope', mode: 'system' as const, markFollowsAccent: true, customPalettes: [] };
    expect(resolvePalette(a)).toBe(PALETTES[0]);
  });

  test('built-in palette id', () => {
    const a = { palette: 'paper', mode: 'system' as const, markFollowsAccent: true, customPalettes: [] };
    expect(resolvePalette(a)).toBe(PALETTES[1]);
  });

  test('custom id in list', () => {
    const custom = { id: 'custom:mine', name: 'Mine', basedOn: 'slate', light: { teal: '#abc' }, dark: {}, overrides: { light: [], dark: [] } };
    const a = { palette: 'custom:mine', mode: 'system' as const, markFollowsAccent: true, customPalettes: [custom] };
    const p = resolvePalette(a);
    expect(p.id).toBe('custom:mine');
    expect(p.light.teal).toBe('#AABBCC');
  });

  test('custom id not in list falls back', () => {
    const a = { palette: 'custom:gone', mode: 'system' as const, markFollowsAccent: true, customPalettes: [] };
    expect(resolvePalette(a)).toBe(PALETTES[0]);
  });
});

describe('customToPalette', () => {
  test('valid custom palette with light override', () => {
    const c = { id: 'custom:night-shift', name: 'Night shift', basedOn: 'slate', light: { teal: '#abc' }, dark: {} };
    const p = customToPalette(c);
    expect(p).not.toBeNull();
    expect(p!.id).toBe('custom:night-shift');
    expect(p!.name).toBe('Night shift');
    expect(p!.character).toBe('Your palette, based on Slate.');
    expect(p!.light.teal).toBe('#AABBCC');
    expect(p!.light.page).toBe(PALETTES[2].light.page);
    expect(p!.dark).toEqual(PALETTES[2].dark);
  });

  test('unknown basedOn takes gaps from Switchboard', () => {
    const c = { id: 'custom:test', name: 'Test', basedOn: 'unknown', light: { teal: '#abc' }, dark: {} };
    const p = customToPalette(c);
    expect(p).not.toBeNull();
    expect(p!.light.page).toBe(PALETTES[0].light.page);
  });

  test('60-character name is cut to 40', () => {
    const longName = 'A'.repeat(60);
    const c = { id: 'custom:long', name: longName, basedOn: 'slate', light: {}, dark: {} };
    const p = customToPalette(c);
    expect(p).not.toBeNull();
    expect(p!.name).toHaveLength(40);
  });

  test('unknown token is dropped', () => {
    const c = { id: 'custom:test', name: 'Test', basedOn: 'slate', light: { evil: '#abc' }, dark: {} };
    const p = customToPalette(c);
    expect(p).not.toBeNull();
    expect('evil' in p!.light).toBe(false);
  });

  test.each([
    { id: 'paper', name: 'Duplicate', basedOn: 'slate', light: {}, dark: {} },
    { id: 'custom:Bad Id', name: 'Bad', basedOn: 'slate', light: {}, dark: {} },
    null,
    'str'
  ])('invalid input returns null: %o', (input) => {
    expect(customToPalette(input)).toBeNull();
  });
});

describe('injection attacks', () => {
  test.each([
    'red;} body{display:none',
    'url(x)',
    'expression(1)',
    '#12345',
    'rgba(0,0,0,.2); x:y',
    'rgb(1,2,3)',
    42
  ])('%s for teal falls back to the base', (badValue) => {
    const c = { id: 'custom:test', name: 'Test', basedOn: 'slate', light: { teal: badValue }, dark: {} };
    const p = customToPalette(c);
    expect(p).not.toBeNull();
    expect(p!.light.teal).toBe(PALETTES[2].light.teal);
    const css = paletteCss(p!, false);
    expect(css).not.toContain('display:none');
    expect(css).not.toContain('url(');
    expect(css).not.toContain('expression(');
    expect(css).not.toContain('x:y');
  });

  test('hover rgba accepted', () => {
    const c = { id: 'custom:test', name: 'Test', basedOn: 'slate', light: { hover: 'rgba(1,2,3,.5)' }, dark: {} };
    const p = customToPalette(c);
    expect(p).not.toBeNull();
    expect(p!.light.hover).toBe('rgba(1,2,3,.5)');
  });

  test('hover rgba with extra semicolon rejected', () => {
    const c = { id: 'custom:test', name: 'Test', basedOn: 'slate', light: { hover: 'rgba(1,2,3,.5);}' }, dark: {} };
    const p = customToPalette(c);
    expect(p).not.toBeNull();
    expect(p!.light.hover).toBe(PALETTES[2].light.hover);
  });
});

describe('customPalettes', () => {
  test('two entries sharing custom:a returns one, the first', () => {
    const a1 = { id: 'custom:a', name: 'First', basedOn: 'slate', light: { teal: '#111' }, dark: {}, overrides: { light: [], dark: [] } };
    const a2 = { id: 'custom:a', name: 'Second', basedOn: 'slate', light: { teal: '#222' }, dark: {}, overrides: { light: [], dark: [] } };
    const a = { palette: 'switchboard', mode: 'system' as const, markFollowsAccent: true, customPalettes: [a1, a2] };
    const palettes = customPalettes(a);
    expect(palettes).toHaveLength(1);
    expect(palettes[0].name).toBe('First');
  });
});

describe('paletteCss', () => {
  test('PALETTES[0] structure', () => {
    const css = paletteCss(PALETTES[0], false);
    expect(css).toMatch(/^:root:root\{--page:#DCE1E6;/);
    expect(css).toContain('@media (prefers-color-scheme: dark){:root:root{--page:#0D1014;');
  });

  test('PALETTES[1] with markFollowsAccent false', () => {
    const css = paletteCss(PALETTES[1], false);
    const [light, dark] = css.split('@media (prefers-color-scheme: dark){:root:root{');
    expect(light).toContain('--mark-accent:#0E7C74;--mark-dot:#C48509;--brand-tile:#009999');
    expect(dark).toContain('--mark-accent:#3DBDB0;--mark-dot:#F2B84B;--brand-tile:#009999');
  });

  test('PALETTES[1] with markFollowsAccent true', () => {
    const css = paletteCss(PALETTES[1], true);
    const [light, dark] = css.split('@media (prefers-color-scheme: dark){:root:root{');
    expect(light).toContain('--mark-accent:var(--teal);--mark-dot:var(--mark-wait);--brand-tile:var(--brand)');
    expect(dark).toContain('--mark-accent:var(--teal);--mark-dot:var(--mark-wait);--brand-tile:var(--brand)');
  });
});

describe('customId', () => {
  test('simple slug', () => {
    expect(customId('Night shift', [])).toBe('custom:night-shift');
  });

  test('with taken id', () => {
    expect(customId('Night shift', ['custom:night-shift'])).toBe('custom:night-shift-2');
  });

  test('empty after slugging', () => {
    expect(customId('!!!', [])).toBe('custom:palette');
  });

  test('60-character name gives slug of at most 40 characters', () => {
    const longName = 'a'.repeat(60);
    const id = customId(longName, []);
    expect(id.length).toBeLessThanOrEqual(47); // 'custom:' + 40
  });

  test('collision on 40-char slug keeps total under 40', () => {
    const longName = 'a'.repeat(60);
    const taken = ['custom:' + 'a'.repeat(40)];
    const id = customId(longName, taken);
    expect(id).toMatch(/^custom:[a-z0-9-]{1,40}$/);
    const p = customToPalette({ id, name: 'Test', basedOn: 'slate', light: {}, dark: {} });
    expect(p).not.toBeNull();
  });
});

describe('isColour edge cases', () => {
  test('constructor returns false', () => {
    expect(isColour('constructor', '#fff')).toBe(false);
  });

  test('unknown token returns false', () => {
    expect(isColour('unknown-token', '#fff')).toBe(false);
  });
});
