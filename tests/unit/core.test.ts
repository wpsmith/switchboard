// Core wiring: discovery, transcripts, asks, sending, notifications.
// MOCK: the CommandRunner is a fake that answers `claude agents --json`, tmux, ps, herdr, `lavish-axi`
// and grep calls from the captured fixtures (tests/fixtures), and the classifier is a fake. Everything else is real: an
// in-memory SQLite Repo, LocalFollower on a temp projects folder, AskDetector and Sender.
// The real tmux path is covered by tests/integration/core-local.int.test.ts.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Core, FINISHED_REPEAT_MS, TITLE_WAIT_MS, type CoreDeps, type NotifyRequest, type Retitle } from '../../src/main/core';
import type { TitleInput, TitleResult } from '../../src/main/notify/titles';
import { Repo } from '../../src/main/store/repo';
import { openDb } from '../../src/main/store/db';
import { AskDetector } from '../../src/main/asks/detector';
import { Sender } from '../../src/main/send/sender';
import { decide } from '../../src/main/notify/policy';
import { DEFAULT_SETTINGS } from '../../src/shared/defaults';
import type { ClassifyFn, CommandRunner, Delivery, RunResult, Session, SetupId, SetupState, Snapshot } from '../../src/shared/types';
import { tempSettings } from '../helpers/settings';
import { Secrets } from '../../src/main/config/secrets';
import type { AutoPick } from '../../src/main/asks/auto-provider';
import { Search } from '../../src/main/search';
import { DEFAULT_FILTERS } from '../../src/shared/search';

// MOCK: vitest can't build electron-vite's `?nodeWorker` factory (it imports as undefined), so the search worker is a
// fake that records what main posts it and whether it was terminated; tests post its messages themselves.
type FakeWorker = import('node:events').EventEmitter & { posted: unknown[]; terminated: boolean; postMessage(m: unknown): void; terminate(): Promise<number> };
const fakeWorkers = vi.hoisted(() => [] as FakeWorker[]);
vi.mock('../../src/main/search/search-worker?nodeWorker', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    default: () => {
      const w = Object.assign(new EventEmitter(), { posted: [] as unknown[], terminated: false }) as FakeWorker;
      w.postMessage = (m) => void w.posted.push(m);
      w.terminate = async () => ((w.terminated = true), 0);
      fakeWorkers.push(w);
      return w;
    }
  };
});

const fx = (p: string) => fs.readFileSync(path.join(__dirname, '../fixtures', p), 'utf8');
const screen = (name: string) => fx(`screens/${name}.txt`);
const AGENT = JSON.parse(fx('agents.json'))[0]; // pa-fx-tmux, pid 99051 = tmux pane %0
const SID: string = AGENT.sessionId;
const MAILPIT = "Mailpit is up. Which SMTP port should it use locally, 1025 or 2525? I'm going with 1025 for now and carrying on.";

async function until<T>(f: () => T | undefined | null | false, ms = 3000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

function line(type: 'user' | 'assistant', text: string, opts: { sid?: string; ts?: number; entrypoint?: string; apiError?: true } = {}): string {
  const common = {
    uuid: randomUUID(), timestamp: new Date(opts.ts ?? Date.now()).toISOString(), userType: 'external',
    entrypoint: opts.entrypoint ?? 'cli', cwd: '/private/tmp/pa-fx', sessionId: opts.sid ?? SID, version: '2.1.329'
  };
  const l = type === 'assistant'
    ? opts.apiError
      ? { parentUuid: null, isSidechain: false, type, message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }] }, error: 'unknown', isApiErrorMessage: true, ...common }
      : { parentUuid: null, isSidechain: false, type, message: { role: 'assistant', content: [{ type: 'text', text }] }, ...common }
    : { parentUuid: null, isSidechain: false, type, message: { role: 'user', content: text }, origin: { kind: 'human' }, promptSource: 'typed', turnOrigin: 'human', ...common };
  return JSON.stringify(l) + '\n';
}

/** `text` with `draft` in Claude's input box; later lines of a multi-line draft are indented. */
function withDraft(text: string, draft: string): string {
  const lines = text.split('\n');
  const i = lines.findIndex((l, j) => l.startsWith('❯') && lines[j - 1]?.startsWith('─'));
  if (i < 0) return text;
  const [first, ...rest] = draft.split('\n');
  lines.splice(i, 1, `❯\u00a0${first}`, ...rest.map((l) => `  ${l}`));
  return lines.join('\n');
}

interface World {
  core: Core;
  repo: Repo;
  notes: NotifyRequest[];
  agents: object[];
  calls: string[][];
  timeouts: (number | undefined)[];
  inputs: string[];
  setScreen(name: string): void;
  /** The screen the pane shows from the next send-keys on, as after a key answer. */
  afterKeys(name: string): void;
  say(text: string, ts?: number): void;
  type(text: string, ts?: number): void;
  transcriptOf(sid: string): string;
  clock: { t: number };
  model: { status: 'model' | 'rules-only'; classify: ClassifyFn; warms: number };
  asksOf(sid: string): { id: string; state: string; since: number }[];
  lavish: { list: string; poll: string };
  /** Each runner.stream call (transcript search), with whether it was stopped. */
  streams: { argv: string[]; stopped: boolean }[];
  db: ReturnType<typeof openDb>;
  /** What `tmux display-message` says of the pane's session for Show in terminal: "<clients> <name>". */
  tmuxSession: { reply: string };
  iterm: { installed: boolean; ghostty?: boolean };
}

let w: World;
let tmp: string;

function makeWorld(opts: { modelOff?: boolean; db?: ReturnType<typeof openDb>; screenMs?: number; auto?: AutoPick; setup?: CoreDeps['setup']; titles?: CoreDeps['titles'] } = {}): World {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-core-'));
  const projectsDir = path.join(tmp, 'projects');
  const transcriptOf = (sid: string) => path.join(projectsDir, '-private-tmp-pa-fx', `${sid}.jsonl`);
  fs.mkdirSync(path.dirname(transcriptOf(SID)), { recursive: true });
  fs.writeFileSync(transcriptOf(SID), line('user', 'set up mailpit'));

  const agents: object[] = [AGENT];
  const calls: string[][] = [];
  const timeouts: (number | undefined)[] = [];
  const inputs: string[] = [];
  let screenText = screen('idle');
  let keysScreen: string | null = null;
  let buffer = '', pasted: string | null = null; // shown in the input box after a paste, until Enter, as Claude Code does
  const lavish = { list: 'sessions[0]{file,status,url,pending_prompts,listener}:\n', poll: '' };
  const tmuxSession = { reply: '1 pa-fx' }, iterm = { installed: true };
  const runner: CommandRunner = {
    machine: 'local',
    async run(argv, opts): Promise<RunResult> {
      calls.push(argv);
      timeouts.push(opts?.timeoutMs);
      if (opts?.input !== undefined) inputs.push(String(opts.input));
      const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: '' });
      if (argv[0] === 'claude' && argv[1] === 'agents') return ok(JSON.stringify(agents));
      if (argv[0] === 'herdr') return ok('[]');
      if (argv[0] === 'ps') return ok(fx('ps.txt'));
      if (argv.includes('list-panes')) return ok(fx('tmux-list-panes.txt'));
      if (argv.includes('#{session_attached} #{session_name}')) return ok(`${tmuxSession.reply}\n`);
      if (argv.includes('display-message')) return ok('99051\n');
      if (argv.includes('load-buffer')) buffer = String(opts?.input);
      if (argv.includes('paste-buffer')) pasted = buffer;
      if (argv.includes('send-keys')) [pasted, screenText] = [null, keysScreen ?? screenText];
      if (argv.includes('capture-pane')) return ok(pasted === null ? screenText : withDraft(screenText, pasted));
      if (argv[0] === 'lavish-axi') return ok(argv[1] === 'poll' ? lavish.poll : lavish.list);
      if (argv[0] === 'grep') return ok(fx('transcript-lavish.jsonl'));
      return ok('');
    },
    stream(argv) {
      const st = { argv, stopped: false };
      streams.push(st);
      return { stop: () => void (st.stopped = true), done: new Promise<RunResult>(() => {}) };
    }
  };
  const streams: { argv: string[]; stopped: boolean }[] = [];

  const model = { status: 'model' as 'model' | 'rules-only', classify: (async () => null) as ClassifyFn, warms: 0 };
  const classify: ClassifyFn = (t) => model.classify(t);
  const db = opts.db ?? openDb(':memory:');
  const repo = new Repo(db);
  const clock = { t: Date.now() };
  let n = 0;
  const core = new Core({
    repo,
    settings: tempSettings(tmp),
    runners: new Map([['local', runner]]),
    sender: new Sender({ runnerFor: () => runner, machineState: () => 'connected', outcomeMs: [0, 20] }),
    detector: new AskDetector({ classify: opts.modelOff ? null : classify, minModelChars: 10, idGen: () => `ask-${++n}` }),
    classifier: { classify, status: () => model.status, warm: () => void model.warms++ },
    pollMs: 25,
    ...(opts.screenMs && { screenMs: opts.screenMs }),
    now: () => clock.t,
    projectsDir,
    attachmentsDir: path.join(tmp, 'attachments'),
    claudeDir: path.join(tmp, 'claude'),
    keybindingsFile: path.join(tmp, 'User', 'keybindings.json'),
    backupsDir: path.join(tmp, 'backups'),
    pageTitle: async () => null,
    appInstalled: (app) => (app === 'iterm' ? iterm.installed : !!iterm.ghostty),
    // MOCK: base64 stands in for safeStorage (the Keychain), which only runs inside Electron.
    ...(opts.auto && { classifierAuto: () => opts.auto }),
    ...(opts.setup && { setup: opts.setup }),
    ...(opts.titles && { titles: opts.titles }),
    secrets: new Secrets(path.join(tmp, 'secrets.json'), { available: () => true, encrypt: (v) => Buffer.from(Buffer.from(v).toString('base64')), decrypt: (b) => Buffer.from(b.toString(), 'base64').toString() })
  });
  const notes: NotifyRequest[] = [];
  core.on('notify', (x) => notes.push(x));
  return {
    core, repo, db, notes, agents, calls, timeouts, inputs, clock, model, transcriptOf, lavish, tmuxSession, iterm, streams,
    asksOf: (sid) => db.prepare('SELECT id, state, since FROM asks WHERE session_id = ? ORDER BY since').all(sid) as never,
    setScreen: (name) => (screenText = screen(name)),
    afterKeys: (name) => (keysScreen = screen(name)),
    say: (text, ts) => fs.appendFileSync(transcriptOf(SID), line('assistant', text, { ts })),
    type: (text, ts) => fs.appendFileSync(transcriptOf(SID), line('user', text, { ts }))
  };
}

// The AskUserQuestion call and its tool_result, as Claude Code 2.1.329 wrote them, moved to this session.
const FX_ASK = fx('transcript-askuserquestion.jsonl').split('\n').filter(Boolean).map((l) => JSON.parse(l));
function prompt(ts = Date.now()): { ask: string; result: string; toolUseId: string } {
  const a = structuredClone(FX_ASK.find((e) => e.type === 'assistant' && e.message.content.some((b: { name?: string }) => b.name === 'AskUserQuestion')));
  const r = structuredClone(FX_ASK.find((e) => e.type === 'user' && Array.isArray(e.message.content) && e.message.content[0]?.type === 'tool_result'));
  const toolUseId = `toolu_${randomUUID()}`;
  Object.assign(a, { uuid: randomUUID(), sessionId: SID, session_id: SID, timestamp: new Date(ts).toISOString() });
  a.message.content[0].id = toolUseId;
  Object.assign(r, { uuid: randomUUID(), parentUuid: a.uuid, sourceToolAssistantUUID: a.uuid, sessionId: SID, session_id: SID, timestamp: new Date(ts + 1000).toISOString() });
  r.message.content[0].tool_use_id = toolUseId;
  return { ask: JSON.stringify(a) + '\n', result: JSON.stringify(r) + '\n', toolUseId };
}

const openAsks = () => w.core.snapshot().asks.filter((a) => a.state === 'open');
const thread = () => w.repo.thread(SID);
const session = () => w.core.snapshot().sessions.find((s) => s.id === SID) as Session | undefined;

beforeEach(async () => {
  w = makeWorld();
  await w.core.start();
  await until(() => session());
  await until(() => thread().length === 1); // the opening user line
});

