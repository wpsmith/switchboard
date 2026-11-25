import { EventEmitter } from 'node:events';
import type { DatabaseSync } from 'node:sqlite';
import type { CommandRunner, Machine, MachineId, Session, ThreadItem } from '../../shared/types';
import { groupHits, type MachineSearch, type SearchEvent, type SearchFilters, type SearchResults } from '../../shared/search';
import { queryWords } from '../../shared/search-match';
import type { Repo } from '../store/repo';
import { MessageSearch } from './messages';

/** Dark launch until Stage 2 is complete (Task 12 removes this): Core searches transcripts only with SWITCHBOARD_TRANSCRIPTS=1 (R6). */
export const transcriptsEnabled = (): boolean => process.env.SWITCHBOARD_TRANSCRIPTS === '1';

/** Transcript search on the given machines (TranscriptSearch, transcripts.ts); `emit` takes its events, `stop` ends them. */
export interface TranscriptSource {
  start(id: number, words: string[], f: SearchFilters, machines: MachineId[], emit: (e: SearchEvent) => void): { stop(): void };
}

export interface SearchDeps {
  db: DatabaseSync;
  repo: Repo;
  /** Every session, removed ones too: their hits are counted apart (spec 5.8). */
  sessions(): Session[];
  machines(): Machine[];
  runners: Map<MachineId, CommandRunner>;
  projectsDir: string;
  /** Undefined: no transcripts are searched (FakeCore without a fixture's `search.transcripts`). */
  transcripts?: TranscriptSource;
}

/**
 * The search Core and FakeCore serve (search spec 5.9, 5.11): stored messages at once, transcripts as events.
 * One search runs at a time, app-wide: each run stops the one before, and events from any other id are dropped.
 */
export class Search {
  private readonly messages: MessageSearch;
  private readonly emitter = new EventEmitter();
  private current: { id: number; stop(): void } | null = null;

  constructor(private readonly deps: SearchDeps) {
    this.messages = new MessageSearch(deps.db);
  }

  run(id: number, query: string, f: SearchFilters): SearchResults {
    if (this.current) this.cancel(this.current.id);
    const words = queryWords(query);
    const sessions = new Map(this.deps.sessions().map((s) => [s.id, s]));
    const { hits, capped } = this.messages.search(words, f, sessions);
    const gone = (sid: string) => sessions.get(sid)?.trashedAt != null;
    const { groups, removedHits } = groupHits(hits, f.removed ? () => false : gone);
    if (f.removed) for (const g of groups) g.removed = gone(g.sessionId);

    const n = new Map<MachineId, number>();
    for (const g of groups) n.set(g.machine, (n.get(g.machine) ?? 0) + g.hits.length);
    const inScope = (m: MachineId) =>
      (f.machine === 'all' || f.machine === m) && (f.where === 'all' || (f.where === 'local') === (m === 'local'));
    const ids = ['local', ...this.deps.machines().map((m) => m.id).filter((m) => m !== 'local')].filter(inScope);
    const byId = new Map(this.deps.machines().map((m) => [m.id, m]));
    const searching = !!(this.deps.transcripts && f.transcripts && words.length);
    const machines: Record<MachineId, MachineSearch> = {};
    const reachable: MachineId[] = [];
    for (const m of ids) {
      const k = n.get(m) ?? 0, mc = byId.get(m);
      if (m !== 'local' && (mc?.state !== 'connected' || !mc.enabled)) machines[m] = { state: 'offline', n: k, storedTo: this.deps.repo.lastItemTs(m) };
      else {
        reachable.push(m);
        machines[m] = searching ? { state: 'searching', n: k, done: 0, total: null } : { state: 'done', n: k };
      }
    }

    if (searching && reachable.length) {
      // Current before start, so an event emitted inside start isn't dropped.
      const cur = { id, stop: () => {} };
      this.current = cur;
      const run = this.deps.transcripts!.start(id, words, f, reachable, (e) => {
        // A machine's count is its stored hits plus its transcript hits.
        if (e.id === id && this.current === cur) this.emitter.emit('event', { ...e, status: { ...e.status, n: e.status.n + (n.get(e.machine) ?? 0) } });
      });
      cur.stop = () => run.stop();
    }
    return { id, groups, removedHits, capped, machines };
  }

  /** Stops search `id` if it's the one running; a later id's search is left alone. */
  cancel(id: number): void {
    if (this.current?.id !== id) return;
    const c = this.current;
    this.current = null;
    c.stop();
  }

  around(sessionId: string, itemId: string): ThreadItem[] {
    return this.deps.repo.around(sessionId, itemId);
  }

  on(ev: 'event', cb: (e: SearchEvent) => void): () => void {
    this.emitter.on(ev, cb);
    return () => this.emitter.off(ev, cb);
  }
}
