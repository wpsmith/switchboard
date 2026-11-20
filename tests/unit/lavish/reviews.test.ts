// Reviews: listing, matching, review asks, relaying notes and relaunching (spec 6.4, 6.7).
// MOCK: a fake CommandRunner answers `lavish-axi` (the listing and poll captures in tests/fixtures),
// `grep -E` (the lines of tests/fixtures/transcript-lavish.jsonl its pattern matches) and tmux; `send` is a
// recording fake for Core's send, `title` a fake for fetching the page's <title>, and `tunnel` a fake for openTunnel
// (a real local listener stands in for ssh's end of the tunnel). The Repo is real (in-memory SQLite).
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { Reviews, pageTitle } from '../../../src/main/lavish/reviews';
import { resumeArgv, resumeCommandString } from '../../../src/main/launch/command';
import { shq } from '../../../src/main/exec/quote';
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
let live: Session[], repo: Repo, reviews: Reviews, raised: string[], runner: CommandRunner;
let send: (id: string, text: string) => Promise<SendResult>;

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
  send = async (id, text) => (sent.push({ id, text }), { ok: true, receipt: 'Typed into tmux pane pa-fx-tmux:1.1 at 09:05' });
  repo = new Repo(openDb(':memory:'));
  const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: '' });
  runner = {
    machine: 'local',
    async run(argv) {
      calls.push(argv);
      if (argv[0] === 'lavish-axi' && argv.length === 1) return ok(listing);
      if (argv[0] === 'lavish-axi' && argv[1] === 'poll') return ok(poll);
      // Locally `grep ... -e <pattern> <projectsDir>`; on a remote, `sh -c 'grep ... "$@" "$HOME/..."' sh -e <pattern>`.
      if (argv[0] === 'grep' || argv[2]?.startsWith('grep ')) {
        const re = new RegExp(argv[argv.length - (argv[0] === 'grep' ? 2 : 1)]!);
        const hits = transcript.split('\n').filter((l) => re.test(l));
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
    send: (id, text) => send(id, text),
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
    expect(calls).toContainEqual(['grep', '-rhE', '--include=*.jsonl', '-e', 'lavish-axi [^"]*review\\.html', '/projects']);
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

  test('a relative lavish-axi call is matched by resolving it against the session folder', async () => {
    transcript = transcript.replaceAll('lavish-axi /private/tmp/pa-fx/review.html', 'lavish-axi review.html');
    const [r] = await reviews.poll();
    expect(r).toMatchObject({ sessionId: SID, lastSessionUuid: SID, lastSessionCwd: '/private/tmp/pa-fx' });
  });

  test('notes that could not be typed are kept and sent on the next try, not polled again', async () => {
    await reviews.poll();
    let fail = true;
    send = async (id, text) =>
      fail ? { ok: false, held: 'menu-showing', detail: 'A menu is showing' } : (sent.push({ id, text }), { ok: true, receipt: 'ok' });
    expect(await reviews.relayNotes(ID)).toMatchObject({ ok: false, held: 'menu-showing' });
    poll = `session:\n  file: ${FILE}\n  status: waiting\n`; // Lavish has handed them over
    expect(await reviews.poll()).toMatchObject([{ pendingNotes: 2 }]); // the listing's 1, plus the 1 kept
    fail = false;
    expect(await reviews.relayNotes(ID)).toMatchObject({ ok: true });
    expect(sent).toEqual([{ id: SID, text: 'My 1 notes on the review "Scratch review":\n1. pa-fx scratch note: please pick option B' }]);
    expect(calls.filter((c) => c[1] === 'poll')).toHaveLength(1);
  });
});

describe('Reviews on a remote machine (spec 6.7)', () => {
  let opened: number[], closed: number[], titled: string[], remote: Reviews, ends: net.Server[];
  const listener = async () => {
    const s = net.createServer((c) => c.end());
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    ends.push(s);
    return (s.address() as net.AddressInfo).port;
  };

  beforeEach(() => {
    opened = [];
    closed = [];
    titled = [];
    ends = [];
    remote = new Reviews({
      repo,
      runner: { ...runner, machine: 'cutlass', run: runner.run, stream: runner.stream },
      projectsDir: '/projects',
      sessions: () => live,
      send: (id, text) => send(id, text),
      now: () => 0,
      title: async (url) => (titled.push(url), 'Remote review'),
      async tunnel(remotePort) {
        opened.push(remotePort);
        const localPort = await listener();
        return { localPort, close: async () => void closed.push(localPort) };
      }
    });
  });
  afterEach(() => {
    for (const s of ends) s.close();
  });

  test("urlFor is the review's page on the local end of a tunnel to that machine's Lavish port, opened once", async () => {
    const [r] = await remote.poll();
    expect(r).toMatchObject({ id: ID, machine: 'cutlass', title: 'Remote review' });
    const url = await remote.urlFor(ID);
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/session\/f09470c6fea1a3bb$/);
    expect(new URL(url).port).not.toBe('4387');
    expect(await remote.urlFor(ID)).toBe(url);
    expect(opened).toEqual([4387]);
  });

  test("the title is read from the page through the tunnel", async () => {
    await remote.poll();
    expect(titled).toHaveLength(1);
    expect(titled[0]).toBe(await remote.urlFor(ID));
  });

  test('a tunnel whose local end is gone (the connection dropped) is opened again', async () => {
    await remote.poll();
    const first = await remote.urlFor(ID);
    ends[0]!.close();
    await new Promise((r) => setTimeout(r, 20));
    const second = await remote.urlFor(ID);
    expect(second).not.toBe(first);
    expect(opened).toEqual([4387, 4387]);
  });

  test('concurrent urlFor calls after a drop share one new tunnel, and close() closes every tunnel opened', async () => {
    await remote.poll();
    const dead = Number(new URL(await remote.urlFor(ID)).port);
    ends[0]!.close();
    await new Promise((r) => setTimeout(r, 20));
    const urls = await Promise.all([remote.urlFor(ID), remote.urlFor(ID), remote.urlFor(ID)]);
    expect(new Set(urls).size).toBe(1);
    expect(opened).toEqual([4387, 4387]);
    await remote.close();
    expect(closed.sort()).toEqual([dead, Number(new URL(urls[0]!).port)].sort());
  });

  test("transcripts are searched in the remote machine's own ~/.claude/projects", async () => {
    const [r] = await remote.poll();
    const grep = calls.find((c) => c[2]?.startsWith('grep '))!;
    expect(grep.slice(0, 2)).toEqual(['sh', '-c']);
    expect(grep[2]).toContain('"$HOME/.claude/projects"');
    expect(grep).not.toContain('/projects'); // the local projects folder means nothing there
    expect(r!.sessionId).toBe(session.id);
  });

  test('close() closes the tunnel', async () => {
    await remote.poll();
    const port = Number(new URL(await remote.urlFor(ID)).port);
    await remote.close();
    expect(closed).toEqual([port]);
  });
});

describe('resumeArgv', () => {
  test('is resumeCommandString, as argv for a runner with no shell', () => {
    const argv = resumeArgv('resume-30efa232', "/tmp/it's here", ENDED);
    expect(argv.map((a, i) => (i === 6 ? shq(a) : a)).join(' ')).toBe(resumeCommandString('resume-30efa232', "/tmp/it's here", ENDED));
  });
});

describe('pageTitle', () => {
  test("reads the served page's <title>, and null when there is none or no server", async () => {
    const server = http.createServer((req, res) =>
      res.writeHead(200, { 'content-type': 'text/html' }).end(req.url === '/t' ? '<html><head><title>Issue 506: A &amp; B</title></head></html>' : '<p>no title</p>'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      expect(await pageTitle(`${base}/t`)).toBe('Issue 506: A & B');
      expect(await pageTitle(`${base}/x`)).toBeNull();
    } finally {
      server.close();
    }
    expect(await pageTitle(base)).toBeNull();
  });
});
