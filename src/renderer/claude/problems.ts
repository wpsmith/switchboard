// The problems bar's state (spec 5.4, plan Task 8): a syntax error from the screen's own parse, which turns Save off,
// then Monaco's schema markers, which turn it into "Save anyway…". Warnings never block saving. Pure: no DOM.
import { parseJsonc } from '../../main/config/jsonc';
import type { Marker } from './monaco';

export interface ProblemState { syntax: Marker | null; errors: Marker[]; warnings: Marker[]; save: 'off' | 'save' | 'anyway' }

const at = (text: string, offset: number): { line: number; column: number } => {
  const before = text.slice(0, offset).split('\n');
  return { line: before.length, column: before.at(-1)!.length + 1 };
};

/**
 * What strict JSON refuses in text parseJsonc took: the first comment or trailing comma, or no value at all.
 * Strings are skipped, so a "//" inside one doesn't count.
 */
function strictOnly(text: string, value: unknown): Marker | null {
  const mark = (offset: number, message: string): Marker => ({ ...at(text, offset), message, severity: 'error' });
  let comma = -1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      while (++i < text.length && text[i] !== '"') if (text[i] === '\\') i++;
    } else if (c === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) return mark(i, "Comments aren't allowed in this file");
    else if (c === ',') comma = i;
    else if ((c === '}' || c === ']') && comma >= 0) return mark(comma, "Trailing commas aren't allowed in this file");
    if (c !== ',' && !/\s/.test(c)) comma = -1;
  }
  return value === undefined ? mark(0, 'The file is empty: it needs a value, such as {}') : null;
}

export function problemState(o: { strict: boolean; jsonc: boolean; text: string; markers: Marker[] }): ProblemState {
  // parseJsonc places errors and words them; strict files then also refuse the comments and trailing commas it allows.
  const p = parseJsonc(o.text), e = p.errors[0];
  const syntax: Marker | null = e ? { ...e, severity: 'error' } : o.strict || !o.jsonc ? strictOnly(o.text, p.value) : null;
  // Monaco reports the same syntax error as a marker on its line: count it once.
  const errors = o.markers.filter((m) => m.severity === 'error' && !(syntax && m.line === syntax.line));
  const warnings = o.markers.filter((m) => m.severity === 'warning');
  return { syntax, errors, warnings, save: syntax ? 'off' : errors.length ? 'anyway' : 'save' };
}
