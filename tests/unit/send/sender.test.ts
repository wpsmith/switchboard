// MOCK: the CommandRunner here is a fake that records argv and returns scripted outputs built from
// the captured fixtures (tests/fixtures). The real tmux path is covered by tests/integration/send-local.int.test.ts.
import { describe, expect, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Sender, outcomeOf } from '../../../src/main/send/sender';
import { backgroundAgent, outcomeText } from '../../../src/shared/outcome';
import { optionKeys, menuChoiceKeys } from '../../../src/main/send/keys';
import { promptOptions, promptText } from '../../../src/main/send/screen';
import { tmuxPasteSteps, herdrPromptArgv } from '../../../src/main/send/commands';
import type { Ask, CommandRunner, MachineState, RunResult, Session } from '../../../src/shared/types';

const fx = (p: string) => fs.readFileSync(path.join(__dirname, '../../fixtures', p), 'utf8');
const screen = (name: string) => fx(`screens/${name}.txt`);
const PS = fx('ps.txt');
const AT_0918 = () => new Date(2026, 10, 19, 9, 18, 30);

interface Call { argv: string[]; input?: string; timeoutMs?: number }

function fakeRunner(script: (argv: string[], input?: string) => Partial<RunResult>) {
  const calls: Call[] = [];
  const runner: CommandRunner = {
    machine: 'local',
    async run(argv, opts) {
      calls.push({ argv, input: opts?.input, timeoutMs: opts?.timeoutMs });
      return { code: 0, stdout: '', stderr: '', ...script(argv, opts?.input === undefined ? undefined : String(opts.input)) };
    },
    stream() {
      throw new Error('not used');
    }
  };
  return { runner, calls };
}

/** `name`'s screen with `draft` in Claude's input box; later lines of a multi-line draft are indented. */
function withDraft(name: string, draft: string): string {
  const lines = screen(name).split('\n');
  const i = lines.findIndex((l, j) => l.startsWith('❯') && lines[j - 1]?.startsWith('─'));
  const [first, ...rest] = draft.split('\n');
  lines.splice(i, 1, `❯\u00a0${first}`, ...rest.map((l) => `  ${l}`));
  return lines.join('\n');
}

// A tmux pane %0 whose pane_pid is `panePid`, showing `screenName`. After a paste the box shows the
// pasted text, as Claude Code does, unless `afterPaste` says what the screen shows instead.
function tmuxScript(opts: { panePid?: string; screenName?: string; displayCode?: number; afterPaste?: string | (() => string) } = {}) {
  let buffer = '', pasted = false;
  return (argv: string[], input?: string): Partial<RunResult> => {
    if (argv.includes('display-message')) {
      return opts.displayCode ? { code: opts.displayCode, stderr: "can't find pane: %0" } : { stdout: `${opts.panePid ?? '99051'}\n` };
    }
    if (argv[0] === 'ps') return { stdout: PS };
    if (argv.includes('load-buffer')) buffer = input ?? '';
    if (argv.includes('paste-buffer')) pasted = true;
    if (argv.includes('send-keys')) pasted = false;
    if (argv.includes('capture-pane')) {
      const name = opts.screenName ?? 'idle';
      if (!pasted) return { stdout: screen(name) };
      const after = typeof opts.afterPaste === 'function' ? opts.afterPaste() : opts.afterPaste;
      return { stdout: after ?? withDraft(name, buffer) };
    }
    return {};
  };
}