afterEach(async () => {
  await w.core.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('Core', () => {
  test('discovery finds pa-fx-tmux in its tmux pane, and an agent line raises a went-ahead ask', async () => {
    expect(session()).toMatchObject({ name: 'pa-fx-tmux', status: 'busy', target: { kind: 'tmux', pane: '%0', label: 'pa-fx-tmux:1.1' } });
    w.say(MAILPIT);
    const [ask] = await until(() => (openAsks().length === 1 ? openAsks() : null));
    expect(ask).toMatchObject({ sessionId: SID, kind: 'text', options: ['1025', '2525'], blocked: false, state: 'open' });
    await until(() => w.notes.length);
    expect(w.notes[0]).toMatchObject({ event: 'went-ahead', sessionId: SID, askId: ask.id, title: 'pa-fx-tmux', options: ['1025', '2525'] });
    expect((await w.core.api.getThread(SID)).map((i) => i.text)).toContain(MAILPIT);
  });

  test('every runner call passes a timeout (Ruling 15)', async () => {
    await w.core.api.send(SID, 'hi');
    w.lavish.list = fx('lavish-list.txt');
    await until(() => w.calls.some((c) => c[0] === 'grep'));
    expect(new Set(w.calls.map((c) => c[0]))).toEqual(new Set(['claude', 'tmux', 'ps', 'herdr', 'lavish-axi', 'grep']));
    expect(w.timeouts.every((t) => typeof t === 'number' && t > 0)).toBe(true);
  });

  test('a reply sent from the app is stored as source app when it echoes, and answers the ask', async () => {
    w.say(MAILPIT);
    const [ask] = await until(() => (openAsks().length === 1 ? openAsks() : null));
    const r = await w.core.api.send(SID, 'use 1025', ask.id);
    expect(r).toMatchObject({ ok: true, receipt: expect.stringMatching(/^Typed into tmux pane pa-fx-tmux:1\.1 at \d\d:\d\d$/) });
    expect(w.calls.some((c) => c.includes('paste-buffer'))).toBe(true);
    expect(w.repo.ask(ask.id)).toMatchObject({ state: 'answered' });
    w.type('use 1025');
    const echo = await until(() => thread().find((i) => i.kind === 'user' && i.text === 'use 1025'));
    expect(echo).toMatchObject({ source: 'app', askId: ask.id });
    expect(thread().find((i) => i.kind === 'receipt')).toMatchObject({ text: r.ok ? r.receipt : '', askId: ask.id });
    await until(() => w.repo.ask(ask.id)?.answerItemId === echo.id);
    expect(w.repo.ask(ask.id)).toMatchObject({ state: 'answered' });
    expect(openAsks()).toEqual([]);
  });

  test('images are saved as PNGs and sent as "Read this image" lines after the text (spec 6.5)', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
    const r = await w.core.api.send(SID, 'what is this?', undefined, [{ name: 'shot.png', mime: 'image/png', dataBase64: png.toString('base64') }]);
    expect(r).toMatchObject({ ok: true });
    const dir = path.join(tmp, 'attachments');
    const [file] = fs.readdirSync(dir);
    expect(file).toMatch(/^\d{8}-\d{6}-1\.png$/);
    expect(fs.readFileSync(path.join(dir, file))).toEqual(png);
    expect(w.inputs.at(-1)).toBe(`what is this?\nRead this image: ${path.join(dir, file)}`);
    w.type(`what is this?\nRead this image: ${path.join(dir, file)}`);
    expect(await until(() => thread().find((i) => i.kind === 'user' && i.text.startsWith('what is this?')))).toMatchObject({ source: 'app' });
  });

  test('an image of 10 MB or more is held, and nothing is typed', async () => {
    const big = Buffer.alloc(10 * 1024 * 1024 + 1).toString('base64');
    const r = await w.core.api.send(SID, 'big one', undefined, [{ name: 'big.png', mime: 'image/png', dataBase64: big }]);
    expect(r).toEqual({ ok: false, held: 'error', detail: 'Images must be under 10 MB' });
    expect(w.calls.some((c) => c.includes('paste-buffer'))).toBe(false);
  });

  test('more than 5 images are held', async () => {
    const one = { name: 'a.png', mime: 'image/png', dataBase64: 'iVBORw0KGgo=' };
    const r = await w.core.api.send(SID, 'six', undefined, Array(6).fill(one));
    expect(r).toEqual({ ok: false, held: 'error', detail: 'Send up to 5 images at a time' });
    expect(w.calls.some((c) => c.includes('paste-buffer'))).toBe(false);
  });

  test('a line typed in the terminal closes only the newest open ask, as answered-in-terminal', async () => {
    const t0 = Date.now();
    w.say('Should the upload size limit be 10 MB or 25 MB?', t0);
    w.say(MAILPIT, t0 + 1000);
    await until(() => openAsks().length === 2);
    const newest = openAsks().find((a) => a.question.includes('SMTP'))!;
    w.type('use 2525', t0 + 2000);
    await until(() => openAsks().length === 1);
    expect(openAsks()[0].question).toContain('upload size limit');
    expect(w.repo.ask(newest.id)).toMatchObject({ state: 'answered-in-terminal' });
    expect(thread().find((i) => i.text === 'use 2525')).toMatchObject({ source: 'terminal' });
  });

  test('two asks with the same timestamp: typing in the terminal closes the later one (T22)', async () => {
    const t0 = Date.now();
    w.say('Should the upload size limit be 10 MB or 25 MB?', t0);
    w.say(MAILPIT, t0);
    await until(() => openAsks().length === 2);
    w.type('use 2525', t0 + 1000);
    await until(() => openAsks().length === 1);
    expect(openAsks()[0].question).toContain('upload size limit');
  });

  test('the snapshot keeps closed asks, so the thread can tag one "Answered in terminal" (T22, spec 6.4)', async () => {
    w.say('Which SMTP port should it use locally, 1025 or 2525?');
    const ask = await until(() => openAsks()[0]);
    w.type('use 2525');
    await until(() => w.repo.ask(ask.id)?.state === 'answered-in-terminal');
    expect(w.core.snapshot().asks.find((a) => a.id === ask.id)).toMatchObject({ state: 'answered-in-terminal' });
  });

  test('an agent question and the terminal reply read in one batch still close the ask', async () => {
    const t0 = Date.now();
    fs.appendFileSync(w.transcriptOf(SID), line('assistant', 'Which port, 1025 or 2525?', { ts: t0 }) + line('user', 'use 2525', { ts: t0 + 1000 }));
    await until(() => thread().some((i) => i.text === 'use 2525'));
    await until(() => w.notes.length);
    await new Promise((r) => setTimeout(r, 50));
    expect(openAsks()).toEqual([]);
  });

  test('after a status request from the app, the next agent item notifies update unless that session is viewed', async () => {
    w.core.setViewing(SID);
    await w.core.api.send(SID, 'give me an update');
    w.type('give me an update'); // the echo: its reply is the next agent line (ask-for-status spec 8.4)
    w.say('Pass 2 is done.');
    await until(() => thread().some((i) => i.text === 'Pass 2 is done.'));
    await new Promise((r) => setTimeout(r, 50));
    expect(w.notes.filter((n) => n.event === 'update')).toEqual([]);

    w.core.setViewing(null);
    await w.core.api.send(SID, 'give me an update');
    w.type('give me an update'); // the echo: its reply is the next agent line (ask-for-status spec 8.4)
    w.say('Pass 3 is done.');
    const upd = await until(() => w.notes.find((n) => n.event === 'update'));
    expect(upd).toMatchObject({ sessionId: SID, title: 'pa-fx-tmux', body: 'Pass 3 is done.' });
    w.say('Pass 4 is done.');
    await until(() => thread().some((i) => i.text === 'Pass 4 is done.'));
    await new Promise((r) => setTimeout(r, 50));
    expect(w.notes.filter((n) => n.event === 'update')).toHaveLength(1);
  });

  test('sessions whose transcript entrypoint starts with sdk never appear', async () => {
    const sdk = { ...AGENT, sessionId: randomUUID(), name: 'headless', pid: 4242 };
    const loose = { ...AGENT, sessionId: randomUUID(), name: 'loose', pid: 4343 };
    fs.writeFileSync(w.transcriptOf(sdk.sessionId), '{"type":"file-history-snapshot","messageId":"x"}\n' + line('user', 'go', { sid: sdk.sessionId, entrypoint: 'sdk-ts' }));
    fs.writeFileSync(w.transcriptOf(loose.sessionId), line('user', 'hi', { sid: loose.sessionId }));
    w.agents.push(sdk, loose);
    await until(() => w.core.snapshot().sessions.some((s) => s.name === 'loose'));
    await new Promise((r) => setTimeout(r, 100));
    expect(w.core.snapshot().sessions.map((s) => s.name)).not.toContain('headless');
    expect(w.core.snapshot().sessions.find((s) => s.name === 'loose')?.target).toEqual({ kind: 'none' });
  });

  test('a Stop hook is the status idle event: a went-ahead ask flips to blocked, and the env is kept', async () => {
    w.say(MAILPIT);
    const [ask] = await until(() => (openAsks().length === 1 ? openAsks() : null));
    w.core.hookEvent({ event: 'stop', sessionId: SID, message: '', cwd: '/private/tmp/pa-fx', env: { TMUX_PANE: '%0' }, tty: '/dev/ttys004' });
    await until(() => w.repo.ask(ask.id)?.blocked);
    expect(w.notes.find((n) => n.event === 'blocked')).toMatchObject({ askId: ask.id, sessionId: SID });
    expect(w.notes.find((n) => n.event === 'turn-finished'), 'the turn ended on the ask: its panel says so').toBeUndefined();
    expect(w.core.lastHookEnv(SID)).toEqual({ TMUX_PANE: '%0' });
    expect(w.core.lastHookEnv('nobody')).toBeNull();
  });

  // Notification rules spec 2 and 3.
  describe('titles', () => {
    const stop = (lastMessage?: string) => w.core.hookEvent({ event: 'stop', sessionId: SID, message: '', cwd: '', env: {}, tty: null, ...(lastMessage && { lastMessage }) });
    async function restart(titles: CoreDeps['titles']) {
      await w.core.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
      w = makeWorld({ titles });
      await w.core.start();
      await until(() => session()?.status === 'busy');
    }

    test("without a model, a Stop shows the rules' title and the hook's last message as its body", async () => {
      await until(() => session()?.status === 'busy');
      stop('All 214 tests pass.');
      const n = await until(() => w.notes.find((x) => x.event === 'turn-finished'));
      expect(n).toMatchObject({ title: 'pa-fx-tmux', heading: 'pa-fx-tmux finished', body: 'All 214 tests pass.' });
      expect(n.ref).toBeUndefined();
    });

    test("the model's title, subtitle and type, when it answers within a second", async () => {
      const asked: TitleInput[] = [];
      await restart(async (i) => (asked.push(i), { title: 'pa-fx-tmux: typecheck is clean', subtitle: 'tests pass', event: 'info' }));
      stop('Typecheck is clean and the tests pass. Still working on the docs.');
      const n = await until(() => w.notes.find((x) => x.sessionId === SID && x.heading?.includes('typecheck')));
      expect(n).toMatchObject({ event: 'info', heading: 'pa-fx-tmux: typecheck is clean', subtitle: 'tests pass' });
      expect(asked).toEqual([{ name: 'pa-fx-tmux', event: 'turn-finished', text: 'Typecheck is clean and the tests pass. Still working on the docs.' }]);
    });

    test("a slow model: the rules' title after a second, then a retitle under its ref; the type stays", async () => {
      let answer!: (t: TitleResult) => void;
      await restart(() => new Promise<TitleResult>((r) => (answer = r)));
      const retitles: Retitle[] = [];
      w.core.on('retitle', (r) => retitles.push(r));
      const t0 = Date.now();
      stop('All 214 tests pass.');
      const n = await until(() => w.notes.find((x) => x.event === 'turn-finished'), 3000);
      expect(Date.now() - t0).toBeGreaterThanOrEqual(TITLE_WAIT_MS - 50);
      expect(n).toMatchObject({ heading: 'pa-fx-tmux finished' });
      expect(n.ref).toBeTruthy();
      answer({ title: 'pa-fx-tmux finished: all 214 tests pass', event: 'failed' });
      await until(() => retitles.length);
      expect(retitles).toEqual([{ ref: n.ref, heading: 'pa-fx-tmux finished: all 214 tests pass' }]);
      expect(w.notes.filter((x) => x.sessionId === SID && x.event !== 'went-ahead')).toHaveLength(1);
    });

    test("a model that answers null or throws leaves the rules' title, at once", async () => {
      await restart(async () => { throw new Error('down'); });
      stop('Done.');
      const n = await until(() => w.notes.find((x) => x.event === 'turn-finished'), 900);
      expect(n).toMatchObject({ heading: 'pa-fx-tmux finished' });
    });

    test('an ask is titled by the model too', async () => {
      await restart(async (i) => ({ title: i.event === 'blocked' ? 'pa-fx-tmux asks which port' : 'pa-fx-tmux asks about the port' }));
      w.say(MAILPIT);
      const n = await until(() => w.notes.find((x) => x.askId));
      expect(n).toMatchObject({ event: 'went-ahead', heading: 'pa-fx-tmux asks about the port' });
    });

    test('a Notification that is not about permission is information; the idle reminder is not told', async () => {
      w.core.hookEvent({ event: 'notification', sessionId: SID, message: 'Claude is waiting for your input', cwd: '', env: {}, tty: null });
      w.core.hookEvent({ event: 'notification', sessionId: SID, message: 'Anything', kind: 'idle_prompt', cwd: '', env: {}, tty: null });
      w.core.hookEvent({ event: 'notification', sessionId: SID, message: 'MCP server docs wants input', kind: 'elicitation_dialog', cwd: '', env: {}, tty: null });
      const n = await until(() => w.notes.find((x) => x.event === 'info'));
      expect(n).toMatchObject({ heading: 'pa-fx-tmux: MCP server docs wants input', body: 'MCP server docs wants input' });
      expect(w.notes.filter((x) => x.event === 'info')).toHaveLength(1);
    });
  });

  // One Finished per turn (2026-12-03: four identical "tmux-build finished" panels seconds apart).
  // Status after a Stop (2026-12-04): the poll can say busy long after the turn ended; only a newer transcript line makes it busy.
  describe('status after a Stop', () => {
    const stop = () => w.core.hookEvent({ event: 'stop', sessionId: SID, message: '', cwd: '', env: {}, tty: null });
    const polls = () => new Promise((r) => setTimeout(r, 100)); // a few polls (pollMs 25)
    const finished = () => w.notes.filter((n) => n.event === 'turn-finished');

    test('a Stop, then busy polls for an hour with no new line, stays idle in the Snapshot, with one Finished', async () => {
      await until(() => session()?.status === 'busy');
      stop(); // the poll still says busy
      await until(() => session()?.status === 'idle');
      w.clock.t += 60 * 60_000;
      await polls();
      expect(session()?.status).toBe('idle');
      expect(w.repo.listSessions().find((s) => s.id === SID)?.status).toBe('idle');
      expect(finished()).toHaveLength(1);
    });

    test('a Stop, then a line from the finished turn read late, stays idle', async () => {
      await until(() => session()?.status === 'busy');
      stop();
      w.say('All 214 tests pass.', w.clock.t - 1000);
      await until(() => thread().some((i) => i.text === 'All 214 tests pass.'));
      await polls();
      expect(session()?.status).toBe('idle');
    });

    test('a Stop, then a new prompt in the transcript, then a busy poll, goes busy', async () => {
      await until(() => session()?.status === 'busy');
      stop();
      await polls();
      expect(session()?.status).toBe('idle');
      w.clock.t += 60_000;
      w.type('now the import', w.clock.t + 1);
      await until(() => session()?.status === 'busy');
      w.say('Imported 40 rows.', w.clock.t + 2);
      await until(() => thread().some((i) => i.text === 'Imported 40 rows.'));
      stop();
      await until(() => session()?.status === 'idle');
      await until(() => finished().length === 2);
    });

    test('a long tool run, busy polls and no Stop, stays busy', async () => {
      await until(() => session()?.status === 'busy');
      w.say('Running the full e2e suite.', w.clock.t);
      for (let i = 0; i < 3; i++) {
        w.clock.t += 20 * 60_000;
        await polls();
        expect(session()?.status).toBe('busy');
      }
      expect(finished()).toEqual([]);
    });

    // `claude agents --json` says "waiting" (with waitingFor) while a permission prompt is up: idle, mid-turn.
    const waiting = { ...AGENT, status: 'waiting', waitingFor: 'permission prompt' };

    test('busy, then the poll says waiting: idle in the Snapshot with what it waits for, and no Finished', async () => {
      await until(() => session()?.status === 'busy');
      w.agents[0] = waiting;
      await until(() => session()?.status === 'idle');
      expect(session()?.waitingFor).toBe('permission prompt');
      await polls();
      expect(finished()).toEqual([]);
      expect(thread().some((i) => i.mark === 'turn-end')).toBe(false);
    });

    test('waiting, then busy again, then the Stop: one Finished, and waitingFor is gone', async () => {
      await until(() => session()?.status === 'busy');
      w.agents[0] = waiting;
      await until(() => session()?.waitingFor);
      w.agents[0] = AGENT;
      await until(() => session()?.status === 'busy');
      expect(session()?.waitingFor).toBeUndefined();
      w.say('Ran the migration.', w.clock.t + 1);
      await until(() => thread().some((i) => i.text === 'Ran the migration.'));
      stop();
      await until(() => finished().length === 1);
      await polls();
      expect(finished()).toHaveLength(1);
    });

    test('waiting, then the Stop with no busy poll between: the turn finished', async () => {
      await until(() => session()?.status === 'busy');
      w.agents[0] = waiting;
      await until(() => session()?.waitingFor);
      w.agents[0] = { ...AGENT, status: 'idle' };
      stop();
      await until(() => finished().length === 1);
      expect(session()).toMatchObject({ status: 'idle' });
      expect(session()?.waitingFor).toBeUndefined();
    });

    test('waiting, then the poll says idle with no Stop: one Finished', async () => {
      await until(() => session()?.status === 'busy');
      w.agents[0] = waiting;
      await until(() => session()?.waitingFor);
      w.agents[0] = { ...AGENT, status: 'idle' };
      await until(() => finished().length === 1);
      expect(session()?.waitingFor).toBeUndefined();
    });

    test('a Stop, then a stale waiting poll: plain idle, nothing waited for', async () => {
      await until(() => session()?.status === 'busy');
      stop();
      w.agents[0] = waiting;
      await polls();
      expect(session()?.status).toBe('idle');
      expect(session()?.waitingFor).toBeUndefined();
    });

    test('at start, a session stored busy whose newest line is marked turn-end loads idle and a busy poll keeps it so', async () => {
      await w.core.stop();
      const done = { id: randomUUID(), sessionId: SID, kind: 'agent' as const, ts: w.clock.t - 60_000, text: 'Shipped 0.95.0.', mark: 'turn-end' as const };
      w.repo.addItems([done]);
      w.repo.upsertSession({ ...w.repo.listSessions().find((s) => s.id === SID)!, status: 'busy', lastActivity: done.ts });
      await w.core.start();
      await polls();
      expect(session()?.status).toBe('idle');
      expect(finished()).toEqual([]);
      w.type('next, the changelog', w.clock.t + 1);
      await until(() => session()?.status === 'busy');
    });
  });

  describe('one Finished per turn', () => {
    const stop = (lastMessage: string) => w.core.hookEvent({ event: 'stop', sessionId: SID, message: '', cwd: '', env: {}, tty: null, lastMessage });
    const finished = () => w.notes.filter((n) => n.event === 'turn-finished');
    const said = async (text: string) => {
      const before = thread().filter((i) => i.text === text).length;
      w.say(text, w.clock.t + 1); // a line written now, by the fake clock
      await until(() => thread().filter((i) => i.text === text).length > before);
    };
    const flap = async () => {
      w.agents[0] = { ...AGENT, status: 'busy' };
      await until(() => session()?.status === 'busy');
      w.agents[0] = { ...AGENT, status: 'idle' };
      await until(() => session()?.status === 'idle');
    };

    test('a Stop, then the poll flapping busy and idle with nothing new said, stays idle and raises one Finished', async () => {
      await said('The mail watch is running again.');
      await until(() => session()?.status === 'busy');
      stop('The mail watch is running again.');
      await until(() => finished().length);
      for (const status of ['busy', 'idle', 'busy'] as const) {
        w.agents[0] = { ...AGENT, status };
        await new Promise((r) => setTimeout(r, 80)); // a few polls
        expect(session()?.status).toBe('idle');
      }
      expect(finished()).toHaveLength(1);
    });

    test('busy-to-idle polls alone, nothing new said in between, raise one Finished', async () => {
      await said('Nothing has changed.');
      await flap();
      await until(() => finished().length);
      await flap();
      await flap();
      await new Promise((r) => setTimeout(r, 50));
      expect(finished()).toHaveLength(1);
    });

    test('a looping agent that ends turn after turn with the same words gets one Finished within FINISHED_REPEAT_MS, another after', async () => {
      for (let i = 0; i < 3; i++) {
        await said('Still waiting on the smoke test.');
        await until(() => session()?.status === 'busy');
        stop('Still waiting on the smoke test.');
        await new Promise((r) => setTimeout(r, 50));
        w.clock.t += 60_000;
      }
      expect(finished()).toHaveLength(1);
      w.clock.t += FINISHED_REPEAT_MS;
      await said('Still waiting on the smoke test.');
      await until(() => session()?.status === 'busy');
      stop('Still waiting on the smoke test.');
      await until(() => finished().length === 2);
    });

    // Notification noise (2026-12-03): the Needs you or Asked panel covers a turn that ends on an ask.
    test('a turn that ends on an ask raises no Finished; the line is still marked turn-end for the feed', async () => {
      const ask = 'The preview build is up. Waiting for you to confirm the cache size before I continue.';
      await said(ask);
      await until(() => openAsks().length === 1);
      await until(() => session()?.status === 'busy');
      stop(ask);
      await until(() => thread().find((i) => i.text === ask)?.mark === 'turn-end');
      await new Promise((r) => setTimeout(r, 50));
      expect(finished()).toEqual([]);
      expect(w.notes.filter((n) => n.event === 'blocked')).toHaveLength(1);
      await said('The cache is set to 2 GB.');
      await until(() => session()?.status === 'busy');
      stop('The cache is set to 2 GB.');
      await until(() => finished().length === 1);
    });

    test('a new turn that ends with other words gets its own Finished', async () => {
      await said('First pass done.');
      await until(() => session()?.status === 'busy');
      stop('First pass done.');
      await until(() => finished().length);
      await said('Second pass done.');
      await until(() => session()?.status === 'busy');
      stop('Second pass done.');
      await until(() => finished().length === 2);
      expect(finished().map((n) => n.body)).toEqual(['First pass done.', 'Second pass done.']);
    });
  });

  test('a detector flip never reopens a closed ask (Ruling 16)', async () => {
    w.say(MAILPIT);
    const [ask] = await until(() => (openAsks().length === 1 ? openAsks() : null));
    await w.core.api.markHandled(ask.id);
    w.core.hookEvent({ event: 'stop', sessionId: SID, message: '', cwd: '', env: {}, tty: null });
    await until(() => w.repo.ask(ask.id)?.blocked);
    expect(w.repo.ask(ask.id)).toMatchObject({ state: 'handled' });
    expect(openAsks()).toEqual([]);
  });

  test('a notification hook checks the screen at once: a permission screen raises a blocked ask within 1 s, which closes when the prompt is gone', async () => {
    w.setScreen('permission');
    w.core.hookEvent({ event: 'notification', sessionId: SID, message: 'Claude needs your permission', cwd: '', env: {}, tty: null });
    const ask = await until(() => openAsks().find((a) => a.kind === 'permission'), 1000);
    expect(ask).toMatchObject({ blocked: true, question: 'Do you want to proceed?' });
    expect(w.notes.find((n) => n.askId === ask.id)).toMatchObject({ event: 'blocked' });
    w.setScreen('idle');
    w.core.hookEvent({ event: 'notification', sessionId: SID, message: '', cwd: '', env: {}, tty: null });
    await until(() => w.repo.ask(ask.id)?.state === 'answered-in-terminal', 1000);
  });

  // The impact-testing agent's prompts, answered Yes twice: the receipt says what the screen did next.
  describe('answering a permission ask from the app', () => {
    async function permissionAsk(name = 'permission') {
      w.setScreen(name);
      w.core.hookEvent({ event: 'notification', sessionId: SID, message: 'Claude needs your permission', cwd: '', env: {}, tty: null });
      return until(() => openAsks().find((a) => a.kind === 'permission'), 1000);
    }
    const receipts = () => thread().filter((i) => i.kind === 'receipt').map((i) => i.text);

    test('the prompt closes: approved, and the ask is answered', async () => {
      const ask = await permissionAsk();
      w.afterKeys('permission-closed');
      const r = await w.core.api.answerOption(ask.id, 0);
      expect(r).toMatchObject({ ok: true, receipt: expect.stringMatching(/^Approved — the prompt closed and Claude carried on\. Typed into tmux pane /) });
      expect(receipts()).toEqual([(r as { receipt: string }).receipt]);
      expect(w.repo.ask(ask.id)).toMatchObject({ state: 'answered' });
    });

    test('the prompt stays: still waiting, and the ask stays open to try again', async () => {
      const ask = await permissionAsk();
      const r = await w.core.api.answerOption(ask.id, 0);
      expect(r).toMatchObject({ ok: true, receipt: expect.stringMatching(/^Still waiting — the prompt is still on screen\. Typed into/) });
      expect(w.repo.ask(ask.id)).toMatchObject({ state: 'open' });
    });

    test("a background agent's prompt: the receipt names it and points at its own view", async () => {
      const ask = await permissionAsk('permission-agent');
      w.afterKeys('permission-closed');
      const r = await w.core.api.answerOption(ask.id, 0);
      expect(r).toMatchObject({ ok: true, receipt: expect.stringContaining("the impact-testing agent carried on. Its output shows in that agent's own view, not this thread.") });
    });
  });

  // Final review Important 7: the hook message is the ask when the screen can't show the prompt.
  test('a notification hook about permission raises a blocked ask with its message for a session outside tmux', async () => {
    const loose = { ...AGENT, sessionId: randomUUID(), name: 'loose', pid: 4343 };
    fs.writeFileSync(w.transcriptOf(loose.sessionId), line('user', 'hi', { sid: loose.sessionId }));
    w.agents.push(loose);
    await until(() => w.core.snapshot().sessions.find((s) => s.name === 'loose'));
    w.core.hookEvent({ event: 'notification', sessionId: loose.sessionId, message: 'Claude needs your permission to use Bash', cwd: '', env: {}, tty: null });
    const ask = await until(() => w.core.snapshot().asks.find((a) => a.sessionId === loose.sessionId && a.state === 'open'), 1000);
    expect(ask).toMatchObject({ kind: 'permission', blocked: true, question: 'Claude needs your permission to use Bash' });
    expect(w.notes.find((n) => n.askId === ask.id)).toMatchObject({ event: 'blocked' });
  });

  // F5 item 3: with no screen to see the prompt go, the session working again closes the hook's ask.
  describe('a hook-made permission ask closes once the session works again', () => {
    async function looseAsk(status: 'idle' | 'busy', before: (loose: { status: string }) => void = () => {}) {
      const loose = { ...AGENT, sessionId: randomUUID(), name: 'loose', pid: 4343, status };
      fs.writeFileSync(w.transcriptOf(loose.sessionId), line('user', 'hi', { sid: loose.sessionId }));
      w.agents.push(loose);
      await until(() => w.core.snapshot().sessions.find((s) => s.name === 'loose'));
      before(loose);
      w.core.hookEvent({ event: 'notification', sessionId: loose.sessionId, message: 'Claude needs your permission to use Bash', cwd: '', env: {}, tty: null });
      const ask = await until(() => w.core.snapshot().asks.find((a) => a.sessionId === loose.sessionId && a.state === 'open'), 1000);
      return { loose, ask };
    }

    test('when the session, seen waiting after the ask, goes busy', async () => {
      const { loose, ask } = await looseAsk('idle');
      w.clock.t += 1000;
      await new Promise((r) => setTimeout(r, 100)); // polls see it idle after the ask
      loose.status = 'busy';
      await until(() => w.repo.ask(ask.id)?.state === 'answered-in-terminal');
      expect(w.repo.ask(ask.id)?.closedAt).toBe(w.clock.t);
    });

    test('not when the busy status only catches up with the turn that asked', async () => {
      // Seen idle, then the user's prompt starts a turn that asks at once: the next poll's busy predates the ask.
      const { loose, ask } = await looseAsk('idle', (l) => {
        w.clock.t += 1000;
        l.status = 'busy';
      });
      await until(() => w.core.snapshot().sessions.find((s) => s.id === loose.sessionId)?.status === 'busy');
      await new Promise((r) => setTimeout(r, 100));
      expect(w.repo.ask(ask.id)?.state).toBe('open');
    });

    test('when a new agent entry comes after the ask, not one from before it', async () => {
      const { loose, ask } = await looseAsk('busy');
      const path = w.transcriptOf(loose.sessionId);
      fs.appendFileSync(path, line('assistant', 'Running touch x now.', { sid: loose.sessionId, ts: ask.since - 1000 }));
      await until(() => w.repo.thread(loose.sessionId).some((i) => i.text === 'Running touch x now.'));
      await new Promise((r) => setTimeout(r, 100));
      expect(w.repo.ask(ask.id)?.state).toBe('open');
      fs.appendFileSync(path, line('assistant', 'Created x.', { sid: loose.sessionId, ts: ask.since + 1000 }));
      await until(() => w.repo.ask(ask.id)?.state === 'answered-in-terminal');
    });

    test('an ask from a readable screen stays open on a new agent entry', async () => {
      w.setScreen('permission');
      w.core.hookEvent({ event: 'notification', sessionId: SID, message: 'Claude needs your permission to use Bash', cwd: '', env: {}, tty: null });
      const ask = await until(() => openAsks().find((a) => a.kind === 'permission'), 1000);
      w.say('Still waiting on that command.', ask.since + 1000);
      await until(() => thread().some((i) => i.text === 'Still waiting on that command.'));
      await new Promise((r) => setTimeout(r, 100));
      expect(w.repo.ask(ask.id)?.state).toBe('open');
    });
  });

  test('a notification hook about permission adds no second ask when the screen shows the prompt', async () => {
    w.setScreen('permission');
    w.core.hookEvent({ event: 'notification', sessionId: SID, message: 'Claude needs your permission to use Bash', cwd: '', env: {}, tty: null });
    const ask = await until(() => openAsks().find((a) => a.kind === 'permission'), 1000);
    expect(ask).toMatchObject({ question: 'Do you want to proceed?', context: 'Bash command\nCreate empty file x\ntouch x' });
    await new Promise((r) => setTimeout(r, 100));
    expect(openAsks().filter((a) => a.kind === 'permission')).toHaveLength(1);
  });

  test('the thread is never held back by the model, and a model yes raises an ask a moment later (Ruling 16)', async () => {
    let answer!: (v: { isAsk: boolean; blocked: boolean; options: string[] }) => void;
    w.model.classify = () => new Promise((r) => (answer = r));
    w.say('The staging deploy needs a hostname from you.');
    await until(() => thread().some((i) => i.text.startsWith('The staging deploy')));
    expect(openAsks()).toEqual([]);
    answer({ isAsk: true, blocked: true, options: [] });
    const ask = await until(() => openAsks()[0]);
    expect(ask).toMatchObject({ kind: 'text', blocked: true });
  });

  test('reminders: an open ask waiting 31 minutes fires one reminder, then none until 30 more minutes', async () => {
    const t0 = w.clock.t;
    w.say(MAILPIT, t0);
    const [ask] = await until(() => (openAsks().length === 1 ? openAsks() : null));
    const reminders = () => w.notes.filter((n) => n.event === 'reminder');
    w.clock.t = t0 + 31 * 60_000;
    await until(() => reminders().length === 1);
    expect(reminders()[0]).toMatchObject({ askId: ask.id, sessionId: SID });
    w.clock.t = t0 + 50 * 60_000;
    await new Promise((r) => setTimeout(r, 100));
    expect(reminders()).toHaveLength(1);
    w.clock.t = t0 + 62 * 60_000;
    await until(() => reminders().length === 2);
  });

  test('reminders: no burst after restart; existing asks get their reminder clocks seeded with now()', async () => {
    await w.core.stop();
    const twoHoursAgo = w.clock.t - 2 * 60 * 60_000;
    // Store an ask raised 2 hours ago directly in the repo before restarting Core
    w.repo.upsertAsk({
      id: 'old-ask-1',
      sessionId: SID,
      machine: 'local',
      kind: 'text',
      itemId: randomUUID(),
      question: 'Should I use port 8080 or 9000?',
      context: '',
      options: ['8080', '9000'],
      blocked: false,
      since: twoHoursAgo,
      state: 'open',
      answerItemId: null
    });
    const startTime = w.clock.t;
    await w.core.start();
    await until(() => session());
    const reminders = () => w.notes.filter((n) => n.event === 'reminder');
    // Advance 1 minute: no reminder should fire
    w.clock.t = startTime + 60_000;
    await new Promise((r) => setTimeout(r, 100));
    expect(reminders()).toHaveLength(0);
    // Advance to 31 minutes after start: exactly one reminder fires
    w.clock.t = startTime + 31 * 60_000;
    await until(() => reminders().length === 1);
    expect(reminders()[0]).toMatchObject({ event: 'reminder', askId: 'old-ask-1' });
  });

  test('start re-reads an open text ask stored with its code dropped and its context run together', async () => {
    await w.core.stop();
    const text = 'Mermaid needs its CLI.\n\n- **Package:** `@mermaid-js/mermaid-cli`\n- **Browser:** a headless Chromium.\n\nShould I go ahead with `brew install mermaid-cli`?';
    const itemId = randomUUID();
    w.repo.addItems([{ id: itemId, sessionId: SID, kind: 'agent', ts: w.clock.t - 1000, text }]);
    const old = { sessionId: SID, machine: 'local', kind: 'text' as const, itemId, options: [], blocked: true, since: w.clock.t - 1000, state: 'open' as const, answerItemId: null, closedAt: null };
    // What the earlier detector stored: the code span gone from the question, the context on one line
    w.repo.upsertAsk({ ...old, id: 'old-text', question: 'Should I go ahead with ?', context: text.replace(/\s+/g, ' ') });
    // A model ask (the whole message as its question) and a closed one are left as they are
    w.repo.upsertAsk({ ...old, id: 'old-model', question: 'Anything at all', context: '' });
    w.repo.upsertAsk({ ...old, id: 'old-closed', question: 'Should I go ahead with ?', context: 'x', state: 'handled', closedAt: w.clock.t });
    await w.core.start();
    expect(w.repo.ask('old-text')).toMatchObject({
      question: 'Should I go ahead with `brew install mermaid-cli`?',
      context: 'Mermaid needs its CLI.\n\n- **Package:** `@mermaid-js/mermaid-cli`\n- **Browser:** a headless Chromium.'
    });
    expect(w.repo.ask('old-model')).toMatchObject({ question: 'Anything at all', context: '' });
    expect(w.repo.ask('old-closed')).toMatchObject({ question: 'Should I go ahead with ?', context: 'x' });
  });

  test('start prunes sessions inactive longer than retentionDays (spec 6.6), and imports only into an empty store', async () => {
    await w.core.stop();
    w.repo.upsertSession({ ...session()!, lastActivity: w.clock.t - 400 * 86_400_000 });
    fs.writeFileSync(w.transcriptOf(randomUUID()), line('assistant', 'Not imported: the store has sessions'));
    await w.core.start();
    expect(thread()).toEqual([]);
    expect(w.core.snapshot().sessions).toHaveLength(1);
  });

  test('the local model is warmed at start and when the model settings change, not on other changes', async () => {
    expect(w.model.warms).toBeGreaterThanOrEqual(1);
    const at = w.model.warms;
    await w.core.api.updateSettings({ retentionDays: 30 });
    expect(w.model.warms).toBe(at);
    await w.core.api.updateSettings({ classifier: { provider: 'ollama', model: 'qwen3' } });
    expect(w.model.warms).toBe(at + 1);
  });

  test('a changed retentionDays is the one the next prune uses', async () => {
    await w.core.api.updateSettings({ retentionDays: 30 });
    await w.core.stop();
    w.repo.upsertSession({ ...session()!, lastActivity: w.clock.t - 40 * 86_400_000 }); // kept by the default 365
    await w.core.start();
    expect(thread()).toEqual([]);
  });

  // Final review Important 10: quitting during the first-launch import leaves the rest to the next start.
  test('an interrupted first-launch import is finished at the next start, and the flag is set only when it completes', async () => {
    expect(w.repo.settings().imported).toBe(true);
    await w.core.stop();
    w.repo.updateSettings({ imported: false }); // as if the app quit mid-import: sessions stored, no flag
    const later = randomUUID();
    fs.writeFileSync(w.transcriptOf(later), line('assistant', 'Imported on the second start', { sid: later }));
    await w.core.start();
    expect(w.repo.thread(later).map((i) => i.text)).toEqual(['Imported on the second start']);
    expect(w.repo.settings().imported).toBe(true);
  });

  // Spec 5.4: preferences live in settings.json, app state in the database; the snapshot shows both.
  test('updateSettings writes preferences to settings.json and app state to the database', async () => {
    const file = path.join(tmp, 'User', 'settings.json');
    await w.core.api.updateSettings({ notify: { soundsOn: false }, classifier: { setupDismissed: true }, hooksOffered: true, home: { view: 'home' }, homeSeenAt: 7_000 });
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ 'notify.soundsOn': false, 'home.view': 'home' });
    expect(w.repo.settings()).toMatchObject({ hooksOffered: true, classifier: { setupDismissed: true }, homeSeenAt: 7_000 });
    const s = w.core.snapshot();
    expect(s.settings.notify.soundsOn).toBe(false);
    expect(s.settings.hooksOffered).toBe(true);
    expect(s.settings.classifier).toEqual({ setupDismissed: true }); // no provider named, and no automatic choice in this world
    expect(s.settings).not.toHaveProperty('preferencesMoved');
    expect(s.configProblems).toEqual([]);

    // A broken file: the call still settles, the app state is still saved, and the snapshot says what's wrong.
    fs.writeFileSync(file, '{ "notify.soundsOn": false,, }');
    await w.core.api.updateSettings({ retentionDays: 30, imported: true });
    expect(fs.readFileSync(file, 'utf8')).toBe('{ "notify.soundsOn": false,, }');
    expect(w.repo.settings().imported).toBe(true);
    expect(w.core.snapshot().settings.notify.soundsOn).toBe(false);
    expect(w.core.snapshot().configProblems[0].message).toMatch(/^settings\.json has an error on line 1/);
  });

  // Spec 6.4.1: with no provider in settings.json, the automatic choice is in force and the Snapshot says why;
  // a provider the user picked is never replaced.
  test('the automatic provider fills in an unset one, with its reason, and never an explicit choice', async () => {
    await w.core.stop();
    w = makeWorld({ auto: { provider: 'gateway', why: 'an OpenAI-compatible gateway is set up' } });
    const c = w.core;
    expect(c.snapshot().settings.classifier.provider).toBe('gateway');
    expect(c.snapshot().classifierAuto).toBe('an OpenAI-compatible gateway is set up');
    await c.api.updateSettings({ classifier: { provider: 'off' } });
    expect(c.snapshot().settings.classifier.provider).toBe('off');
    expect(c.snapshot().classifierAuto).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(path.join(tmp, 'User', 'settings.json'), 'utf8'))['classifier.provider']).toBe('off');
  });

  // Spec 6.4.1: API keys go to Secrets, never settings.json; the Snapshot says only which are saved.
  test('setSecret and clearSecret save and remove a key, and the Snapshot never carries it', async () => {
    await w.core.api.setSecret('gateway', 'sk-live-abc');
    const s = w.core.snapshot();
    expect(s.secrets).toEqual({ bedrock: false, gateway: true });
    expect(JSON.stringify(s)).not.toContain('sk-live-abc');
    expect(fs.existsSync(path.join(tmp, 'User', 'settings.json')) ? fs.readFileSync(path.join(tmp, 'User', 'settings.json'), 'utf8') : '').not.toContain('sk-live-abc');
    await expect(w.core.api.setSecret('gateway', '')).rejects.toThrow();
    await w.core.api.clearSecret('gateway');
    expect(w.core.snapshot().secrets).toEqual({ bedrock: false, gateway: false });
  });

  // Spec 5.4: keybindings.json is layered over the defaults; a broken file keeps the last good list, with a notice.
  test('addKeybinding writes keybindings.json, getKeybindings serves it, and a broken file keeps the last good list', async () => {
    const file = path.join(tmp, 'User', 'keybindings.json');
    await w.core.api.addKeybinding({ key: 'cmd+shift+l', command: 'app.focus', when: 'evil' } as never);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual([{ key: 'cmd+shift+l', command: 'app.focus' }]);
    expect((await w.core.api.getKeybindings()).at(-1)).toEqual({ key: 'cmd+shift+l', command: 'app.focus' });
    await expect(w.core.api.addKeybinding({ key: 3 } as never)).rejects.toThrow('needs a key and a command');

    fs.writeFileSync(file, '[ { "key": "cmd+j" "command": "x" } ]');
    w.core.keybindingsChanged();
    expect((await w.core.api.getKeybindings()).at(-1)).toEqual({ key: 'cmd+shift+l', command: 'app.focus' });
    expect(w.core.snapshot().configProblems.map((p) => p.message)).toEqual([expect.stringMatching(/^keybindings\.json has an error on line 1/)]);
    await expect(w.core.api.addKeybinding({ key: 'cmd+k', command: 'app.focus' })).rejects.toThrow(/line 1/);
  });

  // All settings' JSON view: the whole file in and out, with its schema, through writeSettingsFile (a backup first,
  // and a conflict when the file changed since it was read). Bad JSONC is refused and nothing is written.
  test('readConfigFile and writeConfigFile serve and save settings.json and keybindings.json whole', async () => {
    const sFile = path.join(tmp, 'User', 'settings.json'), kFile = path.join(tmp, 'User', 'keybindings.json');
    const s0 = await w.core.api.readConfigFile('settings');
    expect(s0).toMatchObject({ text: '{\n}\n', hash: null, schema: { $id: 'https://json.schemastore.org/switchboard-settings.json' } });
    const k = await w.core.api.readConfigFile('keybindings');
    expect(k).toMatchObject({ text: '[\n]\n', hash: null });
    expect((k.schema as { items: { properties: { command: { enum: string[] } } } }).items.properties.command.enum).toContain('settings.openJson');

    const text = '{\n  // quiet, please\n  "notify.soundsOn": false,\n}\n';
    const hash = await w.core.api.writeConfigFile('settings', text, null);
    expect(fs.readFileSync(sFile, 'utf8')).toBe(text);
    expect(w.core.snapshot().settings.notify.soundsOn).toBe(false);
    expect(await w.core.api.readConfigFile('settings')).toMatchObject({ text, hash });

    await expect(w.core.api.writeConfigFile('settings', '{ "notify.soundsOn": }', hash)).rejects.toThrow(/line 1.*Nothing was saved/);
    await expect(w.core.api.writeConfigFile('settings', '[]', hash)).rejects.toThrow(/should hold an object/);
    await expect(w.core.api.writeConfigFile('settings', 3 as never, hash)).rejects.toThrow();
    // Saved from a stale read: refused, so a change made meanwhile isn't lost.
    await expect(w.core.api.writeConfigFile('settings', '{}', null)).rejects.toThrow('settings.json changed on disk');
    expect(fs.readFileSync(sFile, 'utf8')).toBe(text);

    // The second save backs up the first, under <backups>/switchboard/.
    await w.core.api.writeConfigFile('settings', '{ "notify.soundsOn": true }', hash);
    const backups = fs.readdirSync(path.join(tmp, 'backups', 'switchboard'), { recursive: true }).map(String).filter((f) => f.endsWith('.bak'));
    expect(backups).toEqual([expect.stringMatching(/settings\.json\..*\.bak$/)]);
    expect(w.core.snapshot().settings.notify.soundsOn).toBe(true);

    await w.core.api.writeConfigFile('keybindings', '[{ "key": "cmd+j", "command": "app.showCommands" }]', null);
    expect((await w.core.api.getKeybindings()).at(-1)).toEqual({ key: 'cmd+j', command: 'app.showCommands' });
    await expect(w.core.api.writeConfigFile('keybindings', '{}', null)).rejects.toThrow(/should hold a list/);
    expect(fs.readFileSync(kFile, 'utf8')).toBe('[{ "key": "cmd+j", "command": "app.showCommands" }]');
  });

  test('snapshot classifierStatus follows classifier.status()', () => {
    expect(w.core.snapshot().classifierStatus).toBe('model');
    w.model.status = 'rules-only';
    expect(w.core.snapshot().classifierStatus).toBe('rules-only');
  });

  test('markSeen raises seenAt and stores it, and never lowers it; getFeed reads the repo', async () => {
    const seen = () => w.repo.listSessions().find((s) => s.id === SID)?.seenAt;
    const before = session()!.seenAt ?? session()!.lastActivity;
    await w.core.api.markSeen(SID, before + 1_000);
    expect(seen()).toBe(before + 1_000);
    await w.core.api.markSeen(SID, 5);
    expect(seen()).toBe(before + 1_000);
    w.repo.addItems([{ id: 'feed-1', sessionId: SID, kind: 'receipt', ts: 1, text: 'Typed into demo:1' }]);
    expect((await w.core.api.getFeed(0)).map((e) => e.item.id)).toContain('feed-1');
  });

  test('setMuted persists, and a muted session\'s notify request decides to badge', async () => {
    await w.core.api.setMuted(SID, true);
    expect(w.repo.listSessions().find((s) => s.id === SID)?.muted).toBe(true);
    await new Promise((r) => setTimeout(r, 60)); // a few polls must not undo it
    expect(session()?.muted).toBe(true);
    let delivery: Delivery | undefined;
    // T20 wiring: muted comes from the session in snapshot(), read when the request arrives
    w.core.on('notify', (n) => {
      const muted = w.core.snapshot().sessions.find((s) => s.id === n.sessionId)?.muted ?? false;
      delivery = decide(n.event, { muted, settings: DEFAULT_SETTINGS, now: new Date('2026-11-19T12:00:00') });
    });
    w.say(MAILPIT);
    const n = await until(() => w.notes[0]);
    expect(n.event).toBe('went-ahead');
    expect(delivery).toBe('badge');
  });

  test('api.setViewing is core.setViewing (Ruling 26): a viewed session gets no update panel', async () => {
    await w.core.api.setViewing(SID);
    await w.core.api.send(SID, 'give me an update');
    w.type('give me an update'); // the echo: its reply is the next agent line (ask-for-status spec 8.4)
    w.say('Pass 3 is done.');
    await until(() => thread().some((i) => i.text === 'Pass 3 is done.'));
    await new Promise((r) => setTimeout(r, 50));
    expect(w.notes.filter((n) => n.event === 'update')).toEqual([]);
  });

  test('focusTerminal runs the focus commands from the last hook env and tty, tmux on the session machine', async () => {
    w.core.hookEvent({ event: 'notification', sessionId: SID, message: '', cwd: '', env: { TMUX_PANE: '%0', __CFBundleIdentifier: 'com.microsoft.VSCode' }, tty: '/dev/ttys004' });
    w.calls.length = 0;
    await w.core.api.focusTerminal(SID);
    expect(w.calls).toContainEqual(['tmux', 'select-window', '-t', '%0', ';', 'select-pane', '-t', '%0']);
    expect(w.calls).toContainEqual(['open', '-b', 'com.microsoft.VSCode']);
  });

  test('focusTerminal with no hook env still selects the tmux pane it replies to', async () => {
    w.calls.length = 0;
    await w.core.api.focusTerminal(SID);
    expect(w.calls).toContainEqual(['tmux', 'select-window', '-t', '%0', ';', 'select-pane', '-t', '%0']);
    await w.core.api.focusTerminal('nobody'); // unknown session: nothing, no throw
  });

  describe('Show in terminal opens a window for a live session no terminal shows (spec 6.9)', () => {
    const osa = () => w.calls.filter((c) => c[0] === 'osascript');
    const ATTACH = "tmux 'attach-session' '-t' '=pa-fx' ';' 'select-window' '-t' '%0' ';' 'select-pane' '-t' '%0'";

    test('no tmux client on its session: iTerm (auto, installed) opens attached to it, and nothing is focused', async () => {
      w.tmuxSession.reply = '0 pa-fx';
      w.calls.length = 0;
      await w.core.api.focusTerminal(SID);
      expect(osa()).toHaveLength(1);
      expect(osa()[0][2]).toContain('tell application "iTerm2"');
      expect(osa()[0][3]).toBe(ATTACH);
      expect(w.calls.some((c) => c.includes('select-window') && c[0] === 'tmux')).toBe(false);
    });

    test('auto without iTerm, and an explicit terminal.app, pick Terminal', async () => {
      w.tmuxSession.reply = '0 pa-fx';
      w.iterm.installed = false;
      w.calls.length = 0;
      await w.core.api.focusTerminal(SID);
      expect(osa()[0][2]).toContain('tell application "Terminal"');
      w.iterm.installed = true;
      await w.core.api.updateSettings({ terminal: { app: 'terminal' } });
      w.calls.length = 0;
      await w.core.api.focusTerminal(SID);
      expect(osa()[0][2]).toContain('tell application "Terminal"');
      w.iterm.installed = false;
      await w.core.api.updateSettings({ terminal: { app: 'iterm' } });
      w.calls.length = 0;
      await w.core.api.focusTerminal(SID);
      expect(osa()[0][2]).toContain('tell application "iTerm2"');
    });

    test('auto without iTerm picks Ghostty when installed; an explicit ghostty wins', async () => {
      w.tmuxSession.reply = '0 pa-fx';
      w.iterm.installed = false;
      w.iterm.ghostty = true;
      w.calls.length = 0;
      await w.core.api.focusTerminal(SID);
      expect(osa()[0][2]).toContain('tell application "Ghostty"');
      expect(osa()[0][3]).toBe(ATTACH);
      w.iterm.installed = true;
      w.iterm.ghostty = false;
      await w.core.api.updateSettings({ terminal: { app: 'ghostty' } });
      w.calls.length = 0;
      await w.core.api.focusTerminal(SID);
      expect(osa()[0][2]).toContain('tell application "Ghostty"');
    });

    test('a client already attached: focus as before, no new window', async () => {
      w.tmuxSession.reply = '1 pa-fx';
      w.calls.length = 0;
      await w.core.api.focusTerminal(SID);
      expect(osa()).toEqual([]);
      expect(w.calls).toContainEqual(['tmux', 'select-window', '-t', '%0', ';', 'select-pane', '-t', '%0']);
    });

    test('an ended session never opens a window', async () => {
      w.tmuxSession.reply = '0 pa-fx';
      w.agents.length = 0;
      await until(() => session()?.status === 'ended');
      w.calls.length = 0;
      await w.core.api.focusTerminal(SID);
      expect(osa()).toEqual([]);
    });
  });

  test('NotifyRequest has exactly the brief fields, and the rules title (notification rules spec 2)', async () => {
    w.say(MAILPIT);
    const n = await until(() => w.notes[0]);
    expect(Object.keys(n).sort()).toEqual(['askId', 'body', 'event', 'heading', 'options', 'sessionId', 'title']);
  });

  test('a session that leaves claude agents --json is kept as ended', async () => {
    w.agents.length = 0;
    await until(() => session()?.status === 'ended');
    expect(w.repo.listSessions().find((s) => s.id === SID)?.status).toBe('ended');
  });

  describe('closing question prompts (Ruling 20)', () => {
    test('the tool_result for an AskUserQuestion closes its question-prompt ask as answered-in-terminal', async () => {
      const p = prompt();
      fs.appendFileSync(w.transcriptOf(SID), p.ask);
      const ask = await until(() => openAsks().find((a) => a.kind === 'question-prompt'));
      expect(ask).toMatchObject({ question: 'Which color do you pick: red, green or blue?', options: ['Red', 'Green', 'Blue'], blocked: true });
      fs.appendFileSync(w.transcriptOf(SID), p.result);
      await until(() => w.repo.ask(ask.id)?.state === 'answered-in-terminal');
      expect(openAsks()).toEqual([]);
    });

    test('a tool_result for some other tool use leaves the prompt open', async () => {
      const p = prompt();
      fs.appendFileSync(w.transcriptOf(SID), p.ask);
      const ask = await until(() => openAsks().find((a) => a.kind === 'question-prompt'));
      fs.appendFileSync(w.transcriptOf(SID), p.result.replace(p.toolUseId, 'toolu_other') + line('assistant', 'Still here.'));
      await until(() => thread().some((i) => i.text === 'Still here.'));
      await new Promise((r) => setTimeout(r, 50));
      expect(w.repo.ask(ask.id)).toMatchObject({ state: 'open' });
    });

    test('a prompt answered from the app stays answered when its tool_result arrives', async () => {
      const p = prompt();
      fs.appendFileSync(w.transcriptOf(SID), p.ask);
      const ask = await until(() => openAsks().find((a) => a.kind === 'question-prompt'));
      w.setScreen('ask-menu');
      w.afterKeys('idle');
      const r = await w.core.api.answerOption(ask.id, 1);
      expect(r).toMatchObject({ ok: true, receipt: expect.stringMatching(/^Answered — the prompt closed and Claude carried on\./) });
      expect(w.repo.ask(ask.id)).toMatchObject({ state: 'answered' });
      fs.appendFileSync(w.transcriptOf(SID), p.result + line('assistant', 'You picked green.'));
      await until(() => thread().some((i) => i.text === 'You picked green.'));
      await new Promise((r) => setTimeout(r, 50));
      expect(w.repo.ask(ask.id)).toMatchObject({ state: 'answered' });
    });
  });

  describe('multi-question prompts (final review C2)', () => {
    // The fixture's AskUserQuestion call with a second question added: the terminal shows one at a time.
    function twoQuestions(): string {
      const a = JSON.parse(prompt().ask);
      a.message.content[0].input.questions.push({
        question: 'Which size do you want?', header: 'Size', multiSelect: false,
        options: [{ label: 'Small', description: 'Pick small' }, { label: 'Large', description: 'Pick large' }]
      });
      return JSON.stringify(a) + '\n';
    }

    test('offer no quick answers, in the snapshot or the panel, and answerOption types nothing', async () => {
      fs.appendFileSync(w.transcriptOf(SID), twoQuestions());
      const asks = await until(() => (openAsks().filter((a) => a.kind === 'question-prompt').length === 2 ? openAsks() : null));
      expect(asks.map((a) => [a.question, a.options])).toEqual([
        ['Which color do you pick: red, green or blue?', []],
        ['Which size do you want?', []]
      ]);
      await until(() => w.notes.filter((n) => n.askId).length === 2);
      expect(w.notes.filter((n) => n.askId).map((n) => n.options)).toEqual([[], []]);
      w.setScreen('ask-menu');
      const sent = w.calls.length;
      expect(await w.core.api.answerOption(asks[0].id, 0)).toMatchObject({ ok: false });
      expect(w.calls.slice(sent).filter((c) => c.includes('send-keys'))).toEqual([]);
    });

    test('a single-question prompt still offers its options', async () => {
      fs.appendFileSync(w.transcriptOf(SID), prompt().ask);
      const ask = await until(() => openAsks().find((a) => a.kind === 'question-prompt'));
      expect(ask.options).toEqual(['Red', 'Green', 'Blue']);
      expect((await until(() => w.notes.find((n) => n.askId === ask.id))).options).toEqual(['Red', 'Green', 'Blue']);
    });
  });

  describe('catch-up reads (Ruling 21)', () => {
    test('a session found at runtime: asks over 48 h old come in handled, catch-up asks never notify, new ones do', async () => {
      const sid = randomUUID();
      const t = w.clock.t;
      const HOUR = 3_600_000;
      fs.writeFileSync(
        w.transcriptOf(sid),
        line('user', 'set up the uploads', { sid, ts: t - 73 * HOUR }) +
          line('assistant', 'Should the upload size limit be 10 MB or 25 MB?', { sid, ts: t - 72 * HOUR }) +
          line('assistant', 'Which SMTP port should it use locally, 1025 or 2525?', { sid, ts: t - HOUR })
      );
      w.agents.push({ ...AGENT, sessionId: sid, name: 'old-news', pid: 4545 });
      const [old, recent] = await until(() => (w.asksOf(sid).length === 2 ? w.asksOf(sid) : null));
      expect(old).toMatchObject({ since: t - 72 * HOUR, state: 'handled' });
      expect(recent).toMatchObject({ since: t - HOUR, state: 'open' });
      expect(w.core.snapshot().asks.map((a) => a.id)).toContain(recent.id);
      await new Promise((r) => setTimeout(r, 150)); // several polls, so a reminder would have fired by now
      expect(w.notes.filter((n) => n.sessionId === sid)).toEqual([]);

      fs.appendFileSync(w.transcriptOf(sid), line('assistant', 'Which region should the bucket go in, us-east-1 or eu-west-1?', { sid, ts: Date.now() }));
      const fresh = await until(() => w.asksOf(sid)[2]);
      expect(fresh).toMatchObject({ state: 'open' });
      await until(() => w.notes.find((n) => n.askId === fresh.id));
      expect(w.notes.filter((n) => n.sessionId === sid).map((n) => n.askId)).toEqual([fresh.id]);
    });
  });

  describe('core navigation (T21b)', () => {
    test('after launching a session, Core remembers it for 30s and emits navigate when discovery finds it', async () => {
      const navigations: { sessionId: string }[] = [];
      w.core.on('navigate', (n) => navigations.push(n));

      // Launch a session
      const form = { machine: 'local' as const, where: 'tmux' as const, name: 'my-new-session', dir: '~/test', prompt: null };
      const result = await w.core.api.launch(form);
      expect(result).toMatchObject({ ok: true });

      // Discovery finds it within 30s
      const sid = randomUUID();
      fs.writeFileSync(w.transcriptOf(sid), line('user', 'start', { sid }));
      w.agents.push({ ...AGENT, sessionId: sid, name: 'my-new-session', pid: 5000 });

      // Wait for navigation event
      await until(() => navigations.length > 0);
      expect(navigations[0]).toEqual({ sessionId: sid });
    });

    test('after 30 seconds, expired launches do not trigger navigation', async () => {
      const navigations: { sessionId: string }[] = [];
      w.core.on('navigate', (n) => navigations.push(n));

      // Launch a session
      const form = { machine: 'local' as const, where: 'tmux' as const, name: 'expired-session', dir: '~/test', prompt: null };
      await w.core.api.launch(form);

      // Advance clock past 30s
      w.clock.t += 31_000;

      // Discovery finds the session after expiry
      const sid = randomUUID();
      fs.writeFileSync(w.transcriptOf(sid), line('user', 'start', { sid }));
      w.agents.push({ ...AGENT, sessionId: sid, name: 'expired-session', pid: 5001 });

      // Wait for session to be discovered
      await until(() => w.core.snapshot().sessions.find((s) => s.id === sid));

      // No navigation should have occurred
      await new Promise((r) => setTimeout(r, 100));
      expect(navigations).toEqual([]);
    });

    test('cleanup removes expired launches from the map', async () => {
      const navigations: { sessionId: string }[] = [];
      w.core.on('navigate', (n) => navigations.push(n));

      // Launch two sessions
      const form1 = { machine: 'local' as const, where: 'tmux' as const, name: 'session-one', dir: '~/test', prompt: null };
      const form2 = { machine: 'local' as const, where: 'tmux' as const, name: 'session-two', dir: '~/test', prompt: null };
      await w.core.api.launch(form1);

      // Advance clock 15s
      w.clock.t += 15_000;
      await w.core.api.launch(form2);

      // Advance clock another 20s (session-one is now expired at 35s, session-two at 20s)
      w.clock.t += 20_000;

      // Discovery finds session-two (still valid)
      const sid2 = randomUUID();
      fs.writeFileSync(w.transcriptOf(sid2), line('user', 'start', { sid: sid2 }));
      w.agents.push({ ...AGENT, sessionId: sid2, name: 'session-two', pid: 5002 });

      // Navigation should occur for session-two
      await until(() => navigations.length > 0);
      expect(navigations[0]).toEqual({ sessionId: sid2 });

      // Now discovery finds session-one (expired)
      const sid1 = randomUUID();
      fs.writeFileSync(w.transcriptOf(sid1), line('user', 'start', { sid: sid1 }));
      w.agents.push({ ...AGENT, sessionId: sid1, name: 'session-one', pid: 5003 });

      // Wait for session to be discovered
      await until(() => w.core.snapshot().sessions.find((s) => s.id === sid1));

      // No additional navigation should occur
      await new Promise((r) => setTimeout(r, 100));
      expect(navigations).toHaveLength(1);
    });

    test('each launched session is tracked independently by machine and name', async () => {
      const navigations: { sessionId: string }[] = [];
      w.core.on('navigate', (n) => navigations.push(n));

      // Launch a session
      const form = { machine: 'local' as const, where: 'tmux' as const, name: 'unique-name', dir: '~/test', prompt: null };
      await w.core.api.launch(form);

      // Discovery finds a different session with same name
      const sid1 = randomUUID();
      fs.writeFileSync(w.transcriptOf(sid1), line('user', 'start', { sid: sid1 }));
      w.agents.push({ ...AGENT, sessionId: sid1, name: 'unique-name', pid: 5004 });

      // Navigation should occur once
      await until(() => navigations.length > 0);
      expect(navigations[0]).toEqual({ sessionId: sid1 });

      // Discovery finds another session with the same name
      const sid2 = randomUUID();
      fs.writeFileSync(w.transcriptOf(sid2), line('user', 'start', { sid: sid2 }));
      w.agents.push({ ...AGENT, sessionId: sid2, name: 'unique-name', pid: 5005 });

      // No additional navigation (launch was consumed)
      await until(() => w.core.snapshot().sessions.find((s) => s.id === sid2));
      await new Promise((r) => setTimeout(r, 100));
      expect(navigations).toHaveLength(1);
    });

    test('slug is applied to session name when checking for matches', async () => {
      const navigations: { sessionId: string }[] = [];
      w.core.on('navigate', (n) => navigations.push(n));

      // Launch with a name that will be slugified
      const form = { machine: 'local' as const, where: 'tmux' as const, name: 'My Test Session!!', dir: '~/test', prompt: null };
      await w.core.api.launch(form);

      // Discovery finds it with the finalSlug name (trailing dashes removed)
      const sid = randomUUID();
      fs.writeFileSync(w.transcriptOf(sid), line('user', 'start', { sid }));
      w.agents.push({ ...AGENT, sessionId: sid, name: 'my-test-session', pid: 5006 });

      // Navigation should occur
      await until(() => navigations.length > 0);
      expect(navigations[0]).toEqual({ sessionId: sid });
    });
  });

  // Task 22b: bounded snapshot (ruling 31)
  describe('reviews (spec 6.4, 6.7)', () => {
    const RID = 'f09470c6fea1a3bb';

    test('a listening review for a live session is a blocked ask, notified, with a card in its thread', async () => {
      w.lavish.list = fx('lavish-list.txt').replace(',1,none', ',0,agent-listener');
      const ask = await until(() => openAsks().find((a) => a.kind === 'review'));
      expect(ask).toMatchObject({ sessionId: SID, blocked: true, options: [] });
      await until(() => w.notes.some((n) => n.askId === ask.id));
      expect(w.notes.find((n) => n.askId === ask.id)).toMatchObject({ event: 'blocked', title: 'pa-fx-tmux' });
      expect(w.core.snapshot().reviews).toMatchObject([{ id: RID, sessionId: SID, listening: true }]);
      expect(thread().find((i) => i.kind === 'review')).toMatchObject({ reviewId: RID });
      expect(await w.core.api.reviewUrl(RID)).toBe('http://127.0.0.1:4387/session/f09470c6fea1a3bb');
    });

    test('relayNotes types the notes into the session as one message, with a receipt', async () => {
      w.lavish.list = fx('lavish-list.txt');
      w.lavish.poll = fx('lavish-poll.txt');
      await until(() => w.core.snapshot().reviews.find((r) => r.sessionId === SID));
      const r = await w.core.api.relayNotes(RID);
      expect(r).toMatchObject({ ok: true });
      expect(w.inputs).toEqual(['My 1 notes on the review "review":\n1. pa-fx scratch note: please pick option B']);
      expect(thread().some((i) => i.kind === 'receipt')).toBe(true);
    });

    test('unknown reviews are held, and endReview drops the review', async () => {
      expect(await w.core.api.relayNotes('nope')).toMatchObject({ ok: false, held: 'error' });
      expect(await w.core.api.relaunchForReview('nope')).toMatchObject({ ok: false, held: 'error' });
      w.lavish.list = fx('lavish-list.txt');
      await until(() => w.core.snapshot().reviews.length);
      await w.core.api.endReview(RID);
      expect(w.calls).toContainEqual(['lavish-axi', 'end', '/private/tmp/pa-fx/review.html']);
      expect(w.core.snapshot().reviews).toEqual([]);
    });
  });

  // The machine, review and screen polls ask for a Snapshot each round. One that changed nothing sent the window
  // the same Snapshot every few seconds, and each redrew the whole sidebar and home feed: the renderer sat at 100% CPU.
  test('a Snapshot goes out only when something in it changed', async () => {
    const snaps: Snapshot[] = [];
    w.core.api.onSnapshot((s) => snaps.push(s));
    await new Promise((r) => setTimeout(r, 300)); // anything the start left pending goes out
    snaps.length = 0;
    await new Promise((r) => setTimeout(r, 400)); // 16 poll rounds (pollMs 25), nothing changing
    expect(snaps).toEqual([]);
    await w.core.api.setMuted(SID, true);
    await until(() => snaps.length);
    expect(snaps).toHaveLength(1);
    expect(snaps[0]!.sessions.find((s) => s.id === SID)?.muted).toBe(true);
  });

  describe('bounded snapshot', () => {
    test('snapshot includes open asks and asks closed in last 24h, omits older closed asks', async () => {
      const t0 = Date.now();
      const DAY_MS = 86400000;

      // Create an ask and close it 25 hours ago (should be omitted)
      w.clock.t = t0 - 25 * 3600000;
      w.say('Old question?', w.clock.t);
      const oldAsk = await until(() => openAsks()[0]);
      await w.core.api.markHandled(oldAsk.id);
      await until(() => w.repo.ask(oldAsk.id)?.state === 'handled');

      // Create an ask and close it 23 hours ago (should be included)
      w.clock.t = t0 - 23 * 3600000;
      w.say('Recent question?', w.clock.t);
      const recentAsk = await until(() => openAsks().length === 1 && openAsks()[0]);
      await w.core.api.markHandled(recentAsk.id);
      await until(() => w.repo.ask(recentAsk.id)?.state === 'handled');

      // Create an open ask (should be included)
      w.clock.t = t0;
      w.say('Current question?', t0);
      const openAsk = await until(() => openAsks().length === 1 && openAsks()[0]);

      // Check snapshot
      const snap = w.core.snapshot();
      const askIds = snap.asks.map(a => a.id);
      expect(askIds).toContain(openAsk.id); // open ask included
      expect(askIds).toContain(recentAsk.id); // recent closed ask included
      expect(askIds).not.toContain(oldAsk.id); // old closed ask omitted
    });
  });

  // Task 23b (Ruling 33): after the first-launch import, recent agent messages the rules didn't flag go to the model.
  describe('background model check of imported history', () => {
    const HOUR = 3_600_000;
    const YES = 'I will hold the deploy until the bucket name is confirmed by you.';

    /** A new world whose transcript is written before start, so the first-launch import reads it. */
    async function imported(lines: (t: number) => string, opts: { modelOff?: boolean } = {}, classify?: ClassifyFn, status: 'model' | 'rules-only' = 'model'): Promise<void> {
      await w.core.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
      w = makeWorld(opts);
      if (classify) w.model.classify = classify;
      w.model.status = status;
      const t = w.clock.t;
      fs.writeFileSync(w.transcriptOf(SID), line('user', 'set up mailpit', { ts: t - 80 * HOUR }) + lines(t));
      await w.core.start();
    }

    test('a recent message the model calls an ask comes in open, without a notification; an old one is never classified', async () => {
      const seen: string[] = [];
      await imported(
        (t) => line('assistant', 'The three-day-old note about the old bucket layout.', { ts: t - 72 * HOUR }) + line('assistant', YES, { ts: t - HOUR }),
        {},
        async (text) => (seen.push(text), text === YES ? { isAsk: true, blocked: true, options: [] } : null)
      );
      const ask = await until(() => openAsks().find((a) => a.question === YES));
      expect(ask).toMatchObject({ sessionId: SID, kind: 'text', blocked: true, state: 'open', since: w.clock.t - HOUR });
      await new Promise((r) => setTimeout(r, 150)); // several polls, so a reminder would have fired by now
      expect(w.notes.filter((n) => n.askId === ask.id)).toEqual([]);
      expect(seen).toEqual([YES]);
    });

    test('a model ask the user already replied to in the terminal comes in answered there, as a live one would', async () => {
      await imported(
        (t) => line('assistant', YES, { ts: t - 2 * HOUR }) + line('user', 'the bucket is uploads-prod', { ts: t - HOUR }),
        {},
        async (text) => (text === YES ? { isAsk: true, blocked: true, options: [] } : null)
      );
      const ask = await until(() => w.core.snapshot().asks.find((a) => a.question === YES));
      expect(ask).toMatchObject({ state: 'answered-in-terminal', answerItemId: thread().find((i) => i.kind === 'user' && i.ts === w.clock.t - HOUR)?.id });
      expect(w.notes).toEqual([]);
    });

    test('at most 200 calls, newest first, never more than 2 in flight', async () => {
      const texts: string[] = [];
      let inFlight = 0, most = 0;
      await imported(
        (t) => Array.from({ length: 250 }, (_, i) => line('assistant', `Step ${i} of the migration finished cleanly.`, { ts: t - (i + 1) * 60_000 })).join(''),
        {},
        async (text) => {
          inFlight++;
          most = Math.max(most, inFlight);
          await new Promise((r) => setTimeout(r, 1));
          inFlight--;
          texts.push(text);
          return null;
        }
      );
      await until(() => texts.length === 200, 10_000);
      await new Promise((r) => setTimeout(r, 100));
      expect(texts.length).toBe(200);
      expect(most).toBeLessThanOrEqual(2);
      expect(new Set(texts.slice(0, 2))).toEqual(new Set(['Step 0 of the migration finished cleanly.', 'Step 1 of the migration finished cleanly.']));
    }, 15_000);

    // With no model at the end of the import (no local model yet, say), the check waits for one in the same run.
    test('waits while ask detection is rules only, then runs once the classifier becomes available', async () => {
      const seen: string[] = [];
      await imported(
        (t) => line('assistant', YES, { ts: t - HOUR }),
        {},
        async (text) => (seen.push(text), { isAsk: true, blocked: true, options: [] }),
        'rules-only'
      );
      await new Promise((r) => setTimeout(r, 150)); // several polls
      expect(seen).toEqual([]);
      w.model.status = 'model'; // a local model is set up, or the Haiku fallback answered
      const ask = await until(() => openAsks().find((a) => a.question === YES));
      expect(ask).toMatchObject({ sessionId: SID, state: 'open' });
      await new Promise((r) => setTimeout(r, 150));
      expect(seen).toEqual([YES]); // once
    });

    test('a call that fails pauses the check; it picks up where it stopped, that message included, when the model is back', async () => {
      const seen: string[] = [];
      let down = true;
      await imported(
        (t) => Array.from({ length: 6 }, (_, i) => line('assistant', `Step ${i} of the migration finished cleanly.`, { ts: t - (i + 1) * 60_000 })).join(''),
        {},
        async (text) => {
          seen.push(text);
          if (down) w.model.status = 'rules-only'; // what the classifier does after a failed call
          return null;
        }
      );
      await until(() => seen.length >= 1);
      await new Promise((r) => setTimeout(r, 150));
      expect(seen.length).toBeLessThanOrEqual(2); // the two in flight when it failed
      const failed = new Set(seen);
      down = false;
      w.model.status = 'model';
      await until(() => new Set(seen).size === 6);
      await new Promise((r) => setTimeout(r, 100));
      expect(seen.length).toBe(6 + failed.size); // each message once, and the failed ones once more
    });

    test('nothing is classified when the classifier provider is off', async () => {
      let calls = 0;
      await imported((t) => line('assistant', YES, { ts: t - HOUR }), { modelOff: true }, async () => (calls++, { isAsk: true, blocked: true, options: [] }));
      await until(() => thread().some((i) => i.text === YES));
      await new Promise((r) => setTimeout(r, 100));
      expect(calls).toBe(0);
      expect(openAsks()).toEqual([]);
    });

    test('the snapshot carries import progress while the import runs, and drops it after', async () => {
      const progress: unknown[] = [];
      await w.core.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
      w = makeWorld();
      const other = randomUUID();
      fs.writeFileSync(w.transcriptOf(other), line('user', 'a second session', { sid: other }));
      w.core.api.onSnapshot((s) => progress.push(s.importing));
      await w.core.start();
      await until(() => progress.length >= 2 && progress.at(-1) === undefined);
      expect(progress).toContainEqual({ done: 1, total: 2 });
      expect(w.core.snapshot().importing).toBeUndefined();
    });
  });
  // Spec 6.11 "Removing agents", Task G5: removing is a flag in the app's own database; no file is touched.
  describe('removing agents', () => {
    /** Every file under the projects dir with its size and mtime. */
    const files = (dir: string): string[] =>
      fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile())
        .map((d) => { const p = path.join(d.parentPath, d.name); const st = fs.statSync(p); return `${p} ${st.size} ${st.mtimeMs}`; }).sort();
    const polls = () => w.calls.filter((c) => c[0] === 'claude' && c[1] === 'agents').length;

    test('trash closes open asks as handled and keeps to-dos; restore brings it back; no transcript file changes', async () => {
      const projects = path.dirname(path.dirname(w.transcriptOf(SID)));
      w.say(MAILPIT);
      const ask = await until(() => openAsks()[0]);
      const before = files(projects);
      await w.core.api.toggleTodo(ask.itemId!);
      w.clock.t += 1000;
      await w.core.api.trashSession(SID);
      expect(session()?.trashedAt).toBe(w.clock.t);
      expect(w.repo.ask(ask.id)).toMatchObject({ state: 'handled', closedAt: w.clock.t });
      expect(w.core.snapshot().todos.map((t) => t.itemId)).toEqual([ask.itemId]);
      expect(w.repo.listSessions().find((s) => s.id === SID)?.trashedAt).toBe(w.clock.t); // survives a restart
      await w.core.api.restoreSession(SID);
      expect(session()?.trashedAt ?? null).toBeNull();
      expect(w.repo.listSessions().find((s) => s.id === SID)?.trashedAt ?? null).toBeNull();
      expect(files(projects)).toEqual(before);
    });

    test('a new ask from a trashed agent brings it back, and the ask shows as usual', async () => {
      await w.core.api.trashSession(SID);
      w.say(MAILPIT);
      const ask = await until(() => openAsks()[0]);
      expect(ask.sessionId).toBe(SID);
      expect(session()?.trashedAt ?? null).toBeNull();
      await until(() => w.notes.find((n) => n.askId === ask.id));
    });

    test('a Lavish review ask from a trashed agent brings it back too, with its panel', async () => {
      await w.core.api.trashSession(SID);
      w.lavish.list = fx('lavish-list.txt').replace(',1,none', ',0,agent-listener');
      const ask = await until(() => openAsks().find((a) => a.kind === 'review'));
      expect(ask.sessionId).toBe(SID);
      await until(() => w.notes.find((n) => n.askId === ask.id));
      expect(session()?.trashedAt ?? null).toBeNull();
    });

    test('a new message without an ask leaves it in Trash', async () => {
      await w.core.api.trashSession(SID);
      w.say('All done. The tests pass.');
      await until(() => thread().some((i) => i.text === 'All done. The tests pass.'));
      await new Promise((r) => setTimeout(r, 100));
      expect(openAsks()).toEqual([]);
      expect(session()?.trashedAt).toBe(w.clock.t);
    });

    test('discovery seeing the session again does not un-trash it', async () => {
      await w.core.api.trashSession(SID);
      const n = polls();
      w.agents[0] = { ...AGENT, status: 'idle' }; // a changed session, stored again
      await until(() => polls() >= n + 3);
      expect(session()).toMatchObject({ status: 'idle', trashedAt: w.clock.t });
      expect(w.notes.filter((x) => x.event === 'turn-finished'), 'a removed agent shows no panels').toEqual([]);
      expect(w.repo.listSessions().find((s) => s.id === SID)?.trashedAt).toBe(w.clock.t);
    });
  });

  // Spec 6.11 "Archiving agents": hidden like Remove, but back as soon as anything happens; asks and panels go on as usual.
  describe('archiving agents', () => {
    const polls = () => w.calls.filter((c) => c[0] === 'claude' && c[1] === 'agents').length;
    const idle = async () => {
      w.agents[0] = { ...AGENT, status: 'idle' };
      await until(() => session()?.status === 'idle');
    };
    const archive = async () => {
      w.clock.t += 1000;
      await w.core.api.archiveSession(SID);
      expect(session()?.archivedAt).toBe(w.clock.t);
    };

    test('archive hides it, survives a restart, and stays while nothing happens; a new message brings it back', async () => {
      await idle();
      await archive();
      expect(w.repo.listSessions().find((s) => s.id === SID)?.archivedAt).toBe(w.clock.t);
      const n = polls();
      await until(() => polls() >= n + 3); // the same session, seen again
      expect(session()?.archivedAt).toBe(w.clock.t);
      w.say('All done. The tests pass.');
      await until(() => session()?.archivedAt == null);
      expect(w.repo.listSessions().find((s) => s.id === SID)?.archivedAt ?? null).toBeNull();
    });

    test('a new process (new pid) brings it back', async () => {
      await idle();
      await archive();
      w.agents[0] = { ...AGENT, status: 'idle', pid: 4747 };
      await until(() => session()?.archivedAt == null);
    });

    test('back after ending brings it back', async () => {
      await idle();
      w.agents.splice(0, 1);
      await until(() => session()?.status === 'ended');
      await archive();
      w.agents.unshift({ ...AGENT, status: 'idle' });
      await until(() => session()?.archivedAt == null);
    });

    test('going busy brings it back', async () => {
      await idle();
      await archive();
      w.agents[0] = { ...AGENT, status: 'busy' };
      await until(() => session()?.archivedAt == null);
    });

    test('a new ask brings it back, with its panel', async () => {
      await idle();
      await archive();
      w.lavish.list = fx('lavish-list.txt').replace(',1,none', ',0,agent-listener'); // an ask with no transcript activity
      const ask = await until(() => openAsks().find((a) => a.kind === 'review'));
      expect(ask.sessionId).toBe(SID);
      await until(() => w.notes.find((n) => n.askId === ask.id));
      expect(session()?.archivedAt ?? null).toBeNull();
    });

    test('archiving leaves its open asks open and its panels showing', async () => {
      w.say(MAILPIT);
      const ask = await until(() => openAsks()[0]);
      await archive();
      expect(w.repo.ask(ask.id)?.state).toBe('open');
      const n = w.notes.length;
      w.say(MAILPIT.replace('1025', '1026'));
      await until(() => w.notes.length > n);
    });

    test('Remove wins over Archive: an archived agent removed stays in Trash after new activity', async () => {
      w.say(MAILPIT);
      const ask = await until(() => openAsks()[0]);
      await archive();
      await w.core.api.trashSession(SID);
      expect(session()).toMatchObject({ trashedAt: w.clock.t, archivedAt: w.clock.t });
      expect(w.repo.ask(ask.id)?.state).toBe('handled');
      w.say('All done. The tests pass.');
      await until(() => session()?.archivedAt == null);
      expect(session()?.trashedAt).toBe(w.clock.t);
    });

    test('restore brings an archived agent back', async () => {
      await archive();
      await w.core.api.restoreSession(SID);
      expect(session()?.archivedAt ?? null).toBeNull();
    });
  });
});

