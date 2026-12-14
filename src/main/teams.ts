import type { Session } from '../shared/types';
import { readdir, stat, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface Team {
  leadSessionId: string;
  members: {
    agentId: string;
    name: string;
    tmuxPaneId?: string;
    cwd?: string;
  }[];
}

interface TeamCacheEntry {
  mtimeMs: number;
  team: Team | null;
}

/**
 * Reads Claude Code agent team configs from `~/.claude/teams/<team>/config.json`.
 * Stats each file and reads only when mtime changed. Drops teams whose file is gone.
 */
export async function readTeams(
  dir: string,
  cache: Map<string, TeamCacheEntry>,
  fs: { readdir: typeof readdir; stat: typeof stat; readFile: typeof readFile } = {
    readdir,
    stat,
    readFile
  }
): Promise<Team[]> {
  let teamDirs: string[];
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    teamDirs = entries.filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }

  const teams: Team[] = [];
  const seen = new Set<string>();

  for (const teamName of teamDirs) {
    const configPath = join(dir, teamName, 'config.json');
    seen.add(configPath);

    let fileStat;
    try {
      fileStat = await fs.stat(configPath);
    } catch {
      // File gone or unreadable
      cache.delete(configPath);
      continue;
    }

    const cached = cache.get(configPath);
    if (cached && cached.mtimeMs === fileStat.mtimeMs) {
      // Unchanged, use cached
      if (cached.team) teams.push(cached.team);
      continue;
    }

    // Read and parse
    let text: string;
    try {
      text = await fs.readFile(configPath, 'utf8');
    } catch {
      cache.delete(configPath);
      continue;
    }

    const team = parseTeamConfig(text);
    cache.set(configPath, { mtimeMs: fileStat.mtimeMs, team });
    if (team) teams.push(team);
  }

  // Remove cached entries for files that no longer exist
  for (const path of cache.keys()) {
    if (!seen.has(path)) {
      cache.delete(path);
    }
  }

  return teams;
}

function parseTeamConfig(text: string): Team | null {
  let obj: any;
  try {
    obj = JSON.parse(text);
  } catch {
    return null;
  }

  if (!obj || typeof obj !== 'object') return null;
  if (typeof obj.leadSessionId !== 'string' || !obj.leadSessionId) return null;
  if (!Array.isArray(obj.members)) return null;

  const members: Team['members'] = [];
  for (const m of obj.members) {
    if (!m || typeof m !== 'object') continue;
    if (typeof m.agentId !== 'string' || !m.agentId) continue;
    if (typeof m.name !== 'string' || !m.name) continue;

    members.push({
      agentId: m.agentId,
      name: m.name,
      ...(typeof m.tmuxPaneId === 'string' && { tmuxPaneId: m.tmuxPaneId }),
      ...(typeof m.cwd === 'string' && { cwd: m.cwd })
    });
  }

  return {
    leadSessionId: obj.leadSessionId,
    members
  };
}

/**
 * Maps child session id → parent session id from team configs.
 * A member matches a local session by pane first, otherwise by agentName + cwd.
 * A member matching nothing, or more than one session, gets no link.
 * The lead never gets a parent from its own team.
 */
export function parentIds(
  teams: Team[],
  sessions: Session[],
  agentNames: ReadonlyMap<string, string>
): Map<string, string> {
  const parents = new Map<string, string>();
  const sessionIds = new Set(sessions.map((s) => s.id));

  for (const team of teams) {
    // Lead must be a known session
    if (!sessionIds.has(team.leadSessionId)) continue;

    for (const member of team.members) {
      // Match by pane first
      if (member.tmuxPaneId) {
        const matches = sessions.filter(
          (s) =>
            s.machine === 'local' && // teams are read from the local ~/.claude, and pane ids are per tmux server (5.14)
            s.target?.kind === 'tmux' &&
            s.target.pane === member.tmuxPaneId &&
            s.id !== team.leadSessionId // Lead never gets parent from own team
        );
        if (matches.length === 1) {
          parents.set(matches[0].id, team.leadSessionId);
          continue;
        }
      }

      // Otherwise match by agentName + cwd
      const matches = sessions.filter(
        (s) =>
          s.machine === 'local' &&
          agentNames.get(s.id) === member.name &&
          s.cwd === member.cwd &&
          s.id !== team.leadSessionId // Lead never gets parent from own team
      );

      if (matches.length === 1) {
        parents.set(matches[0].id, team.leadSessionId);
      }
      // If 0 or >1 matches, no link
    }
  }

  return parents;
}