const ask = (over: Partial<Ask>): Ask => ({
  id: 'ask-1', sessionId: 'sess-1', machine: 'local', kind: 'question-prompt', itemId: 'item-1', question: '', context: '',
  options: [], blocked: true, since: 0, state: 'open', answerItemId: null, closedAt: null, ...over
});
// The asks the detector makes for each captured menu (tests/fixtures/transcript-askuserquestion.jsonl and screens).
const COLOR = ask({ question: 'Which color do you pick: red, green or blue?', options: ['Red', 'Green', 'Blue'] });
const PROCEED = ask({ kind: 'permission', itemId: null, question: 'Do you want to proceed?', options: promptOptions(screen('permission')) });
const TRUST = ask({ kind: 'trust', itemId: null, question: 'Is this a project you created or one you trust?', options: ['No, exit', 'Yes, I trust this folder'] });
const HELD_MSG = ask({ kind: 'permission', itemId: null, question: 'Held message from another session', options: promptOptions(screen('held-message')) });
// Synthesized (no capture yet): Claude Code's edit-file approval, which classifies as a generic menu.
const EDIT_PROMPT = [
  '⏺ Update(src/app.ts)',
  '─'.repeat(120),
  ' Edit file',
  ' src/app.ts',
  '╌'.repeat(120),
  ' 1 -const a = 1;',
  ' 1 +const a = 2;',
  '╌'.repeat(120),
  ' Do you want to make this edit to app.ts?',
  ' ❯ 1. Yes',
  '   2. Yes, allow all edits during this session (shift+tab)',
  '   3. No',
  '',
  ' Esc to cancel · Tab to amend',
  ''
].join('\n');

const tmuxSession: Session = {
  id: 'sess-1',
  machine: 'local',
  name: 'pa-fx-tmux',
  cwd: '/private/tmp/pa-fx',
  transcriptPath: '/tmp/x.jsonl',
  pid: 99051,
  status: 'idle',
  target: { kind: 'tmux', machine: 'local', pane: '%0', label: 'pa-fx-tmux:1.1' },
  muted: false,
  lastActivity: 0
};

const herdrSession: Session = {
  ...tmuxSession,
  id: '6a6f7a7a-871c-490e-be4d-fcbed171cd6f',
  name: 'pa-fx-herdr',
  target: { kind: 'herdr', machine: 'local', pane: 'w5:p1', label: 'pa-fx-herdr' }
};

function sender(runner: CommandRunner, opts: { state?: MachineState; tmuxPrefix?: string[] } = {}) {
  return new Sender({
    runnerFor: () => runner,
    machineState: () => opts.state ?? 'connected',
    tmuxPrefix: opts.tmuxPrefix,
    now: AT_0918
  });
}

const PASTE_VERBS = ['load-buffer', 'paste-buffer', 'send-keys'];
const pasteCalls = (calls: Call[]) => calls.filter((c) => PASTE_VERBS.includes(c.argv[1]));

describe('keys', () => {
  test('a question-prompt option is its digit alone, no Enter', () => {
    expect(optionKeys(0)).toEqual(['1']);
    expect(optionKeys(1)).toEqual(['2']);
  });

  test('trust and held-message prompts take Down presses then Enter from the default option', () => {
    expect(menuChoiceKeys(0)).toEqual(['Enter']);
    expect(menuChoiceKeys(1)).toEqual(['Down', 'Enter']);
    expect(menuChoiceKeys(2)).toEqual(['Down', 'Down', 'Enter']);
  });

  test('indexes that have no single digit are rejected', () => {
    expect(() => optionKeys(-1)).toThrow(RangeError);
    expect(() => optionKeys(9)).toThrow(RangeError);
    expect(() => menuChoiceKeys(-1)).toThrow(RangeError);
  });
});

