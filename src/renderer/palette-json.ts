import type { CustomPalette } from '../shared/types';
import { PALETTES, TOKENS, isColour, normColour } from '../shared/appearance';
import { DERIVE } from './colour';

export const IMPORT_MAX = 256 * 1024;
/** What an import over IMPORT_MAX says, pasted or chosen as a file. */
export const tooLarge = (n: number): string => `The file is too large (${n} bytes, max ${IMPORT_MAX}).`;

export interface Imported {
  id: string | null;
  name: string;
  basedOn: string;
  light: Record<string, string>;
  dark: Record<string, string>;
  overrides: { light: string[]; dark: string[] };
  ignored: string[];
  skipped: string[];
}

export function exportJson(c: CustomPalette): string {
  return JSON.stringify(c, null, 2);
}

export function importJson(text: string, saved: readonly CustomPalette[]): Imported | { error: string } {
  if (text.length > IMPORT_MAX) {
    return { error: tooLarge(text.length) };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { error: `That isn't valid JSON: ${(err as Error).message}` };
  }

  // Handle various input shapes
  let obj: unknown = parsed;
  if (obj && typeof obj === 'object' && 'appearance.customPalettes' in obj) {
    obj = (obj as Record<string, unknown>)['appearance.customPalettes'];
  }
  if (Array.isArray(obj)) {
    obj = obj[0];
  }

  // Validate we have an object with light and/or dark
  if (!obj || typeof obj !== 'object' || (!('light' in obj) && !('dark' in obj))) {
    return { error: 'No palette found: expected an object with "light" and/or "dark" token sets.' };
  }

  const input = obj as Record<string, unknown>;

  // Resolve base palette
  const basedOnId = typeof input.basedOn === 'string' ? input.basedOn : '';
  const base = PALETTES.find((p) => p.id === basedOnId) ?? PALETTES[0];

  const ignored: string[] = [];
  const skipped: string[] = [];

  const buildMode = (modeData: unknown, baseTokens: Record<string, string>, mode: 'light' | 'dark'): Record<string, string> => {
    const result: Record<string, string> = { ...baseTokens };

    if (typeof modeData !== 'object' || modeData === null) {
      return result;
    }

    const modeObj = modeData as Record<string, unknown>;

    for (const [key0, val] of Object.entries(modeObj)) {
      const key = key0.replace(/^--/, '');

      // Check if token is known
      if (!TOKENS.includes(key)) {
        if (!ignored.includes(key0)) {
          ignored.push(key0);
        }
        continue;
      }

      // Validate value
      if (!isColour(key, val)) {
        skipped.push(`${mode} ${key0}`);
        continue;
      }

      result[key] = normColour(val);
    }

    return result;
  };

  const light = buildMode(input.light, base.light, 'light');
  const dark = buildMode(input.dark, base.dark, 'dark');

  // Filter overrides to only derived tokens
  const filterOverrides = (arr: unknown): string[] => {
    if (!Array.isArray(arr)) return [];
    return arr.filter((t) => typeof t === 'string' && Object.hasOwn(DERIVE, t));
  };

  const overridesInput = input.overrides as Record<string, unknown> | undefined;
  const overrides = {
    light: filterOverrides(overridesInput?.light),
    dark: filterOverrides(overridesInput?.dark)
  };

  // Handle name
  let name = typeof input.name === 'string' ? String(input.name).trim() : '';
  if (!name) {
    name = 'Imported palette';
  }
  if (name.length > 40) {
    name = name.slice(0, 40);
  }

  // Check if id matches a saved palette
  const matchingId = typeof input.id === 'string' && saved.find((p) => p.id === input.id) ? input.id : null;

  return {
    id: matchingId,
    name,
    basedOn: base.id,
    light,
    dark,
    overrides,
    ignored,
    skipped
  };
}

export function importMessage(i: Imported): string {
  let msg = `Imported “${i.name}”.`;

  if (i.ignored.length > 0) {
    msg += ` Ignored ${i.ignored.length} unknown: ${i.ignored.join(', ')}.`;
  }

  if (i.skipped.length > 0) {
    msg += ` Skipped ${i.skipped.length} invalid: ${i.skipped.join(', ')}.`;
  }

  msg += ' Save to keep it.';

  return msg;
}
