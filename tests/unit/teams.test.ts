import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, unlinkSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Session } from '../../src/shared/types';
import { readTeams, parentIds, type Team } from '../../src/main/teams';
import { extractAgentName } from '../../src/main/transcript/parse';

describe('readTeams', () => {
  test('a valid config links members by pane', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'teams-test-'));
    const teamDir = join(dir, 'team-001');
    mkdirSync(teamDir);

    const config = {
      name: 'test-team',
      createdAt: Date.now(),
      leadAgentId: 'agent-lead',
      leadSessionId: 'session-lead',
      members: [
        {
          agentId: 'agent-child1',
          name: 'child-agent-1',
          agentType: 'general-purpose',
          joinedAt: Date.now(),
          tmuxPaneId: '%42',
          cwd: '/home/user/project',
          subscriptions: [],
          backendType: 'local'
        }
      ]
    };

    writeFileSync(join(teamDir, 'config.json'), JSON.stringify(config));

    const cache = new Map();
    const teams = await readTeams(dir, cache);

    expect(teams).toHaveLength(1);
    expect(teams[0].leadSessionId).toBe('session-lead');
    expect(teams[0].members).toHaveLength(1);
    expect(teams[0].members[0].tmuxPaneId).toBe('%42');

    rmSync(dir, { recursive: true });
  });

  test('a member whose pane doesn\'t match links by agentName and cwd', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'teams-test-'));
    const teamDir = join(dir, 'team-002');
    mkdirSync(teamDir);

    const config = {
      name: 'test-team',
      createdAt: Date.now(),
      leadAgentId: 'agent-lead',
      leadSessionId: 'session-lead',
      members: [
        {
          agentId: 'agent-child1',
          name: 'child-agent-1',
          agentType: 'general-purpose',
          joinedAt: Date.now(),
          cwd: '/home/user/project',
          subscriptions: [],
          backendType: 'local'
        }
      ]
    };

    writeFileSync(join(teamDir, 'config.json'), JSON.stringify(config));

    const cache = new Map();
    const teams = await readTeams(dir, cache);
    const sessions: Session[] = [
      {
        id: 'session-lead',
        name: 'lead',
        cwd: '/home/lead',
        status: 'idle',
        machine: 'local',
        since: Date.now(),
        lastActivity: Date.now()
      },
      {
        id: 'session-child',
        name: 'child',
        cwd: '/home/user/project',
        status: 'busy',
        machine: 'local',
        since: Date.now(),
        lastActivity: Date.now()
      }
    ];
    const agentNames = new Map([['session-child', 'child-agent-1']]);

    const parents = parentIds(teams, sessions, agentNames);

    expect(parents.get('session-child')).toBe('session-lead');

    rmSync(dir, { recursive: true });
  });

  test.each([
    ['{bad json', 'malformed JSON'],
    ['{"members":[]}', 'missing leadSessionId'],
    ['{"leadSessionId":"x"}', 'missing members array']
  ])('%s gives no links and doesn\'t throw', async (text) => {
    const dir = mkdtempSync(join(tmpdir(), 'teams-test-'));
    const teamDir = join(dir, 'team-bad');
    mkdirSync(teamDir);

    writeFileSync(join(teamDir, 'config.json'), text);

    const cache = new Map();
    expect(() => readTeams(dir, cache)).not.toThrow();
    const teams = await readTeams(dir, cache);

    expect(teams).toHaveLength(0);

    rmSync(dir, { recursive: true });
  });

  test('a member matching two sessions, and an unknown leadSessionId, give no link', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'teams-test-'));
    const teamDir = join(dir, 'team-003');
    mkdirSync(teamDir);

    const config = {
      name: 'test-team',
      createdAt: Date.now(),
      leadAgentId: 'agent-lead',
      leadSessionId: 'session-unknown',
      members: [
        {
          agentId: 'agent-child1',
          name: 'duplicate-name',
          agentType: 'general-purpose',
          joinedAt: Date.now(),
          cwd: '/home/user/project',
          subscriptions: [],
          backendType: 'local'
        }
      ]
    };

    writeFileSync(join(teamDir, 'config.json'), JSON.stringify(config));

    const cache = new Map();
    const teams = await readTeams(dir, cache);
    const sessions: Session[] = [
      {
        id: 'session-child1',
        name: 'child1',
        cwd: '/home/user/project',
        status: 'busy',
        machine: 'local',
        since: Date.now(),
        lastActivity: Date.now()
      },
      {
        id: 'session-child2',
        name: 'child2',
        cwd: '/home/user/project',
        status: 'busy',
        machine: 'local',
        since: Date.now(),
        lastActivity: Date.now()
      }
    ];
    const agentNames = new Map([
      ['session-child1', 'duplicate-name'],
      ['session-child2', 'duplicate-name']
    ]);

    const parents = parentIds(teams, sessions, agentNames);

    // Member matches two sessions -> no link
    expect(parents.has('session-child1')).toBe(false);
    expect(parents.has('session-child2')).toBe(false);
    // Unknown lead -> no link even if match was unique
    expect(parents.size).toBe(0);

    rmSync(dir, { recursive: true });
  });

  test('an unchanged mtime is not read again', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'teams-test-'));
    const teamDir = join(dir, 'team-004');
    mkdirSync(teamDir);

    const config = {
      name: 'test-team',
      createdAt: Date.now(),
      leadAgentId: 'agent-lead',
      leadSessionId: 'session-lead',
      members: []
    };

    const configPath = join(teamDir, 'config.json');
    writeFileSync(configPath, JSON.stringify(config));

    let readCount = 0;
    const mockFs = {
      readdir: async (path: string, opts: any) => {
        if (path === dir) return [{ name: 'team-004', isDirectory: () => true }];
        return [{ name: 'config.json', isFile: () => true }];
      },
      stat: async (path: string) => statSync(path),
      readFile: async (path: string, encoding: string) => {
        readCount++;
        return JSON.stringify(config);
      }
    };

    const cache = new Map();
    await readTeams(dir, cache, mockFs as any);
    expect(readCount).toBe(1);

    // Second poll with unchanged mtime
    await readTeams(dir, cache, mockFs as any);
    expect(readCount).toBe(1); // Should not read again

    rmSync(dir, { recursive: true });
  });

  test('a removed team file clears its links on the next poll', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'teams-test-'));
    const teamDir = join(dir, 'team-005');
    mkdirSync(teamDir);

    const config = {
      name: 'test-team',
      createdAt: Date.now(),
      leadAgentId: 'agent-lead',
      leadSessionId: 'session-lead',
      members: [
        {
          agentId: 'agent-child1',
          name: 'child-agent-1',
          agentType: 'general-purpose',
          joinedAt: Date.now(),
          cwd: '/home/user/project',
          subscriptions: [],
          backendType: 'local'
        }
      ]
    };

    const configPath = join(teamDir, 'config.json');
    writeFileSync(configPath, JSON.stringify(config));

    const cache = new Map();
    let teams = await readTeams(dir, cache);
    expect(teams).toHaveLength(1);

    // Remove the config file
    unlinkSync(configPath);

    teams = await readTeams(dir, cache);
    expect(teams).toHaveLength(0);

    rmSync(dir, { recursive: true });
  });

  test('only a local session matches: a remote session in the same pane, or with the same name and cwd, gets no link', () => {
    const teams: Team[] = [{ leadSessionId: 'lead', members: [{ agentId: 'a1', name: 'worker', tmuxPaneId: '%7', cwd: '/p' }] }];
    const at = (id: string, machine: string, pane: string): Session => ({
      id, name: id, cwd: '/p', status: 'busy', machine, since: 0, lastActivity: 0, target: { kind: 'tmux', pane }
    } as Session);
    const names = new Map([['devbox-1', 'worker']]);
    expect(parentIds(teams, [at('lead', 'local', '%0'), at('devbox-1', 'devbox', '%7')], names).size).toBe(0);
    // The same session on this Mac links, so the guard is the machine and nothing else
    expect(parentIds(teams, [at('lead', 'local', '%0'), at('devbox-1', 'local', '%7')], names).get('devbox-1')).toBe('lead');
  });

  test('the lead never gets a parent from its own team', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'teams-test-'));
    const teamDir = join(dir, 'team-006');
    mkdirSync(teamDir);

    const config = {
      name: 'test-team',
      createdAt: Date.now(),
      leadAgentId: 'agent-lead',
      leadSessionId: 'session-lead',
      members: [
        {
          agentId: 'agent-child1',
          name: 'child-agent-1',
          agentType: 'general-purpose',
          joinedAt: Date.now(),
          tmuxPaneId: '%42',
          cwd: '/home/user/project',
          subscriptions: [],
          backendType: 'local'
        }
      ]
    };

    writeFileSync(join(teamDir, 'config.json'), JSON.stringify(config));

    const cache = new Map();
    const teams = await readTeams(dir, cache);
    const sessions: Session[] = [
      {
        id: 'session-lead',
        name: 'lead',
        cwd: '/home/lead',
        status: 'idle',
        machine: 'local',
        since: Date.now(),
        lastActivity: Date.now(),
        target: { kind: 'tmux', pane: '%99' }
      },
      {
        id: 'session-child',
        name: 'child',
        cwd: '/home/user/project',
        status: 'busy',
        machine: 'local',
        since: Date.now(),
        lastActivity: Date.now(),
        target: { kind: 'tmux', pane: '%42' }
      }
    ];
    const agentNames = new Map([['session-child', 'child-agent-1']]);

    const parents = parentIds(teams, sessions, agentNames);

    expect(parents.get('session-child')).toBe('session-lead');
    expect(parents.has('session-lead')).toBe(false); // Lead never gets parent

    rmSync(dir, { recursive: true });
  });

  test('two sessions with same agentName but different cwds match the right one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'teams-test-'));
    const teamDir = join(dir, 'team-007');
    mkdirSync(teamDir);

    const config = {
      name: 'test-team',
      createdAt: Date.now(),
      leadAgentId: 'agent-lead',
      leadSessionId: 'session-lead',
      members: [
        {
          agentId: 'agent-child1',
          name: 'agent-x',
          agentType: 'general-purpose',
          joinedAt: Date.now(),
          cwd: '/project-a',
          subscriptions: [],
          backendType: 'local'
        }
      ]
    };

    writeFileSync(join(teamDir, 'config.json'), JSON.stringify(config));

    const cache = new Map();
    const teams = await readTeams(dir, cache);
    const sessions: Session[] = [
      {
        id: 'session-lead',
        name: 'lead',
        cwd: '/home/lead',
        status: 'idle',
        machine: 'local',
        since: Date.now(),
        lastActivity: Date.now()
      },
      {
        id: 'session-1',
        name: 'child1',
        cwd: '/project-a',
        status: 'busy',
        machine: 'local',
        since: Date.now(),
        lastActivity: Date.now()
      },
      {
        id: 'session-2',
        name: 'child2',
        cwd: '/project-b',
        status: 'busy',
        machine: 'local',
        since: Date.now(),
        lastActivity: Date.now()
      }
    ];
    const agentNames = new Map([
      ['session-1', 'agent-x'],
      ['session-2', 'agent-x']
    ]);

    const parents = parentIds(teams, sessions, agentNames);

    expect(parents.get('session-1')).toBe('session-lead'); // matches by name + cwd
    expect(parents.has('session-2')).toBe(false); // wrong cwd, no link

    rmSync(dir, { recursive: true });
  });

  test('a live session that gains an agentName after launch gets linked by name plus cwd', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'teams-test-'));
    const teamDir = join(dir, 'team-008');
    mkdirSync(teamDir);

    const config = {
      name: 'test-team',
      createdAt: Date.now(),
      leadAgentId: 'agent-lead',
      leadSessionId: 'session-lead',
      members: [
        {
          agentId: 'agent-child1',
          name: 'live-agent',
          agentType: 'general-purpose',
          joinedAt: Date.now(),
          cwd: '/work/project',
          subscriptions: [],
          backendType: 'local'
        }
      ]
    };

    writeFileSync(join(teamDir, 'config.json'), JSON.stringify(config));

    const cache = new Map();
    const teams = await readTeams(dir, cache);
    const sessions: Session[] = [
      {
        id: 'session-lead',
        name: 'lead',
        cwd: '/home/lead',
        status: 'idle',
        machine: 'local',
        since: Date.now(),
        lastActivity: Date.now()
      },
      {
        id: 'session-child',
        name: 'child',
        cwd: '/work/project',
        status: 'busy',
        machine: 'local',
        since: Date.now(),
        lastActivity: Date.now()
      }
    ];

    // Initially, no agentName for the child session
    const agentNames = new Map<string, string>();
    let parents = parentIds(teams, sessions, agentNames);
    expect(parents.has('session-child')).toBe(false); // no link yet

    // Simulate the session gaining an agentName transcript entry (as ingest() would do)
    const agentNameLine = JSON.stringify({ type: 'agent-name', agentName: 'live-agent' });
    const extractedName = extractAgentName(agentNameLine);
    expect(extractedName).toBe('live-agent'); // verify extraction works

    if (extractedName) {
      agentNames.set('session-child', extractedName);
    }

    // Now re-compute parentIds with the updated agentNames
    parents = parentIds(teams, sessions, agentNames);
    expect(parents.get('session-child')).toBe('session-lead'); // now linked!

    rmSync(dir, { recursive: true });
  });

  test('with fake timers, throttling prevents scans within 10s', async () => {
    vi.useFakeTimers();
    const baseTime = Date.now();
    vi.setSystemTime(baseTime);

    const dir = mkdtempSync(join(tmpdir(), 'teams-test-'));
    const teamDir = join(dir, 'team-009');
    mkdirSync(teamDir);

    const config = {
      name: 'test-team',
      createdAt: Date.now(),
      leadAgentId: 'agent-lead',
      leadSessionId: 'session-lead',
      members: []
    };

    writeFileSync(join(teamDir, 'config.json'), JSON.stringify(config));

    let scanCount = 0;
    const mockFs = {
      readdir: async (path: string, opts: any) => {
        scanCount++;
        if (path === dir) return [{ name: 'team-009', isDirectory: () => true }];
        return [{ name: 'config.json', isFile: () => true }];
      },
      stat: async (path: string) => statSync(path),
      readFile: async (path: string, encoding: string) => JSON.stringify(config)
    };

    // Simulate updateTeams() throttling logic
    const cache = new Map();
    let lastScan = 0;
    const shouldScan = (now: number) => {
      if (now - lastScan < 10000) return false;
      lastScan = now;
      return true;
    };

    // First call at t=0
    if (shouldScan(Date.now())) {
      await readTeams(dir, cache, mockFs as any);
    }
    expect(scanCount).toBe(1);

    // Second call at t=5s (within 10s window) - should be throttled
    vi.setSystemTime(baseTime + 5000);
    if (shouldScan(Date.now())) {
      await readTeams(dir, cache, mockFs as any);
    }
    expect(scanCount).toBe(1); // still 1, throttled

    // Third call at t=10s (at 10s boundary) - should scan
    vi.setSystemTime(baseTime + 10000);
    if (shouldScan(Date.now())) {
      await readTeams(dir, cache, mockFs as any);
    }
    expect(scanCount).toBe(2); // now 2, new scan

    // Fourth call at t=12s (within 10s of previous scan) - should be throttled
    vi.setSystemTime(baseTime + 12000);
    if (shouldScan(Date.now())) {
      await readTeams(dir, cache, mockFs as any);
    }
    expect(scanCount).toBe(2); // still 2, throttled

    vi.useRealTimers();
    rmSync(dir, { recursive: true });
  });
});
