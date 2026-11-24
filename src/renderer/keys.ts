// Keybindings (spec 5.4): turning key presses into commands. Pure, so unit tests run it without a window;
// views/palette.ts owns the one keydown listener.
import type { Keybinding } from '../shared/types';
import { evalWhen } from '../shared/when';

const MODS = ['cmd', 'ctrl', 'alt', 'shift'] as const;
const NAMED: Record<string, string> = {
  Backspace: 'backspace', Delete: 'delete', ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  Escape: 'escape', Enter: 'enter', Tab: 'tab', Space: 'space', Comma: ',', Period: '.', Slash: '/', Minus: '-', Equal: '=',
  BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Backquote: '`', Backslash: '\\'
};

/**
 * A key press as binding text: cmd, ctrl, alt, shift, then the key. The key comes from the physical key
 * (`code`), so ⌥ and ⇧ don't turn it into another character. Null for a modifier on its own.
 */
export function keyOf(e: KeyboardEvent): string | null {
  const c = e.code;
  const key = /^Key[A-Z]$/.test(c) ? c.slice(3).toLowerCase() : /^Digit\d$/.test(c) ? c.slice(5) : NAMED[c] ?? NAMED[e.key] ?? e.key.toLowerCase();
  if (!key || ['meta', 'control', 'alt', 'shift', 'capslock', 'fn', 'dead', 'process', 'unidentified'].includes(key)) return null;
  const held = { cmd: e.metaKey, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey };
  return [...MODS.filter((m) => held[m]), key].join('+');
}

/** Hand-written key text in the canonical form: lower case, modifiers in order, one space between chord parts. */
export function normalizeKey(key: string): string {
  return key.trim().toLowerCase().split(/\s+/).filter(Boolean).map((part) => {
    const bits = part.split(/\+(?!$)/); // a trailing '+' is the key itself
    const k = bits.pop()!;
    return [...MODS.filter((m) => bits.includes(m)), k].join('+');
  }).join(' ');
}

/** The bindings in effect: each `-id` entry drops the earlier bindings of that command (of its key only, if it has one). */
export function effective(bindings: Keybinding[]): Keybinding[] {
  const out: Keybinding[] = [];
  for (const b of bindings) {
    if (!b.command.startsWith('-')) {
      out.push(b);
      continue;
    }
    const id = b.command.slice(1), key = normalizeKey(b.key ?? '');
    for (let i = out.length - 1; i >= 0; i--) if (out[i]!.command === id && (!key || normalizeKey(out[i]!.key) === key)) out.splice(i, 1);
  }
  return out;
}

/**
 * The command for the chord pressed so far, e.g. ['cmd+k', 'cmd+s']. The last matching binding whose `when`
 * holds wins. 'pending' means it's the start of a longer chord; null means nothing is bound.
 */
export function resolveKey(pressed: string[], bindings: Keybinding[], ctx: Record<string, boolean>): { command: string; args?: unknown } | 'pending' | null {
  const want = pressed.join(' ');
  let hit: Keybinding | undefined, longer = false;
  for (const b of effective(bindings)) {
    if (!evalWhen(b.when, ctx)) continue;
    const k = normalizeKey(b.key);
    if (k === want) hit = b;
    else if (k.startsWith(`${want} `)) longer = true;
  }
  if (hit) return hit.args === undefined ? { command: hit.command } : { command: hit.command, args: hit.args };
  return longer ? 'pending' : null;
}

const GLYPH: Record<string, string> = {
  cmd: '⌘', ctrl: '⌃', alt: '⌥', shift: '⇧', backspace: '⌫', delete: '⌦', up: '↑', down: '↓', left: '←', right: '→',
  escape: '⎋', enter: '↩', tab: '⇥', space: 'Space'
};

/** Key text as macOS shows it, modifiers in the menu order ⌃⌥⇧⌘: 'cmd+shift+p' is ⇧⌘P. */
export function formatKey(key: string): string {
  return normalizeKey(key).split(' ').map((part) => {
    const bits = part.split(/\+(?!$)/), k = bits.pop()!;
    const mods = ['ctrl', 'alt', 'shift', 'cmd'].filter((m) => bits.includes(m)).map((m) => GLYPH[m]).join('');
    return mods + (GLYPH[k] ?? k.toUpperCase());
  }).join(' ');
}