describe('Sender.send over tmux', () => {
  test('machine not connected: held machine-offline and no commands run', async () => {
    const { runner, calls } = fakeRunner(tmuxScript());
    const r = await sender(runner, { state: 'unreachable' }).send(tmuxSession, 'hi');
    expect(r).toMatchObject({ ok: false, held: 'machine-offline' });
    expect(calls).toEqual([]);
  });

  test('target none: held read-only and no commands run', async () => {
    const { runner, calls } = fakeRunner(tmuxScript());
    const r = await sender(runner).send({ ...tmuxSession, target: { kind: 'none' } }, 'hi');
    expect(r).toMatchObject({ ok: false, held: 'read-only' });
    expect(calls).toEqual([]);
  });

  test('pane runs a different process: held wrong-process and nothing pasted (Review Focus 3)', async () => {
    // %2 is pa-fx-shell's zsh (99055); claude 99051 is not under it.
    const { runner, calls } = fakeRunner(tmuxScript({ panePid: '99055' }));
    const r = await sender(runner).send(tmuxSession, 'hi');
    expect(r).toMatchObject({ ok: false, held: 'wrong-process' });
    expect(pasteCalls(calls)).toEqual([]);
  });

  test('session with no pid: held wrong-process', async () => {
    const { runner, calls } = fakeRunner(tmuxScript());
    const r = await sender(runner).send({ ...tmuxSession, pid: null }, 'hi');
    expect(r).toMatchObject({ ok: false, held: 'wrong-process' });
    expect(pasteCalls(calls)).toEqual([]);
  });

  test('pane no longer exists: held pane-gone', async () => {
    const { runner, calls } = fakeRunner(tmuxScript({ displayCode: 1 }));
    const r = await sender(runner).send(tmuxSession, 'hi');
    expect(r).toMatchObject({ ok: false, held: 'pane-gone' });
    expect(pasteCalls(calls)).toEqual([]);
  });

  test.each(['ask-menu', 'permission', 'trust', 'held-message'])('%s screen: held menu-showing, nothing typed', async (name) => {
    const { runner, calls } = fakeRunner(tmuxScript({ screenName: name }));
    const r = await sender(runner).send(tmuxSession, 'hi');
    expect(r).toMatchObject({ ok: false, held: 'menu-showing' });
    expect(pasteCalls(calls)).toEqual([]);
  });

  test('a plain shell screen is not typed into: held not-ready, nothing typed (so it can be resent)', async () => {
    const { runner, calls } = fakeRunner(tmuxScript({ screenName: 'shell' }));
    const r = await sender(runner).send(tmuxSession, 'hi');
    expect(r).toEqual({ ok: false, held: 'not-ready', detail: "Claude's input box isn't showing" });
    expect(pasteCalls(calls)).toEqual([]);
  });

  test('input box with draft text: held error and no paste steps run', async () => {
    const { runner, calls } = fakeRunner(tmuxScript({ screenName: 'idle-draft' }));
    const r = await sender(runner).send(tmuxSession, 'hi');
    expect(r).toMatchObject({ ok: false, held: 'error', detail: "Claude's input box already has text in it" });
    expect(pasteCalls(calls)).toEqual([]);
  });

  test('a held message is never sent later on its own (spec 6.5)', async () => {
    const scripts = { 'ask-menu': tmuxScript({ screenName: 'ask-menu' }), idle: tmuxScript() };
    let name: keyof typeof scripts = 'ask-menu';
    const { runner, calls } = fakeRunner((argv, input) => scripts[name](argv, input));
    const s = sender(runner);
    expect((await s.send(tmuxSession, 'first')).ok).toBe(false);
    name = 'idle';
    expect((await s.send(tmuxSession, 'second')).ok).toBe(true);
    expect(pasteCalls(calls).filter((c) => c.input !== undefined).map((c) => c.input)).toEqual(['second']);
    expect(s.recent('sess-1').map((r) => r.text)).toEqual(['second']);
  });

  test.each(['idle', 'busy'])('%s screen: runs the checks, pastes, captures again, then presses Enter', async (name) => {
    const { runner, calls } = fakeRunner(tmuxScript({ screenName: name }));
    const text = 'line one\nline two';
    const r = await sender(runner).send(tmuxSession, text);
    expect(r).toEqual({ ok: true, receipt: 'Typed into tmux pane pa-fx-tmux:1.1 at 09:18' });
    const [load, paste, enter] = tmuxPasteSteps('%0', text);
    const capture = ['tmux', 'capture-pane', '-p', '-t', '%0'];
    expect(calls.map((c) => c.argv)).toEqual([
      ['tmux', 'display-message', '-p', '-t', '%0', '#{pane_pid}'],
      ['ps', '-A', '-o', 'pid=,ppid='],
      capture,
      load.argv,
      paste.argv,
      capture,
      enter.argv
    ]);
    expect(calls[3].input).toBe(text);
    for (const c of calls) expect(c.timeoutMs).toBeGreaterThan(0);
  });

  test('claude as a child of the pane process passes the process check', async () => {
    // 98675 is the tmux server; 99051 (claude) is its child in ps.txt.
    const { runner } = fakeRunner(tmuxScript({ panePid: '98675' }));
    expect((await sender(runner).send(tmuxSession, 'hi')).ok).toBe(true);
  });

  test('tmuxPrefix goes after tmux on every tmux call', async () => {
    const { runner, calls } = fakeRunner(tmuxScript());
    await sender(runner, { tmuxPrefix: ['-L', 'sock'] }).send(tmuxSession, 'hi');
    const tmuxCalls = calls.filter((c) => c.argv[0] === 'tmux');
    expect(tmuxCalls).toHaveLength(6);
    for (const c of tmuxCalls) expect(c.argv.slice(0, 3)).toEqual(['tmux', '-L', 'sock']);
  });

  test('a failing paste step is reported as an error and stops the sequence', async () => {
    const { runner, calls } = fakeRunner((argv) => (argv[1] === 'paste-buffer' ? { code: 1, stderr: 'boom' } : tmuxScript()(argv)));
    const s = sender(runner);
    const r = await s.send(tmuxSession, 'hi');
    expect(r).toMatchObject({ ok: false, held: 'error' });
    expect(calls.some((c) => c.argv[1] === 'send-keys')).toBe(false);
    expect(s.recent('sess-1')).toEqual([]);
  });

  test('concurrent sends never interleave their buffer and paste steps', async () => {
    const { runner, calls } = fakeRunner(tmuxScript());
    const s = sender(runner);
    const other: Session = { ...tmuxSession, id: 'sess-2', target: { ...tmuxSession.target, pane: '%9' } as Session['target'] };
    await Promise.all([s.send(tmuxSession, 'A'), s.send(other, 'B')]);
    const seq = pasteCalls(calls).map((c) => c.input ?? c.argv[c.argv.indexOf('-t') + 1]);
    expect(seq).toEqual(['A', '%0', '%0', 'B', '%9', '%9']);
  });
});

