import { describe, test, expect } from 'vitest';
import { levelFor, levelStart, agentLevel, last7Days, yourBadgesDue, XP_PER_RESPONSE, type PointsDay, type BadgeId } from '../../../src/shared/points';
import { regularBadgesDue } from '../../../src/renderer/cafe/points';

describe('level calculations', () => {
  test.each([
    [0, 1],
    [49, 1],
    [50, 2],
    [149, 2],
    [150, 3]
  ])('xp %i is level %i', (xp, l) => {
    expect(levelFor(xp)).toBe(l);
  });

  test('level L starts at 25·L·(L−1): 2 at 50 XP (5 responses), 3 at 150, 5 at 500, 10 at 2250', () => {
    expect([2, 3, 5, 10].map(levelStart)).toEqual([50, 150, 500, 2250]);
  });

  test.each([
    [0, 1],
    [4, 1],
    [5, 2],
    [14, 2],
    [15, 3],
    [34, 3],
    [35, 4],
    [10_000, 9]
  ])('%i turns is agent level %i', (t, l) => {
    expect(agentLevel(t)).toBe(l);
  });
});

/** Noon on 2026-12-11, local: the day the fixtures' streaks end on. */
const DEC11 = new Date(2026, 11, 11, 12).getTime();
const row = (day: string, responses = 1, longestWaitMs = 5000): PointsDay => ({ day, responses, quick: 0, raised: responses, longestWaitMs });

