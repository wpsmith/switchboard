// The worker thread behind TranscriptSearch (search spec 5.9, 5.11): one per search, so transcript lines never touch
// main's thread. Main sends each machine's stream as `{ machine, chunk }`, then `{ machine, end: true }`; the worker
// posts that machine's new hits and progress at most every POST_MS, and at its end at once, with `end: true`.
import { parentPort, workerData } from 'node:worker_threads';
import type { HitRole, SearchHit } from '../../shared/search';
import { matchText, snippet } from '../../shared/search-match';
import { parseGrepLine, parseMarker } from './grep';
import { SNIP_WINDOW } from './messages';
import { linePartsOf } from './parts';

/** The worker batches its posts this often, at most. */
export const POST_MS = 100;
/** The longest line the worker searches, in characters. */
export const MAX_LINE = 8 * 1024 * 1024;

/**
 * Splits a stream into lines, looking at each chunk once: a line that comes in many chunks is joined only at its end,
 * not re-split on every chunk.
 * ponytail: a line over MAX_LINE (a huge tool output, say) is dropped unread; raise it if such lines must be found.
 */
export class Lines {
  private rest: string[] = [];
  private size = 0;
  private over = false;

  push(chunk: string): string[] {
    const out: string[] = [];
    let at = 0;
    for (let nl = chunk.indexOf('\n'); nl >= 0; nl = chunk.indexOf('\n', at)) {
      this.add(chunk.slice(at, nl));
      if (!this.over) out.push(this.rest.join(''));
      this.rest = [];
      this.size = 0;
      this.over = false;
      at = nl + 1;
    }
    this.add(chunk.slice(at));
    return out;
  }

  private add(s: string): void {
    if (this.over || !s) return;
    this.size += s.length;
    if (this.size > MAX_LINE) {
      this.over = true;
      this.rest = [];
    } else this.rest.push(s);
  }
}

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
  buf: Lines;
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
    if (!m) machines.set(msg.machine, (m = { buf: new Lines(), hits: [], done: 0, total: null, dirty: false }));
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