describe('Sender.send: Enter only after the box shows the text (final review I4)', () => {
  const enters = (calls: Call[]) => calls.filter((c) => c.argv[1] === 'send-keys');
  const quick = (runner: CommandRunner) => new Sender({ runnerFor: () => runner, machineState: () => 'connected', now: AT_0918, echoWaitMs: 50 });

  test('a menu that comes up between the paste and the Enter: held, nothing submitted', async () => {
    const { runner, calls } = fakeRunner(tmuxScript({ afterPaste: screen('permission') }));
    const s = quick(runner);
    const r = await s.send(tmuxSession, 'hi');
    expect(r).toEqual({ ok: false, held: 'error', detail: "Your text is in Claude's input box but wasn't sent: Claude is showing a menu" }); // typed: never resent
    expect(enters(calls)).toEqual([]);
    expect(s.recent('sess-1')).toEqual([]);
  });

  test('the box still looks empty after the paste: held, no Enter', async () => {
    const { runner, calls } = fakeRunner(tmuxScript({ afterPaste: screen('idle') }));
    const r = await quick(runner).send(tmuxSession, 'hi');
    expect(r).toEqual({ ok: false, held: 'error', detail: "Your text is in Claude's input box but wasn't sent: Claude's input box looks empty" });
    expect(enters(calls)).toEqual([]);
  });

  test('the input box is gone after the paste: held, no Enter', async () => {
    const { runner, calls } = fakeRunner(tmuxScript({ afterPaste: screen('shell') }));
    const r = await quick(runner).send(tmuxSession, 'hi');
    expect(r).toEqual({ ok: false, held: 'error', detail: "Your text is in Claude's input box but wasn't sent: Claude's input box isn't showing" });
    expect(enters(calls)).toEqual([]);
  });

  test('the paste shows up on a later capture: Enter is pressed then', async () => {
    let n = 0;
    const { runner, calls } = fakeRunner(tmuxScript({ afterPaste: () => (++n < 3 ? screen('idle') : withDraft('idle', 'hi')) }));
    expect(await sender(runner).send(tmuxSession, 'hi')).toMatchObject({ ok: true });
    expect(enters(calls).map((c) => c.argv)).toEqual([['tmux', 'send-keys', '-t', '%0', 'Enter']]);
    expect(n).toBe(3);
  });

  test('a multi-line reply showing as several lines in a busy session is submitted', async () => {
    const { runner, calls } = fakeRunner(tmuxScript({ screenName: 'busy' }));
    expect(await sender(runner).send(tmuxSession, 'one\ntwo\nthree')).toMatchObject({ ok: true });
    expect(enters(calls)).toHaveLength(1);
  });
});

