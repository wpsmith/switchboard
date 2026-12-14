// The Café's points (spec 5.16): counting REAL responses in main, badges, the midnight wait pass, and the
// Snapshot's points. MOCK: the CommandRunner answers `claude agents --json`, tmux and ps from fixtures; the store is
// a real in-memory node:sqlite Repo (no Testcontainers: node:sqlite IS the real engine). Core's own test harness.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Core, type CoreDeps } from '../../src/main/core';
import { Repo } from '../../src/main/store/repo';
import { openDb } from '../../src/main/store/db';
import { AskDetector } from '../../src/main/asks/detector';
import { Sender } from '../../src/main/send/sender';
import type { Ask, ClassifyFn, CommandRunner, RunResult, Session } from '../../src/shared/types';
import { tempSettings } from '../helpers/settings';

// MOCK: vitest can't build electron-vite's `?nodeWorker` factory; the search worker is a fake (as in core.test.ts).
vi.mock('../../src/main/search/search-worker?nodeWorker', async () => {
  const { EventEmitter } = await import('node:events');
  return { default: () => Object.assign(new EventEmitter(), { postMessage() {}, terminate: async () => 0 }) };
});

const fx = (p: string) => fs.readFileSync(path.join(__dirname, '../fixtures', p), 'utf8');
const screen = (name: string) => fx(`screens/${name}.txt`);
const AGENT = JSON.parse(fx('agents.json'))[0];
const SID: string = AGENT.sessionId;
const MAILPIT = "Mailpit is up. Which SMTP port should it use locally, 1025 or 2525? I'm going with 1025 for now and carrying on.";
const HOUR = 3_600_000, DAY = 86_400_000;

async function until<T>(f: () => T | undefined | null | false, ms = 3000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** `text` with `draft` shown in Claude's input box, as capture-pane would after a paste (from core.test.ts). */
function withDraft(text: string, draft: string): string {
  const lines = text.split('\n');
  const i = lines.findIndex((l, j) => l.startsWith('❯') && lines[j - 1]?.startsWith('─'));
  if (i < 0) return text;
  const [first, ...rest] = draft.split('\n');
  lines.splice(i, 1, `❯ ${first}`, ...rest.map((l) => `  ${l}`));
  return lines.join('\n');
}

function line(type: 'user' | 'assistant', text: string, ts = Date.now()): string {
  return JSON.stringify({
    parentUuid: null, isSidechain: false, type, uuid: randomUUID(), timestamp: new Date(ts).toISOString(),
    userType: 'external', entrypoint: 'cli', cwd: '/private/tmp/pa-fx', sessionId: SID, version: '2.1.329',
    message: type === 'assistant' ? { role: 'assistant', content: [{ type: 'text', text }] } : { role: 'user', content: text },
    ...(type === 'user' && { origin: { kind: 'human' }, promptSource: 'typed', turnOrigin: 'human' })
  }) + '\n';
}

interface World {
  core: Core;
  repo: Repo;
  db: ReturnType<typeof openDb>;
  clock: { t: number };
  setScreen(name: string): void;
  afterKeys(name: string): void;
  say(text: string, ts?: number): void;
  type(text: string, ts?: number): void;
}

let w: World, tmp: string;

function makeWorld(): World {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-points-'));
  const projectsDir = path.join(tmp, 'projects');
  const transcript = path.join(projectsDir, '-private-tmp-pa-fx', `${SID}.jsonl`);
  const clock = { t: Date.parse('2026-03-10T12:00:00') }; // a fixed local noon, so the day-roll tests are deterministic
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.writeFileSync(transcript, line('user', 'set up mailpit', clock.t));

  let screenText = screen('idle'), keysScreen: string | null = null, buffer = '', pasted: string | null = null;
  const runner: CommandRunner = {
    machine: 'local',
    async run(argv, opts): Promise<RunResult> {
      const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: '' });
      if (argv[0] === 'claude' && argv[1] === 'agents') return ok(JSON.stringify([AGENT]));
      if (argv[0] === 'herdr') return ok('[]');
      if (argv[0] === 'ps') return ok(fx('ps.txt'));
      if (argv.includes('list-panes')) return ok(fx('tmux-list-panes.txt'));
      if (argv.includes('#{session_attached} #{session_name}')) return ok('1 pa-fx\n');
      if (argv.includes('display-message')) return ok('99051\n');
      if (argv.includes('load-buffer')) buffer = String(opts?.input);
      if (argv.includes('paste-buffer')) pasted = buffer;
      if (argv.includes('send-keys')) [pasted, screenText] = [null, keysScreen ?? screenText];
      if (argv.includes('capture-pane')) return ok(pasted === null ? screenText : withDraft(screenText, pasted));
      return ok('');
    },
    stream() { return { stop: () => {}, done: new Promise<RunResult>(() => {}) }; }
  };

  const db = openDb(':memory:');
  const repo = new Repo(db);
  let n = 0;
  const classify: ClassifyFn = async () => null;
  const core = new Core({
    repo,
    settings: tempSettings(tmp),
    runners: new Map([['local', runner]]),
    sender: new Sender({ runnerFor: () => runner, machineState: () => 'connected', outcomeMs: [0, 20], now: () => new Date(clock.t) }),
    detector: new AskDetector({ classify: null, minModelChars: 10, idGen: () => `ask-${++n}` }),
    classifier: { classify, status: () => 'rules-only', warm: () => {} },
    pollMs: 25,
    screenMs: 25, // so a held message's resend is retried quickly when the screen clears
    now: () => clock.t,
    projectsDir,
    attachmentsDir: path.join(tmp, 'attachments'),
    claudeDir: path.join(tmp, 'claude'),
    keybindingsFile: path.join(tmp, 'User', 'keybindings.json')
  } as CoreDeps);
  return {
    core, repo, db, clock,
    setScreen: (name) => (screenText = screen(name)),
    afterKeys: (name) => (keysScreen = screen(name)),
    say: (text, ts) => fs.appendFileSync(transcript, line('assistant', text, ts ?? clock.t)),
    type: (text, ts) => fs.appendFileSync(transcript, line('user', text, ts ?? clock.t))
  };
}

