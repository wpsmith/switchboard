// TranscriptSearch on This Mac (search spec 5.3, 5.9, 5.11): the real LocalRunner, sh, find, xargs and BSD grep, the
// real worker thread (built by electron-vite, `?nodeWorker` and all) and a real in-memory Repo, over a temp projects
// folder of synthetic transcripts (tests/fixtures/search). Nothing here is mocked.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { spawnSync } from 'node:child_process';
import { Worker, type WorkerOptions } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalRunner } from '../../src/main/exec/runner';
import { openDb } from '../../src/main/store/db';
import { Repo } from '../../src/main/store/repo';
import { DEFAULT_FILTERS, type SearchFilters } from '../../src/shared/search';
import type { CommandRunner, MachineId, Session } from '../../src/shared/types';
import { buildTranscripts } from '../helpers/scan-build';
import { SID_A, SID_D, hitsOf, last, session, start } from '../helpers/search-run';

const FIXTURES = path.join(__dirname, '../fixtures/search');
/** Line 3 of a001: its text part is a stored item, its tool_use part isn't (Review Focus 2). */
const STORED = 'a0000000-0000-4000-8000-000000000003';
const F: SearchFilters = DEFAULT_FILTERS;

let tmp: string;
let mod: Awaited<ReturnType<typeof buildTranscripts>>;
let repo: Repo;
const local = new LocalRunner();

/** A folder of projects: the fixtures, plus `extra` files. */
function projects(name: string, extra: (dir: string) => void = () => {}): string {
  const root = path.join(tmp, name);
  fs.cpSync(FIXTURES, path.join(root, '-Users-me-Projects-demo'), { recursive: true });
  extra(path.join(root, '-Users-me-Projects-filler'));
  return root;
}

/** Every worker the sources start, with whether it has exited. */
const workers: { exited: Promise<number> }[] = [];
/** The built search worker chunk, started as the built `?nodeWorker` factory would; it records each worker's exit. */
function createWorker(o: WorkerOptions): Worker {
  const chunks = path.join(tmp, 'build/main/chunks');
  const w = new Worker(path.join(chunks, fs.readdirSync(chunks).find((f) => /^search-worker-.*\.js$/.test(f))!), o);
  workers.push({ exited: new Promise((res) => w.once('exit', res)) });
  return w;
}

function source(projectsDir: string, sessions: Session[], runners: [MachineId, CommandRunner][] = [['local', local]]) {
  return new mod.TranscriptSearch({ repo, runners: new Map(runners), projectsDir, sessions: () => sessions, createWorker });
}

/** Whether `p` settles within `ms`. */
const within = (p: Promise<unknown>, ms: number) => Promise.race([p.then(() => true), new Promise((res) => setTimeout(() => res(false), ms))]);

let fixtures: string;
beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-search-local-'));
  mod = await buildTranscripts(path.join(tmp, 'build'));
  repo = new Repo(openDb(':memory:'));
  for (const id of [SID_A, SID_D]) repo.upsertSession(session(id, 'local'));
  repo.addItems([{ id: STORED, sessionId: SID_A, kind: 'agent', ts: Date.parse('2026-11-20T10:00:03.000Z'), text: 'I will raise the timeout and rerun the check.' }]);
  fixtures = projects('fixtures');
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const lines = (hits: { line?: number; role: string }[]) => hits.map((h) => `${h.line} ${h.role}`).sort();

