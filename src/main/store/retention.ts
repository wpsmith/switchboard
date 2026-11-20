import type { Repo } from './repo';

const DAY_MS = 86_400_000;

/** Removes items and closed asks of sessions inactive longer than `retentionDays`; never saved answers or to-dos (spec 6.6). */
export function pruneRetention(repo: Repo, retentionDays: number, now: number): number {
  if (!(retentionDays > 0)) return 0; // a bad setting must not wipe the store
  return repo.pruneInactive(now - retentionDays * DAY_MS);
}
