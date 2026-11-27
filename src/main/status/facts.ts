import type { StatusFacts, StatusUpdateRef } from '../../shared/status';
import type { SessionStatus, MachineState } from '../../shared/types';
import { hhmm } from '../../shared/status';

export class StatusWatch {
  private sessions = new Map<string, StatusFacts>();

  load(lasts: Map<string, StatusUpdateRef>, since: Map<string, number>, startedAt: number): void {
    for (const [sessionId, lastRef] of lasts) {
      const sinceCount = since.get(sessionId) || 0;
      this.sessions.set(sessionId, {
        last: lastRef,
        since: sinceCount,
        gap: { reason: `Switchboard started at ${hhmm(startedAt)}, after that update`, at: startedAt },
      });
    }
  }

  asked(sessionId: string, ts: number): void {
    const facts = this.getOrCreate(sessionId);
    facts.pending = { ts };
  }

  /** A send that was held: the ask made at `ts` is taken back, leaving what was pending before (if its reply hasn't come). */
  unasked(sessionId: string, ts: number, before: StatusFacts['pending']): void {
    const facts = this.sessions.get(sessionId);
    if (facts?.pending?.ts === ts) facts.pending = before;
  }

  updated(sessionId: string, ref: StatusUpdateRef): void {
    this.sessions.set(sessionId, {
      last: ref,
      since: 0,
    });
  }

  items(sessionId: string, n: number): void {
    const facts = this.getOrCreate(sessionId);
    facts.since += n;
  }

  status(sessionId: string, status: SessionStatus, at: number): void {
    const facts = this.sessions.get(sessionId);
    if (!facts) return;

    if (status === 'idle') {
      if (facts.last && facts.idleAt === undefined) {
        facts.idleAt = at;
      }
    } else if (status === 'busy') {
      if (facts.idleAt !== undefined && facts.busyAfter === undefined) {
        facts.busyAfter = at;
      }
    } else if (status === 'ended') {
      facts.pending = undefined;
      if (facts.last && !facts.gap) {
        facts.gap = { reason: `the session restarted at ${hhmm(at)}`, at };
      }
    }
  }

  restarted(sessionId: string, at: number): void {
    const facts = this.sessions.get(sessionId);
    if (!facts || !facts.last || facts.gap) return;

    facts.gap = { reason: `the session restarted at ${hhmm(at)}`, at };
  }

  machine(label: string, sessionIds: string[], state: MachineState, at: number): void {
    for (const sessionId of sessionIds) {
      const facts = this.sessions.get(sessionId);
      if (!facts || !facts.last) continue;

      if (state === 'connected') {
        // Complete existing unreachable gap
        if (facts.gap && facts.gap.reason.includes('was unreachable since')) {
          facts.gap.reason = `${label} was unreachable from ${hhmm(facts.gap.at)} to ${hhmm(at)}`;
        }
      } else {
        // Open new unreachable gap (first gap wins)
        if (!facts.gap) {
          facts.gap = { reason: `${label} was unreachable since ${hhmm(at)}`, at };
        }
      }
    }
  }

  followerStopped(sessionId: string, at: number): void {
    const facts = this.sessions.get(sessionId);
    if (!facts || !facts.last || facts.gap) return;

    facts.gap = { reason: `its transcript wasn't followed from ${hhmm(at)}`, at };
  }

  facts(sessionId: string): StatusFacts | undefined {
    return this.sessions.get(sessionId);
  }

  all(): Record<string, StatusFacts> {
    return Object.fromEntries(this.sessions);
  }

  private getOrCreate(sessionId: string): StatusFacts {
    let facts = this.sessions.get(sessionId);
    if (!facts) {
      facts = { since: 0 };
      this.sessions.set(sessionId, facts);
    }
    return facts;
  }
}
