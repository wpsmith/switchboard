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
  toNext: { have: number; need: number };
  last7: { day: string; responses: number; quick: number }[];
  badges: { id: BadgeId; scope: string; earnedAt: number }[];
  bySession: Record<string, { responses: number; quick: number; turns: number }>;
}

export const XP_PER_RESPONSE = 10;

export function levelFor(xp: number): number {
  return Math.floor((1 + Math.sqrt(1 + 0.16 * xp)) / 2);
}

export function levelStart(level: number): number {
  return 25 * level * (level - 1);
}

export function agentLevel(turns: number): number {
  return Math.min(9, 1 + Math.floor(Math.log2(1 + turns / 5)));
}

export function yourBadgesDue(days: PointsDay[], totalResponses: number, have: ReadonlySet<BadgeId>): BadgeId[] {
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
    let streak = 0;
    // Scan from most recent backwards
    for (let i = days.length - 1; i >= 0; i--) {
      const day = days[i];
      if (day.responses > 0 && day.longestWaitMs < 3_600_000) {
        streak++;
      } else {
        break;
      }
    }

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