describe('listClaudeSettingsFiles (spec 6.10)', () => {
  test('lists the settings*.json variants in claudeDir as paths, by name only', async () => {
    const dir = path.join(tmp, 'claude');
    fs.mkdirSync(dir);
    for (const n of ['settings.json', 'settings.local.json', 'settings.og.json', 'settings.bedrock.json', 'settings.json.bak'])
      fs.writeFileSync(path.join(dir, n), '{}');
    expect(await w.core.api.listClaudeSettingsFiles()).toEqual([path.join(dir, 'settings.bedrock.json'), path.join(dir, 'settings.og.json')]);
  });

  test('no such folder: none', async () => {
    expect(await w.core.api.listClaudeSettingsFiles()).toEqual([]);
  });
});

describe('Core: failure asks', () => {
  const ERROR = 'API Error: 529 overloaded. Retried 10 times, then stopped.';
  const fail = (ts?: number) => fs.appendFileSync(w.transcriptOf(SID), line('assistant', ERROR, { ts, apiError: true }));
  const stop = () => w.core.hookEvent({ event: 'stop', sessionId: SID, message: '', cwd: '', env: {}, tty: null });

  // Spec 6, core 1.
  test('an API error, then idle, raises one failure ask and one failed notification; a later send closes it once its echo is read', async () => {
    fail();
    await until(() => thread().some((i) => i.text === ERROR));
    stop();
    const ask = await until(() => openAsks().find((a) => a.kind === 'failure'));
    expect(ask).toMatchObject({ blocked: true, question: 'The turn stopped with an error.', context: ERROR });
    await until(() => w.notes.some((n) => n.event === 'failed'));
    expect(w.notes.filter((n) => n.askId === ask.id)).toEqual([expect.objectContaining({ event: 'failed', sessionId: SID })]);
    expect(w.notes.some((n) => n.event === 'blocked')).toBe(false);
    w.core.hookEvent({ event: 'stop', sessionId: SID, message: '', cwd: '', env: {}, tty: null }); // a second idle raises nothing more
    await new Promise((r) => setTimeout(r, 50));
    expect(openAsks().filter((a) => a.kind === 'failure')).toHaveLength(1);

    expect(await w.core.api.send(SID, 'continue')).toMatchObject({ ok: true });
    expect(w.repo.ask(ask.id)).toMatchObject({ state: 'open' });
    w.type('continue');
    const echo = await until(() => thread().find((i) => i.kind === 'user' && i.text === 'continue'));
    expect(echo).toMatchObject({ source: 'app' });
    await until(() => w.repo.ask(ask.id)?.state === 'answered');
    expect(w.repo.ask(ask.id)).toMatchObject({ answerItemId: echo.id });
  });

  test('an API error read after the session already went idle still raises one failure ask', async () => {
    w.agents[0] = { ...AGENT, status: 'idle' };
    stop();
    await until(() => w.core.snapshot().sessions.find((s) => s.id === SID)?.status === 'idle');
    await new Promise((r) => setTimeout(r, 50));
    expect(openAsks().filter((a) => a.kind === 'failure')).toHaveLength(0);
    fail();
    const ask = await until(() => openAsks().find((a) => a.kind === 'failure'));
    expect(ask).toMatchObject({ question: 'The turn stopped with an error.', context: ERROR });
    await new Promise((r) => setTimeout(r, 50));
    expect(openAsks().filter((a) => a.kind === 'failure')).toHaveLength(1);
  });

  test('a terminal line after a newer text ask closes both the text ask and the failure', async () => {
    const t = Date.now();
    fail(t);
    await until(() => thread().some((i) => i.text === ERROR));
    stop();
    const failure = await until(() => openAsks().find((a) => a.kind === 'failure'));
    w.say(MAILPIT, t + 1000);
    const text = await until(() => openAsks().find((a) => a.kind === 'text'));
    w.type('use 1025', t + 2000);
    await until(() => openAsks().length === 0);
    expect(w.repo.ask(failure.id)).toMatchObject({ state: 'answered-in-terminal' });
    expect(w.repo.ask(text.id)).toMatchObject({ state: 'answered-in-terminal' });
  });
});

