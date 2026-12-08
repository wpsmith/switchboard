// Ask for status in Core (ask-for-status spec 5.2, 5.3, 5.6, 5.10).
// MOCK: as in core.test.ts, the CommandRunners are fakes answering `claude agents --json`, tmux, ps and herdr from the
// captured fixtures (tests/fixtures), and the classifier is off. The remote world's Sender is a fake too: its herdr pane
// can't be read. Everything else is real: an in-memory SQLite Repo, LocalFollower on a temp projects folder (the remote
// follower reads a fake tail stream), AskDetector and, locally, the Sender. The real tmux path is Task 9's integration test.
import { afterEach, describe, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { MenuItemConstructorOptions } from 'electron';
import { Core, type CoreDeps } from '../../src/main/core';
import { Repo } from '../../src/main/store/repo';
import { openDb } from '../../src/main/store/db';
import { AskDetector } from '../../src/main/asks/detector';
import { Sender } from '../../src/main/send/sender';
import { DEFAULT_STATUS_PROMPT, hhmm, type AskStatusResult } from '../../src/shared/status';
import type { CommandRunner, MachineId, RunResult, SendResult, Session, ThreadItem } from '../../src/shared/types';
import { tempSettings } from '../helpers/settings';

const fx = (p: string) => fs.readFileSync(path.join(__dirname, '../fixtures', p), 'utf8');
const screen = (name: string) => fx(`screens/${name}.txt`);
const AGENT = { ...JSON.parse(fx('agents.json'))[0], name: 'claymore-b8' }; // pid 99051 = tmux pane %0, pa-fx-tmux:1.1
const SID: string = AGENT.sessionId;
const PANE = 'tmux pane pa-fx-tmux:1.1';
const BUSY = " It's busy, so the message waits in Claude's queue until it finishes the current step.";
const settle = () => new Promise((r) => setTimeout(r, 50));
const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '' });

async function until<T>(f: () => T | undefined | null | false, ms = 5000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

function line(type: 'user' | 'assistant', text: string, opts: { sid?: string; ts?: number; uuid?: string } = {}): string {
  const common = {
    uuid: opts.uuid ?? randomUUID(), timestamp: new Date(opts.ts ?? Date.now()).toISOString(), userType: 'external',
    entrypoint: 'cli', cwd: '/private/tmp/pa-fx', sessionId: opts.sid ?? SID, version: '2.1.329'
  };
  const l = type === 'assistant'
    ? { parentUuid: null, isSidechain: false, type, message: { role: 'assistant', content: [{ type: 'text', text }] }, ...common }
    : { parentUuid: null, isSidechain: false, type, message: { role: 'user', content: text }, origin: { kind: 'human' }, promptSource: 'typed', turnOrigin: 'human', ...common };
  return JSON.stringify(l) + '\n';
}

/** `text` with `draft` in Claude's input box (as in core.test.ts); later lines of a multi-line draft are indented. */
function withDraft(text: string, draft: string): string {
  const lines = text.split('\n');
  const i = lines.findIndex((l, j) => l.startsWith('❯') && lines[j - 1]?.startsWith('─'));
  if (i < 0) return text;
  const [first, ...rest] = draft.split('\n');
  lines.splice(i, 1, `❯\u00a0${first}`, ...rest.map((l) => `  ${l}`));
  return lines.join('\n');
}

let cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanup) await c();
  cleanup = [];
});

