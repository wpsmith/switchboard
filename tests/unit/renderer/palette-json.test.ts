import { describe, test, expect } from 'vitest';
import type { CustomPalette } from '../../../src/shared/types';
import { importJson, importMessage, exportJson, IMPORT_MAX } from '../../../src/renderer/palette-json';

describe('palette-json', () => {
  // Ocean palette data from PALETTES
  const oceanLight = {"page":"#D4E3EC","ink":"#18232A","ink-2":"#58656D","ink-3":"#606E75","win":"#FFFFFF","side":"#E3F2FB","line":"#D8E8F0","teal":"#2B6BBC","teal-soft":"#E3EFFF","on-teal":"#FFFFFF","on-ink":"#FFFFFF","wait":"#996102","wait-soft":"#FFF3D4","wait-line":"#F1DDA6","late":"#AB2C39","late-soft":"#FFE7DA","late-line":"#F6C9C2","brand":"#2B6BBC","mark-jack":"#DFEEF7","mark-wait":"#C48509","focus":"#82B7FE","divider":"#C1D0D9","light-red":"#FF5F57","light-yellow":"#FEBC2E","light-green":"#28C840","edge":"rgba(0,0,0,.2)","shadow":"rgba(20,30,45,.45)","shadow-soft":"rgba(20,30,45,.4)","backdrop":"rgba(20,30,45,.25)","track":"rgba(0,0,0,.12)","hover":"rgba(0,0,0,.035)","hover-2":"rgba(0,0,0,.04)","tint":"rgba(0,0,0,.05)","tint-2":"rgba(0,0,0,.06)","idle":"#AFBEC6","off-ring":"#9DACB4","dash":"#B3C2CA","folder":"#6E93C2","field":"#FFFFFF","field-line":"#CCDBE3","field-off":"#F0F7FC","chip-line":"rgba(0,0,0,.14)","send-off":"#A3B2BA","todo-bg":"#DCEBF4","bar-2":"#F5FBFF","card":"#F9FDFF","fill":"#E3F3FB","fill-2":"#D0DFE8","fill-3":"#DBEBF3","rv-page":"#EAF8FF","conn":"#DFEEF7","col":"#E8F7FF","col-now":"#E9F1FC","failed-bg":"#FFF8F4","code-bg":"#18232A","code-ink":"#DBEBF3","panel":"rgba(245,251,255,.97)","scrim":"rgba(29,34,40,.72)","on-scrim":"#FFFFFF"};
  const oceanDark = {"page":"#041424","ink":"#DDE8F4","ink-2":"#A2ACB7","ink-3":"#949EA9","win":"#0E2030","side":"#162839","line":"#26384A","teal":"#5CAAFF","teal-soft":"#192C41","on-teal":"#0C1724","on-ink":"#0E2030","wait":"#F2B84B","wait-soft":"#33270D","wait-line":"#574215","late":"#FF8F66","late-soft":"#3A1E12","late-line":"#66331C","brand":"#5CAAFF","mark-jack":"#021120","mark-wait":"#F2B84B","focus":"#6DB2FF","divider":"#324558","light-red":"#FF5F57","light-yellow":"#FEBC2E","light-green":"#28C840","edge":"rgba(255,255,255,.14)","shadow":"rgba(0,0,0,.6)","shadow-soft":"rgba(0,0,0,.55)","backdrop":"rgba(0,0,0,.5)","track":"rgba(255,255,255,.18)","hover":"rgba(255,255,255,.04)","hover-2":"rgba(255,255,255,.05)","tint":"rgba(255,255,255,.07)","tint-2":"rgba(255,255,255,.08)","idle":"#566A7E","off-ring":"#64798D","dash":"#43576A","folder":"#7FA6D6","field":"#1A2C3D","field-line":"#324558","field-off":"#162839","chip-line":"rgba(255,255,255,.16)","send-off":"#43576A","todo-bg":"#243648","bar-2":"#142637","card":"#152738","fill":"#223446","fill-2":"#2E4154","fill-3":"#26384A","rv-page":"#0A1B2C","conn":"#223446","col":"#152738","col-now":"#192E46","failed-bg":"#2E1A12","code-bg":"#041525","code-ink":"#DDE8F4","panel":"rgba(27,45,62,.97)","scrim":"rgba(29,34,40,.72)","on-scrim":"#FFFFFF"};

  const examplePalette: CustomPalette = {
    id: 'custom:night-shift',
    name: 'Night shift',
    basedOn: 'ocean',
    light: oceanLight,
    dark: oceanDark,
    overrides: { light: ['teal-soft'], dark: [] }
  };

  describe('exportJson', () => {
    test('exports as formatted JSON', () => {
      const json = exportJson(examplePalette);
      expect(json).toBe(JSON.stringify(examplePalette, null, 2));
    });
  });

  describe('importJson roundtrip', () => {
    test('roundtrips a palette without matching id', () => {
      const json = exportJson(examplePalette);
      const result = importJson(json, []);

      if ('error' in result) {
        throw new Error(`Unexpected error: ${result.error}`);
      }

      expect(result.id).toBe(null);
      expect(result.name).toBe('Night shift');
      expect(result.basedOn).toBe('ocean');
      expect(result.light).toEqual(examplePalette.light);
      expect(result.dark).toEqual(examplePalette.dark);
      expect(result.overrides).toEqual({ light: ['teal-soft'], dark: [] });
      expect(result.ignored).toEqual([]);
      expect(result.skipped).toEqual([]);
    });

    test('roundtrips a palette with matching id', () => {
      const json = exportJson(examplePalette);
      const result = importJson(json, [examplePalette]);

      if ('error' in result) {
        throw new Error(`Unexpected error: ${result.error}`);
      }

      expect(result.id).toBe('custom:night-shift');
      expect(result.name).toBe('Night shift');
    });
  });

  describe('importJson from various shapes', () => {
    test('imports from object with known and unknown tokens', () => {
      const json = JSON.stringify({
        name: 'Imported palette',
        basedOn: 'ocean',
        light: {
          '--teal': '#123456',
          evil: '#000000',
          ink: 'red;}'
        },
        overrides: { light: ['teal-soft', 'ink'] }
      });

      const result = importJson(json, []);

      if ('error' in result) {
        throw new Error(`Unexpected error: ${result.error}`);
      }

      expect(result.name).toBe('Imported palette');
      expect(result.basedOn).toBe('ocean');
      expect(result.light.teal).toBe('#123456');
      // Ocean's ink should be used since the import value was invalid
      expect(result.light.ink).toBe('#18232A');
      expect(result.ignored).toEqual(['evil']);
      expect(result.skipped).toEqual(['light ink']);
      expect(result.overrides.light).toEqual(['teal-soft']);
    });

    test('imports from array (takes first entry)', () => {
      const palette = {
        name: 'First',
        basedOn: 'switchboard',
        light: { teal: '#123456' },
        dark: {}
      };
      const json = JSON.stringify([palette, { name: 'Second' }]);

      const result = importJson(json, []);

      if ('error' in result) {
        throw new Error(`Unexpected error: ${result.error}`);
      }

      expect(result.name).toBe('First');
    });

    test('imports from settings.json shape', () => {
      const palette = {
        name: 'From settings',
        basedOn: 'paper',
        light: {},
        dark: { teal: '#654321' }
      };
      const json = JSON.stringify({ 'appearance.customPalettes': [palette] });

      const result = importJson(json, []);

      if ('error' in result) {
        throw new Error(`Unexpected error: ${result.error}`);
      }

      expect(result.name).toBe('From settings');
      expect(result.dark.teal).toBe('#654321');
    });

    test('normalizes #rgb to #RRGGBB', () => {
      const json = JSON.stringify({
        name: 'Short hex',
        light: { teal: '#abc' },
        dark: {}
      });

      const result = importJson(json, []);

      if ('error' in result) {
        throw new Error(`Unexpected error: ${result.error}`);
      }

      expect(result.light.teal).toBe('#AABBCC');
    });

    test('accepts token names with leading --', () => {
      const json = JSON.stringify({
        name: 'With dashes',
        light: { '--teal': '#123456' },
        dark: {}
      });

      const result = importJson(json, []);

      if ('error' in result) {
        throw new Error(`Unexpected error: ${result.error}`);
      }

      expect(result.light.teal).toBe('#123456');
    });

    test('accepts rgba() for overlay tokens', () => {
      const json = JSON.stringify({
        name: 'With rgba',
        light: { hover: 'rgba(0, 0, 0, 0.5)' },
        dark: {}
      });

      const result = importJson(json, []);

      if ('error' in result) {
        throw new Error(`Unexpected error: ${result.error}`);
      }

      expect(result.light.hover).toBe('rgba(0, 0, 0, 0.5)');
    });

    test('fills missing tokens from base palette', () => {
      const json = JSON.stringify({
        name: 'Minimal',
        basedOn: 'slate',
        light: { teal: '#111111' },
        dark: {}
      });

      const result = importJson(json, []);

      if ('error' in result) {
        throw new Error(`Unexpected error: ${result.error}`);
      }

      // Slate's page value should be used
      expect(result.light.page).toBe('#D4DDEA');
      expect(result.dark.page).toBe('#18202D');
      expect(result.light.teal).toBe('#111111');
    });

    test('falls back to switchboard if basedOn is unknown', () => {
      const json = JSON.stringify({
        name: 'Unknown base',
        basedOn: 'nonexistent',
        light: {},
        dark: {}
      });

      const result = importJson(json, []);

      if ('error' in result) {
        throw new Error(`Unexpected error: ${result.error}`);
      }

      expect(result.basedOn).toBe('switchboard');
      // Switchboard's page value
      expect(result.light.page).toBe('#DCE1E6');
    });

    test('filters overrides to only derived tokens', () => {
      const json = JSON.stringify({
        name: 'Bad overrides',
        light: { teal: '#123456' },
        dark: {},
        overrides: { light: ['teal-soft', 'teal', 'nonexistent'], dark: ['brand'] }
      });

      const result = importJson(json, []);

      if ('error' in result) {
        throw new Error(`Unexpected error: ${result.error}`);
      }

      // Only teal-soft and brand are derived tokens
      expect(result.overrides.light).toEqual(['teal-soft']);
      expect(result.overrides.dark).toEqual(['brand']);
    });

    test('filters out prototype pollution attempts in overrides', () => {
      const json = JSON.stringify({
        name: 'Prototype pollution',
        light: { teal: '#123456' },
        dark: {},
        overrides: { light: ['constructor', 'toString', '__proto__', 'teal-soft'], dark: ['hasOwnProperty'] }
      });

      const result = importJson(json, []);

      if ('error' in result) {
        throw new Error(`Unexpected error: ${result.error}`);
      }

      // Only teal-soft should pass through
      expect(result.overrides.light).toEqual(['teal-soft']);
      expect(result.overrides.dark).toEqual([]);
    });

    test('defaults missing name to "Imported palette"', () => {
      const json = JSON.stringify({ light: {}, dark: {} });

      const result = importJson(json, []);

      if ('error' in result) {
        throw new Error(`Unexpected error: ${result.error}`);
      }

      expect(result.name).toBe('Imported palette');
    });

    test('truncates name to 40 characters', () => {
      const longName = 'a'.repeat(60);
      const json = JSON.stringify({ name: longName, light: {}, dark: {} });

      const result = importJson(json, []);

      if ('error' in result) {
        throw new Error(`Unexpected error: ${result.error}`);
      }

      expect(result.name).toBe('a'.repeat(40));
    });
  });

  describe('importJson errors', () => {
    test('rejects invalid JSON', () => {
      const result = importJson('not json', []);

      if (!('error' in result)) {
        throw new Error('Expected an error');
      }

      expect(result.error).toMatch(/^That isn't valid JSON:/);
    });

    test('rejects object without light or dark', () => {
      const json = JSON.stringify({ name: 'No tokens' });
      const result = importJson(json, []);

      if (!('error' in result)) {
        throw new Error('Expected an error');
      }

      expect(result.error).toBe('No palette found: expected an object with "light" and/or "dark" token sets.');
    });

    test('rejects text over IMPORT_MAX', () => {
      const huge = 'x'.repeat(IMPORT_MAX + 1);
      const result = importJson(huge, []);

      if (!('error' in result)) {
        throw new Error('Expected an error');
      }

      expect(result.error).toMatch(/too large/i);
    });
  });

  describe('importMessage', () => {
    test('shows full message with ignored and skipped', () => {
      const imported = {
        id: null,
        name: 'Imported palette',
        basedOn: 'ocean',
        light: {},
        dark: {},
        overrides: { light: [], dark: [] },
        ignored: ['evil'],
        skipped: ['light ink']
      };

      const message = importMessage(imported);
      expect(message).toBe('Imported “Imported palette”. Ignored 1 unknown: evil. Skipped 1 invalid: light ink. Save to keep it.');
    });

    test('shows simple message when nothing ignored or skipped', () => {
      const imported = {
        id: null,
        name: 'X',
        basedOn: 'ocean',
        light: {},
        dark: {},
        overrides: { light: [], dark: [] },
        ignored: [],
        skipped: []
      };

      const message = importMessage(imported);
      expect(message).toBe('Imported “X”. Save to keep it.');
    });

    test('handles multiple ignored and skipped', () => {
      const imported = {
        id: null,
        name: 'Test',
        basedOn: 'ocean',
        light: {},
        dark: {},
        overrides: { light: [], dark: [] },
        ignored: ['a', 'b', 'c'],
        skipped: ['dark x', 'light y']
      };

      const message = importMessage(imported);
      expect(message).toContain('Ignored 3 unknown: a, b, c');
      expect(message).toContain('Skipped 2 invalid: dark x, light y');
    });
  });
});
