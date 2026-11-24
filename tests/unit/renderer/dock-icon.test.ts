import { describe, it, expect } from 'vitest';
import { dockIconSvg, dockIconKey } from '../../../src/renderer/dock-icon';
import type { Settings } from '../../../src/shared/types';
import { PALETTES, type Palette } from '../../../src/shared/appearance';

describe('dockIconSvg', () => {
  it('replaces #0E7C74 and #3DBDB0 with new colours case-insensitively', () => {
    const svg = `
      <svg>
        <stop stop-color="#3DBDB0"/>
        <stop stop-color="#0E7C74"/>
        <circle fill="#3dbdb0"/>
        <circle fill="#0e7c74"/>
      </svg>
    `;
    const result = dockIconSvg(svg, '#7C53AF', '#BD8AF8');

    // Should not contain old colours
    expect(result.toLowerCase()).not.toContain('#0e7c74');
    expect(result.toLowerCase()).not.toContain('#3dbdb0');

    // Should contain new colours the same number of times
    const originalLight = svg.match(/#3DBDB0/gi)?.length ?? 0;
    const originalDark = svg.match(/#0E7C74/gi)?.length ?? 0;
    const newLight = result.match(/#BD8AF8/gi)?.length ?? 0;
    const newDark = result.match(/#7C53AF/gi)?.length ?? 0;

    expect(newLight).toBe(originalLight);
    expect(newDark).toBe(originalDark);
  });

  it('handles light color equal to #3DBDB0 without double replacement', () => {
    const svg = '<svg><stop stop-color="#0E7C74"/><stop stop-color="#3DBDB0"/></svg>';
    const result = dockIconSvg(svg, '#3DBDB0', '#000000');

    // Light #0E7C74 should become #3DBDB0
    // Dark #3DBDB0 should become #000000
    // The light replacement should not be replaced again by the dark replacement
    expect(result).toBe('<svg><stop stop-color="#3DBDB0"/><stop stop-color="#000000"/></svg>');
  });
});

describe('dockIconKey', () => {
  const switchboard = PALETTES[0] as Palette;
  const dusk = PALETTES.find(p => p.id === 'dusk') as Palette;

  it('returns null when palette is Switchboard and markFollowsAccent is on', () => {
    const a: Settings['appearance'] = { palette: 'switchboard', mode: 'system', markFollowsAccent: true, customPalettes: [] };
    const result = dockIconKey(null, a, switchboard);
    expect(result).toBe(null);
  });

  it('returns null when palette is Switchboard and markFollowsAccent is off', () => {
    const a: Settings['appearance'] = { palette: 'switchboard', mode: 'system', markFollowsAccent: false, customPalettes: [] };
    const result = dockIconKey(null, a, switchboard);
    expect(result).toBe(null);
  });

  it('returns null when palette is Dusk but markFollowsAccent is off and prev is null', () => {
    const a: Settings['appearance'] = { palette: 'dusk', mode: 'system', markFollowsAccent: false, customPalettes: [] };
    const result = dockIconKey(null, a, dusk);
    expect(result).toBe(null);
  });

  it('returns dusk teals when palette is Dusk and markFollowsAccent is on', () => {
    const a: Settings['appearance'] = { palette: 'dusk', mode: 'system', markFollowsAccent: true, customPalettes: [] };
    const result = dockIconKey(null, a, dusk);
    expect(result).toBe('#7C53AF|#BD8AF8');
  });

  it('returns null when called again with the same key', () => {
    const a: Settings['appearance'] = { palette: 'dusk', mode: 'system', markFollowsAccent: true, customPalettes: [] };
    const result = dockIconKey('#7C53AF|#BD8AF8', a, dusk);
    expect(result).toBe(null);
  });

  it('returns switchboard teals when palette is Dusk but markFollowsAccent is off', () => {
    const a: Settings['appearance'] = { palette: 'dusk', mode: 'system', markFollowsAccent: false, customPalettes: [] };
    const result = dockIconKey('#7C53AF|#BD8AF8', a, dusk);
    expect(result).toBe('#0E7C74|#3DBDB0');
  });
});
