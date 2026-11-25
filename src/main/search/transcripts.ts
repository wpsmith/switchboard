/// <reference types="electron-vite/node" />
import type { Worker, WorkerOptions } from 'node:worker_threads';
import { sinceMs, type SearchEvent, type SearchFilters, type SearchHit } from '../../shared/search';
import type { CommandRunner, MachineId, RunResult, Session } from '../../shared/types';
import type { Repo } from '../store/repo';
import { SEARCH_SH, grepPattern } from './grep';
import type { TranscriptSource } from './index';
import type { FromWorker, ToWorker, WorkerInit } from './search-worker';
import createWorker from './search-worker?nodeWorker';

/** The most transcript hits one machine gives a search; then its stream stops (plan Global Constraints). */
export const TX_CAP = 2000;

export interface TranscriptDeps {
  repo: Repo;
  runners: Map<MachineId, CommandRunner>;
  /** This Mac's transcripts; a remote searches its own `$HOME/.claude/projects`. */
  projectsDir: string;
  /** Every session, removed ones too: hits of any other session are dropped (spec 5.3). */
  sessions(): Session[];
  /** The worker factory; tests pass one that watches the worker's exit. Default: the `?nodeWorker` one. */
  createWorker?: (o: WorkerOptions) => Worker;
}

interface Run {
  stream?: { stop(): void };
  /** Hits so far, removed ones too (for TX_CAP). */
  all: number;
  /** Hits shown so far: the chip's count, like stored ones. */
  n: number;
  result?: RunResult;
  over: boolean;
}

/**
 * Transcript search (search spec 5.9): one `SEARCH_SH` stream per machine, one worker for the search. Main only moves
 * chunks to the worker, then dedups each batch of its hits against the store, maps them to sessions and emits them.
 */
export class TranscriptSearch implements TranscriptSource {
  constructor(private readonly deps: TranscriptDeps) {}

  start(id: number, words: string[], f: SearchFilters, machines: MachineId[], emit: (e: SearchEvent) => void): { stop(): void } {
    const runs = new Map<MachineId, Run>(machines.map((m) => [m, { all: 0, n: 0, over: false }]));
    let stopped = false;
    let worker: Worker | undefined;
    const finish = (m: MachineId, r: Run, status: SearchEvent['status'], extra: Partial<SearchEvent> = {}) => {
      r.over = true;
      emit({ id, machine: m, hits: [], removedHits: 0, ...extra, status });
      if ([...runs.values()].every((x) => x.over)) void worker?.terminate(); // nothing left for it to do
    };

    try {
      worker = (this.deps.createWorker ?? createWorker)({ workerData: { words, sinceMs: sinceMs(f.since, Date.now()), toolOutput: f.toolOutput } satisfies WorkerInit });
    } catch (e) {
      const error = `The search worker didn't start: ${e instanceof Error ? e.message : String(e)}`;
      for (const [m, r] of runs) finish(m, r, { state: 'failed', n: 0, error });
      return { stop() {} };
    }
    const w = worker;
    const stopAll = () => {
      stopped = true;
      for (const r of runs.values()) r.stream?.stop();
      void w.terminate();
    };

    w.on('message', (msg: FromWorker) => {
      const r = runs.get(msg.machine);
      if (stopped || !r || r.over) return;
      const { hits, removedHits } = this.place(msg, f);
      let kept = hits, removed = removedHits;
      const room = TX_CAP - r.all;
      const capped = hits.length + removedHits > room;
      if (capped) {
        // ponytail: a capped batch keeps its hits before its removed-session counts
        kept = hits.slice(0, room);
        removed = Math.min(removedHits, room - kept.length);
        r.stream?.stop();
      }
      r.all += kept.length + removed;
      r.n += kept.length;
      if (capped) return finish(msg.machine, r, { state: 'done', n: r.n }, { hits: kept, removedHits: removed, capped: true });
      if (msg.end) return finish(msg.machine, r, status(r.result, r.n), { hits: kept, removedHits: removed });
      emit({ id, machine: msg.machine, hits: kept, removedHits: removed, status: { state: 'searching', n: r.n, done: msg.done, total: msg.total } });
    });
    w.on('error', (e: Error) => {
      if (stopped) return;
      for (const [m, r] of runs) if (!r.over) finish(m, r, { state: 'failed', n: r.n, error: `The search worker failed: ${e.message}` });
      stopAll();
    });

    for (const [m, r] of runs) {
      const runner = this.deps.runners.get(m);
      if (!runner) {
        finish(m, r, { state: 'failed', n: 0, error: 'This machine has no connection.' });
        continue;
      }
      const longest = words.reduce((a, b) => (b.length > a.length ? b : a), '');
      // Every value is a positional argument, never script text (plan Global Constraints, shell safety).
      const argv = ['sh', '-c', SEARCH_SH, 'sh', m === 'local' ? this.deps.projectsDir : '', grepPattern(longest), f.toolOutput ? '0' : '1'];
      const s = runner.stream(argv, (chunk) => {
        if (!stopped && !r.over) w.postMessage({ machine: m, chunk } satisfies ToWorker);
      });
      r.stream = s;
      void s.done.then((res) => {
        if (stopped || r.over) return;
        r.result = res;
        // After its last chunk, so the worker's end post carries every hit.
        w.postMessage({ machine: m, end: true } satisfies ToWorker);
      });
    }
    return { stop: stopAll };
  }

  /** The worker's hits, deduped against stored items, mapped to the sessions listed on their machine, and split by removed (spec 5.3, 5.8). */
  private place(msg: FromWorker, f: SearchFilters): { hits: SearchHit[]; removedHits: number } {
    const stored = this.deps.repo.existingIds([...new Set(msg.hits.filter((h) => h.role === 'claude' || h.role === 'you').map((h) => h.uuid))]);
    // A session id is its file's name, so the same id can be listed on two machines: a hit keeps to its own.
    const sessions = new Map(this.deps.sessions().filter((s) => s.machine === msg.machine).map((s) => [s.id, s]));
    const hits: SearchHit[] = [];
    let removedHits = 0;
    for (const h of msg.hits) {
      const s = sessions.get(h.sessionId);
      // A stored item already matches its line's text; a tool call or thinking on the same line is never stored.
      if (!s || ((h.role === 'claude' || h.role === 'you') && stored.has(h.uuid))) continue;
      if (s.trashedAt != null && !f.removed) {
        removedHits++;
        continue;
      }
      hits.push({
        key: `${msg.machine}:${h.file}:${h.line}:${h.i}`, sessionId: h.sessionId, machine: msg.machine, source: 'transcript',
        role: h.role, ts: h.ts, score: h.score, snippet: h.snippet, file: h.file, line: h.line
      });
    }
    return { hits, removedHits };
  }
}

/** Exit 0, 1 and 123 are the script's done (spec 5.9); anything else failed, with stderr's first line. */
function status(r: RunResult | undefined, n: number): SearchEvent['status'] {
  if (r && [0, 1, 123].includes(r.code)) return { state: 'done', n };
  const line = r?.stderr.split('\n').map((l) => l.trim()).find(Boolean);
  return { state: 'failed', n, error: line ?? `The search exited with code ${r?.code}.` };
}
