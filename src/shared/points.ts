export type BadgeId = 'first-cup' | 'steady-hands' | 'open-all-week' | 'clean-slate' | 'century' | 'regulars-favourite' | 'old-friends';

export const BADGES: Record<BadgeId, { name: string; for: 'you' | 'regular'; how: string }> = {
  'first-cup': { name: 'First cup', for: 'you', how: 'your first response' },
  'steady-hands': { name: 'Steady hands', for: 'you', how: '5 days in a row, each with at least one response and nothing waiting over an hour' },
  'open-all-week': { name: 'Open all week', for: 'you', how: '7 such days in a row' },
  'clean-slate': { name: 'Clean slate', for: 'you', how: 'a day when every ask raised got a response' },
  'century': { name: 'Century', for: 'you', how: '100 responses in all' },
  'regulars-favourite': { name: "Regular's favourite", for: 'regular', how: "10 quick responses to that regular's agents" },
  'old-friends': { name: 'Old friends', for: 'regular', how: "50 responses to that regular's agents" }
};

/** Checks a regular's badge from the window at the IPC boundary (spec 5.16): a string id naming a regular's badge, and a
 *  string scope `regular:<theme>:<regular>`. Throws otherwise; main can't check the threshold, only the form. */
export function checkRegularBadge(id: unknown, scope: unknown): void {
  if (typeof id !== 'string' || !Object.hasOwn(BADGES, id) || BADGES[id as BadgeId].for !== 'regular') throw new Error(`Not a regular's badge: ${String(id)}`);
  if (typeof scope !== 'string' || !/^regular:[a-z0-9-]+:[a-z0-9-]+$/.test(scope)) throw new Error(`A regular's badge scope is regular:<theme>:<regular>, not ${String(scope)}`);
}

export interface PointsDay {
  day: string;
  responses: number;
  quick: number;
  raised: number;
  longestWaitMs: number;
}

export interface PointsSummary {
  today: { responses: number; quick: number };
  xp: number;
  level: number;
  /** Your experience, and the experience the next level starts at: "320 of 500 to level 5" (5.16). */
  toNext: { have: number; need: number };
  last7: { day: string; responses: number; quick: number }[];
  badges: { id: BadgeId; scope: string; earnedAt: number }[];
  bySession: Record<string, { responses: number; quick: number; turns: number }>;
}

export const XP_PER_RESPONSE = 10;

export function levelFor(xp: number): number {
  return Math.floor((1 + Math.sqrt(1 + 0.16 * xp)) / 2);
}

/** The local calendar day of `ms`, as 'YYYY-MM-DD' (spec 5.16's points_days key). */
export function localDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The 7 local calendar days ending on `now`'s, oldest first, 0 where `rows` has none (5.16's "last 7 days"). By date, not
 *  by 24 h steps, so a 23 h DST day isn't skipped; and by calendar, not the last 7 rows, so a day off shows as 0. */
export function last7Days(rows: readonly { day: string; responses: number; quick: number }[], now: number): PointsSummary['last7'] {
  const by = new Map(rows.map((r) => [r.day, r]));
  const t = new Date(now);
  return Array.from({ length: 7 }, (_, i) => {
    const day = localDay(new Date(t.getFullYear(), t.getMonth(), t.getDate() - 6 + i).getTime());
    return { day, responses: by.get(day)?.responses ?? 0, quick: by.get(day)?.quick ?? 0 };
  });
}

export function levelStart(level: number): number {
  return 25 * level * (level - 1);
}

export function agentLevel(turns: number): number {
  return Math.min(9, 1 + Math.floor(Math.log2(1 + turns / 5)));
}

/** Your badges now due (spec 5.16). Streaks go by calendar date, as last7Days does: a day with no row breaks one. They end
 *  today if today already qualifies, else yesterday, so today's still-empty row (the midnight pass charges open asks'
 *  waits into it before anyone answers) doesn't zero the streak at the midnight recheck. */
export function yourBadgesDue(days: PointsDay[], totalResponses: number, have: ReadonlySet<BadgeId>, now: number): BadgeId[] {
  const due: BadgeId[] = [];

  // First cup: first response
  if (totalResponses >= 1 && !have.has('first-cup')) {
    due.push('first-cup');
  }

  // Century: 100 responses
  if (totalResponses >= 100 && !have.has('century')) {
    due.push('century');
  }

  // Check for streaks: steady-hands (5 days) and open-all-week (7 days)
  if (!have.has('steady-hands') || !have.has('open-all-week')) {
    const by = new Map(days.map((d) => [d.day, d]));
    const t = new Date(now);
    const good = (i: number) => {
      const d = by.get(localDay(new Date(t.getFullYear(), t.getMonth(), t.getDate() - i).getTime()));
      return !!d && d.responses > 0 && d.longestWaitMs < 3_600_000;
    };
    let streak = 0;
    for (let i = good(0) ? 0 : 1; good(i); i++) streak++;

    if (streak >= 5 && !have.has('steady-hands')) {
      due.push('steady-hands');
    }
    if (streak >= 7 && !have.has('open-all-week')) {
      due.push('open-all-week');
    }
  }

  // Clean slate: any day with responses >= raised > 0
  if (!have.has('clean-slate')) {
    for (const day of days) {
      if (day.raised > 0 && day.responses >= day.raised) {
        due.push('clean-slate');
        break;
      }
    }
  }

  return due;
}