const openAsks = () => w.core.snapshot().asks.filter((a) => a.state === 'open');
const session = () => w.core.snapshot().sessions.find((s) => s.id === SID) as Session | undefined;
const points = () => w.core.snapshot().points;
const today = () => points()?.today ?? { responses: 0, quick: 0 };
const dayRow = (day: string) => w.db.prepare('SELECT * FROM points_days WHERE day = ?').get(day) as { responses: number; quick: number; raised: number; longest_wait_ms: number } | undefined;
const badgeRows = () => w.db.prepare('SELECT id, scope FROM badges ORDER BY id').all() as { id: string; scope: string }[];
const dayStr = (ms: number) => { const d = new Date(ms); const p = (x: number) => String(x).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
const TODAY = () => dayStr(w.clock.t);

/** A text ask (`MAILPIT`), raised by the agent, open. */
async function textAsk(): Promise<Ask> {
  w.say(MAILPIT);
  const [a] = await until(() => (openAsks().some((x) => x.kind === 'text') ? openAsks().filter((x) => x.kind === 'text') : null));
  return a;
}

/** A permission ask on screen, from a notification hook (as core.test.ts does). */
async function permissionAsk(): Promise<Ask> {
  w.setScreen('permission');
  w.core.hookEvent({ event: 'notification', sessionId: SID, message: 'Claude needs your permission', cwd: '', env: {}, tty: null });
  return until(() => openAsks().find((a) => a.kind === 'permission'), 1000);
}

/** Seeds an open failure ask directly in the repo. */
function failureAsk(since = w.clock.t): string {
  const id = `fail-${randomUUID()}`;
  w.repo.upsertAsk({ id, sessionId: SID, machine: 'local', kind: 'failure', itemId: null, question: 'It hit an error', context: '', options: [], blocked: false, since, state: 'open', answerItemId: null, closedAt: null });
  return id;
}

beforeEach(async () => {
  w = makeWorld();
  await w.core.start();
  await until(() => session());
});

afterEach(async () => {
  await w.core.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('a points error while counting is logged, and the ask write and the reply still go through', async () => {
  const err = vi.spyOn(console, 'error').mockImplementation(() => {});
  const pts = (w.core as unknown as { points: Record<string, () => void> }).points;
  pts.raised = pts.response = () => { throw new Error('disk I/O error'); };
  const a = await textAsk(); // raised: countAsk throws inside upsertAsk, and the ask still reaches the Snapshot
  await w.core.api.send(SID, 'use 1025', a.id);
  await until(() => w.core.snapshot().asks.find((x) => x.id === a.id)?.state === 'answered');
  expect(err.mock.calls.some((c) => String(c[1]).includes('disk I/O error'))).toBe(true);
  err.mockRestore();
});

// --- The crux: each "counts" row records exactly one, each "doesn't count" row records none (spec 5.16, R24). ---

test.each([
  ['an option of a text ask'],
  ['a reply to an ask'],
  ['a permission choice once the prompt closed'],
  ['Tell it to continue'],
  ['an Ask for status that was typed in']
])('%s records exactly one response', async (kind) => {
  if (kind === 'an option of a text ask') {
    const a = await textAsk();
    await w.core.api.answerOption(a.id, 0);
  } else if (kind === 'a reply to an ask') {
    const a = await textAsk();
    await w.core.api.send(SID, 'use 1025', a.id);
  } else if (kind === 'a permission choice once the prompt closed') {
    const a = await permissionAsk();
    w.afterKeys('permission-closed'); // the prompt closes: outcome is no longer open
    await w.core.api.answerOption(a.id, 0);
  } else if (kind === 'Tell it to continue') {
    const id = failureAsk();
    await w.core.api.send(SID, 'continue', id);
  } else if (kind === 'an Ask for status that was typed in') {
    const r = await w.core.api.askStatus(SID);
    expect(r.asked).toBe(true);
  }
  await until(() => today().responses === 1);
  expect(today().responses).toBe(1);
});

test.each([
  ['Mark handled'],
  ['an option while outcome is open'],
  ['answered in the terminal'],
  ['a held send'],
  ['a resend given up on'],
  ['a composer send with no ask']
])('%s records none', async (kind) => {
  if (kind === 'Mark handled') {
    const a = await textAsk();
    await w.core.api.markHandled(a.id);
  } else if (kind === 'an option while outcome is open') {
    const a = await permissionAsk(); // the screen keeps showing the prompt: outcome stays open
    const r = await w.core.api.answerOption(a.id, 0);
    expect(r).toMatchObject({ ok: true });
    expect(w.repo.ask(a.id)?.state).toBe('open'); // stayed open to try again
  } else if (kind === 'answered in the terminal') {
    const a = await textAsk();
    w.type('use 2525'); // answered in the terminal, not the app
    await until(() => w.repo.ask(a.id)?.state === 'answered-in-terminal');
  } else if (kind === 'a held send') {
    w.setScreen('permission'); // Claude's input box isn't showing: the send is held
    const r = await w.core.api.send(SID, 'hi');
    expect(r.ok).toBe(false);
  } else if (kind === 'a resend given up on') {
    w.setScreen('permission');
    const r = await w.core.api.send(SID, 'hi');
    expect(r.ok).toBe(false);
    if (!r.ok && r.resend) await w.core.api.cancelResend(r.resend);
  } else if (kind === 'a composer send with no ask') {
    await w.core.api.send(SID, 'just thinking out loud'); // no askId, not a status request
  }
  await new Promise((r) => setTimeout(r, 60)); // let any mistaken count land
  expect(today().responses).toBe(0);
  expect(points()?.xp).toBe(0);
});

test('a resend typed later counts once, when typed; a second receipt on the same ask adds nothing (R24)', async () => {
  const a = await textAsk();
  w.setScreen('permission'); // the first try is held, nothing typed
  const r = await w.core.api.send(SID, 'use 1025', a.id);
  expect(r.ok).toBe(false);
  expect(today().responses).toBe(0); // not counted while only queued
  w.setScreen('idle');
  w.afterKeys('idle');
  await until(() => today().responses === 1); // the queue types it: now it counts, once
  expect(today().responses).toBe(1);
  // A second receipt on the same (now answered) ask adds nothing.
  await w.core.api.send(SID, 'use 1025 again', a.id);
  await new Promise((r) => setTimeout(r, 60));
  expect(today().responses).toBe(1);
});

test('quick is under 60 s from since', async () => {
  const a = await textAsk();
  await w.core.api.send(SID, 'quick answer', a.id); // within 60 s of since
  await until(() => today().responses === 1);
  expect(today().quick).toBe(1);

  const b = await textAsk();
  w.clock.t += 90_000; // 90 s after b.since
  await w.core.api.send(SID, 'slow answer', b.id);
  await until(() => today().responses === 2);
  expect(today().quick).toBe(1); // the slow one did not add to quick
});

test('beta.cafePoints off records nothing, and the rows stay', async () => {
  const a = await textAsk();
  await w.core.api.answerOption(a.id, 0);
  await until(() => today().responses === 1); // one with the flag on

  await w.core.api.updateSettings({ beta: { cafePoints: false } });
  expect(points()).toBeUndefined(); // hidden while off
  const b = await textAsk();
  await w.core.api.send(SID, 'another', b.id);
  await new Promise((r) => setTimeout(r, 60));
  expect(dayRow(TODAY())?.responses).toBe(1); // nothing new recorded; the old row stayed

  await w.core.api.updateSettings({ beta: { cafePoints: true } });
  expect(today().responses).toBe(1);
});

test('it survives a retention prune of the closed asks', async () => {
  const a = await textAsk();
  await w.core.api.send(SID, 'use 1025', a.id);
  await until(() => today().responses === 1);
  const removed = w.repo.pruneInactive(w.clock.t + DAY); // prunes every closed ask and item
  expect(removed).toBeGreaterThan(0);
  expect(dayRow(TODAY())?.responses).toBe(1); // the points tables are never pruned
  expect(today().responses).toBe(1);
});

test('your badges are recorded as responses come, and streaks at midnight', async () => {
  const a = await textAsk();
  await w.core.api.send(SID, 'use 1025', a.id);
  await until(() => badgeRows().some((b) => b.id === 'first-cup'));
  expect(badgeRows()).toContainEqual({ id: 'first-cup', scope: 'you' });
  expect(badgeRows().some((b) => b.id === 'steady-hands')).toBe(false);

  // Seed four earlier qualifying days (a response, nothing waiting over an hour): five in a row with today.
  for (let i = 1; i <= 4; i++)
    w.db.prepare('INSERT INTO points_days (day, responses, quick, raised, longest_wait_ms) VALUES (?, 1, 0, 1, 0)').run(dayStr(w.clock.t - i * DAY));
  expect(badgeRows().some((b) => b.id === 'steady-hands')).toBe(false); // no check has run over the seeded days

  w.core.midnightPass(); // the midnight pass rechecks the streaks
  expect(badgeRows()).toContainEqual({ id: 'steady-hands', scope: 'you' });
});

test('the midnight pass is idempotent and charges waits to each day (Review Focus 5)', async () => {
  // A response today (first-cup), then an ask left open across midnight.
  const a = await textAsk();
  await w.core.api.send(SID, 'use 1025', a.id);
  await until(() => badgeRows().some((b) => b.id === 'first-cup'));
  const day1 = TODAY();
  failureAsk(w.clock.t); // open, since = day1 12:00
  w.clock.t += 20 * HOUR; // into the next day, 08:00
  const day2 = TODAY();
  expect(day2).not.toBe(day1);

  w.core.midnightPass();
  const after1 = { d1: dayRow(day1)!.longest_wait_ms, d2: dayRow(day2)!.longest_wait_ms, badges: badgeRows().length };
  expect(after1.d1).toBe(12 * HOUR); // 12:00 -> midnight
  expect(after1.d2).toBe(8 * HOUR); // midnight -> 08:00

  w.core.midnightPass(); // run it again across the one midnight
  expect(dayRow(day1)!.longest_wait_ms).toBe(after1.d1); // unchanged
  expect(dayRow(day2)!.longest_wait_ms).toBe(after1.d2);
  expect(badgeRows().length).toBe(after1.badges); // one badge row, not two
  expect(badgeRows().filter((b) => b.id === 'first-cup')).toHaveLength(1);
});

test('recordBadge refuses a bad id or scope; resetPoints empties the tables', async () => {
  // A regular's badge with a well-formed scope is accepted.
  await w.core.api.recordBadge('regulars-favourite', 'regular:corner-cafe:rosa');
  expect(badgeRows()).toContainEqual({ id: 'regulars-favourite', scope: 'regular:corner-cafe:rosa' });

  await expect(w.core.api.recordBadge('first-cup', 'regular:corner-cafe:rosa')).rejects.toThrow(); // not a regular badge
  await expect(w.core.api.recordBadge('regulars-favourite', 'you')).rejects.toThrow(); // scope not regular:…:…
  await expect(w.core.api.recordBadge('regulars-favourite', 'regular:Corner Cafe:rosa')).rejects.toThrow(); // bad characters
  // Not strings: an array coerces to a known id and a well-formed scope, so only a typeof check stops it (IPC boundary)
  await expect(w.core.api.recordBadge(['regulars-favourite'] as unknown as 'regulars-favourite', 'regular:corner-cafe:ann')).rejects.toThrow(/regular's badge/);
  await expect(w.core.api.recordBadge('regulars-favourite', ['regular:corner-cafe:ann'] as unknown as string)).rejects.toThrow(/scope/);
  await expect(w.core.api.recordBadge('toString' as 'regulars-favourite', 'regular:corner-cafe:ann')).rejects.toThrow(/regular's badge/);

  const a = await textAsk();
  await w.core.api.send(SID, 'use 1025', a.id);
  await until(() => today().responses === 1);
  await w.core.api.resetPoints();
  expect(w.db.prepare('SELECT COUNT(*) n FROM points_days').get()).toMatchObject({ n: 0 });
  expect(w.db.prepare('SELECT COUNT(*) n FROM points_sessions').get()).toMatchObject({ n: 0 });
  expect(badgeRows()).toEqual([]);
  expect(today().responses).toBe(0);
});

test('Snapshot.points is pushed only when the tables change', async () => {
  const snaps: ReturnType<typeof w.core.snapshot>[] = [];
  const off = w.core.api.onSnapshot((s) => snaps.push(s));
  try {
    const a = await textAsk();
    await w.core.api.send(SID, 'use 1025', a.id);
    await until(() => snaps.at(-1)?.points?.today.responses === 1);
    const base = snaps.at(-1)!.points;

    // A change that touches nothing in the points tables: the points summary stays the very same value.
    await w.core.api.setViewing(SID);
    w.say('Working on it now.');
    await until(() => snaps.length > 1 && snaps.at(-1) !== base);
    expect(snaps.at(-1)!.points).toEqual(base);

    // A real response changes the tables, so the pushed points differ.
    const b = await textAsk();
    await w.core.api.send(SID, 'and 2525', b.id);
    await until(() => snaps.at(-1)?.points?.today.responses === 2);
    expect(snaps.at(-1)!.points!.today.responses).toBe(2);
  } finally {
    off();
  }
});

test('last7 is the 7 calendar days ending today, oldest first, a day with no row as 0 (not the last 7 rows)', async () => {
  // Rows 3 and 10 days back; days 1, 2 and 4–6 have none. The 10-day-old row is outside the week.
  for (const [back, n] of [[3, 4], [10, 9]] as const)
    w.db.prepare('INSERT INTO points_days (day, responses, quick, raised, longest_wait_ms) VALUES (?, ?, 1, 0, 0)').run(dayStr(w.clock.t - back * DAY), n);
  const a = await textAsk();
  await w.core.api.send(SID, 'use 1025', a.id); // a real response, so the summary is rebuilt from the tables
  await until(() => today().responses === 1);
  expect(points()!.last7.map((d) => [d.day, d.responses])).toEqual(
    [6, 5, 4, 3, 2, 1, 0].map((back) => [dayStr(w.clock.t - back * DAY), back === 3 ? 4 : back === 0 ? 1 : 0])
  );
  expect(points()!.toNext).toEqual({ have: 140, need: 150 }); // 14 responses in all: 140 of 150 to level 3 (5.16's "320 of 500 to level 5")
});
