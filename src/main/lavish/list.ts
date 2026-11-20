import path from 'node:path';
import type { Review, MachineId } from '../../shared/types';

/**
 * Parse lavish-axi output into Review objects.
 * The id is extracted from the URL's last path segment.
 * listening is true when listener !== 'none'.
 * sessionId and lastSessionUuid start as null.
 */
export function parseLavishList(stdout: string, machine: MachineId): Review[] {
  const reviews: Review[] = [];
  const lines = stdout.split('\n');

  let inSessions = false;

  for (const line of lines) {
    if (line.startsWith('sessions[')) {
      inSessions = true;
      continue;
    }

    if (!inSessions) continue;

    // Session rows start with whitespace and contain comma-separated values
    const trimmed = line.trim();
    if (!trimmed) {
      inSessions = false;
      continue;
    }

    // Parse: file,status,url,pending_prompts,listener
    // The URL is quoted, so we need to handle that
    const match = trimmed.match(/^(.+?),(open|feedback|review|ended),"([^"]+)",(\d+),(none|.+)$/);
    if (!match) continue;

    const [, file, status, url, pendingPromptsStr, listener] = match;

    // Extract id from URL (last path segment)
    const urlParts = url.split('/');
    const id = urlParts[urlParts.length - 1];

    const pendingNotes = parseInt(pendingPromptsStr, 10);
    const listening = listener !== 'none';

    reviews.push({
      id,
      machine,
      file,
      url,
      title: path.basename(file, path.extname(file)),
      status,
      pendingNotes,
      listening,
      sessionId: null,
      lastSessionUuid: null,
      lastSessionCwd: null,
    });
  }

  return reviews;
}
