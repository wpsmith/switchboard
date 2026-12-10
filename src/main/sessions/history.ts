import type { Session, CommandRunner, MachineId } from '../../shared/types';

export interface CheckHistoryOptions {
  live(s: Session): boolean;
  machineOnline(m: MachineId): boolean;
  runner(m: MachineId): CommandRunner | undefined;
  stat(p: string): Promise<unknown>;
  now: number;
  known: ReadonlyMap<string, number>;
}

/**
 * Checks which sessions have deleted transcripts. Returns the new session id → historyGone map.
 * Checks only sessions that aren't live.
 * Locally, stat: only ENOENT sets it. Any other error, or an empty transcriptPath, keeps previous value or unset.
 * For a remote machine: one batched test -e per machine, only while connected. Paths are arguments, never in the script.
 * A path that exists again clears its entry.
 */
export async function checkHistory(
  sessions: Session[],
  o: CheckHistoryOptions
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  const local: Session[] = [];
  const byMachine = new Map<MachineId, Session[]>();

  // Group sessions by machine, skip live ones
  for (const s of sessions) {
    if (o.live(s)) continue;
    if (!s.transcriptPath) {
      // Empty path: keep previous or unset
      const prev = o.known.get(s.id);
      if (prev) result.set(s.id, prev);
      continue;
    }
    if (s.machine === 'local') {
      local.push(s);
    } else {
      const list = byMachine.get(s.machine);
      if (list) list.push(s);
      else byMachine.set(s.machine, [s]);
    }
  }

  // Check local sessions with stat
  for (const s of local) {
    try {
      await o.stat(s.transcriptPath);
      // Exists: clear historyGone
    } catch (e: any) {
      if (e.code === 'ENOENT') {
        // Doesn't exist: set historyGone
        result.set(s.id, o.known.get(s.id) ?? o.now);
      } else {
        // Other error: keep previous or unset
        const prev = o.known.get(s.id);
        if (prev) result.set(s.id, prev);
      }
    }
  }

  // Check remote sessions with batched test -e
  for (const [machine, machineSessions] of byMachine) {
    if (!o.machineOnline(machine)) {
      // Offline: keep previous or unset for all
      for (const s of machineSessions) {
        const prev = o.known.get(s.id);
        if (prev) result.set(s.id, prev);
      }
      continue;
    }
    const runner = o.runner(machine);
    if (!runner) {
      // No runner: keep previous or unset
      for (const s of machineSessions) {
        const prev = o.known.get(s.id);
        if (prev) result.set(s.id, prev);
      }
      continue;
    }

    // Batched test -e: paths as arguments, chunked in groups of 200
    const paths = machineSessions.map((s) => s.transcriptPath);
    const script = 'for p; do test -e "$p" || printf "%s\\n" "$p"; done';
    const CHUNK_SIZE = 200;
    const missing = new Set<string>();
    let hadError = false;

    for (let i = 0; i < paths.length; i += CHUNK_SIZE) {
      const chunk = paths.slice(i, i + CHUNK_SIZE);
      const argv = ['sh', '-c', script, 'sh', ...chunk];

      try {
        const r = await runner.run(argv);
        if (r.code === 0) {
          // Output contains paths that don't exist in this chunk
          for (const line of r.stdout.split('\n')) {
            if (line.trim()) missing.add(line);
          }
        } else {
          hadError = true;
          break;
        }
      } catch {
        hadError = true;
        break;
      }
    }

    if (!hadError) {
      for (const s of machineSessions) {
        if (missing.has(s.transcriptPath)) {
          // Doesn't exist
          result.set(s.id, o.known.get(s.id) ?? o.now);
        }
        // Exists: clear historyGone (don't add to result)
      }
    } else {
      // Error: keep previous or unset
      for (const s of machineSessions) {
        const prev = o.known.get(s.id);
        if (prev) result.set(s.id, prev);
      }
    }
  }

  return result;
}

/**
 * Fast path for the follower's watch error. Returns true if the path doesn't exist (ENOENT).
 */
export async function historyGoneNow(path: string, stat: (p: string) => Promise<unknown>): Promise<boolean> {
  try {
    await stat(path);
    return false;
  } catch (e: any) {
    return e.code === 'ENOENT';
  }
}
