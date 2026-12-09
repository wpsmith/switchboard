import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addBinding, DEFAULT_KEYBINDINGS, loadKeybindings, SEARCH_KEYBINDINGS } from '../../../src/main/config/keybindings';
import { CLAUDE_KEYBINDINGS } from '../../../src/main/commands/claude';
import { HOME_COMMANDS, HOME_KEYBINDINGS } from '../../../src/main/commands/home';
import { resolveKey } from '../../../src/renderer/keys';

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-keys-'));
  file = path.join(dir, 'User', 'keybindings.json');
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});
const write = (text: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

describe('keybindings.json', () => {
  test('the defaults are the spec table plus the other plans’ bindings', () => {
    const keys = DEFAULT_KEYBINDINGS.map((b) => `${b.key} ${b.command}`);
    for (const k of ['cmd+shift+p app.showCommands', 'cmd+p app.quickOpen', 'cmd+n agent.newSession', 'cmd+, settings.open',
      'cmd+z agent.undoRemove', 'backspace agent.remove', 'cmd+shift+m agent.toggleMute', 'cmd+up asks.previous', 'cmd+down asks.next'])
      expect(keys).toContain(k);
    for (const b of [...HOME_KEYBINDINGS, ...CLAUDE_KEYBINDINGS]) expect(DEFAULT_KEYBINDINGS).toContainEqual(b);
  });

  test('⇧⌘U asks the open agent for status (ask-for-status spec 5.9)', () => {
    expect(DEFAULT_KEYBINDINGS).toContainEqual({ key: 'cmd+shift+u', command: 'agent.askStatus', when: 'agentOpen' });
  });

  test('the search keys (search spec 5.10) are in the defaults', () => {
    expect(SEARCH_KEYBINDINGS).toEqual([
      { key: 'cmd+shift+f', command: 'search.open' },
      { key: 'cmd+g', command: 'search.nextMatch', when: 'searchMarks' },
      { key: 'cmd+shift+g', command: 'search.previousMatch', when: 'searchMarks' }
    ]);
    for (const b of SEARCH_KEYBINDINGS) expect(DEFAULT_KEYBINDINGS).toContainEqual(b);
  });

  test('no file: the defaults, with no problem', () => {
    expect(loadKeybindings(file, DEFAULT_KEYBINDINGS)).toEqual({ bindings: DEFAULT_KEYBINDINGS, problems: [] });
  });

  test('the user’s entries come after the defaults', () => {
    write('// mine\n[ { "key": "cmd+j", "command": "app.focus" }, ]');
    expect(loadKeybindings(file, DEFAULT_KEYBINDINGS).bindings).toEqual([...DEFAULT_KEYBINDINGS, { key: 'cmd+j', command: 'app.focus' }]);
  });

  test('a broken file gives the defaults plus one problem, with its line', () => {
    write('[\n  { "key": "cmd+j" "command": "x" }\n]');
    const r = loadKeybindings(file, DEFAULT_KEYBINDINGS);
    expect(r.bindings).toEqual(DEFAULT_KEYBINDINGS);
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toMatchObject({ file, line: 2 });
    expect(r.problems[0]!.message).toMatch(/^keybindings.json has an error on line 2: /);
  });

  test('an entry without a key or command is skipped with a warning; the rest still apply', () => {
    write('[{ "key": "cmd+j", "command": "app.focus" }, { "key": 3 }, "x"]');
    const r = loadKeybindings(file, []);
    expect(r.bindings).toEqual([{ key: 'cmd+j', command: 'app.focus' }]);
    expect(r.problems).toHaveLength(1);
  });

  test('addBinding appends and keeps the comments; it makes the file when there is none', () => {
    addBinding(file, { key: 'cmd+shift+l', command: 'app.focus' });
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual([{ key: 'cmd+shift+l', command: 'app.focus' }]);
    write('// my keys\n[\n  { "key": "cmd+j", "command": "app.focus" } // jump\n]\n');
    addBinding(file, { key: 'cmd+shift+l', command: 'asks.next' });
    const text = fs.readFileSync(file, 'utf8');
    expect(text).toContain('// my keys');
    expect(text).toContain('// jump');
    expect(loadKeybindings(file, []).bindings).toEqual([{ key: 'cmd+j', command: 'app.focus' }, { key: 'cmd+shift+l', command: 'asks.next' }]);
  });

  test('cmd+4 opens The Café only while beta.cafe is on', () => {
    expect(DEFAULT_KEYBINDINGS).toContainEqual({ key: 'cmd+4', command: 'view.cafe', when: 'betaCafe' });
    expect(HOME_COMMANDS).toContainEqual({ id: 'view.cafe', title: 'Show The Café', category: 'View', runsIn: 'renderer', when: 'betaCafe' });
    expect(resolveKey(['cmd+4'], DEFAULT_KEYBINDINGS, { betaCafe: false })).toBeNull();
    expect(resolveKey(['cmd+4'], DEFAULT_KEYBINDINGS, { betaCafe: true })).toEqual({ command: 'view.cafe' });
  });
});