/** One local agent, claymore-b8, busy in tmux pane %0; nothing is started until `start()`. */
function local(o: { screenMs?: number; menu?: CoreDeps['menu']; generate?: CoreDeps['classifier']['generate'] } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-core-status-'));
  const projectsDir = path.join(tmp, 'projects');
  const transcript = path.join(projectsDir, '-private-tmp-pa-fx', `${SID}.jsonl`);
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.writeFileSync(transcript, line('user', 'set up the export'));
  const agents: object[] = [AGENT];
  const raw = { agents: null as string | null }; // set: `claude agents --json` prints this instead
  const calls: string[][] = [];
  const inputs: string[] = [];
  const slow = { ms: 0 }; // how long the paste takes
  let screenText = screen('idle');
  const once: string[] = []; // screens the next captures read, before screenText again
  let buffer = '', pasted: string | null = null;
  const runner: CommandRunner = {
    machine: 'local',
    async run(argv, opts) {
      calls.push(argv);
      if (opts?.input !== undefined) inputs.push(String(opts.input));
      if (argv[0] === 'claude' && argv[1] === 'agents') return ok(raw.agents ?? JSON.stringify(agents));
      if (argv[0] === 'herdr') return ok('[]');
      if (argv[0] === 'ps') return ok(fx('ps.txt'));
      if (argv.includes('list-panes')) return ok(fx('tmux-list-panes.txt'));
      if (argv.includes('display-message')) return ok('99051\n');
      if (argv.includes('load-buffer')) buffer = String(opts?.input);
      if (argv.includes('paste-buffer')) {
        if (slow.ms) await new Promise((r) => setTimeout(r, slow.ms));
        pasted = buffer;
      }
      if (argv.includes('send-keys')) pasted = null;
      if (argv.includes('capture-pane')) {
        const shown = once.shift() ?? screenText;
        return ok(pasted === null ? shown : shown.replace(/❯ /, `❯ ${pasted}`));
      }
      if (argv[0] === 'lavish-axi') return ok('sessions[0]{file,status,url,pending_prompts,listener}:\n');
      return ok();
    },
    stream: () => ({ stop: () => {}, done: new Promise<RunResult>(() => {}) })
  };
  const repo = new Repo(openDb(':memory:'));
  const clock = { t: Date.now() };
  const core = new Core({
    repo,
    settings: tempSettings(tmp),
    runners: new Map([['local', runner]]),
    sender: new Sender({ runnerFor: () => runner, machineState: () => 'connected', outcomeMs: [0, 20] }),
    detector: new AskDetector({ classify: null, minModelChars: 40, idGen: () => `ask-${randomUUID()}` }),
    classifier: { status: () => 'rules-only', ...(o.generate && { generate: o.generate }) },
    pollMs: 25,
    ...(o.screenMs && { screenMs: o.screenMs }),
    ...(o.menu && { menu: o.menu }),
    now: () => clock.t,
    projectsDir,
    pageTitle: async () => null
  });
  cleanup.push(async () => {
    await core.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const thread = () => repo.thread(SID);
  const w = {
    core, repo, agents, raw, calls, inputs, clock, transcript, slow, once,
    thread,
    item: (text: string) => thread().find((i) => i.text === text),
    facts: () => core.snapshot().statusFacts[SID],
    session: () => core.snapshot().sessions.find((s) => s.id === SID) as Session | undefined,
    pastes: () => calls.filter((c) => c.includes('paste-buffer')).length,
    receipts: () => thread().filter((i) => i.kind === 'receipt'),
    setScreen: (name: string) => (screenText = screen(name)),
    say: (text: string, ts?: number) => fs.appendFileSync(transcript, line('assistant', text, { ts })),
    type: (text: string, ts?: number) => fs.appendFileSync(transcript, line('user', text, { ts })),
    /** The Stop hook. */
    stop: () => core.hookEvent({ event: 'stop', sessionId: SID, message: '', cwd: '', env: {}, tty: null }),
    /** Idle in discovery too, so the next poll doesn't make it busy again. */
    goIdle: () => {
      agents[0] = { ...AGENT, status: 'idle' };
      w.stop();
    },
    async start() {
      await core.start();
      await until(() => w.session());
      await until(() => thread().length >= 1);
    },
    /** Asks, then the echo and `reply` come in: the reply is marked update. */
    async update(reply: string): Promise<ThreadItem> {
      const r = await core.api.askStatus(SID, { fresh: true });
      expect(r.asked).toBe(true);
      w.type(DEFAULT_STATUS_PROMPT);
      w.say(reply);
      return until(() => (w.item(reply)?.mark === 'update' ? w.item(reply) : undefined));
    }
  };
  return w;
}

describe('Core: ask for status', () => {
  test('askStatus types the prompt and writes its receipt; the echo is marked status, a line read before it is not the reply', async () => {
    const w = local();
    await w.start();
    const r = await w.core.api.askStatus(SID);
    expect(r).toEqual({ asked: true, receipt: `Asked for status at ${hhmm(w.clock.t)}. Typed into ${PANE}.${BUSY}` });
    expect(w.inputs.at(-1)).toBe(DEFAULT_STATUS_PROMPT);
    expect(w.receipts().map((i) => i.text)).toEqual([(r as { receipt: string }).receipt]);
    expect(w.facts()?.pending).toEqual({ ts: w.clock.t });

    w.say('Still compiling the export.');
    await until(() => w.item('Still compiling the export.'));
    w.type(DEFAULT_STATUS_PROMPT);
    w.say('Done: the export. Doing: the import. Nothing blocking.');
    const reply = await until(() => w.item('Done: the export. Doing: the import. Nothing blocking.'));
    await until(() => w.item(reply.text)?.mark === 'update');
    expect(w.item('Still compiling the export.')?.mark).toBeUndefined();
    const echo = w.thread().find((i) => i.kind === 'user' && i.text === DEFAULT_STATUS_PROMPT)!;
    expect(echo).toMatchObject({ source: 'app', mark: 'status' });
    expect(w.facts()).toEqual({
      last: { itemId: reply.id, ts: reply.ts, text: reply.text, asked: { itemId: echo.id, ts: echo.ts, text: DEFAULT_STATUS_PROMPT } },
      since: 0
    });
  });

  test('a composer text matching isStatusRequest marks at the echo, not at the send; a terminal-typed one is marked status', async () => {
    const w = local();
    await w.start();
    await w.core.api.send(SID, 'give me an update');
    w.say('Pass 1 is done.');
    await until(() => w.item('Pass 1 is done.'));
    await settle();
    expect(w.item('Pass 1 is done.')?.mark).toBeUndefined();
    w.type('give me an update');
    w.say('Pass 2 is done.');
    await until(() => w.item('Pass 2 is done.')?.mark === 'update');
    expect(w.item('give me an update')).toMatchObject({ source: 'app', mark: 'status' });
    expect(w.facts()?.last).toMatchObject({ text: 'Pass 2 is done.', asked: { text: 'give me an update' } });

    w.type('Give me an update on the import.');
    w.say('Import: pass 1 of 3 is done.');
    await until(() => w.item('Import: pass 1 of 3 is done.')?.mark === 'update');
    expect(w.item('Give me an update on the import.')).toMatchObject({ source: 'terminal', mark: 'status' });
  });

  test('while pending, recent or unchanged, askStatus shows instead: nothing is typed and there is no receipt', async () => {
    const w = local();
    await w.start();
    await w.core.api.askStatus(SID);
    const pastes = w.pastes();
    const pending = await w.core.api.askStatus(SID);
    expect(pending).toEqual({
      asked: false, shown: 'pending', askedAt: w.clock.t,
      reason: `Asked at ${hhmm(w.clock.t)}, less than a minute ago; claymore-b8 hasn't replied yet.`,
      more: "It's busy, so your message is still in Claude's queue. Ask anyway types a second copy."
    });

    w.type(DEFAULT_STATUS_PROMPT);
    w.say('Pass 2 is done.');
    const reply = await until(() => (w.item('Pass 2 is done.')?.mark === 'update' ? w.item('Pass 2 is done.') : undefined));
    const recent = await w.core.api.askStatus(SID);
    expect(recent).toMatchObject({
      asked: false, shown: 'recent', update: { itemId: reply.id, text: 'Pass 2 is done.' },
      reason: `Showing the status from ${hhmm(reply.ts)}, which you got less than a minute ago.`,
      more: 'Updates under 5 minutes old are shown instead of asking again.'
    });

    w.goIdle();
    await until(() => w.facts()?.idleAt !== undefined);
    w.clock.t += 10 * 60_000;
    const unchanged = await w.core.api.askStatus(SID);
    expect(unchanged).toMatchObject({
      asked: false, shown: 'unchanged', update: { itemId: reply.id },
      reason: `Showing the status from ${hhmm(reply.ts)}: claymore-b8 hasn't done anything since then (no new messages or tool calls).`
    });
    expect(w.pastes()).toBe(pastes);
    expect(w.receipts()).toHaveLength(1);
  });

  test('fresh always sends, and its receipt says (Ask anyway)', async () => {
    const w = local();
    await w.start();
    await w.update('Pass 2 is done.');
    const pastes = w.pastes();
    expect((await w.core.api.askStatus(SID)).asked).toBe(false);
    const r = await w.core.api.askStatus(SID, { fresh: true });
    expect(r).toEqual({ asked: true, receipt: `Asked for status at ${hhmm(w.clock.t)} (Ask anyway). Typed into ${PANE}.${BUSY}` });
    expect(w.pastes()).toBe(pastes + 1);
  });

  test('while the prompt is being typed the Snapshot already shows pending; a held send takes it back', async () => {
    const w = local();
    await w.start();
    w.slow.ms = 300;
    let typed = false;
    const asking = w.core.api.askStatus(SID).finally(() => (typed = true));
    await until(() => w.facts()?.pending?.ts === w.clock.t); // the window's card and icon see it while it types
    expect(typed).toBe(false);
    expect(await asking).toMatchObject({ asked: true });
    expect(w.facts()?.pending).toEqual({ ts: w.clock.t });
    w.slow.ms = 0;
    w.update('All done.');
    await until(() => w.facts()?.pending === undefined);
    w.setScreen('idle-draft');
    expect(await w.core.api.askStatus(SID, { fresh: true })).toMatchObject({ asked: false, held: 'error' });
    expect(w.facts()?.pending).toBeUndefined();
  });

  test('blocked: an open permission ask, read-only and ended; a sender hold passes through; none types or writes a receipt', async () => {
    const w = local();
    await w.start();
    const notified = () => w.core.hookEvent({ event: 'notification', sessionId: SID, message: '', cwd: '', env: {}, tty: null }); // reads the screen now
    w.setScreen('permission');
    notified();
    await until(() => w.core.snapshot().asks.some((a) => a.sessionId === SID && a.state === 'open' && a.kind === 'permission'));
    expect(await w.core.api.askStatus(SID, { fresh: true })).toEqual({
      asked: false, held: 'blocked', detail: "It's showing a permission prompt. Answer that first: free text is never typed into a menu."
    });
    w.setScreen('idle');
    notified();
    await until(() => !w.core.snapshot().asks.some((a) => a.sessionId === SID && a.state === 'open'));
    w.setScreen('idle-draft');
    expect(await w.core.api.askStatus(SID)).toEqual({ asked: false, held: 'error', detail: "Claude's input box already has text in it" });
    expect(w.facts()?.pending).toBeUndefined();

    const ro = { ...AGENT, sessionId: randomUUID(), name: 'docs-91', pid: 4242 }; // in no pane
    w.agents.push(ro);
    await until(() => w.core.snapshot().sessions.find((s) => s.id === ro.sessionId));
    expect(await w.core.api.askStatus(ro.sessionId)).toEqual({
      asked: false, held: 'blocked', detail: "It isn't in tmux or herdr, so Switchboard can read it but can't type into it."
    });
    w.agents.pop();
    await until(() => w.core.snapshot().sessions.find((s) => s.id === ro.sessionId)?.status === 'ended');
    expect(await w.core.api.askStatus(ro.sessionId)).toEqual({ asked: false, held: 'blocked', detail: 'The session has ended. Resume it to ask for status.' });
    expect(w.pastes()).toBe(0);
    expect(w.receipts()).toEqual([]);
  });

  test('Core feeds StatusWatch: the Stop hook, the poll going busy again, items after the update, a pid change', async () => {
    const w = local();
    await w.start();
    await w.update('Pass 2 is done.');
    expect(w.facts()).toMatchObject({ since: 0 });
    expect(w.facts()?.idleAt).toBeUndefined();
    w.stop(); // the poll still says busy: stale, until a new turn's line is read
    await until(() => w.facts()?.idleAt !== undefined);
    w.type('carry on');
    await until(() => w.facts()?.busyAfter !== undefined);
    w.say('Starting the import.');
    await until(() => w.facts()?.since === 2);
    expect(w.facts()?.gap).toBeUndefined();
    w.agents[0] = { ...AGENT, pid: 99052 };
    await until(() => w.facts()?.gap);
    expect(w.facts()?.gap?.reason).toBe(`the session restarted at ${hhmm(w.clock.t)}`);
  });

  test('at start, each session\'s newest update and its question load from the store, with the app-start gap and the items since', async () => {
    const w = local();
    const t = w.clock.t - 3_600_000;
    const it = (id: string, kind: ThreadItem['kind'], ts: number, text: string, mark?: ThreadItem['mark']): ThreadItem => ({ id, sessionId: SID, kind, ts, text, ...(mark && { mark }) });
    w.repo.addItems([
      it('q1', 'user', t, 'old question', 'status'), it('u1', 'agent', t + 1, 'old update', 'update'),
      it('q2', 'user', t + 10, DEFAULT_STATUS_PROMPT, 'status'), it('u2', 'agent', t + 11, 'Pass 2 is done.', 'update'),
      it('a3', 'agent', t + 20, 'Next.'), it('t3', 'tools', t + 21, 'Ran 1 tool'), it('r3', 'receipt', t + 22, 'Typed'), it('q3', 'user', t + 23, 'ok')
    ]);
    w.repo.setOffset(w.transcript, 'local', fs.statSync(w.transcript).size); // its one line is already stored
    await w.start();
    expect(w.facts()).toEqual({
      last: { itemId: 'u2', ts: t + 11, text: 'Pass 2 is done.', asked: { itemId: 'q2', ts: t + 10, text: DEFAULT_STATUS_PROMPT } },
      since: 3,
      gap: { reason: `Switchboard started at ${hhmm(w.clock.t)}, after that update`, at: w.clock.t }
    });
  });

  test('waitMs: resolves with the reply once it is marked, or reply null after the time', async () => {
    const w = local();
    await w.start();
    const p = w.core.api.askStatus(SID, { waitMs: 5000 });
    w.type(DEFAULT_STATUS_PROMPT);
    w.say('Pass 2 is done.');
    const r = (await p) as Extract<AskStatusResult, { asked: true }>;
    expect(r.asked).toBe(true);
    expect(r.reply).toMatchObject({ text: 'Pass 2 is done.', asked: { text: DEFAULT_STATUS_PROMPT } });

    const late = await w.core.api.askStatus(SID, { fresh: true, waitMs: 100 });
    expect(late).toMatchObject({ asked: true, reply: null });
  });

  test('status.prompt is what Ask for status types; empty or whitespace types the default', async () => {
    const w = local();
    await w.start();
    await w.core.api.updateSettings({ status: { prompt: '  Where are you up to?  ' } });
    await w.core.api.askStatus(SID, { fresh: true });
    expect(w.inputs.at(-1)).toBe('Where are you up to?');
    await w.core.api.updateSettings({ status: { prompt: ' \n ' } });
    await w.core.api.askStatus(SID, { fresh: true });
    expect(w.inputs.at(-1)).toBe(DEFAULT_STATUS_PROMPT);
  });

  test('status.reuseWithinMin: an update under it is shown instead, one over it asks again, and 0 turns it off', async () => {
    const w = local();
    await w.start();
    await w.core.api.updateSettings({ status: { reuseWithinMin: 10 } });
    await w.update('Pass 2 is done.');
    w.clock.t += 9 * 60_000;
    expect(await w.core.api.askStatus(SID)).toMatchObject({ asked: false, shown: 'recent', more: 'Updates under 10 minutes old are shown instead of asking again.' });
    w.clock.t += 2 * 60_000;
    expect((await w.core.api.askStatus(SID)).asked).toBe(true); // busy: never unchanged
    w.type(DEFAULT_STATUS_PROMPT);
    w.say('Pass 3 is done.');
    await until(() => w.item('Pass 3 is done.')?.mark === 'update');
    await w.core.api.updateSettings({ status: { reuseWithinMin: 0 } });
    expect((await w.core.api.askStatus(SID)).asked).toBe(true);
  });

  test('after a restart, an idle agent with nothing since is asked fresh with the app-start sentence', async () => {
    const w = local();
    w.agents[0] = { ...AGENT, status: 'idle' };
    const t = w.clock.t - 3_600_000;
    w.repo.addItems([
      { id: 'q1', sessionId: SID, kind: 'user', ts: t, text: DEFAULT_STATUS_PROMPT, mark: 'status' },
      { id: 'u1', sessionId: SID, kind: 'agent', ts: t + 1, text: 'Pass 2 is done.', mark: 'update' }
    ]);
    w.repo.setOffset(w.transcript, 'local', fs.statSync(w.transcript).size);
    await w.start();
    await until(() => w.session()?.status === 'idle');
    await w.core.api.updateSettings({ status: { reuseWithinMin: 0 } });
    expect(await w.core.api.askStatus(SID)).toEqual({
      asked: true,
      receipt: `Asked for status at ${hhmm(w.clock.t)}. Typed into ${PANE}. Asked fresh: Switchboard started at ${hhmm(w.clock.t)}, after that update, so Switchboard can't be sure claymore-b8 did nothing since ${hhmm(t + 1)}.`
    });
  });

  test('two asks at once type one copy: the second shows pending; Ask anyway still types', async () => {
    const w = local();
    await w.start();
    w.slow.ms = 300;
    const [a, b] = await Promise.all([w.core.api.askStatus(SID), w.core.api.askStatus(SID)]);
    expect(a).toMatchObject({ asked: true });
    expect(b).toMatchObject({ asked: false, shown: 'pending', askedAt: w.clock.t });
    expect(w.pastes()).toBe(1);
    expect(w.receipts()).toHaveLength(1);
    const [c, d] = await Promise.all([w.core.api.askStatus(SID, { fresh: true }), w.core.api.askStatus(SID, { fresh: true })]);
    expect([c.asked, d.asked]).toEqual([true, true]);
    expect(w.pastes()).toBe(3);
  });

  test('a busy poll after the Stop hook is the stale poll: the session stays idle, still unchanged', async () => {
    const w = local();
    await w.start();
    const reply = await w.update('Pass 2 is done.');
    w.stop(); // discovery still says busy
    await until(() => w.facts()?.idleAt !== undefined);
    w.clock.t += 10 * 60_000; // ten minutes of busy polls
    await settle();
    expect(w.session()?.status).toBe('idle');
    expect(w.facts()?.busyAfter).toBeUndefined();
    expect(await w.core.api.askStatus(SID)).toMatchObject({ asked: false, shown: 'unchanged', update: { itemId: reply.id } });
  });

  test('a reply read while the poll lags behind the turn: idleAt waits for the Stop hook, then unchanged', async () => {
    const w = local();
    w.agents[0] = { ...AGENT, status: 'idle' };
    await w.start();
    await until(() => w.session()?.status === 'idle');
    // The turn started, but discovery catches up only once the reply is read.
    w.core.on('notify', (n) => { if (n.event === 'update') w.agents[0] = { ...AGENT, status: 'busy' }; });
    const reply = await w.update('Pass 2 is done.');
    expect(w.facts()?.idleAt).toBeUndefined();
    await until(() => w.session()?.status === 'busy');
    expect(w.facts()?.idleAt).toBeUndefined();
    w.goIdle();
    await until(() => w.facts()?.idleAt !== undefined);
    w.clock.t += 10 * 60_000;
    expect(await w.core.api.askStatus(SID)).toMatchObject({ asked: false, shown: 'unchanged', update: { itemId: reply.id } });
  });

  test('an unknown session is held, not sent', async () => {
    const w = local();
    await w.start();
    expect(await w.core.api.askStatus('nope')).toEqual({ asked: false, held: 'blocked', detail: "There's no agent nope." });
  });
});

// W2R rulings 1, 3 and 4: a status prompt goes through auto-resend's held-send queue (send.autoResend) like any send.
describe('Core: ask for status through the held-send queue', () => {
  const WAITING = "Waiting to ask — Claude's input box isn't showing (resend 1 of 1)";
  const queued = (w: ReturnType<typeof local>) => (w.core.snapshot().resends ?? []).filter((p) => p.sessionId === SID);
  /** The input box isn't showing (a shell in the pane): the prompt is held and queued, and the session stays pending. */
  async function held(w: ReturnType<typeof local>): Promise<AskStatusResult> {
    w.setScreen('shell');
    const r = await w.core.api.askStatus(SID, { fresh: true });
    expect(r).toMatchObject({ asked: false, shown: 'pending', askedAt: w.clock.t, reason: WAITING });
    return r;
  }

  test('held and queued, it stays pending; Ask anyway adds no second copy; nothing is typed and there is no receipt', async () => {
    const w = local({ screenMs: 30 });
    await w.start();
    const at = w.clock.t;
    await held(w);
    expect(queued(w)).toMatchObject([{ text: DEFAULT_STATUS_PROMPT, status: true, state: 'waiting', tries: 0, of: 1 }]);
    expect(w.facts()?.pending).toEqual({ ts: at });
    w.clock.t += 60_000;
    expect(await w.core.api.askStatus(SID, { fresh: true })).toMatchObject({ asked: false, shown: 'pending', askedAt: at, reason: WAITING });
    expect(await w.core.api.askStatus(SID)).toMatchObject({ asked: false, shown: 'pending', askedAt: at });
    expect(queued(w)).toHaveLength(1);
    await settle();
    expect(w.pastes()).toBe(0);
    expect(w.receipts()).toEqual([]);
    expect(w.facts()?.pending).toEqual({ ts: at });
  });

  test('resent once the input box is back: the receipt is written then, the echo is marked status, its reply update', async () => {
    const w = local({ screenMs: 30 });
    await w.start();
    await held(w);
    w.clock.t += 2 * 60_000;
    w.setScreen('idle');
    await until(() => w.receipts().length === 1);
    await until(() => queued(w).length === 0);
    expect(w.inputs).toEqual([DEFAULT_STATUS_PROMPT]);
    expect(w.receipts()[0].text).toBe(`Asked for status at ${hhmm(w.clock.t)} (Ask anyway). Typed into ${PANE}.${BUSY}`);
    w.type(DEFAULT_STATUS_PROMPT);
    w.say('Done: the export.');
    await until(() => w.item('Done: the export.')?.mark === 'update');
    expect(w.thread().find((i) => i.kind === 'user' && i.text === DEFAULT_STATUS_PROMPT)).toMatchObject({ source: 'app', mark: 'status' });
    expect(w.facts()).toMatchObject({ last: { text: 'Done: the export.', asked: { text: DEFAULT_STATUS_PROMPT } } });
    expect(w.facts()?.pending).toBeUndefined();
  });

  test('the queue gives up (its resends used up): no longer pending', async () => {
    const w = local({ screenMs: 30 });
    await w.start();
    await held(w);
    w.once.push(screen('idle')); // Core's screen check sees the box, so it resends; the sender's own check doesn't
    await until(() => queued(w)[0]?.state === 'gave-up');
    expect(w.facts()?.pending).toBeUndefined();
    expect(w.pastes()).toBe(0);
  });

  test('0 resends: given up at once, so the ask is held and not pending', async () => {
    const w = local({ screenMs: 30 });
    await w.start();
    await w.core.api.updateSettings({ send: { autoResend: 0 } });
    w.setScreen('shell');
    expect(await w.core.api.askStatus(SID, { fresh: true })).toMatchObject({ asked: false, held: 'not-ready', detail: "Claude's input box isn't showing" });
    expect(w.facts()?.pending).toBeUndefined();
  });

  test('cancelled (Edit or Delete in the composer): no longer pending, and never typed', async () => {
    const w = local({ screenMs: 30 });
    await w.start();
    await held(w);
    expect(await w.core.api.cancelResend(queued(w)[0].id)).toBe(DEFAULT_STATUS_PROMPT);
    expect(w.facts()?.pending).toBeUndefined();
    w.setScreen('idle');
    await new Promise((r) => setTimeout(r, 150));
    expect(w.pastes()).toBe(0);
  });

  test("an earlier request's reply read while one is queued: still pending until the queued one is answered", async () => {
    const w = local({ screenMs: 30 });
    await w.start();
    expect(await w.core.api.askStatus(SID)).toMatchObject({ asked: true });
    w.clock.t += 60_000;
    const at = w.clock.t;
    await held(w);
    w.type(DEFAULT_STATUS_PROMPT); // the first one's echo and reply
    w.say('Pass 1 is done.');
    await until(() => w.item('Pass 1 is done.')?.mark === 'update');
    expect(w.facts()?.pending).toEqual({ ts: at });
  });

  test('Send again on a still-queued status prompt: its queued record goes with it, so a later cancel undoes pending', async () => {
    const w = local({ screenMs: 30 });
    await w.start();
    await held(w);
    const first = queued(w)[0].id;
    w.clock.t += 60_000;
    const again = await w.core.api.sendAgain(first); // the box still isn't showing: held and queued again
    expect(again).toMatchObject({ ok: false, resend: expect.any(String) });
    expect(queued(w).map((p) => p.id)).toEqual([(again as { resend: string }).resend]);
    expect(w.facts()?.pending).toEqual({ ts: w.clock.t });
    expect(await w.core.api.cancelResend((again as { resend: string }).resend)).toBe(DEFAULT_STATUS_PROMPT);
    expect(w.facts()?.pending).toBeUndefined();
  });

  test('Send again on a given-up status prompt writes the status receipt and is pending until its reply', async () => {
    const w = local({ screenMs: 30 });
    await w.start();
    await held(w);
    w.once.push(screen('idle')); // gives up, as above
    await until(() => queued(w)[0]?.state === 'gave-up');
    w.setScreen('idle');
    w.clock.t += 60_000;
    expect(await w.core.api.sendAgain(queued(w)[0].id)).toMatchObject({ ok: true });
    expect(w.receipts().map((i) => i.text)).toEqual([`Asked for status at ${hhmm(w.clock.t)} (Ask anyway). Typed into ${PANE}.${BUSY}`]);
    expect(w.facts()?.pending).toEqual({ ts: w.clock.t });
    w.type(DEFAULT_STATUS_PROMPT);
    w.say('Done: the import.');
    await until(() => w.item('Done: the import.')?.mark === 'update');
    expect(w.facts()?.pending).toBeUndefined();
  });

  test("a queued prompt's own echo and reply, read while the queue is still typing it, leave it not pending", async () => {
    const w = local({ screenMs: 30 });
    await w.start();
    await held(w);
    w.slow.ms = 400;
    w.setScreen('idle');
    await until(() => w.calls.some((c) => c.includes('paste-buffer'))); // being typed
    w.type(DEFAULT_STATUS_PROMPT);
    w.say('Done: the export.');
    await until(() => w.item('Done: the export.')?.mark === 'update');
    await until(() => queued(w).length === 0);
    await settle();
    expect(w.facts()?.pending).toBeUndefined();
  });

  test('a composer text worded as a status request is queued with the status flag, and marked from its echo', async () => {
    const w = local({ screenMs: 30 });
    await w.start();
    w.setScreen('shell');
    expect(await w.core.api.send(SID, 'give me an update')).toMatchObject({ ok: false, resend: expect.any(String) });
    expect(queued(w)).toMatchObject([{ text: 'give me an update', status: true }]);
    w.setScreen('idle');
    await until(() => queued(w).length === 0);
    w.type('give me an update');
    w.say('Pass 2 is done.');
    await until(() => w.item('Pass 2 is done.')?.mark === 'update');
  });

  test('a status prompt queued behind an earlier held message: pending, then both typed, the echo is marked status, its reply update', async () => {
    const w = local({ screenMs: 30 });
    await w.start();
    w.setScreen('shell');
    const send1 = await w.core.api.send(SID, 'work on the export');
    expect(send1).toMatchObject({ ok: false, resend: expect.any(String) });
    const at = w.clock.t;
    const r = await w.core.api.askStatus(SID, { fresh: true });
    expect(r).toMatchObject({ asked: false, shown: 'pending', askedAt: at, reason: WAITING });
    const q = queued(w);
    expect(q).toHaveLength(2);
    expect(q[0]).toMatchObject({ text: 'work on the export' });
    expect(q[1]).toMatchObject({ text: DEFAULT_STATUS_PROMPT, status: true });
    expect(w.facts()?.pending).toEqual({ ts: at });
    w.setScreen('idle');
    await until(() => w.pastes() === 2);
    await until(() => queued(w).length === 0);
    expect(w.inputs[0]).toBe('work on the export');
    expect(w.inputs[1]).toBe(DEFAULT_STATUS_PROMPT);
    const statusReceipt = w.receipts().find((r) => r.text.includes('Asked for status'));
    expect(statusReceipt).toBeDefined();
    expect(statusReceipt?.text).toContain('Asked for status');
    w.type('work on the export');
    w.say('Starting the export.');
    w.type(DEFAULT_STATUS_PROMPT);
    w.say('Done: the export is complete.');
    await until(() => w.thread().find((i) => i.kind === 'user' && i.text === DEFAULT_STATUS_PROMPT)?.mark === 'status');
    await until(() => w.item('Done: the export is complete.')?.mark === 'update');
    expect(w.facts()?.pending).toBeUndefined();
  });

  test('mute, remove, and end while a status prompt is queued: dropped and not pending, nothing typed', async () => {
    {
      const w = local({ screenMs: 30 });
      await w.start();
      await held(w);
      const at = w.clock.t;
      expect(w.facts()?.pending).toEqual({ ts: at });
      expect(queued(w)).toHaveLength(1);
      await w.core.api.setMuted(SID, true);
      await until(() => queued(w).length === 0);
      expect(w.facts()?.pending).toBeUndefined();
      w.setScreen('idle');
      await new Promise((r) => setTimeout(r, 150));
      expect(w.pastes()).toBe(0);
    }
    {
      const w = local({ screenMs: 30 });
      await w.start();
      await held(w);
      expect(w.facts()?.pending).toBeDefined();
      expect(queued(w)).toHaveLength(1);
      await w.core.api.trashSession(SID);
      await until(() => queued(w).length === 0);
      expect(w.facts()?.pending).toBeUndefined();
      w.setScreen('idle');
      await new Promise((r) => setTimeout(r, 150));
      expect(w.pastes()).toBe(0);
    }
    {
      const w = local({ screenMs: 30 });
      await w.start();
      await held(w);
      expect(w.facts()?.pending).toBeDefined();
      expect(queued(w)).toHaveLength(1);
      w.agents.splice(0, 1);
      await until(() => w.session()?.status === 'ended');
      await until(() => queued(w).length === 0);
      expect(w.facts()?.pending).toBeUndefined();
      w.setScreen('idle');
      await new Promise((r) => setTimeout(r, 150));
      expect(w.pastes()).toBe(0);
    }
  });
});

// The remote poll's output as sh prints it: each command's output, then its exit code.
const sections = (...outs: string[]) => ok(outs.map((o) => `${o}\n--switchboard-exit 0\n`).join(''));

/** stretch-3f, idle in a herdr pane on cutlass; its transcript is a tail stream the test writes to. */
function remote() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-core-status-r-'));
  const sid = randomUUID();
  const agent = { pid: 7001, cwd: '/Users/me/Projects/demo/stretch', kind: 'interactive', startedAt: 1, sessionId: sid, name: 'stretch-3f', status: 'idle' };
  const herdr = { result: { agents: [{ name: 'stretch-3f', pane_id: 'p-7', agent_session: { value: sid } }] } };
  const streams: { onData: (s: string) => void; end: () => void }[] = [];
  const cut = {
    probe: ok(),
    machine: 'cutlass' as MachineId,
    async run(argv: string[]) {
      if (argv[0] === 'true') return cut.probe;
      if (argv[0] === 'sh' && argv[2]?.includes('claude agents --json')) return sections(JSON.stringify([agent]), '', '', JSON.stringify(herdr));
      if (argv[0] === 'sh') return ok(`/Users/me/.claude/projects/x/${sid}.jsonl`); // the transcript's path
      if (argv[0] === 'wc') return ok('0 file');
      if (argv[0] === 'head') return ok(line('user', 'go', { sid }));
      if (argv[0] === 'lavish-axi') return ok('sessions[0]{file,status,url,pending_prompts,listener}:\n');
      return ok();
    },
    stream(_argv: string[], onData: (s: string) => void) {
      let end!: (r: RunResult) => void;
      const done = new Promise<RunResult>((r) => (end = r));
      streams.push({ onData, end: () => end(ok()) });
      return { stop: () => end(ok()), done };
    }
  };
  const loc: CommandRunner = { machine: 'local', run: async (argv) => ok(argv[0] === 'claude' || argv[0] === 'herdr' ? '[]' : ''), stream: () => { throw new Error('not used'); } };
  const sent: string[] = [];
  const sendResult: { r: SendResult } = { r: { ok: true, receipt: 'Typed into herdr pane stretch-3f at 10:00' } };
  const clock = { t: Date.now() };
  const repo = new Repo(openDb(':memory:'));
  const core = new Core({
    repo,
    settings: tempSettings(tmp),
    runners: new Map<MachineId, CommandRunner>([['local', loc], ['cutlass', cut]]),
    sender: { send: async (_s: Session, text: string) => (sent.push(text), sendResult.r) } as unknown as Sender,
    detector: new AskDetector({ classify: null, minModelChars: 40, idGen: () => `ask-${randomUUID()}` }),
    classifier: { status: () => 'rules-only' },
    pollMs: 25,
    backoffMs: [60_000],
    now: () => clock.t,
    projectsDir: tmp,
    pageTitle: async () => null
  });
  cleanup.push(async () => {
    await core.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const thread = () => repo.thread(sid);
  const w = {
    core, cut, sid, sent, clock, streams,
    facts: () => core.snapshot().statusFacts[sid],
    machine: () => core.snapshot().machines.find((m) => m.id === 'cutlass'),
    write: (text: string) => streams.at(-1)!.onData(text),
    async start() {
      await core.start();
      await until(() => core.snapshot().sessions.find((s) => s.id === sid));
      await until(() => streams.length > 0);
    },
    async update(reply: string) {
      expect((await core.api.askStatus(sid, { fresh: true })).asked).toBe(true);
      w.write(line('user', DEFAULT_STATUS_PROMPT, { sid }) + line('assistant', reply, { sid }));
      return until(() => thread().find((i) => i.text === reply && i.mark === 'update'));
    }
  };
  return w;
}

describe('Core: the agent menu (spec 5.5)', () => {
  // MOCK: Electron's window and Menu.buildFromTemplate; the template is menu.ts's agentMenu, tested in menu.test.ts.
  test('showAgentMenu builds the agent menu and pops it in the window; its Ask for status runs in the window', async () => {
    const win = { id: 'the window' };
    const popups: { template: MenuItemConstructorOptions[]; window: unknown }[] = [];
    const w = local({ menu: { window: () => win as never, build: (template) => ({ popup: (o) => void popups.push({ template, window: o?.window }) }) } });
    const run: unknown[] = [];
    w.core.on('runCommand', (c) => run.push(c));
    await w.start();
    await w.core.api.showAgentMenu(SID);
    expect(popups).toHaveLength(1);
    expect(popups[0]!.window).toBe(win);
    const labels = popups[0]!.template.map((i) => i.label);
    expect(labels).toEqual(['Open', 'Ask for status', 'Summarize thread', 'Show in terminal', undefined, 'Notifications', 'Archive', 'Remove from Switchboard']);
    (popups[0]!.template[1]!.click as () => void)();
    (popups[0]!.template[2]!.click as () => void)();
    expect(run).toEqual([{ id: 'agent.askStatus', args: { id: SID } }, { id: 'agent.summarize', args: { id: SID } }]);

    await w.core.api.showAgentMenu('no-such-agent');
    expect(popups).toHaveLength(1);
  });
});

describe('Core: Summarize (main spec 6.13)', () => {
  // MOCK: the model's generate (the model boundary); the thread is the real transcript, read into the real store.
  test("summarize sends the store's messages to the provider in force with summary.model, and keeps the result", async () => {
    const generate = vi.fn(async () => '**Doing**\n- the export');
    const w = local({ generate });
    await w.start();
    w.say('The export builds the CSV in three passes.');
    await until(() => w.item('The export builds the CSV in three passes.'));
    expect(await w.core.api.summarize(SID)).toEqual({ ok: false, reason: 'No model is set up: Settings > Model settings' });
    expect(generate).not.toHaveBeenCalled();
    await w.core.api.updateSettings({ classifier: { provider: 'bedrock' }, summary: { model: 'sum-model' } });
    const r = await w.core.api.summarize(SID);
    expect(r).toMatchObject({ ok: true, text: '**Doing**\n- the export', count: w.thread().filter((i) => i.kind === 'user' || i.kind === 'agent').length, omitted: 0 });
    expect(generate).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('Agent: The export builds the CSV in three passes.'), expect.objectContaining({ model: 'sum-model' }));
    expect(await w.core.api.summarize(SID)).toEqual(r);
    expect(generate).toHaveBeenCalledTimes(1);
  });
});

describe('Core: ask for status on a remote machine', () => {
  test('the receipt names the herdr pane, over SSH; an idle agent has no queue sentence', async () => {
    const w = remote();
    await w.start();
    expect(await w.core.api.askStatus(w.sid)).toEqual({ asked: true, receipt: `Asked for status at ${hhmm(w.clock.t)}. Typed into herdr pane stretch-3f, over SSH.` });
    expect(w.sent).toEqual([DEFAULT_STATUS_PROMPT]);
  });

  test('after an outage it asks fresh and says why; while unreachable it is blocked', async () => {
    const w = remote();
    await w.start();
    const reply = await w.update('Pass 2 is done.');
    await until(() => w.facts()?.idleAt !== undefined); // no busy reported for the turn: the first idle poll after the reply
    await w.core.api.updateSettings({ status: { reuseWithinMin: 0 } });
    expect((await w.core.api.askStatus(w.sid)).asked).toBe(false); // unchanged
    const down = w.clock.t;
    w.cut.probe = { code: 255, stdout: '', stderr: 'ssh: connect to host cutlass port 22: Operation timed out' };
    await w.core.api.checkMachine('cutlass');
    await until(() => w.machine()?.state === 'unreachable');
    expect(await w.core.api.askStatus(w.sid)).toEqual({ asked: false, held: 'blocked', detail: 'cutlass is unreachable.' });
    w.clock.t += 3 * 60_000;
    w.cut.probe = ok();
    await w.core.api.checkMachine('cutlass');
    await until(() => w.machine()?.state === 'connected');
    const r = await w.core.api.askStatus(w.sid);
    expect(r).toEqual({
      asked: true,
      receipt: `Asked for status at ${hhmm(w.clock.t)}. Typed into herdr pane stretch-3f, over SSH. Asked fresh: cutlass was unreachable from ${hhmm(down)} to ${hhmm(w.clock.t)}, so Switchboard can't be sure stretch-3f did nothing since ${hhmm(reply.ts)}.`
    });
  });

  test('the transcript stream ending is a gap', async () => {
    const w = remote();
    await w.start();
    await w.update('Pass 2 is done.');
    w.streams.at(-1)!.end();
    await until(() => w.facts()?.gap);
    expect(w.facts()?.gap?.reason).toBe(`its transcript wasn't followed from ${hhmm(w.clock.t)}`);
  });
});

// Issue #1: Claude Code 2.1.339 lists background agents with no pid and no status; one took the whole app down at start.
describe('Core: discovery survives entries it cannot use', () => {
  test('start lists the interactive session beside a background agent (read-only) and past malformed entries and a store error', async () => {
    const w = local();
    const [bg] = JSON.parse(fx('agents-background.json'));
    const broken = { ...AGENT, sessionId: randomUUID(), name: 'broken-1', pid: 4243 };
    w.agents.push(bg, { id: 'bg-x', kind: 'background', state: 'running' }, null as unknown as object, broken);
    const upsert = w.repo.upsertSession.bind(w.repo);
    w.repo.upsertSession = (s) => {
      if (s.id === broken.sessionId) throw new Error('disk full');
      upsert(s);
    };
    await w.start();
    const bgSession = await until(() => w.core.snapshot().sessions.find((s) => s.id === bg.sessionId));
    expect(bgSession).toMatchObject({ name: 'pa-fx-bg', pid: null, status: 'idle', waitingFor: 'input', target: { kind: 'none' } });
    expect(w.session()).toMatchObject({ name: 'claymore-b8', pid: 99051, target: { kind: 'tmux' } });
    expect(w.repo.listSessions().map((s) => s.id).sort()).toEqual([SID, bg.sessionId].sort());
    expect(await w.core.api.askStatus(bg.sessionId)).toEqual({
      asked: false, held: 'blocked', detail: "It isn't in tmux or herdr, so Switchboard can read it but can't type into it."
    });
    // Polls go on: still listed, not ended for lack of a pid.
    await settle();
    expect(w.core.snapshot().sessions.find((s) => s.id === bg.sessionId)?.status).toBe('idle');
    expect(w.session()?.status).not.toBe('ended');
  });

  test('agents output that is not JSON is no news: nothing is marked ended and each session keeps its state', async () => {
    const w = local();
    const ro = { ...AGENT, sessionId: randomUUID(), name: 'docs-91', pid: 4242, status: 'idle' };
    w.agents.push(ro);
    await w.start();
    await until(() => w.core.snapshot().sessions.find((s) => s.id === ro.sessionId));
    const before = w.core.snapshot().sessions.map((s) => [s.id, s.status]).sort();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      w.raw.agents = 'Error: something broke';
      await settle();
      await settle();
      expect(w.core.snapshot().sessions.map((s) => [s.id, s.status]).sort()).toEqual(before);
      expect(w.repo.listSessions().every((s) => s.status !== 'ended')).toBe(true);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});
