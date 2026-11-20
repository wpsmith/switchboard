// MOCK: the CommandRunner here is a fake that records argv and returns scripted outputs built from
// the captured fixtures (tests/fixtures). The real tmux path is covered by tests/integration/send-local.int.test.ts.
import { describe, expect, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Sender } from '../../../src/main/send/sender';
import { optionKeys, menuChoiceKeys } from '../../../src/main/send/keys';
import { tmuxPasteSteps, herdrPromptArgv } from '../../../src/main/send/commands';
import type { CommandRunner, MachineState, RunResult, Session } from '../../../src/shared/types';

const fx = (p: string) => fs.readFileSync(path.join(__dirname, '../../fixtures', p), 'utf8');
const screen = (name: string) => fx(`screens/${name}.txt`);
const PS = fx('ps.txt');
const AT_0918 = () => new Date(2026, 10, 19, 9, 18, 30);

interface Call { argv: string[]; input?: string; timeoutMs?: number }

function fakeRunner(script: (argv: string[]) => Partial<RunResult>) {
  const calls: Call[] = [];
  const runner: CommandRunner = {
    machine: 'local',
    async run(argv, opts) {
      calls.push({ argv, input: opts?.input, timeoutMs: opts?.timeoutMs });
      return { code: 0, stdout: '', stderr: '', ...script(argv) };
    },
    stream() {
      throw new Error('not used');
    }
  };
  return { runner, calls };
}

// A tmux pane %0 whose pane_pid is `panePid`, showing `screenName`.
function tmuxScript(opts: { panePid?: string; screenName?: string; displayCode?: number } = {}) {
  return (argv: string[]): Partial<RunResult> => {
    if (argv.includes('display-message')) {
      return opts.displayCode ? { code: opts.displayCode, stderr: "can't find pane: %0" } : { stdout: `${opts.panePid ?? '99051'}\n` };
    }
    if (argv[0] === 'ps') return { stdout: PS };
    if (argv.includes('capture-pane')) return { stdout: screen(opts.screenName ?? 'idle') };
    return {};
  };
}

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

  test('a plain shell screen is not typed into', async () => {
    const { runner, calls } = fakeRunner(tmuxScript({ screenName: 'shell' }));
    const r = await sender(runner).send(tmuxSession, 'hi');
    expect(r.ok).toBe(false);
    expect(pasteCalls(calls)).toEqual([]);
  });

  test('input box with draft text: held error and no paste steps run', async () => {
    const { runner, calls } = fakeRunner(tmuxScript({ screenName: 'idle-draft' }));
    const r = await sender(runner).send(tmuxSession, 'hi');
    expect(r).toMatchObject({ ok: false, held: 'error', detail: "Claude's input box already has text in it" });
    expect(pasteCalls(calls)).toEqual([]);
  });

  test('a held message is never sent later on its own (spec 6.5)', async () => {
    let name = 'ask-menu';
    const { runner, calls } = fakeRunner((argv) => tmuxScript({ screenName: name })(argv));
    const s = sender(runner);
    expect((await s.send(tmuxSession, 'first')).ok).toBe(false);
    name = 'idle';
    expect((await s.send(tmuxSession, 'second')).ok).toBe(true);
    expect(pasteCalls(calls).filter((c) => c.input !== undefined).map((c) => c.input)).toEqual(['second']);
    expect(s.recent('sess-1').map((r) => r.text)).toEqual(['second']);
  });

  test.each(['idle', 'busy'])('%s screen: runs the checks then exactly tmuxPasteSteps, in order', async (name) => {
    const { runner, calls } = fakeRunner(tmuxScript({ screenName: name }));
    const text = 'line one\nline two';
    const r = await sender(runner).send(tmuxSession, text);
    expect(r).toEqual({ ok: true, receipt: 'Typed into tmux pane pa-fx-tmux:1.1 at 09:18' });
    expect(calls.map((c) => c.argv)).toEqual([
      ['tmux', 'display-message', '-p', '-t', '%0', '#{pane_pid}'],
      ['ps', '-A', '-o', 'pid=,ppid='],
      ['tmux', 'capture-pane', '-p', '-t', '%0'],
      ...tmuxPasteSteps('%0', text).map((st) => st.argv)
    ]);
    expect(calls.slice(3).map(({ argv, input }) => (input === undefined ? { argv } : { argv, input }))).toEqual(tmuxPasteSteps('%0', text));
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
    expect(tmuxCalls).toHaveLength(5);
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
    const r = await sender(runner).pickOption(tmuxSession, 1);
    expect(r).toEqual({ ok: true, receipt: 'Typed into tmux pane pa-fx-tmux:1.1 at 09:18' });
    expect(calls.at(-1)?.argv).toEqual(['tmux', 'send-keys', '-t', '%0', ...optionKeys(1)]);
    expect(calls.some((c) => c.argv[1] === 'load-buffer' || c.argv[1] === 'paste-buffer')).toBe(false);
  });

  test('permission prompt: the digit works too', async () => {
    const { runner, calls } = fakeRunner(tmuxScript({ screenName: 'permission' }));
    await sender(runner).pickOption(tmuxSession, 0);
    expect(calls.at(-1)?.argv).toEqual(['tmux', 'send-keys', '-t', '%0', '1']);
  });

  test.each(['trust', 'held-message'])('%s prompt: Down then Enter', async (name) => {
    const { runner, calls } = fakeRunner(tmuxScript({ screenName: name }));
    await sender(runner).pickOption(tmuxSession, 1);
    expect(calls.at(-1)?.argv).toEqual(['tmux', 'send-keys', '-t', '%0', ...menuChoiceKeys(1)]);
  });

  test('no menu showing: no keys are sent', async () => {
    const { runner, calls } = fakeRunner(tmuxScript({ screenName: 'idle' }));
    const r = await sender(runner).pickOption(tmuxSession, 1);
    expect(r.ok).toBe(false);
    expect(pasteCalls(calls)).toEqual([]);
  });

  test('wrong process: no keys are sent', async () => {
    const { runner, calls } = fakeRunner(tmuxScript({ screenName: 'ask-menu', panePid: '99055' }));
    const r = await sender(runner).pickOption(tmuxSession, 1);
    expect(r).toMatchObject({ ok: false, held: 'wrong-process' });
    expect(pasteCalls(calls)).toEqual([]);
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
    const r = await sender(runner).pickOption(herdrSession, 1);
    expect(r.ok).toBe(true);
    expect(calls.at(-1)?.argv).toEqual(['herdr', 'agent', 'send-keys', 'w5:p1', '2']);
  });
});
