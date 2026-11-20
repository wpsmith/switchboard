// Reviews: listing, matching, review asks, relaying notes and relaunching (spec 6.4, 6.7).
// MOCK: a fake CommandRunner answers `lavish-axi` (the listing and poll captures in tests/fixtures),
// `grep` (the lines of tests/fixtures/transcript-lavish.jsonl that hold the file) and tmux; `send` is a
// recording fake for Core's send, and `title` a fake for fetching the page's <title>. The Repo is real (in-memory SQLite).
import { beforeEach, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Reviews } from '../../../src/main/lavish/reviews';
import { resumeArgv } from '../../../src/main/launch/command';
import { Repo } from '../../../src/main/store/repo';
import { openDb } from '../../../src/main/store/db';
import type { CommandRunner, RunResult, SendResult, Session } from '../../../src/shared/types';

const fx = (p: string) => fs.readFileSync(path.join(__dirname, '../../fixtures', p), 'utf8');
const FILE = '/private/tmp/pa-fx/review.html';
const SID = 'f9a80099-97b4-495e-8794-ab1e506e1351'; // the session in transcript-lavish.jsonl
const ENDED = '30efa232-db81-49e5-85fe-8e0605e18b8c';
const ID = 'f09470c6fea1a3bb';

const session: Session = {
  id: SID, machine: 'local', name: 'pa-fx-tmux', cwd: '/private/tmp/pa-fx', transcriptPath: '/p/x.jsonl', pid: 1,
  status: 'idle', target: { kind: 'tmux', machine: 'local', pane: '%0', label: 'pa-fx-tmux:1.1' }, muted: false, lastActivity: 0
};

let listing: string, poll: string, transcript: string, calls: string[][], sent: { id: string; text: string }[];
let live: Session[], repo: Repo, reviews: Reviews, raised: string[];

const listen = (listener: 'agent-listener' | 'none', notes = 1) =>
  (listing = fx('lavish-list.txt').replace(',1,none', `,${notes},${listener}`));

beforeEach(() => {
  listen('none');
  poll = fx('lavish-poll.txt');
  transcript = fx('transcript-lavish.jsonl');
  calls = [];
  sent = [];
  raised = [];
  live = [session];
  repo = new Repo(openDb(':memory:'));
  const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: '' });
  const runner: CommandRunner = {
    machine: 'local',
    async run(argv) {
      calls.push(argv);
      if (argv[0] === 'lavish-axi' && argv.length === 1) return ok(listing);
      if (argv[0] === 'lavish-axi' && argv[1] === 'poll') return ok(poll);
      if (argv[0] === 'grep') {
        const hits = transcript.split('\n').filter((l) => l.includes(argv[argv.length - 2]!));
        return hits.length ? ok(hits.join('\n') + '\n') : { code: 1, stdout: '', stderr: '' };
      }
      return ok('');
    },
    stream() {
      throw new Error('not used');
    }
  };
  reviews = new Reviews({
    repo,
    runner,
    projectsDir: '/projects',
    sessions: () => live,
    send: async (id, text): Promise<SendResult> => (sent.push({ id, text }), { ok: true, receipt: 'Typed into tmux pane pa-fx-tmux:1.1 at 09:05' }),
    now: () => new Date(2026, 10, 19, 9, 5).getTime(),
    title: async () => 'Scratch review',
    onAsk: (a) => raised.push(a.id)
  });
});

const reviewAsk = () => repo.asks().find((a) => a.kind === 'review');

