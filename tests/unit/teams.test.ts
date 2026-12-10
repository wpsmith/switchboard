import { describe, test, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, unlinkSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Session } from '../../src/shared/types';
import { readTeams, parentIds } from '../../src/main/teams';

describe('readTeams', () => {
  test('a valid config links members by pane', () => {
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
    const teams = readTeams(dir, cache);

    expect(teams).toHaveLength(1);
    expect(teams[0].leadSessionId).toBe('session-lead');
    expect(teams[0].members).toHaveLength(1);
    expect(teams[0].members[0].tmuxPaneId).toBe('%42');

    rmSync(dir, { recursive: true });
  });

  test('a member whose pane doesn\'t match links by agentName and cwd', () => {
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
    const teams = readTeams(dir, cache);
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
  ])('%s gives no links and doesn\'t throw', (text) => {
    const dir = mkdtempSync(join(tmpdir(), 'teams-test-'));
    const teamDir = join(dir, 'team-bad');
    mkdirSync(teamDir);

    writeFileSync(join(teamDir, 'config.json'), text);

    const cache = new Map();
    expect(() => readTeams(dir, cache)).not.toThrow();
    const teams = readTeams(dir, cache);

    expect(teams).toHaveLength(0);

    rmSync(dir, { recursive: true });
  });

  test('a member matching two sessions, and an unknown leadSessionId, give no link', () => {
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
    const teams = readTeams(dir, cache);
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

  test('an unchanged mtime is not read again', () => {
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
      readdirSync: (path: string, opts: any) => {
        if (path === dir) return [{ name: 'team-004', isDirectory: () => true }];
        return [{ name: 'config.json', isFile: () => true }];
      },
      statSync: (path: string) => statSync(path),
      readFileSync: (path: string, encoding: string) => {
        readCount++;
        return JSON.stringify(config);
      }
    };

    const cache = new Map();
    readTeams(dir, cache, mockFs as any);
    expect(readCount).toBe(1);

    // Second poll with unchanged mtime
    readTeams(dir, cache, mockFs as any);
    expect(readCount).toBe(1); // Should not read again

    rmSync(dir, { recursive: true });
  });

  test('a removed team file clears its links on the next poll', () => {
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
    let teams = readTeams(dir, cache);
    expect(teams).toHaveLength(1);

    // Remove the config file
    unlinkSync(configPath);

    teams = readTeams(dir, cache);
    expect(teams).toHaveLength(0);

    rmSync(dir, { recursive: true });
  });

  test('the lead never gets a parent from its own team', () => {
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
    const teams = readTeams(dir, cache);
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
});