describe('Sender.recent', () => {
  test('keeps the last 20 sent texts with timestamps, per session', async () => {
    const { runner } = fakeRunner(tmuxScript());
    const s = sender(runner);
    for (let i = 0; i < 25; i++) await s.send(tmuxSession, `m${i}`);
    const recent = s.recent('sess-1');
    expect(recent).toHaveLength(20);
    expect(recent[0]).toEqual({ text: 'm5', ts: AT_0918().getTime() });
    expect(recent.at(-1)?.text).toBe('m24');
    expect(s.recent('other')).toEqual([]);
  });
});

describe('Sender.pickOption over tmux', () => {
  test('ask-menu: sends optionKeys and never pastes', async () => {
    const { runner, calls } = fakeRunner(tmuxScript({ screenName: 'ask-menu' }));
    const r = await sender(runner).pickOption(tmuxSession, COLOR, 1);
    expect(r).toEqual({ ok: true, receipt: 'Typed into tmux pane pa-fx-tmux:1.1 at 09:18' });
    expect(calls.at(-1)?.argv).toEqual(['tmux', 'send-keys', '-t', '%0', ...optionKeys(1)]);
    expect(calls.some((c) => c.argv[1] === 'load-buffer' || c.argv[1] === 'paste-buffer')).toBe(false);
  });

  test('permission prompt: the digit works too', async () => {
    const { runner, calls } = fakeRunner(tmuxScript({ screenName: 'permission' }));
    await sender(runner).pickOption(tmuxSession, PROCEED, 0);
    expect(calls.at(-1)?.argv).toEqual(['tmux', 'send-keys', '-t', '%0', '1']);
  });

  test.each([
    ['trust', TRUST],
    ['held-message', HELD_MSG]
  ])('%s prompt: Down then Enter', async (name, a) => {
    const { runner, calls } = fakeRunner(tmuxScript({ screenName: name }));
    await sender(runner).pickOption(tmuxSession, a, 1);
    expect(calls.at(-1)?.argv).toEqual(['tmux', 'send-keys', '-t', '%0', ...menuChoiceKeys(1)]);
  });

  test('no menu showing: no keys are sent', async () => {
    const { runner, calls } = fakeRunner(tmuxScript({ screenName: 'idle' }));
    const r = await sender(runner).pickOption(tmuxSession, COLOR, 1);
    expect(r).toMatchObject({ ok: false, held: 'error', detail: 'No menu is showing' });
    expect(pasteCalls(calls)).toEqual([]);
  });

  test('wrong process: no keys are sent', async () => {
    const { runner, calls } = fakeRunner(tmuxScript({ screenName: 'ask-menu', panePid: '99055' }));
    const r = await sender(runner).pickOption(tmuxSession, COLOR, 1);
    expect(r).toMatchObject({ ok: false, held: 'wrong-process' });
    expect(pasteCalls(calls)).toEqual([]);
  });

  // Final review Critical 2: keys only go to the ask's own menu.
  const DIFFERENT = { ok: false, held: 'menu-showing', detail: 'A different menu is showing' };
  test.each([
    // A: question 2 of a multi-question AskUserQuestion while the terminal shows question 1
    ['A: another question of the same call', 'ask-menu', ask({ question: 'Which size do you want?', options: ['Small', 'Medium', 'Large'] })],
    ['A: same options, different question', 'ask-menu', ask({ question: 'Which accent color do you pick?', options: ['Red', 'Green', 'Blue'] })],
    // B: a second permission prompt came up within the screen poll
    ['B: a permission prompt for another command', 'permission', { ...PROCEED, context: 'rm -rf build' }],
    ['B: a permission prompt with other options', 'permission', { ...PROCEED, options: ['Yes', "Yes, and don't ask again for rm commands", 'No'] }],
    // C: edit/create/MCP approvals classify as generic menus
    ['C: question-prompt answer on an edit approval', EDIT_PROMPT, ask({ question: 'Ship it?', options: ['Yes', 'No'] })],
    ['C: matching first option, different question', EDIT_PROMPT, ask({ question: 'Ship it?', options: ['Yes'] })],
    ['question-prompt answer on a permission prompt', 'permission', ask({ question: 'Do you want to proceed?', options: ['Yes'] })],
    ['permission answer on a question prompt', 'ask-menu', { ...PROCEED, options: ['Red'] }],
    ['trust answer on a held message', 'held-message', TRUST]
  ])('%s: held menu-showing, no keys sent', async (_, shown, a) => {
    const text = shown.includes('\n') ? shown : screen(shown);
    const script = tmuxScript();
    const { runner, calls } = fakeRunner((argv, input) => (argv.includes('capture-pane') ? { stdout: text } : script(argv, input)));
    expect(await sender(runner).pickOption(tmuxSession, a, 0)).toEqual(DIFFERENT);
    expect(calls.filter((c) => c.argv[1] === 'send-keys')).toEqual([]);
  });

  test('B: the permission prompt for the ask\'s own command is answered', async () => {
    const { runner, calls } = fakeRunner(tmuxScript({ screenName: 'permission' }));
    expect(await sender(runner).pickOption(tmuxSession, { ...PROCEED, context: 'touch x' }, 0)).toMatchObject({ ok: true });
    expect(calls.at(-1)?.argv).toEqual(['tmux', 'send-keys', '-t', '%0', '1']);
  });

  test('a numbered list earlier on the screen does not hide the menu\'s own options', async () => {
    const shown = screen('ask-menu').replace('⏺ I counted', '  1. First thing\n  2. Second thing\n⏺ I counted');
    const script = tmuxScript();
    const { runner, calls } = fakeRunner((argv, input) => (argv.includes('capture-pane') ? { stdout: shown } : script(argv, input)));
    expect(await sender(runner).pickOption(tmuxSession, COLOR, 2)).toMatchObject({ ok: true });
    expect(calls.at(-1)?.argv).toEqual(['tmux', 'send-keys', '-t', '%0', '3']);
  });

  test('an option the ask does not have: held, no keys sent', async () => {
    const { runner, calls } = fakeRunner(tmuxScript({ screenName: 'ask-menu' }));
    expect(await sender(runner).pickOption(tmuxSession, COLOR, 3)).toMatchObject({ ok: false, held: 'error' });
    expect(calls.some((c) => c.argv[1] === 'send-keys')).toBe(false);
  });
});

