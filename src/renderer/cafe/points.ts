import { agentLevel, BADGES, type BadgeId, type PointsSummary } from '../../shared/points';
import { esc } from '../format';

/** An agent's "Lv N" and its regular's badges by name (5.16, A11): HTML for its name tag and name plate, and the same as
 *  words for its accessible name. `regularId` is the cast member its session holds in `themeId`'s cast. */
export function agentPoints(points: PointsSummary, sessionId: string, themeId: string, regularId: string): { html: string; words: string } {
  const level = `Lv ${agentLevel(points.bySession[sessionId]?.turns ?? 0)}`;
  const names = points.badges.filter((b) => b.scope === `regular:${themeId}:${regularId}`).map((b) => BADGES[b.id].name);
  return { html: `<span class="lvl">${level}</span>${names.map((n) => `<span class="badge">${esc(n)}</span>`).join('')}`, words: [level, ...names].join(', ') };
}

export function regularBadgesDue(
  bySession: PointsSummary['bySession'],
  castMap: Record<string, string>,
  held: ReadonlyMap<string, string[]>,
  have: ReadonlySet<string>,
  themeId: string
): { id: BadgeId; scope: string }[] {
  const due: { id: BadgeId; scope: string }[] = [];

  // For each regular in the held map
  for (const [regularId, sessionIds] of held.entries()) {
    const scope = `regular:${themeId}:${regularId}`;

    // Sum stats across all sessions that held this regular
    let totalResponses = 0;
    let totalQuick = 0;

    for (const sessionId of sessionIds) {
      const stats = bySession[sessionId];
      if (stats) {
        totalResponses += stats.responses;
        totalQuick += stats.quick;
      }
    }

    // Check regulars-favourite: 10 quick responses
    const favouriteKey = `regulars-favourite|${scope}`;
    if (totalQuick >= 10 && !have.has(favouriteKey)) {
      due.push({ id: 'regulars-favourite', scope });
    }

    // Check old-friends: 50 responses
    const oldFriendsKey = `old-friends|${scope}`;
    if (totalResponses >= 50 && !have.has(oldFriendsKey)) {
      due.push({ id: 'old-friends', scope });
    }
  }

  return due;
}