describe('Reviews', () => {
  test('lists reviews with the page title, matched to the session that ran lavish-axi on the file', async () => {
    const [r] = await reviews.poll();
    expect(r).toMatchObject({ id: ID, file: FILE, title: 'Scratch review', pendingNotes: 1, listening: false, sessionId: SID, lastSessionUuid: SID });
    expect(calls).toContainEqual(['grep', '-rhF', '--include=*.jsonl', '-e', FILE, '/projects']);
    // A review card where the agent opened the review (spec 6.7).
    expect(repo.thread(SID).filter((i) => i.kind === 'review')).toMatchObject([{ reviewId: ID, text: 'Scratch review' }]);
  });

  test('the transcript search runs once per review, not on every poll', async () => {
    await reviews.poll();
    await reviews.poll();
    expect(calls.filter((c) => c[0] === 'grep')).toHaveLength(1);
  });

  test('a listening review with a live session raises a blocked review ask, which closes when listening stops', async () => {
    listen('agent-listener');
    await reviews.poll();
    expect(reviewAsk()).toMatchObject({ sessionId: SID, kind: 'review', blocked: true, state: 'open', options: [] });
    expect(reviewAsk()!.question).toContain('Scratch review');
    expect(raised).toEqual([reviewAsk()!.id]);
    await reviews.poll();
    expect(repo.asks().filter((a) => a.kind === 'review')).toHaveLength(1); // still the one ask
    listen('none');
    await reviews.poll();
    expect(reviewAsk()).toMatchObject({ state: 'answered' });
    expect(reviewAsk()!.closedAt).not.toBeNull();
  });

  test('a listening review whose session is not live is not an ask', async () => {
    listen('agent-listener');
    live = [];
    const [r] = await reviews.poll();
    expect(r).toMatchObject({ sessionId: null, lastSessionUuid: SID });
    expect(reviewAsk()).toBeUndefined();
  });

  test('a review that leaves the listing is gone (lavish-axi end)', async () => {
    await reviews.poll();
    listing = 'sessions[0]{file,status,url,pending_prompts,listener}:\n';
    expect(await reviews.poll()).toEqual([]);
  });

  test('relayNotes polls with the exact flags from the findings and sends the notes as one message', async () => {
    await reviews.poll();
    poll = poll.replace(/^prompts\[1\](\{[^}]*\}):\n.*\n/m, (_, cols: string) =>
      `prompts[2]${cols}:\n  "","First, \\"quoted\\" note","",message,Freeform message\n  "",Second note,"",message,Freeform message\n`);
    const r = await reviews.relayNotes(ID);
    expect(calls).toContainEqual(['lavish-axi', 'poll', FILE, '--takeover', '--timeout-ms', '5000']);
    expect(r).toMatchObject({ ok: true });
    expect(sent).toEqual([{ id: SID, text: 'My 2 notes on the review "Scratch review":\n1. First, "quoted" note\n2. Second note' }]);
  });

  test('relayNotes with the captured poll sends its one note', async () => {
    await reviews.poll();
    await reviews.relayNotes(ID);
    expect(sent).toEqual([{ id: SID, text: 'My 1 notes on the review "Scratch review":\n1. pa-fx scratch note: please pick option B' }]);
  });

  test('when poll returns no notes, nothing is sent', async () => {
    await reviews.poll();
    poll = `session:\n  file: ${FILE}\n  status: waiting\n`;
    expect(await reviews.relayNotes(ID)).toEqual({ ok: false, held: 'error', detail: 'No notes to send' });
    expect(sent).toEqual([]);
  });

  test('relayNotes is held, without polling, when the session is not live (the notes would be used up)', async () => {
    live = [];
    await reviews.poll();
    expect(await reviews.relayNotes(ID)).toMatchObject({ ok: false, held: 'error' });
    expect(calls.some((c) => c[1] === 'poll')).toBe(false);
  });

  test('relaunch runs the resume command locally in the folder of the session that made the review', async () => {
    transcript = transcript.replaceAll(SID, ENDED);
    live = [];
    await reviews.poll();
    const r = await reviews.relaunch(ID);
    expect(r).toMatchObject({ ok: true, receipt: expect.stringMatching(/^Resumed session 30efa232/) });
    expect(calls.at(-1)).toEqual(resumeArgv('resume-30efa232', '/private/tmp/pa-fx', ENDED));
    expect(calls.at(-1)).toEqual(expect.arrayContaining(['--dangerously-skip-permissions', '--verbose', '--chrome', '--resume', ENDED]));
  });

  test('relaunch is held for a review whose session is still running', async () => {
    await reviews.poll();
    expect(await reviews.relaunch(ID)).toMatchObject({ ok: false, held: 'error' });
  });

  test('urlFor is the review URL; end runs lavish-axi end and drops it', async () => {
    await reviews.poll();
    expect(await reviews.urlFor(ID)).toBe('http://127.0.0.1:4387/session/f09470c6fea1a3bb');
    await reviews.end(ID);
    expect(calls.at(-1)).toEqual(['lavish-axi', 'end', FILE]);
    expect(repo.reviews()).toEqual([]);
  });
});
