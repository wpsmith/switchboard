// Task F5 items 1 and 2: the detector and the sender read a prompt's menu the same way, and only a prompt with
// a permission cue is a permission screen.
// MOCK: the CommandRunner is a fake that answers tmux and ps from the captured fixtures (tests/fixtures).
// The screens are the captured ones (tests/fixtures/screens), with earlier output put above them; the /model and
// /resume pickers are synthesized (no capture yet) in the captured screens' frame.
import { describe, expect, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { AskDetector } from '../../../src/main/asks/detector';
import { Sender } from '../../../src/main/send/sender';
import { menuChoiceKeys, optionKeys } from '../../../src/main/send/keys';
import { classifyScreen } from '../../../src/main/send/screen';
import type { Ask, CommandRunner, RunResult, Session } from '../../../src/shared/types';

const fx = (p: string) => fs.readFileSync(path.join(__dirname, '../../fixtures', p), 'utf8');
const screen = (name: string) => fx(`screens/${name}.txt`);
const RULE = '─'.repeat(120);
// Earlier output: a numbered list and the user's own prompt line, as a long session's scrollback has.
const SCROLLBACK = ['❯ list the steps', '', '⏺ The steps:', '  1. First thing', '  2. Second thing', '  3. Third thing', ''].join('\n');
const withScrollback = (name: string) => `${SCROLLBACK}\n${screen(name)}`;

const session: Session = {
  id: 'sess-1', machine: 'local', name: 'pa-fx-tmux', cwd: '/private/tmp/pa-fx', transcriptPath: '/tmp/x.jsonl', pid: 99051,
  status: 'idle', target: { kind: 'tmux', machine: 'local', pane: '%0', label: 'pa-fx-tmux:1.1' }, muted: false, lastActivity: 0
};

function run(shown: string) {
  const calls: string[][] = [];
  const runner: CommandRunner = {
    machine: 'local',
    async run(argv): Promise<RunResult> {
      calls.push(argv);
      const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: '' });
      if (argv.includes('display-message')) return ok('99051\n');
      if (argv[0] === 'ps') return ok(fx('ps.txt'));
      if (argv.includes('capture-pane')) return ok(shown);
      return ok('');
    },
    stream() {
      throw new Error('not used');
    }
  };
  const sender = new Sender({ runnerFor: () => runner, machineState: () => 'connected' });
  return { sender, keys: () => calls.filter((c) => c[1] === 'send-keys') };
}

const ask0 = (): Ask => ({
  id: 'ask-1', sessionId: 'sess-1', machine: 'local', kind: 'question-prompt', itemId: 'item-1', question: '', context: '',
  options: [], blocked: true, since: 0, state: 'open', answerItemId: null, closedAt: null
});

async function detected(text: string): Promise<Ask[]> {
  const d = new AskDetector({ classify: null, minModelChars: 10, idGen: () => 'ask-1' });
  return d.handle({ type: 'screen', sessionId: 'sess-1', machine: 'local', state: classifyScreen(text), text, at: 9000 });
}

