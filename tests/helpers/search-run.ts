// Shared by the transcript search integration tests: synthetic sessions, and a run that collects every event.
import type { SearchEvent, SearchFilters, SearchHit } from '../../src/shared/search';
import type { MachineId, Session } from '../../src/shared/types';
import type { TranscriptSource } from '../../src/main/search';

export const SID_A = '5e1d0c2a-7a00-4000-8000-00000000a001'; // api-7a, tests/fixtures/search
export const SID_D = '5e1d0c2a-9100-4000-8000-00000000d091'; // docs-91

export const session = (id: string, machine: MachineId, extra: Partial<Session> = {}): Session => ({
  id, machine, name: id.slice(-4), cwd: '/Users/me/Projects/demo', transcriptPath: '', pid: null, status: 'idle',
  target: { kind: 'none' }, muted: false, lastActivity: 0, ...extra
});

export interface Run {
  events: SearchEvent[];
  stop(): void;
  /** Resolves once every machine has a done or failed event. */
  settled: Promise<SearchEvent[]>;
}

/** Starts `src` and collects its events; `onEvent` may stop it. */
export function start(src: TranscriptSource, id: number, words: string[], f: SearchFilters, machines: MachineId[], onEvent?: (e: SearchEvent, run: Run) => void): Run {
  const events: SearchEvent[] = [];
  const left = new Set(machines);
  let resolve!: (e: SearchEvent[]) => void;
  const settled = new Promise<SearchEvent[]>((r) => (resolve = r));
  const run: Run = { events, settled, stop: () => handle.stop() };
  const handle = src.start(id, words, f, machines, (e) => {
    events.push(e);
    if (e.status.state === 'done' || e.status.state === 'failed') left.delete(e.machine);
    onEvent?.(e, run);
    if (!left.size) resolve(events);
  });
  return run;
}

export const hitsOf = (events: SearchEvent[], machine?: MachineId): SearchHit[] =>
  events.filter((e) => !machine || e.machine === machine).flatMap((e) => e.hits);

export const last = (events: SearchEvent[], machine: MachineId): SearchEvent | undefined => events.filter((e) => e.machine === machine).at(-1);