describe('your badges', () => {
  test('First cup on the first response; Century at 100', () => {
    // First cup: first response (totalResponses = 1)
    const days1: PointsDay[] = [
      { day: '2026-12-11', responses: 1, quick: 1, raised: 1, longestWaitMs: 5000 }
    ];
    expect(yourBadgesDue(days1, 1, new Set(), DEC11)).toContain('first-cup');
    expect(yourBadgesDue(days1, 1, new Set(['first-cup']), DEC11)).not.toContain('first-cup');

    // Century: 100 responses total
    const days100: PointsDay[] = [
      { day: '2026-12-11', responses: 100, quick: 50, raised: 100, longestWaitMs: 5000 }
    ];
    expect(yourBadgesDue(days100, 100, new Set(), DEC11)).toContain('century');
    expect(yourBadgesDue(days100, 100, new Set(['century']), DEC11)).not.toContain('century');
  });

  test('Steady hands needs 5 days in a row, each with a response and no wait of an hour or more; a day with none, or a 3 600 000 ms wait, breaks it', () => {
    // 5 days in a row, all good (longest wait < 3_600_000)
    const fiveDaysGood: PointsDay[] = [
      { day: '2026-12-07', responses: 2, quick: 1, raised: 2, longestWaitMs: 3_599_999 },
      { day: '2026-12-08', responses: 1, quick: 1, raised: 1, longestWaitMs: 1000 },
      { day: '2026-12-09', responses: 3, quick: 2, raised: 3, longestWaitMs: 60_000 },
      { day: '2026-12-10', responses: 1, quick: 0, raised: 1, longestWaitMs: 120_000 },
      { day: '2026-12-11', responses: 2, quick: 1, raised: 2, longestWaitMs: 5000 }
    ];
    expect(yourBadgesDue(fiveDaysGood, 9, new Set(), DEC11)).toContain('steady-hands');

    // 5 days but one has a wait >= 3_600_000 ms (exactly 1 hour)
    const fiveDaysBroken: PointsDay[] = [
      { day: '2026-12-07', responses: 2, quick: 1, raised: 2, longestWaitMs: 3_600_000 }, // breaks it
      { day: '2026-12-08', responses: 1, quick: 1, raised: 1, longestWaitMs: 1000 },
      { day: '2026-12-09', responses: 3, quick: 2, raised: 3, longestWaitMs: 60_000 },
      { day: '2026-12-10', responses: 1, quick: 0, raised: 1, longestWaitMs: 120_000 },
      { day: '2026-12-11', responses: 2, quick: 1, raised: 2, longestWaitMs: 5000 }
    ];
    expect(yourBadgesDue(fiveDaysBroken, 9, new Set(), DEC11)).not.toContain('steady-hands');

    // 5 days but one has no responses
    const fiveDaysGap: PointsDay[] = [
      { day: '2026-12-07', responses: 2, quick: 1, raised: 2, longestWaitMs: 5000 },
      { day: '2026-12-08', responses: 0, quick: 0, raised: 0, longestWaitMs: 0 }, // gap breaks it
      { day: '2026-12-09', responses: 3, quick: 2, raised: 3, longestWaitMs: 60_000 },
      { day: '2026-12-10', responses: 1, quick: 0, raised: 1, longestWaitMs: 120_000 },
      { day: '2026-12-11', responses: 2, quick: 1, raised: 2, longestWaitMs: 5000 }
    ];
    expect(yourBadgesDue(fiveDaysGap, 8, new Set(), DEC11)).not.toContain('steady-hands');
  });

  test('streaks go by calendar date: a day with no row breaks one (five Mondays are not Steady hands)', () => {
    const mondays = ['2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07'].map((d) => row(d));
    expect(yourBadgesDue(mondays, 5, new Set(), new Date(2026, 11, 7, 12).getTime())).not.toContain('steady-hands');
    // Days 6, 7, 9, 10 and 11: five rows, but the 8th is missing
    const gap = ['2026-12-06', '2026-12-07', '2026-12-09', '2026-12-10', '2026-12-11'].map((d) => row(d));
    expect(yourBadgesDue(gap, 5, new Set(), DEC11)).not.toContain('steady-hands');
    // Seven scattered days are not Open all week
    const scattered = ['2026-11-01', '2026-11-03', '2026-11-05', '2026-11-07', '2026-11-09', '2026-11-11', '2026-11-13'].map((d) => row(d));
    expect(yourBadgesDue(scattered, 7, new Set(), new Date(2026, 10, 13, 12).getTime())).not.toContain('open-all-week');
  });

  test('a streak ending yesterday still counts, so the midnight recheck sees it past today\'s empty row; one ending earlier does not', () => {
    const five = ['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10'].map((d) => row(d));
    // Just past midnight into the 11th: the pass has charged an open ask's wait into today's row, with no response yet
    const midnight = new Date(2026, 11, 11, 0, 0, 1).getTime();
    expect(yourBadgesDue([...five, row('2026-12-11', 0, 60_000)], 5, new Set(), midnight)).toContain('steady-hands');
    expect(yourBadgesDue(five, 5, new Set(), midnight)).toContain('steady-hands');
    // Two days later the streak is over
    expect(yourBadgesDue(five, 5, new Set(), new Date(2026, 11, 12, 12).getTime())).not.toContain('steady-hands');
  });

  test('Open all week is 7 such days', () => {
    // 7 days in a row, all with responses and no long waits
    const sevenDays: PointsDay[] = [
      { day: '2026-12-05', responses: 1, quick: 1, raised: 1, longestWaitMs: 5000 },
      { day: '2026-12-06', responses: 2, quick: 1, raised: 2, longestWaitMs: 10_000 },
      { day: '2026-12-07', responses: 3, quick: 2, raised: 3, longestWaitMs: 3_599_999 },
      { day: '2026-12-08', responses: 1, quick: 1, raised: 1, longestWaitMs: 1000 },
      { day: '2026-12-09', responses: 2, quick: 1, raised: 2, longestWaitMs: 60_000 },
      { day: '2026-12-10', responses: 1, quick: 0, raised: 1, longestWaitMs: 120_000 },
      { day: '2026-12-11', responses: 2, quick: 1, raised: 2, longestWaitMs: 5000 }
    ];
    expect(yourBadgesDue(sevenDays, 12, new Set(), DEC11)).toContain('open-all-week');

    // 6 days is not enough
    const sixDays = sevenDays.slice(1);
    expect(yourBadgesDue(sixDays, 11, new Set(), DEC11)).not.toContain('open-all-week');
  });

  test('Clean slate is a day with responses ≥ raised > 0', () => {
    // responses = raised, both > 0
    const cleanSlateEqual: PointsDay[] = [
      { day: '2026-12-11', responses: 5, quick: 3, raised: 5, longestWaitMs: 10_000 }
    ];
    expect(yourBadgesDue(cleanSlateEqual, 5, new Set(), DEC11)).toContain('clean-slate');

    // responses > raised, raised > 0
    const cleanSlateMore: PointsDay[] = [
      { day: '2026-12-11', responses: 7, quick: 3, raised: 5, longestWaitMs: 10_000 }
    ];
    expect(yourBadgesDue(cleanSlateMore, 7, new Set(), DEC11)).toContain('clean-slate');

    // responses < raised (not enough responses)
    const notClean: PointsDay[] = [
      { day: '2026-12-11', responses: 3, quick: 2, raised: 5, longestWaitMs: 10_000 }
    ];
    expect(yourBadgesDue(notClean, 3, new Set(), DEC11)).not.toContain('clean-slate');

    // raised = 0 (nothing to respond to)
    const noAsks: PointsDay[] = [
      { day: '2026-12-11', responses: 5, quick: 3, raised: 0, longestWaitMs: 0 }
    ];
    expect(yourBadgesDue(noAsks, 5, new Set(), DEC11)).not.toContain('clean-slate');
  });
});

