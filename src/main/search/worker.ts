// The worker thread behind TranscriptSearch (search spec 5.9, 5.11): one per search, so transcript lines never touch
// main's thread. Main sends each machine's stream as `{ machine, chunk }`, then `{ machine, end: true }`; the worker
// posts that machine's new hits and progress at most every POST_MS, and at its end at once, with `end: true`.
import { parentPort, workerData } from 'node:worker_threads';
import type { HitRole, SearchHit } from '../../shared/search';
import { matchText, snippet } from '../../shared/search-match';
import { LineBuffer } from '../transcript/follow';
import { parseGrepLine, parseMarker } from './grep';
import { SNIP_WINDOW } from './messages';
import { linePartsOf } from './parts';

/** The worker batches its posts this often, at most. */
export const POST_MS = 100;

export interface WorkerInit {
  words: string[];
  sinceMs: number;
  toolOutput: boolean;
}
/** A matching part of a transcript line; main dedups it and maps it to its session. */
export interface RawHit {
  file: string;
  line: number;
  uuid: string;
  sessionId: string;
  ts: number;
  role: HitRole;
  i: number;
  score: number;
  snippet: SearchHit['snippet'];
}
export type ToWorker = { machine: string; chunk: string } | { machine: string; end: true };
export interface FromWorker {
  machine: string;
  hits: RawHit[];
  done: number;
  total: number | null;
  end?: true;
}

interface Machine {
  buf: LineBuffer;
  hits: RawHit[];
  done: number;
  total: number | null;
  dirty: boolean;
}

const init = workerData as Partial<WorkerInit> | null;
// Guarded like scan-worker: only a worker started with search data does anything.
if (parentPort && Array.isArray(init?.words)) {
  const port = parentPort;
  const { words, sinceMs, toolOutput } = init as WorkerInit;
  const machines = new Map<string, Machine>();
  let lastPost = -Infinity;
  let timer: NodeJS.Timeout | undefined;

  const take = (m: Machine, l: string): void => {
    const marker = parseMarker(l);
    if (marker) {
      if ('total' in marker) m.total = marker.total;
      else m.done += marker.done;
      m.dirty = true;
      return;
    }
    const g = parseGrepLine(l);
    const p = g && linePartsOf(g.json);
    if (!g || !p || p.ts < sinceMs) return;
    for (const part of p.parts) {
      if (part.role === 'tool-output' && !toolOutput) continue;
      const hit = matchText(words, part.text);
      if (!hit) continue;
      m.hits.push({ file: g.file, line: g.line, uuid: p.uuid, sessionId: p.sessionId, ts: p.ts, role: part.role, i: part.i, score: hit.score, snippet: snippet(part.text, hit.ranges, SNIP_WINDOW) });
      m.dirty = true;
    }
  };

  const post = (machine: string, m: Machine, end?: true): void => {
    port.postMessage({ machine, hits: m.hits, done: m.done, total: m.total, ...(end && { end }) } satisfies FromWorker);
    m.hits = [];
    m.dirty = false;
  };

  const flush = (): void => {
    clearTimeout(timer);
    timer = undefined;
    lastPost = Date.now();
    for (const [machine, m] of machines) if (m.dirty) post(machine, m);
  };

  port.on('message', (msg: ToWorker) => {
    let m = machines.get(msg.machine);
    if (!m) machines.set(msg.machine, (m = { buf: new LineBuffer(), hits: [], done: 0, total: null, dirty: false }));
    if ('chunk' in msg) {
      for (const l of m.buf.push(msg.chunk)) take(m, l);
      const wait = lastPost + POST_MS - Date.now();
      if (wait <= 0) flush();
      else timer ??= setTimeout(flush, wait);
      return;
    }
    for (const l of m.buf.push('\n')) take(m, l); // the last line, if it had no newline
    machines.delete(msg.machine);
    post(msg.machine, m, true);
  });
}
