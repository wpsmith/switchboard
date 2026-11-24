import { describe, expect, test } from 'vitest';
import { formatKey, keyOf, normalizeKey, resolveKey } from '../../../src/renderer/keys';
import { DEFAULT_KEYBINDINGS, SEARCH_KEYBINDINGS } from '../../../src/main/config/keybindings';
import type { Keybinding } from '../../../src/shared/types';

const none: Record<string, boolean> = {};

describe('resolveKey', () => {
  test('the defaults resolve cmd+shift+p to the palette, and cmd+p to quick open', () => {
    expect(resolveKey(['cmd+shift+p'], DEFAULT_KEYBINDINGS, none)).toEqual({ command: 'app.showCommands' });
    expect(resolveKey(['cmd+p'], DEFAULT_KEYBINDINGS, none)).toEqual({ command: 'app.quickOpen' });
    expect(resolveKey(['cmd+q'], DEFAULT_KEYBINDINGS, none)).toBeNull();
  });

  test('a -id entry removes the default binding', () => {
    const user: Keybinding[] = [{ key: 'cmd+shift+p', command: '-app.showCommands' }];
    expect(resolveKey(['cmd+shift+p'], [...DEFAULT_KEYBINDINGS, ...user], none)).toBeNull();
    // without a key it removes every binding of that command
    expect(resolveKey(['cmd+p'], [...DEFAULT_KEYBINDINGS, { key: '', command: '-app.quickOpen' }], none)).toBeNull();
  });

  test('the last matching binding whose when holds wins', () => {
    const b: Keybinding[] = [
      { key: 'cmd+j', command: 'a' },
      { key: 'cmd+j', command: 'b', when: 'agentOpen' },
      { key: 'cmd+j', command: 'c', when: 'paletteOpen' }
    ];
    expect(resolveKey(['cmd+j'], b, { agentOpen: true })).toEqual({ command: 'b' });
    expect(resolveKey(['cmd+j'], b, {})).toEqual({ command: 'a' });
  });

  test('a chord: the first part is pending, then the whole chord resolves, with its args', () => {
    const b: Keybinding[] = [...DEFAULT_KEYBINDINGS, { key: 'cmd+k cmd+s', command: 'keybindings.open', args: { x: 1 } }];
    expect(resolveKey(['cmd+k'], b, none)).toBe('pending');
    expect(resolveKey(['cmd+k', 'cmd+s'], b, none)).toEqual({ command: 'keybindings.open', args: { x: 1 } });
    expect(resolveKey(['cmd+k', 'cmd+x'], b, none)).toBeNull();
  });

  test('Review Focus 3: backspace and cmd+z never act while typing', () => {
    expect(resolveKey(['backspace'], DEFAULT_KEYBINDINGS, { agentOpen: true })).toEqual({ command: 'agent.remove', args: { confirm: true } });
    expect(resolveKey(['backspace'], DEFAULT_KEYBINDINGS, { agentOpen: true, textInputFocus: true })).toBeNull();
    expect(resolveKey(['backspace'], DEFAULT_KEYBINDINGS, { agentOpen: true, dialogOpen: true })).toBeNull();
    expect(resolveKey(['cmd+z'], DEFAULT_KEYBINDINGS, { undoRemoveAvailable: true })).toEqual({ command: 'agent.undoRemove' });
    expect(resolveKey(['cmd+z'], DEFAULT_KEYBINDINGS, { undoRemoveAvailable: true, textInputFocus: true })).toBeNull();
  });

  test('cmd+up and cmd+down step through asks, but not while typing', () => {
    expect(resolveKey(['cmd+up'], DEFAULT_KEYBINDINGS, none)).toEqual({ command: 'asks.previous' });
    expect(resolveKey(['cmd+down'], DEFAULT_KEYBINDINGS, none)).toEqual({ command: 'asks.next' });
    expect(resolveKey(['cmd+up'], DEFAULT_KEYBINDINGS, { textInputFocus: true })).toBeNull();
    expect(resolveKey(['cmd+down'], DEFAULT_KEYBINDINGS, { textInputFocus: true })).toBeNull();
    // ⌘⇧F opens search even while typing; ⌘G and ⇧⌘G only while a find state is on screen (the defaults with search on).
    const on = [...DEFAULT_KEYBINDINGS, ...SEARCH_KEYBINDINGS];
    expect(resolveKey(['cmd+shift+f'], on, { textInputFocus: true })).toEqual({ command: 'search.open' });
    expect(resolveKey(['cmd+g'], on, {})).toBeNull();
    expect(resolveKey(['cmd+g'], on, { searchMarks: true })).toEqual({ command: 'search.nextMatch' });
    expect(resolveKey(['cmd+shift+g'], on, { searchMarks: true })).toEqual({ command: 'search.previousMatch' });
  });

  test('cmd+s saves only in the JSON editor', () => {
    expect(resolveKey(['cmd+s'], DEFAULT_KEYBINDINGS, { jsonEditorFocus: true })).toEqual({ command: 'jsonEditor.save' });
    expect(resolveKey(['cmd+s'], DEFAULT_KEYBINDINGS, none)).toBeNull();
  });

  test('a hand-written key in another modifier order or case still matches', () => {
    expect(resolveKey(['cmd+shift+l'], [{ key: 'Shift+Cmd+L', command: 'x' }], none)).toEqual({ command: 'x' });
  });
});

describe('keyOf and formatKey', () => {
  const ev = (o: Partial<KeyboardEvent>) => ({ metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, key: '', code: '', ...o }) as KeyboardEvent;
  test('modifiers come cmd, ctrl, alt, shift, then the key', () => {
    expect(keyOf(ev({ metaKey: true, shiftKey: true, key: 'P', code: 'KeyP' }))).toBe('cmd+shift+p');
    expect(keyOf(ev({ altKey: true, ctrlKey: true, key: 'π', code: 'KeyP' }))).toBe('ctrl+alt+p');
    expect(keyOf(ev({ metaKey: true, key: ',', code: 'Comma' }))).toBe('cmd+,');
    expect(keyOf(ev({ key: 'Backspace', code: 'Backspace' }))).toBe('backspace');
    expect(keyOf(ev({ metaKey: true, key: 'ArrowUp', code: 'ArrowUp' }))).toBe('cmd+up');
    expect(keyOf(ev({ metaKey: true, key: '1', code: 'Digit1' }))).toBe('cmd+1');
    expect(keyOf(ev({ metaKey: true, key: 'Meta', code: 'MetaLeft' }))).toBeNull();
  });
  test('normalizeKey and formatKey', () => {
    expect(normalizeKey(' shift+cmd+K   cmd+S ')).toBe('cmd+shift+k cmd+s');
    expect(formatKey('cmd+shift+p')).toBe('⇧⌘P');
    expect(formatKey('cmd+k cmd+s')).toBe('⌘K ⌘S');
    expect(formatKey('backspace')).toBe('⌫');
  });
});
