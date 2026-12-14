// Points store: daily tallies, session activity, badges earned.
import type { DatabaseSync } from 'node:sqlite';
import type { BadgeId } from '../../shared/points';

export interface PointsDay {
  day: string;
  responses: number;
  quick: number;
  raised: number;
  longestWaitMs: number;
}

export interface PointsStore {
  response(day: string, sessionId: string, quick: boolean): void;
  raised(day: string): void;
  wait(day: string, ms: number): void;
  turn(sessionId: string): void;
  badge(id: BadgeId, scope: string, at: number): boolean;
  days(): PointsDay[];
  sessions(): Record<string, { responses: number; quick: number; turns: number }>;
  badges(): Array<{ id: BadgeId; scope: string; earnedAt: number }>;
  reset(): void;
}

export function pointsStore(db: DatabaseSync): PointsStore {
  return {
    response(day: string, sessionId: string, quick: boolean): void {
      // Update or insert day
      db.prepare(`
        INSERT INTO points_days (day, responses, quick, raised, longest_wait_ms)
        VALUES (?, 1, ?, 0, 0)
        ON CONFLICT(day) DO UPDATE SET
          responses = responses + 1,
          quick = quick + ?
      `).run(day, quick ? 1 : 0, quick ? 1 : 0);

      // Update or insert session
      db.prepare(`
        INSERT INTO points_sessions (session_id, responses, quick, turns)
        VALUES (?, 1, ?, 0)
        ON CONFLICT(session_id) DO UPDATE SET
          responses = responses + 1,
          quick = quick + ?
      `).run(sessionId, quick ? 1 : 0, quick ? 1 : 0);
    },

    raised(day: string): void {
      db.prepare(`
        INSERT INTO points_days (day, responses, quick, raised, longest_wait_ms)
        VALUES (?, 0, 0, 1, 0)
        ON CONFLICT(day) DO UPDATE SET raised = raised + 1
      `).run(day);
    },

    wait(day: string, ms: number): void {
      db.prepare(`
        INSERT INTO points_days (day, responses, quick, raised, longest_wait_ms)
        VALUES (?, 0, 0, 0, ?)
        ON CONFLICT(day) DO UPDATE SET
          longest_wait_ms = MAX(longest_wait_ms, ?)
      `).run(day, ms, ms);
    },

    turn(sessionId: string): void {
      db.prepare(`
        INSERT INTO points_sessions (session_id, responses, quick, turns)
        VALUES (?, 0, 0, 1)
        ON CONFLICT(session_id) DO UPDATE SET turns = turns + 1
      `).run(sessionId);
    },

    badge(id: BadgeId, scope: string, at: number): boolean {
      // Already earned ((id, scope) is the primary key) is ignored and returns false; any other failure throws.
      return Number(db.prepare('INSERT OR IGNORE INTO badges (id, scope, earned_at) VALUES (?, ?, ?)').run(id, scope, at).changes) > 0;
    },

    days(): PointsDay[] {
      const rows = db.prepare('SELECT day, responses, quick, raised, longest_wait_ms FROM points_days ORDER BY day').all() as Array<{
        day: string;
        responses: number;
        quick: number;
        raised: number;
        longest_wait_ms: number;
      }>;
      return rows.map(r => ({
        day: r.day,
        responses: r.responses,
        quick: r.quick,
        raised: r.raised,
        longestWaitMs: r.longest_wait_ms
      }));
    },

    sessions(): Record<string, { responses: number; quick: number; turns: number }> {
      const rows = db.prepare('SELECT session_id, responses, quick, turns FROM points_sessions').all() as Array<{
        session_id: string;
        responses: number;
        quick: number;
        turns: number;
      }>;
      const result: Record<string, { responses: number; quick: number; turns: number }> = {};
      for (const r of rows) {
        result[r.session_id] = { responses: r.responses, quick: r.quick, turns: r.turns };
      }
      return result;
    },

    badges(): Array<{ id: BadgeId; scope: string; earnedAt: number }> {
      const rows = db.prepare('SELECT id, scope, earned_at FROM badges ORDER BY earned_at').all() as Array<{
        id: string;
        scope: string;
        earned_at: number;
      }>;
      return rows.map(r => ({
        id: r.id as BadgeId,
        scope: r.scope,
        earnedAt: r.earned_at
      }));
    },

    reset(): void {
      db.exec('DELETE FROM points_days; DELETE FROM points_sessions; DELETE FROM badges;');
    }
  };
}