describe('Sender over herdr', () => {
  const agent = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
      id: 'cli:agent:get',
      result: {
        agent: {
          ...JSON.parse(fx('herdr-agent-list.json')).result.agents[0],
          ...over
        },
        type: 'agent'
      }
    });
  const herdrScript = (opts: { agentJson?: string; agentCode?: number; screenText?: string; promptResult?: Partial<RunResult> } = {}) =>
    (argv: string[]): Partial<RunResult> => {
      if (argv[1] === 'agent' && argv[2] === 'get') return opts.agentCode ? { code: opts.agentCode, stderr: 'not found' } : { stdout: opts.agentJson ?? agent() };
      if (argv[1] === 'pane' && argv[2] === 'read') return { stdout: opts.screenText ?? fx('herdr-pane-read.txt') };
      if (argv[1] === 'agent' && argv[2] === 'prompt') return opts.promptResult ?? {};
      return {};
    };

  test('idle agent for this session: herdr agent prompt with the text as one argv element', async () => {
    const { runner, calls } = fakeRunner(herdrScript());
    const text = `It's "quoted" $HOME`;
    const r = await sender(runner).send(herdrSession, text);
    expect(r).toEqual({ ok: true, receipt: 'Typed into herdr pane pa-fx-herdr at 09:18' });
    expect(calls.map((c) => c.argv)).toEqual([
      ['herdr', 'agent', 'get', 'w5:p1'],
      ['herdr', 'pane', 'read', 'w5:p1', '--source', 'visible'],
      herdrPromptArgv('w5:p1', text)
    ]);
    for (const c of calls) expect(c.timeoutMs).toBeGreaterThan(0);
  });

  test('the real `herdr agent get` output (fixture captured from herdr 0.9.1) passes the session check', async () => {
    const real = fx('herdr-agent-get.json');
    const { runner, calls } = fakeRunner(herdrScript({ agentJson: real }));
    const s = { ...herdrSession, id: JSON.parse(real).result.agent.agent_session.value };
    expect(await sender(runner).send(s, 'hi')).toMatchObject({ ok: true });
    expect(calls.some((c) => c.argv[2] === 'prompt')).toBe(true);
    expect(await sender(runner).send(herdrSession, 'hi')).toMatchObject({ ok: false, held: 'wrong-process' });
  });

  test('pane holds a different Claude session: held wrong-process', async () => {
    const { runner, calls } = fakeRunner(herdrScript({ agentJson: agent({ agent_session: { value: 'someone-else' } }) }));
    const r = await sender(runner).send(herdrSession, 'hi');
    expect(r).toMatchObject({ ok: false, held: 'wrong-process' });
    expect(calls.some((c) => c.argv[2] === 'prompt')).toBe(false);
  });

  test('agent get fails: held pane-gone', async () => {
    const { runner } = fakeRunner(herdrScript({ agentCode: 1 }));
    expect(await sender(runner).send(herdrSession, 'hi')).toMatchObject({ ok: false, held: 'pane-gone' });
  });

  test('blocked agent or menu screen: held menu-showing, no prompt sent', async () => {
    for (const opts of [{ agentJson: agent({ agent_status: 'blocked' }) }, { screenText: screen('ask-menu') }]) {
      const { runner, calls } = fakeRunner(herdrScript(opts));
      expect(await sender(runner).send(herdrSession, 'hi')).toMatchObject({ ok: false, held: 'menu-showing' });
      expect(calls.some((c) => c.argv[2] === 'prompt')).toBe(false);
    }
  });

  test('herdr refuses with agent_blocked: held menu-showing', async () => {
    const stdout = '{"error":{"code":"agent_blocked","message":"agent pa-fx-herdr is blocked and requires interactive input"},"id":"cli:agent:prompt"}';
    const { runner } = fakeRunner(herdrScript({ promptResult: { code: 1, stdout } }));
    expect(await sender(runner).send(herdrSession, 'hi')).toMatchObject({ ok: false, held: 'menu-showing' });
  });

  test('pickOption on a question prompt: herdr agent send-keys with the digit', async () => {
    const { runner, calls } = fakeRunner(herdrScript({ agentJson: agent({ agent_status: 'blocked' }), screenText: screen('ask-menu') }));
    const r = await sender(runner).pickOption(herdrSession, COLOR, 1);
    expect(r.ok).toBe(true);
    expect(calls.at(-1)?.argv).toEqual(['herdr', 'agent', 'send-keys', 'w5:p1', '2']);
  });
});

