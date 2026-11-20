/**
 * Match a review file to the session that most recently ran lavish-axi on it.
 * Returns the session's ID and UUID. If the latest candidate is dead, sessionId is null
 * but lastSessionUuid is still set.
 */
export function matchReview(
  file: string,
  candidates: {
    sessionUuid: string;
    ts: number;
    files: string[];
    live: boolean;
    sessionId: string | null;
  }[]
): { sessionId: string | null; lastSessionUuid: string | null } {
  // Filter candidates that have this file
  const matching = candidates.filter((c) => c.files.includes(file));

  if (matching.length === 0) {
    return { sessionId: null, lastSessionUuid: null };
  }

  // Sort by timestamp descending and take the latest
  const latest = matching.sort((a, b) => b.ts - a.ts)[0];

  return {
    sessionId: latest.sessionId,
    lastSessionUuid: latest.sessionUuid,
  };
}
