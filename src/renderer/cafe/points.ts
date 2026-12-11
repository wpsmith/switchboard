import type { BadgeId, PointsSummary } from '../../shared/points';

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