// After a key answer: what the screen shows a moment later (the impact-testing agent's prompts, answered Yes twice).
describe('the outcome of an answer', () => {
  const AGENT_PROCEED = { ...PROCEED, context: promptText(screen('permission-agent')).context };

  test.each([
    ['permission-closed', PROCEED, 'closed'],
    ['idle', PROCEED, 'closed'],
    ['permission', PROCEED, 'open'],
    ['permission-agent', AGENT_PROCEED, 'open'],
    ['permission', { ...PROCEED, context: 'rm -rf build' }, 'other'],
    ['ask-menu', PROCEED, 'other']
  ] as const)('%s after answering: %s', (name, a, want) => {
    expect(outcomeOf(a, screen(name))).toBe(want);
  });

  test('the words for each outcome', () => {
    expect(outcomeText(PROCEED, 0, 'closed')).toBe('Approved — the prompt closed and Claude carried on.');
    expect(outcomeText(PROCEED, 3, 'closed')).toBe('Declined — the prompt closed.');
    expect(outcomeText(COLOR, 1, 'closed')).toBe('Answered — the prompt closed and Claude carried on.');
    expect(outcomeText(PROCEED, 0, 'open')).toBe('Still waiting — the prompt is still on screen.');
    expect(outcomeText(PROCEED, 0, 'other')).toBe('Approved — the prompt closed, and a different prompt is on screen now.');
  });

  test("a background agent's prompt: named, and its output is in that agent's own view", () => {
    expect(backgroundAgent(AGENT_PROCEED.context)).toBe('impact-testing');
    expect(backgroundAgent(PROCEED.context)).toBeNull();
    expect(outcomeText(AGENT_PROCEED, 0, 'closed')).toBe(
      "Approved — the prompt closed and the impact-testing agent carried on. Its output shows in that agent's own view, not this thread."
    );
  });

  // The pane is captured again at each of outcomeMs after the keys; the first screen without the ask's menu decides.
  function afterKeys(screens: string[]) {
    let keyed = false, n = 0;
    const script = tmuxScript({ screenName: 'permission' });
    return fakeRunner((argv, input) => {
      if (argv.includes('send-keys')) keyed = true;
      if (keyed && argv.includes('capture-pane')) return { stdout: screen(screens[Math.min(n++, screens.length - 1)]!) };
      return script(argv, input);
    });
  }
  const quick = (runner: CommandRunner) => new Sender({ runnerFor: () => runner, machineState: () => 'connected', now: AT_0918, outcomeMs: [0, 5] });

  test('closed at the first look: one capture', async () => {
    const { runner, calls } = afterKeys(['permission-closed']);
    const s = quick(runner);
    expect(await s.pickOption(tmuxSession, PROCEED, 0)).toMatchObject({ ok: true });
    const before = calls.length;
    expect(await s.outcome(tmuxSession, PROCEED)).toBe('closed');
    expect(calls.slice(before).map((c) => c.argv[1])).toEqual(['capture-pane']);
  });

  test('still up at the first look, gone at the second: closed', async () => {
    const { runner } = afterKeys(['permission', 'permission-closed']);
    const s = quick(runner);
    await s.pickOption(tmuxSession, PROCEED, 0);
    expect(await s.outcome(tmuxSession, PROCEED)).toBe('closed');
  });

  test('still up at both looks: open', async () => {
    const { runner } = afterKeys(['permission']);
    const s = quick(runner);
    await s.pickOption(tmuxSession, PROCEED, 0);
    expect(await s.outcome(tmuxSession, PROCEED)).toBe('open');
  });

  test("the pane can't be read: no outcome", async () => {
    const { runner } = fakeRunner((argv) => (argv.includes('capture-pane') ? { code: 1, stderr: "can't find pane" } : {}));
    expect(await quick(runner).outcome(tmuxSession, PROCEED)).toBeNull();
  });
});