// Home feed Task 3: marks on thread items, each agent's latest activity, and per-agent seenAt.
describe('Core: marks, activity and seen', () => {
  const item = (text: string) => thread().find((i) => i.text === text);
  const settle = () => new Promise((r) => setTimeout(r, 50));
  const stop = () => w.core.hookEvent({ event: 'stop', sessionId: SID, message: '', cwd: '', env: {}, tty: null });
  /** Idle in discovery too, so the next poll doesn't make it busy again. */
  const goIdle = () => {
    w.agents[0] = { ...AGENT, status: 'idle' };
    stop();
  };
  const toolUse = (ts: number) => JSON.stringify({
    parentUuid: null, isSidechain: false, type: 'assistant', uuid: randomUUID(), timestamp: new Date(ts).toISOString(), userType: 'external',
    entrypoint: 'cli', cwd: '/private/tmp/pa-fx', sessionId: SID, version: '2.1.329',
    message: { role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${randomUUID()}`, name: 'Bash', input: { command: 'ls' } }] }
  }) + '\n';

  test('an app status request marks the reply update; it notifies only when the thread is not viewed (spec 6, core 2)', async () => {
    w.core.setViewing(SID);
    await w.core.api.send(SID, 'give me an update');
    w.type('give me an update'); // the echo: its reply is the next agent line (ask-for-status spec 8.4)
    w.say('Pass 2 is done.');
    await until(() => item('Pass 2 is done.')?.mark === 'update');
    await settle();
    expect(w.notes.filter((n) => n.event === 'update')).toEqual([]);

    w.core.setViewing(null);
    await w.core.api.send(SID, 'give me an update');
    w.type('give me an update'); // the echo: its reply is the next agent line (ask-for-status spec 8.4)
    w.say('Pass 3 is done.');
    await until(() => item('Pass 3 is done.')?.mark === 'update');
    await settle();
    expect(w.notes.filter((n) => n.event === 'update')).toHaveLength(1);
  });

  test('a status request typed in the terminal and the reply, read in one batch, mark the reply (spec 6, core 3)', async () => {
    const t = Date.now();
    fs.appendFileSync(w.transcriptOf(SID), line('user', 'Give me an update on the export.', { ts: t }) + line('assistant', 'Export: pass 2 of 3 is done.', { ts: t + 1000 }));
    await until(() => item('Export: pass 2 of 3 is done.'));
    expect(item('Export: pass 2 of 3 is done.')?.mark).toBe('update');
    expect(item('Give me an update on the export.')).toMatchObject({ source: 'terminal' });
  });

  test('a catch-up batch older than QUIET_MS marks the update without notifying', async () => {
    const sid = randomUUID(), t = w.clock.t, HOUR = 3_600_000;
    fs.writeFileSync(w.transcriptOf(sid), line('user', 'give me an update', { sid, ts: t - HOUR - 1000 }) + line('assistant', 'Pass 2 is done.', { sid, ts: t - HOUR }));
    w.agents.push({ ...AGENT, sessionId: sid, name: 'old-news', pid: 4545 });
    const reply = await until(() => w.repo.thread(sid).find((i) => i.kind === 'agent'));
    expect(reply.mark).toBe('update');
    await settle();
    expect(w.notes.filter((n) => n.event === 'update')).toEqual([]);
  });

  test('the Stop hook marks the last agent line of the turn turn-end (spec 6, core 4)', async () => {
    const t = Date.now();
    w.say('Reading the totals.', t);
    w.say('Totals match last month.', t + 1000);
    await until(() => item('Totals match last month.'));
    stop();
    await until(() => item('Totals match last month.')?.mark === 'turn-end');
    expect(item('Reading the totals.')?.mark).toBeUndefined();
  });

  test('the Stop hook before the turn\'s last line is read: the mark moves to the late line (Review Focus 2)', async () => {
    const t = Date.now();
    w.say('Reading the totals.', t);
    await until(() => item('Reading the totals.'));
    goIdle();
    await until(() => item('Reading the totals.')?.mark === 'turn-end');
    w.say('Totals match last month.', t + 1000);
    await until(() => item('Totals match last month.')?.mark === 'turn-end');
    expect(item('Reading the totals.')?.mark).toBeUndefined();

    w.type('thanks', t + 2000);
    w.say('You are welcome.', t + 3000);
    await until(() => item('You are welcome.'));
    await settle();
    expect(item('You are welcome.')?.mark).toBeUndefined();
    expect(item('Totals match last month.')?.mark).toBe('turn-end');
  });

  test('an update the turn ends on stays update', async () => {
    await w.core.api.send(SID, 'give me an update');
    w.type('give me an update'); // the echo: its reply is the next agent line (ask-for-status spec 8.4)
    w.say('Pass 2 is done.');
    await until(() => item('Pass 2 is done.')?.mark === 'update');
    goIdle();
    await until(() => w.notes.find((n) => n.event === 'turn-finished'));
    await settle();
    expect(item('Pass 2 is done.')?.mark).toBe('update');
  });

  test('activity follows the latest agent or tools item, never a receipt, and a fresh Core seeds it (spec 6, core 5)', async () => {
    const t = Date.now();
    w.say('Reading the totals.', t);
    await until(() => session()?.activity?.text === 'Reading the totals.');
    expect(session()?.activity).toEqual({ text: 'Reading the totals.', ts: t });
    fs.appendFileSync(w.transcriptOf(SID), toolUse(t + 1000) + line('user', 'carry on', { ts: t + 2000 }));
    await until(() => session()?.activity?.text.startsWith('Ran 1 tool'));
    await w.core.api.send(SID, 'hi');
    expect(thread().some((i) => i.kind === 'receipt')).toBe(true);
    expect(session()?.activity?.text).toMatch(/^Ran 1 tool/);

    const db = w.db, oldTmp = tmp;
    await w.core.stop();
    w = makeWorld({ db });
    fs.rmSync(oldTmp, { recursive: true, force: true });
    await w.core.start();
    expect(session()?.activity?.text).toMatch(/^Ran 1 tool/);
  });

  test('seenAt: viewing raises it to now, a viewed agent line raises it to its time, markSeen never lowers it, a new session starts at now', async () => {
    w.clock.t += 1000;
    w.core.setViewing(SID);
    expect(session()?.seenAt).toBe(w.clock.t);
    const later = w.clock.t + 5000;
    w.say('Totals match last month.', later);
    await until(() => session()?.seenAt === later);
    await w.core.api.markSeen(SID, 5);
    expect(session()?.seenAt).toBe(later);
    expect(w.repo.listSessions().find((s) => s.id === SID)?.seenAt).toBe(later);

    w.clock.t += 1000;
    const loose = { ...AGENT, sessionId: randomUUID(), name: 'loose', pid: 4343 };
    fs.writeFileSync(w.transcriptOf(loose.sessionId), line('user', 'hi', { sid: loose.sessionId, ts: w.clock.t - 60_000 }));
    w.agents.push(loose);
    const s = await until(() => w.core.snapshot().sessions.find((x) => x.name === 'loose'));
    expect(s.seenAt).toBe(w.clock.t);
  });
});

describe('Core: search (search spec 5.9)', () => {
  test('api.search finds the stored messages, and passes Transcripts off through', async () => {
    w.repo.upsertSession({ id: 'api-7a', machine: 'local', name: 'api-7a', cwd: '/Users/me/Projects/demo/api', transcriptPath: '', pid: null, status: 'idle', target: { kind: 'none' }, muted: false, lastActivity: w.clock.t });
    w.repo.addItems([{ id: 'm1', sessionId: 'api-7a', kind: 'agent', ts: w.clock.t, text: 'The migration finished.' }]);
    const db = w.db, oldTmp = tmp;
    await w.core.stop();
    w = makeWorld({ db });
    fs.rmSync(oldTmp, { recursive: true, force: true });
    await w.core.start();
    // A spy that passes through: it only records the filters Core hands the real Search.
    const run = vi.spyOn(Search.prototype, 'run');
    const r = await w.core.api.search(7, 'migratoin', { ...DEFAULT_FILTERS, transcripts: false });
    expect(run.mock.calls[0][2]).toEqual({ ...DEFAULT_FILTERS, transcripts: false });
    run.mockRestore();
    expect(r.id).toBe(7);
    expect(r.groups.flatMap((g) => g.hits.map((h) => h.key))).toEqual(['m1']);
    expect(r.machines.local).toEqual({ state: 'done', n: 1 });
    expect((await w.core.api.getAround('api-7a', 'm1')).map((i) => i.id)).toEqual(['m1']);
    await w.core.api.cancelSearch(7);
  });

  test('the filters pass through, and local transcripts are searched', async () => {
    // A spy that passes through: it only records the filters Core hands the real Search.
    const run = vi.spyOn(Search.prototype, 'run');
    const r = await w.core.api.search(8, 'migration', { ...DEFAULT_FILTERS, transcripts: true });
    expect(run.mock.calls[0][2]).toEqual({ ...DEFAULT_FILTERS, transcripts: true });
    run.mockRestore();
    expect(r.machines.local).toEqual({ state: 'searching', n: 0, done: 0, total: null });
    await w.core.api.cancelSearch(8);
  });

  test('Core.stop() during a transcript search stops its stream and worker, and nothing touches the store after', async () => {
    const r = await w.core.api.search(9, 'migration', { ...DEFAULT_FILTERS, transcripts: true });
    expect(r.machines.local.state).toBe('searching');
    const worker = fakeWorkers.at(-1)!, stream = w.streams.at(-1)!;
    expect(stream.argv[0]).toBe('sh');
    expect([stream.stopped, worker.terminated]).toEqual([false, false]);
    const events: unknown[] = [];
    w.core.api.onSearchEvent((e) => events.push(e));
    await w.core.stop();
    expect([stream.stopped, worker.terminated]).toEqual([true, true]);
    // A batch the worker posted as it was told to stop: dropped before it reaches the store
    const ids = vi.spyOn(w.repo, 'existingIds');
    worker.emit('message', { machine: 'local', hits: [{ uuid: 'u1', role: 'claude', sessionId: 'api-7a' }], done: 1, total: 2 });
    expect(ids).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });
});

describe('auto-resend of held messages (send.autoResend)', () => {
  // Screens read every 30 ms here, so a held message goes as soon as the input box is back.
  beforeEach(async () => {
    await w.core.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
    w = makeWorld({ screenMs: 30 });
    await w.core.start();
    await until(() => session());
  });
  const pastes = () => w.calls.filter((c) => c.includes('paste-buffer')).length;
  const resends = () => w.core.snapshot().resends ?? [];

  test('held by a menu, it waits, then is typed exactly once when the input box is back, with a receipt', async () => {
    w.setScreen('ask-menu');
    const r = await w.core.api.send(SID, 'carry on');
    expect(r).toMatchObject({ ok: false, held: 'menu-showing', detail: "Not sent yet — will resend when Claude's input box is back (1 of 1)", resend: expect.any(String) });
    expect(resends()).toMatchObject([{ sessionId: SID, text: 'carry on', tries: 0, of: 1, state: 'waiting' }]);
    await new Promise((res) => setTimeout(res, 150));
    expect(pastes()).toBe(0); // the menu is still up: nothing is typed
    w.setScreen('idle');
    await until(() => thread().some((i) => i.kind === 'receipt'));
    await until(() => !resends().length);
    await new Promise((res) => setTimeout(res, 150));
    expect(pastes()).toBe(1);
    expect(w.inputs).toEqual(['carry on']);
  });

  test('0 resends: given up at once, with a not-sent notification; Send again sends it', async () => {
    await w.core.api.updateSettings({ send: { autoResend: 0 } });
    w.setScreen('ask-menu');
    const r = await w.core.api.send(SID, 'carry on');
    expect(r).toMatchObject({ ok: false, detail: 'Claude is showing a menu', resend: expect.any(String) });
    expect(resends()).toMatchObject([{ state: 'gave-up', of: 0 }]);
    expect(w.notes.find((n) => n.event === 'not-sent')).toMatchObject({ sessionId: SID, title: 'pa-fx-tmux', body: expect.stringContaining("Your message to pa-fx-tmux wasn't sent: Claude is showing a menu") });
    w.setScreen('idle');
    await new Promise((res) => setTimeout(res, 150));
    expect(pastes()).toBe(0); // never on its own
    expect(await w.core.api.sendAgain((r as { resend: string }).resend)).toMatchObject({ ok: true });
    expect(w.inputs).toEqual(['carry on']);
    expect(resends()).toEqual([]);
  });

  test('a second message held behind the first goes after it, in order', async () => {
    w.setScreen('ask-menu');
    await w.core.api.send(SID, 'first');
    w.setScreen('idle'); // the box is back, but 'second' mustn't jump the queue
    expect(await w.core.api.send(SID, 'second')).toMatchObject({ ok: false, resend: expect.any(String) });
    await until(() => w.inputs.length === 2);
    expect(w.inputs).toEqual(['first', 'second']);
  });

  test('muting the session, or deleting the message, cancels the resend', async () => {
    w.setScreen('ask-menu');
    await w.core.api.send(SID, 'a');
    const b = await w.core.api.send(SID, 'b');
    expect(await w.core.api.cancelResend((b as { resend: string }).resend)).toBe('b');
    await w.core.api.setMuted(SID, true);
    expect(resends()).toEqual([]);
    w.setScreen('idle');
    await new Promise((res) => setTimeout(res, 150));
    expect(pastes()).toBe(0);
  });

  test('a reply to an ask answered in the terminal meanwhile is dropped, not typed', async () => {
    w.say(MAILPIT);
    const [ask] = await until(() => (openAsks().length === 1 ? openAsks() : null));
    w.setScreen('ask-menu');
    await w.core.api.send(SID, 'use 1025', ask.id);
    w.type('use 2525');
    await until(() => w.repo.ask(ask.id)?.state === 'answered-in-terminal');
    w.setScreen('idle');
    await until(() => !resends().length);
    expect(pastes()).toBe(0);
  });

  test('a hold that cannot pass (the session is no longer in its pane) is not queued', async () => {
    w.setScreen('ask-menu');
    const s = session()!;
    w.agents.splice(0, 1, { ...AGENT, pid: 12345 });
    await until(() => session()?.pid === 12345);
    const r = await w.core.api.send(s.id, 'hi');
    expect(r).toMatchObject({ ok: false, held: 'read-only' });
    expect(r).not.toHaveProperty('resend');
    expect(resends()).toEqual([]);
  });
});

describe('Core: setup (setup spec 3.9)', () => {
  // MOCK: Setup itself is covered by tests/unit/setup/checklist.test.ts; here a fake one records what Core asks of it.
  function fakeSetup() {
    let state: SetupState | undefined;
    const listeners: (() => void)[] = [], calls: unknown[][] = [];
    return {
      calls,
      onChange: (cb: () => void) => void listeners.push(cb),
      view: () => state,
      check: async (o?: { latest?: boolean }) => void calls.push(['check', o]),
      act: async (id: SetupId) => {
        calls.push(['act', id]);
        if (id === 'gh') throw new Error('The download\'s SHA-256 doesn\'t match. Nothing was installed.');
      },
      cancel: async (id: SetupId) => void calls.push(['cancel', id]),
      put(s: SetupState) {
        state = s;
        for (const cb of listeners) cb();
      }
    };
  }
  const STATE: SetupState = { rows: [{ id: 'claude', state: 'done', version: '2.1.334' }, { id: 'hook', state: 'missing', action: 'install' }, { id: 'gh', state: 'update', action: 'update' }], updates: 1, checkedAt: 5 };

  test('the snapshot has setup once checked, a change pushes one, and the window\'s calls go to Setup', async () => {
    await w.core.stop();
    const setup = fakeSetup();
    w = makeWorld({ setup });
    expect(w.core.snapshot()).not.toHaveProperty('setup');
    const snaps: Snapshot[] = [];
    w.core.api.onSnapshot((s) => snaps.push(s));
    setup.put(STATE);
    await until(() => snaps.length);
    expect(snaps.at(-1)?.setup).toEqual(STATE);
    await w.core.api.setupCheck(true);
    await w.core.api.setupCheck();
    await w.core.api.setupAct('hook');
    await w.core.api.setupCancel('hook');
    await expect(w.core.api.setupAct('gh')).rejects.toThrow("The download's SHA-256 doesn't match. Nothing was installed.");
    expect(setup.calls).toEqual([['check', { latest: true }], ['check', { latest: false }], ['act', 'hook'], ['cancel', 'hook'], ['act', 'gh']]);
  });

  test('every Required row done: setupOffered is set, so first run stops opening Setup', async () => {
    await w.core.stop();
    const setup = fakeSetup();
    w = makeWorld({ setup });
    setup.put(STATE);
    expect(w.repo.settings().setupOffered).toBeUndefined();
    setup.put({ ...STATE, rows: STATE.rows.map((r) => (r.id === 'hook' ? { id: 'hook', state: 'done' } : r)) });
    expect(w.repo.settings().setupOffered).toBe(true);
    expect(w.core.snapshot().settings.setupOffered).toBe(true);
  });

  test('without Setup: no setup in the snapshot, and its calls do nothing', async () => {
    expect(w.core.snapshot()).not.toHaveProperty('setup');
    await w.core.api.setupCheck(true);
    await w.core.api.setupAct('hook');
  });
});