describe('one reading of the menu for the detector and the sender (F5 item 1)', () => {
  const cases: [string, string[], number, string[]][] = [
    ['permission', ['Yes', 'Yes, and always allow access to /private/tmp/pa-fx-perm from this project', 'Yes, and switch to auto mode · auto mode handles these prompts for you', 'No'], 0, optionKeys(0)],
    ['permission-edit', ['Yes', 'Yes, allow all edits during this session (shift+tab)', 'No, and tell Claude what to do differently (esc)'], 1, optionKeys(1)],
    ['permission-fetch', ['Yes', "Yes, and don't ask again for example.com", 'No, and tell Claude what to do differently (esc)'], 2, optionKeys(2)],
    ['held-message', ['Deny — drop it and tell the sender it was declined', 'Deliver this message to Claude'], 1, menuChoiceKeys(1)],
    ['trust', ['No, exit', 'Yes, I trust this folder'], 1, menuChoiceKeys(1)]
  ];

  test.each(cases)('%s with a numbered list above: the ask has exactly the menu\'s options', async (name, options) => {
    const [ask] = await detected(withScrollback(name));
    expect(ask.options).toEqual(options);
  });

  test.each(cases)('%s with a numbered list above: the sender answers the detector\'s own ask', async (name, _, pick, keys) => {
    const text = withScrollback(name);
    const [ask] = await detected(text);
    const r = run(text);
    expect(await r.sender.pickOption(session, ask, pick)).toMatchObject({ ok: true });
    expect(r.keys()).toEqual([['tmux', 'send-keys', '-t', '%0', ...keys]]);
  });

  test('a held message earlier in the scrollback does not make a question prompt a held message', async () => {
    const text = `${screen('held-message').split('\n').slice(0, -3).join('\n')}\n${screen('ask-menu')}`;
    expect(classifyScreen(text)).toBe('menu');
    expect(await detected(text)).toEqual([]);
    const r = run(text);
    const color: Ask = { ...(await detected(withScrollback('permission')))[0], kind: 'question-prompt', question: 'Which color do you pick: red, green or blue?', context: '', options: ['Red', 'Green', 'Blue'] };
    expect(await r.sender.pickOption(session, color, 1)).toMatchObject({ ok: true });
    expect(r.keys()).toEqual([['tmux', 'send-keys', '-t', '%0', ...optionKeys(1)]]);
  });

  // The 2026-12-08 screen: a single-question form titled "Ask · <header>" (no ☐ tab bar), options with descriptions.
  const season: Ask = {
    ...ask0(),
    kind: 'question-prompt',
    question: 'If you had to live inside one season all year round, which would you pick?',
    context: '',
    options: ['Spring', 'Summer', 'Autumn', 'Winter']
  };

  test('a question prompt titled "Ask · Season" sends the chosen option', async () => {
    for (const text of [screen('ask-header'), withScrollback('ask-header')]) {
      const r = run(text);
      expect(await r.sender.pickOption(session, season, 2)).toMatchObject({ ok: true });
      expect(r.keys()).toEqual([['tmux', 'send-keys', '-t', '%0', ...optionKeys(2)]]);
    }
  });

  test('a different question under an "Ask ·" title, same options: held', async () => {
    const r = run(screen('ask-header').replace('which would you pick?', 'which would you hate most?'));
    expect(await r.sender.pickOption(session, season, 0)).toEqual({ ok: false, held: 'menu-showing', detail: 'A different menu is showing' });
    expect(r.keys()).toEqual([]);
  });

  test('an "Ask ·" question that starts "Do you want to" is a question prompt, not a permission prompt', async () => {
    const text = screen('ask-header').replace('If you had to live inside one season all year round, which would you pick?', 'Do you want to live in one season all year?');
    expect(classifyScreen(text)).toBe('menu');
    expect(await detected(text)).toEqual([]);
    const r = run(text);
    expect(await r.sender.pickOption(session, { ...season, question: 'Do you want to live in one season all year?' }, 0)).toMatchObject({ ok: true });
  });

  test('a numbered list inside the prompt itself (a held message\'s body) is not options', async () => {
    const text = screen('held-message').replace(' hello from pa-fx-perm, please reply with the word ack', ' 1. hello from pa-fx-perm\n 2. please reply with the word ack');
    const [ask] = await detected(text);
    expect(ask.options).toEqual(['Deny — drop it and tell the sender it was declined', 'Deliver this message to Claude']);
    expect(ask.context).toContain('1. hello from pa-fx-perm');
  });

  test('the question and context leave out the earlier output', async () => {
    const [ask] = await detected(withScrollback('permission'));
    expect(ask).toMatchObject({ question: 'Do you want to proceed?', context: 'Bash command\nCreate empty file x\ntouch x' });
  });

  test.each([
    ['permission', 'permission-edit'],
    ['permission-edit', 'permission'],
    ['permission', 'permission-fetch'],
    ['trust', 'held-message']
  ])('an ask from %s while %s shows: held, no keys sent', async (from, shown) => {
    const [ask] = await detected(withScrollback(from));
    const r = run(withScrollback(shown));
    expect(await r.sender.pickOption(session, ask, 0)).toEqual({ ok: false, held: 'menu-showing', detail: 'A different menu is showing' });
    expect(r.keys()).toEqual([]);
  });

  test('another Bash command under the same prompt: held', async () => {
    const [ask] = await detected(screen('permission'));
    const r = run(screen('permission').replace(/^ touch x$/m, ' rm -rf build').replace('Create empty file x', 'Remove the build folder'));
    expect(await r.sender.pickOption(session, ask, 0)).toMatchObject({ ok: false, held: 'menu-showing' });
    expect(r.keys()).toEqual([]);
  });

  test('a longer command that starts with the ask\'s own: held', async () => {
    const [ask] = await detected(screen('permission'));
    const r = run(screen('permission').replace(/^ touch x$/m, ' touch x && rm -rf build'));
    expect(await r.sender.pickOption(session, ask, 0)).toMatchObject({ ok: false, held: 'menu-showing' });
    expect(r.keys()).toEqual([]);
  });
});

describe('only a prompt with a permission cue is a permission screen (F5 item 2)', () => {
  // ask-menu.txt with a question long enough to push its ☐ tab line out of the last 15 lines.
  const longQuestion = screen('ask-menu').replace(
    'Which color do you pick: red, green or blue?',
    [...Array.from({ length: 12 }, (_, i) => `Line ${i + 1} of the background you need before you pick a color.`), 'Which color do you pick: red, green or blue?'].join('\n')
  );
  const picker = (title: string, lines: string[]) =>
    ['❯ /x', '', RULE, ` ${title}`, '', ...lines, '', ' Enter to confirm · Esc to exit', RULE.slice(0, 107) + ' pa-fx-tmux ─', ...Array(12).fill('')].join('\n');
  const model = picker('Select model', [
    ' Switch between Claude models. Applies to this session and future Claude Code sessions.',
    '',
    ' ❯ 1. Default (recommended) ✔  Opus 5.5 · Most capable for complex work',
    '   2. Sonnet                   Sonnet 5 · Best for everyday tasks',
    '   3. Haiku                    Haiku 5.5 · Fastest for quick answers'
  ]);
  const resume = picker('Resume session', [
    ' ⌕ Search…',
    '',
    ' ❯ 1. Fix the fetch tool permission prompt                 2 hours ago · main',
    '   2. Allow MCP tool calls to create files                 yesterday · main',
    '   3. Do you want to proceed? copy in the edit dialog      3 days ago · main'
  ]);

  test.each([
    ['a long question prompt', longQuestion],
    ['a /model picker', model],
    ['a /resume picker', resume]
  ])('%s is a menu and raises no ask', async (_, text) => {
    expect(classifyScreen(text)).toBe('menu');
    expect(await detected(text)).toEqual([]);
  });

  test.each(['permission', 'permission-edit', 'permission-fetch'])('%s stays a permission screen, with earlier output above too', (name) => {
    expect(classifyScreen(screen(name))).toBe('permission');
    expect(classifyScreen(withScrollback(name))).toBe('permission');
  });
});
