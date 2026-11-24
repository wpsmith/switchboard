// keybindings.json (spec 5.4): a JSONC list of { key, command, when?, args? } layered over the defaults.
// A broken file never stops the app: the defaults (or, once read, the last good list) stay in use, with a notice.
import fs from 'node:fs';
import path from 'node:path';
import type { ConfigProblem, Keybinding } from '../../shared/types';
import { CLAUDE_KEYBINDINGS } from '../commands/claude';
import { HOME_KEYBINDINGS } from '../commands/home';
import { searchEnabled } from '../search';
import { appendToArray, parseJsonc } from './jsonc';
import { configTextError } from './schema';

/** Search (search spec 5.10): ⌘⇧F even while typing; ⌘G and ⇧⌘G only while a find state is on screen. ⌘F stays free. */
export const SEARCH_KEYBINDINGS: Keybinding[] = [
  { key: 'cmd+shift+f', command: 'search.open' },
  { key: 'cmd+g', command: 'search.nextMatch', when: 'searchMarks' },
  { key: 'cmd+shift+g', command: 'search.previousMatch', when: 'searchMarks' }
];

/** Spec 5.4's table (plan, Global Constraints), plus the bindings the other plans' commands bring. */
export const DEFAULT_KEYBINDINGS: Keybinding[] = [
  { key: 'cmd+shift+p', command: 'app.showCommands' },
  { key: 'cmd+p', command: 'app.quickOpen' },
  { key: 'cmd+n', command: 'agent.newSession' },
  { key: 'cmd+,', command: 'settings.open' },
  { key: 'cmd+z', command: 'agent.undoRemove', when: '!textInputFocus && undoRemoveAvailable' },
  // "with confirm" (spec 5.4): the key asks first; the palette and the confirm itself remove at once.
  { key: 'backspace', command: 'agent.remove', when: 'agentOpen && !textInputFocus && !dialogOpen', args: { confirm: true } },
  { key: 'cmd+shift+m', command: 'agent.toggleMute', when: 'agentOpen' },
  // Not while typing: there ⌘↑ and ⌘↓ move the caret to the start and end, as usual.
  { key: 'cmd+up', command: 'asks.previous', when: '!textInputFocus' },
  { key: 'cmd+down', command: 'asks.next', when: '!textInputFocus' },
  ...HOME_KEYBINDINGS, // ⌘1 to ⌘3 (home feed spec 5.7)
  ...CLAUDE_KEYBINDINGS,
  ...(searchEnabled() ? SEARCH_KEYBINDINGS : [])
];

const KEPT = 'Your last saved keyboard shortcuts are still in use.';

function read(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw e;
  }
}

/**
 * The defaults followed by the user's entries. `broken` when the file can't be used at all, so a caller
 * that has a last good list keeps it.
 */
export function loadKeybindings(file: string, defaults: Keybinding[]): { bindings: Keybinding[]; problems: ConfigProblem[]; broken?: true } {
  const name = path.basename(file);
  const broken = (message: string, line?: number) => ({ bindings: defaults, problems: [{ file, ...(line ? { line } : {}), message }], broken: true as const });
  let text: string;
  try {
    text = read(file);
  } catch (e) {
    return broken(`${name} can't be read: ${(e as Error).message}. ${KEPT}`);
  }
  const { value, errors } = parseJsonc(text);
  const [err] = errors;
  if (err) return broken(`${name} has an error on line ${err.line}: ${err.message}. ${KEPT}`, err.line);
  if (value === undefined) return { bindings: defaults, problems: [] };
  if (!Array.isArray(value)) return broken(`${name} should hold a list, such as [{ "key": "cmd+shift+p", "command": "app.showCommands" }]. ${KEPT}`);
  const ok = (b: unknown): b is Keybinding => {
    const o = b as Record<string, unknown>;
    return !!o && typeof o === 'object' && typeof o.key === 'string' && typeof o.command === 'string' && (o.when === undefined || typeof o.when === 'string');
  };
  const user = value.filter(ok);
  const skipped = value.length - user.length;
  const problems = skipped ? [{ file, message: `${name}: ${skipped === 1 ? 'an entry has' : `${skipped} entries have`} no "key" or "command" text and ${skipped === 1 ? 'is' : 'are'} ignored.` }] : [];
  return { bindings: [...defaults, ...user], problems };
}

/** The file's text; `[]` when there's none. */
export const keybindingsText = (file: string): string => read(file) || '[\n]\n';

/** Writes `text` as the whole file. Throws, writing nothing, when it isn't JSONC holding a list. */
export function writeKeybindings(file: string, text: string): void {
  const err = configTextError('keybindings', text);
  if (err) throw new Error(err);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/** Appends `b` to the file, keeping every other byte; makes the file if there's none. Throws on a broken file. */
export function addBinding(file: string, b: Keybinding): void {
  const out = appendToArray(read(file), b);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, out); // in place, so a symlinked file stays a symlink
}