describe('regular badges', () => {
  test('a regular\'s badges sum points_sessions over every session that held it, and each is due once', () => {
    // Rosa held by sessions 'a' and 'b': 6 + 4 = 10 quick responses → Regular's favourite
    const due = regularBadgesDue(
      { a: { responses: 6, quick: 6, turns: 0 }, b: { responses: 4, quick: 4, turns: 0 } },
      { b: 'rosa' },
      new Map([['rosa', ['a', 'b']]]),
      new Set(),
      'corner-cafe'
    );
    expect(due).toEqual([{ id: 'regulars-favourite', scope: 'regular:corner-cafe:rosa' }]);

    // Already have it → not due again
    expect(
      regularBadgesDue(
        { a: { responses: 6, quick: 6, turns: 0 }, b: { responses: 4, quick: 4, turns: 0 } },
        { b: 'rosa' },
        new Map([['rosa', ['a', 'b']]]),
        new Set(['regulars-favourite|regular:corner-cafe:rosa']),
        'corner-cafe'
      )
    ).toEqual([]);
  });

  test('regular earns old-friends at 50 responses', () => {
    // 50+ responses across held sessions
    const due = regularBadgesDue(
      { a: { responses: 30, quick: 25, turns: 0 }, b: { responses: 25, quick: 20, turns: 0 } },
      { b: 'mark' },
      new Map([['mark', ['a', 'b']]]),
      new Set(['regulars-favourite|regular:corner-cafe:mark']), // already have favourite
      'corner-cafe'
    );
    expect(due).toEqual([{ id: 'old-friends', scope: 'regular:corner-cafe:mark' }]);
  });
});

describe('last7Days (5.16: the last 7 days)', () => {
  test('is the 7 calendar days ending today, oldest first, 0 where there is no row, by date across a 23 h DST day', () => {
    const tz = process.env.TZ;
    process.env.TZ = 'America/New_York'; // 2027-03-14 is 23 h long there: stepping back 24 h from 00:30 on the 15th lands on the 13th
    try {
      const now = new Date(2027, 2, 15, 0, 30).getTime();
      const rows = [{ day: '2027-03-14', responses: 2, quick: 1 }, { day: '2027-03-01', responses: 9, quick: 9 }];
      expect(last7Days(rows, now)).toEqual([
        { day: '2027-03-09', responses: 0, quick: 0 }, { day: '2027-03-10', responses: 0, quick: 0 }, { day: '2027-03-11', responses: 0, quick: 0 },
        { day: '2027-03-12', responses: 0, quick: 0 }, { day: '2027-03-13', responses: 0, quick: 0 }, { day: '2027-03-14', responses: 2, quick: 1 },
        { day: '2027-03-15', responses: 0, quick: 0 }
      ]);
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });
});
