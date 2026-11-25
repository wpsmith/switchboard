// The Search service (search spec 5.9, 5.11): MessageSearch over a real node:sqlite store, the machine states,
// and one search at a time across transcript sources.
import { describe, expect, test } from 'vitest';
import { openDb } from '../../../src/main/store/db';
import { Repo } from '../../../src/main/store/repo';
import { Search, type TranscriptSource } from '../../../src/main/search';
import { DEFAULT_FILTERS, type SearchEvent } from '../../../src/shared/search';
import type { Machine, Session, ThreadItem } from '../../../src/shared/types';

const NOW = Date.now();
const HOUR = 3_600_000;

const session = (id: string, machine = 'local', extra: Partial<Session> = {}): Session => ({
  id, machine, name: id, cwd: `/Users/me/Projects/demo/${id}`, transcriptPath: `/Users/me/.claude/projects/demo/${id}.jsonl`,
  pid: null, status: 'idle', target: { kind: 'none' }, muted: false, lastActivity: NOW, ...extra
});
const item = (id: string, sessionId: string, ts: number, text: string): ThreadItem => ({ id, sessionId, kind: 'agent', ts, text });
const machine = (id: string, extra: Partial<Machine> = {}): Machine => ({ id, label: id === 'local' ? 'This Mac' : id, state: 'connected', since: 0, enabled: true, ...extra });

function setup(sessions: Session[], machines: Machine[], transcripts?: TranscriptSource) {
  const db = openDb(':memory:');
  const repo = new Repo(db);
  for (const s of sessions) repo.upsertSession(s);
  const search = new Search({ db, repo, sessions: () => sessions, machines: () => machines, runners: new Map(), projectsDir: '/tmp/none', transcripts });
  const events: SearchEvent[] = [];
  search.on('event', (e) => events.push(e));
  return { repo, search, events };
}

/** MOCK: a TranscriptSource that records each start and stop and hands the test its emit, standing in for T11's real one. */
function recordingSource() {
  const runs: { id: number; machines: string[]; stopped: boolean; emit: (e: SearchEvent) => void }[] = [];
  const source: TranscriptSource = {
    start(id, _words, _f, machines, emit) {
      const r = { id, machines, stopped: false, emit };
      runs.push(r);
      return { stop: () => void (r.stopped = true) };
    }
  };
  return { source, runs };
}

const event = (id: number): SearchEvent => ({ id, machine: 'local', hits: [], removedHits: 0, status: { state: 'done', n: 0 } });