describe('TranscriptSearch on This Mac', () => {
  test('finds every part but the stored one, with Tool output off; the run ends done', async () => {
    const r = start(source(fixtures, [session(SID_A, 'local'), session(SID_D, 'local')]), 1, ['timeout'], F, ['local']);
    const events = await r.settled;
    const hits = hitsOf(events);
    // Line 3's text is a stored item, so only its tool call is a hit; line 4 is tool output.
    expect(lines(hits)).toEqual(['1 you', '2 thinking', '3 tool-call', '5 other', '6 other', '7 subagent']);
    const call = hits.find((h) => h.role === 'tool-call')!;
    const file = path.join(fixtures, '-Users-me-Projects-demo', `${SID_A}.jsonl`);
    expect(call).toMatchObject({ key: `local:${file}:3:1`, sessionId: SID_A, machine: 'local', source: 'transcript', file, line: 3, ts: Date.parse('2026-11-20T10:00:03.000Z') });
    expect(call.snippet.text).toContain('--timeout 120');
    expect(call.snippet.ranges.length).toBeGreaterThan(0);
    expect(events.every((e) => e.id === 1 && e.removedHits === 0)).toBe(true);
    expect(last(events, 'local')!.status).toEqual({ state: 'done', n: 6 });
    expect(events.some((e) => e.status.state === 'searching' && e.status.total === 2)).toBe(true);
    expect(await within(workers.at(-1)!.exited, 5000)).toBe(true); // every machine done: its worker ends
  });

  test('Tool output on adds the tool-output part; a typo still finds it', async () => {
    const events = await start(source(fixtures, [session(SID_A, 'local')]), 2, ['timout'], { ...F, toolOutput: true }, ['local']).settled;
    expect(lines(hitsOf(events))).toEqual(['1 you', '2 thinking', '3 tool-call', '4 tool-output', '5 other', '6 other', '7 subagent']);
  });

  test('every word must match, the since filter drops old lines, unknown sessions are dropped', async () => {
    const both = await start(source(fixtures, [session(SID_A, 'local'), session(SID_D, 'local')]), 3, ['timeout', 'subagent'], F, ['local']).settled;
    expect(lines(hitsOf(both))).toEqual(['7 subagent']);
    const today = await start(source(fixtures, [session(SID_A, 'local')]), 4, ['timeout'], { ...F, since: 'today' }, ['local']).settled;
    expect(hitsOf(today)).toEqual([]); // the fixtures are from 2026-11-20
    const unlisted = await start(source(fixtures, [session(SID_D, 'local')]), 5, ['timeout'], F, ['local']).settled;
    expect(hitsOf(unlisted)).toEqual([]);
    expect(last(unlisted, 'local')!.status).toEqual({ state: 'done', n: 0 });
  });

  test('hits in removed sessions are only counted, unless Include removed is on', async () => {
    const gone = [session(SID_D, 'local', { trashedAt: 1 })];
    const off = await start(source(fixtures, gone), 6, ['intro'], F, ['local']).settled;
    expect(hitsOf(off)).toEqual([]);
    expect(off.reduce((n, e) => n + e.removedHits, 0)).toBe(2);
    const on = await start(source(fixtures, gone), 7, ['intro'], { ...F, removed: true }, ['local']).settled;
    expect(lines(hitsOf(on))).toEqual(['1 you', '2 claude']);
    expect(on.reduce((n, e) => n + e.removedHits, 0)).toBe(0);
  });

  test('a machine whose search can not run ends failed, with the first line of its error', async () => {
    const broken = new LocalRunner({ env: { PATH: '/nonexistent' } }); // no sh on its PATH
    const events = await start(source(fixtures, [session(SID_A, 'local')], [['local', local], ['gpu-box', broken]]), 8, ['timeout'], F, ['local', 'gpu-box']).settled;
    expect(last(events, 'gpu-box')!.status).toEqual({ state: 'failed', n: 0, error: 'spawn sh ENOENT' });
    expect(last(events, 'local')!.status.state).toBe('done');
  });

  test('a hit lands only on a session listed on its own machine, even with the same session id on two', async () => {
    // build-box is This Mac again, with HOME at a temp folder, so its '' root is that folder's ~/.claude/projects.
    const home = path.join(tmp, 'home-build-box');
    fs.cpSync(FIXTURES, path.join(home, '.claude/projects/-home-dev-demo'), { recursive: true });
    const box = new LocalRunner({ env: { ...process.env, HOME: home } });
    const sessions = [session(SID_A, 'local'), session(SID_D, 'local'), session(SID_A, 'build-box')];
    const events = await start(source(fixtures, sessions, [['local', local], ['build-box', box]]), 12, ['timeout'], F, ['local', 'build-box']).settled;
    const all = [...hitsOf(events, 'local'), ...hitsOf(events, 'build-box')];
    expect(all.every((h) => h.key.startsWith(`${h.machine}:`))).toBe(true);
    expect(lines(hitsOf(events, 'build-box'))).toEqual(lines(hitsOf(events, 'local')));
    expect(hitsOf(events, 'build-box').every((h) => h.sessionId === SID_A && h.file!.startsWith(home))).toBe(true);
    // SID_D is listed on This Mac only: its build-box copy is dropped.
    const intro = await start(source(fixtures, sessions, [['local', local], ['build-box', box]]), 13, ['intro'], F, ['local', 'build-box']).settled;
    expect(lines(hitsOf(intro, 'local'))).toEqual(['1 you', '2 claude']);
    expect(hitsOf(intro, 'build-box')).toEqual([]);
  });

  test('a long line split across chunks is found whole; a line over the worker\'s cap is skipped', async () => {
    const line = (text: string, n: number) => JSON.stringify({
      type: 'user', uuid: `long-${n}`, sessionId: SID_A, timestamp: '2026-11-20T10:00:00.000Z', isSidechain: false, message: { role: 'user', content: text }
    });
    const root = projects('long', (dir) => {
      fs.mkdirSync(dir, { recursive: true });
      // Far over one pipe read (64 KB), with the word at its very end.
      fs.writeFileSync(path.join(dir, 'a.jsonl'), line(`${'filler '.repeat(60_000)}farwordend`, 1) + '\n');
      // Over MAX_LINE (8 MB): dropped, not rescanned chunk after chunk.
      fs.writeFileSync(path.join(dir, 'b.jsonl'), line(`farwordend ${'filler '.repeat(1_300_000)}`, 2) + '\n');
    });
    const events = await start(source(root, [session(SID_A, 'local')]), 14, ['farwordend'], F, ['local']).settled;
    const hits = hitsOf(events);
    expect(hits.map((h) => path.basename(h.file!))).toEqual(['a.jsonl']);
    expect(hits[0].snippet.text.endsWith('farwordend')).toBe(true);
    expect(events.at(-1)!.status).toEqual({ state: 'done', n: 1 });
  });

  test('stops a machine at TX_CAP hits, capped', async () => {
    const root = projects('cap', (dir) => {
      fs.mkdirSync(dir, { recursive: true });
      for (let f = 0; f < 12; f++) {
        const rows = Array.from({ length: 200 }, (_, i) => JSON.stringify({
          type: 'user', uuid: `c-${f}-${i}`, sessionId: SID_A, timestamp: '2026-11-20T10:00:00.000Z', isSidechain: false,
          message: { role: 'user', content: `capword number ${i}` }
        }));
        fs.writeFileSync(path.join(dir, `f${f}.jsonl`), rows.join('\n') + '\n');
      }
    });
    const events = await start(source(root, [session(SID_A, 'local')]), 9, ['capword'], F, ['local']).settled;
    expect(mod.TX_CAP).toBe(2000);
    expect(hitsOf(events)).toHaveLength(mod.TX_CAP);
    expect(events.at(-1)).toMatchObject({ capped: true, status: { state: 'done', n: mod.TX_CAP } });
  });

  describe('a big history', () => {
    let big: string;
    beforeAll(() => {
      big = projects('big', (dir) => {
        fs.mkdirSync(dir, { recursive: true });
        for (let i = 0; i < 1000; i++) fs.writeFileSync(path.join(dir, `${i}.jsonl`), '{"type":"user","message":{"content":"nothing here"}}\n');
      });
    });

    test('progress grows to the total', async () => {
      const events = await start(source(big, [session(SID_A, 'local')]), 10, ['timeout'], F, ['local']).settled;
      const searching = events.flatMap((e) => (e.status.state === 'searching' ? [e.status] : []));
      expect(searching.length).toBeGreaterThan(1);
      expect(searching.every((s) => s.total === 1002)).toBe(true);
      const done = searching.map((s) => s.done);
      expect(done).toEqual([...done].sort((a, b) => a - b));
      expect(done[0]).toBeLessThan(1002);
      expect(events.at(-1)!.status).toEqual({ state: 'done', n: 6 });
      expect(lines(hitsOf(events))).toEqual(['1 you', '2 thinking', '3 tool-call', '5 other', '6 other', '7 subagent']);
    });

    test('stop() mid-search: no more events, and no process is left with the folder in its argv', async () => {
      const left = () => spawnSync('pgrep', ['-f', big], { encoding: 'utf8' }).stdout.trim();
      let stoppedAt = -1, before = '';
      const r = start(source(big, [session(SID_A, 'local')]), 11, ['timeout'], F, ['local'], (e, run) => {
        if (stoppedAt < 0 && e.status.state === 'searching' && e.status.total !== null && e.status.done < e.status.total) {
          before = left(); // the script's own sh has the folder in its argv for as long as it runs
          stoppedAt = run.events.length;
          run.stop();
        }
      });
      const t0 = Date.now();
      while (stoppedAt < 0 && Date.now() - t0 < 30_000) await new Promise((res) => setTimeout(res, 10));
      expect(stoppedAt).toBeGreaterThan(0);
      expect(before).not.toBe('');
      let pids = left();
      for (let i = 0; pids && i < 50; i++) {
        await new Promise((res) => setTimeout(res, 100)); // SIGKILLed: gone once reaped, within ~5 s on a loaded Mac
        pids = left();
      }
      expect(pids).toBe('');
      await new Promise((res) => setTimeout(res, 500)); // a late worker post would land here
      expect(r.events).toHaveLength(stoppedAt);
      expect(await within(workers.at(-1)!.exited, 5000), 'stop() terminates the worker').toBe(true);
    });
  });
});