describe('Search', () => {
  test('run returns the stored groups and counts removed sessions apart, unless Include removed is on', () => {
    const { repo, search } = setup([session('api-7a'), session('old-3d', 'local', { trashedAt: NOW - HOUR })], [machine('local')]);
    repo.addItems([
      item('m1', 'api-7a', NOW - HOUR, 'Took the migration lock before step 6.'),
      item('m2', 'api-7a', NOW - 2 * HOUR, 'The migration finished.'),
      item('m3', 'old-3d', NOW - 3 * HOUR, 'An old migration.')
    ]);
    const r = search.run(1, 'migratoin', DEFAULT_FILTERS);
    expect(r.id).toBe(1);
    expect(r.groups.map((g) => [g.sessionId, g.removed, g.hits.map((h) => h.key)])).toEqual([['api-7a', false, ['m1', 'm2']]]);
    expect(r.removedHits).toBe(1);
    expect(r.capped).toBe(false);
    expect(r.machines).toEqual({ local: { state: 'done', n: 2 } });

    const all = search.run(2, 'migratoin', { ...DEFAULT_FILTERS, removed: true });
    expect(all.groups.map((g) => [g.sessionId, g.removed])).toEqual([['api-7a', false], ['old-3d', true]]);
    expect(all.removedHits).toBe(0);
    expect(all.machines.local).toEqual({ state: 'done', n: 3 });
  });

  test('an unreachable or turned-off remote is offline, with its stored messages up to their newest time', () => {
    const { repo, search } = setup(
      [session('api-7a'), session('web-b8', 'build-box'), session('eval-12', 'gpu-box')],
      [machine('local'), machine('build-box', { state: 'unreachable' }), machine('gpu-box', { enabled: false })]
    );
    repo.addItems([
      item('a', 'api-7a', NOW - HOUR, 'migration'),
      item('b', 'web-b8', NOW - 2 * HOUR, 'migration done'),
      item('b2', 'web-b8', NOW - 5 * HOUR, 'nothing here'),
      item('c', 'eval-12', NOW - 3 * HOUR, 'unrelated')
    ]);
    const r = search.run(1, 'migration', DEFAULT_FILTERS);
    expect(r.machines).toEqual({
      local: { state: 'done', n: 1 },
      'build-box': { state: 'offline', n: 1, storedTo: NOW - 2 * HOUR },
      'gpu-box': { state: 'offline', n: 0, storedTo: NOW - 3 * HOUR }
    });
    // Only the machines in scope get a state.
    expect(Object.keys(search.run(2, 'migration', { ...DEFAULT_FILTERS, where: 'remote' }).machines)).toEqual(['build-box', 'gpu-box']);
    expect(Object.keys(search.run(3, 'migration', { ...DEFAULT_FILTERS, machine: 'local' }).machines)).toEqual(['local']);
  });

  test('with a transcript source, the reachable machines are searching; a second run stops the first', () => {
    const { source, runs } = recordingSource();
    const { search } = setup([session('api-7a')], [machine('local'), machine('build-box'), machine('gpu-box', { state: 'unreachable' })], source);
    const r = search.run(1, 'migration', DEFAULT_FILTERS);
    expect(r.machines.local).toEqual({ state: 'searching', n: 0, done: 0, total: null });
    expect(r.machines['build-box']).toEqual({ state: 'searching', n: 0, done: 0, total: null });
    expect(r.machines['gpu-box']).toMatchObject({ state: 'offline' });
    expect(runs.map((x) => [x.id, x.machines])).toEqual([[1, ['local', 'build-box']]]);

    search.run(2, 'migration lock', DEFAULT_FILTERS);
    expect(runs.map((x) => [x.id, x.stopped])).toEqual([[1, true], [2, false]]);

    // Transcripts off: no source starts, and every reachable machine is done.
    const off = search.run(3, 'migration', { ...DEFAULT_FILTERS, transcripts: false });
    expect(runs).toHaveLength(2);
    expect(runs[1].stopped).toBe(true);
    expect(off.machines.local).toEqual({ state: 'done', n: 0 });
  });

  test('an event from an older or cancelled id is never emitted', () => {
    const { source, runs } = recordingSource();
    const { search, events } = setup([session('api-7a')], [machine('local')], source);
    search.run(1, 'migration', DEFAULT_FILTERS);
    search.run(2, 'migration', DEFAULT_FILTERS);
    runs[0].emit(event(1));
    runs[1].emit(event(1)); // a stale id through the current emit is dropped too
    runs[1].emit(event(2));
    expect(events.map((e) => e.id)).toEqual([2]);

    search.cancel(1); // not the current one: nothing stops
    expect(runs[1].stopped).toBe(false);
    search.cancel(2);
    expect(runs[1].stopped).toBe(true);
    runs[1].emit(event(2));
    expect(events.map((e) => e.id)).toEqual([2]);
  });

  test('an event emitted inside start is kept, and its n counts the stored hits on that machine too', () => {
    const source: TranscriptSource = {
      start(id, _w, _f, _m, emit) {
        emit({ id, machine: 'local', hits: [], removedHits: 0, status: { state: 'searching', n: 1, done: 0, total: 3 } });
        return { stop() {} };
      }
    };
    const { repo, search, events } = setup([session('api-7a')], [machine('local')], source);
    repo.addItems([item('m1', 'api-7a', NOW, 'The migration finished.')]);
    search.run(1, 'migration', DEFAULT_FILTERS);
    expect(events.map((e) => e.status)).toEqual([{ state: 'searching', n: 2, done: 0, total: 3 }]);
  });

  test('around gives the item with the one before and after it', () => {
    const { repo, search } = setup([session('api-7a')], [machine('local')]);
    repo.addItems([item('x1', 'api-7a', 1, 'one'), item('x2', 'api-7a', 2, 'two'), item('x3', 'api-7a', 3, 'three'), item('x4', 'api-7a', 4, 'four')]);
    expect(search.around('api-7a', 'x2').map((i) => i.id)).toEqual(['x1', 'x2', 'x3']);
  });
});
