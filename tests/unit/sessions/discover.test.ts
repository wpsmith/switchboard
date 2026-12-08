import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { parseAgentsJson, type DiscoveredSession } from '../../../src/main/sessions/discover.js';

const fixturesDir = join(__dirname, '../../fixtures');

describe('parseAgentsJson', () => {
  it('parses Claude agents JSON output', () => {
    const json = readFileSync(join(fixturesDir, 'agents.json'), 'utf-8');
    const sessions = parseAgentsJson(json);

    expect(sessions).toHaveLength(3);

    // Check pa-fx-tmux session
    const tmuxSession = sessions.find(s => s.name === 'pa-fx-tmux');
    expect(tmuxSession).toBeDefined();
    expect(tmuxSession!.id).toBe('f9a80099-97b4-495e-8794-ab1e506e1351');
    expect(tmuxSession!.cwd).toBe('/private/tmp/pa-fx');
    expect(tmuxSession!.pid).toBe(99051);
    expect(tmuxSession!.status).toBe('busy');
    expect(tmuxSession!.tmuxPaneHint).toBeNull();
    expect(tmuxSession!.entrypoint).toBeNull();
  });

  it('parses pa-fx-perm session correctly', () => {
    const json = readFileSync(join(fixturesDir, 'agents.json'), 'utf-8');
    const sessions = parseAgentsJson(json);

    const permSession = sessions.find(s => s.name === 'pa-fx-perm');
    expect(permSession).toBeDefined();
    expect(permSession!.id).toBe('a32b97fd-4c9f-4c1c-bb90-e9ad9867abb6');
    expect(permSession!.cwd).toBe('/private/tmp/pa-fx-perm');
    expect(permSession!.pid).toBe(99053);
    expect(permSession!.status).toBe('idle');
  });

  it('parses background session correctly', () => {
    const json = readFileSync(join(fixturesDir, 'agents.json'), 'utf-8');
    const sessions = parseAgentsJson(json);

    const bgSession = sessions.find(s => s.name === 'pa-fx-bg');
    expect(bgSession).toBeDefined();
    expect(bgSession!.id).toBe('ca53e292-ab48-485c-ae1d-506b13c9e31f');
    expect(bgSession!.cwd).toBe('/private/tmp/pa-fx');
    expect(bgSession!.pid).toBe(82753);
    expect(bgSession!.status).toBe('idle');
  });

  // Claude Code 2.1+ reports a session paused on a permission prompt as "waiting" (captured shape, fake ids).
  it('maps "waiting" to idle with what it waits for; one without waitingFor waits for input', () => {
    const sessions = parseAgentsJson(readFileSync(join(fixturesDir, 'agents-waiting.json'), 'utf-8'));
    expect(sessions.map((s) => [s.name, s.status, s.waitingFor])).toEqual([
      ['pa-fx-tmux', 'idle', 'permission prompt'],
      ['pa-fx-perm', 'idle', 'input']
    ]);
    const plain = parseAgentsJson(readFileSync(join(fixturesDir, 'agents.json'), 'utf-8'));
    expect(plain.every((s) => s.waitingFor === undefined)).toBe(true);
  });

  // Claude Code 2.1.339 lists background agents with no pid and no status, only `state` (issue #1; captured shape, fake ids).
  it('a background agent has a null pid and a status from its state, beside an interactive one', () => {
    const sessions = parseAgentsJson(readFileSync(join(fixturesDir, 'agents-background.json'), 'utf-8'));
    expect(sessions.map((s) => [s.name, s.pid, s.status, s.waitingFor])).toEqual([
      ['pa-fx-bg', null, 'idle', 'input'],
      ['pa-fx-tmux', 1659, 'idle', undefined]
    ]);
  });

  it('maps each state when there is no status; an unknown one is idle', () => {
    const bg = (state: unknown) => parseAgentsJson(JSON.stringify([{ id: 'bg-1', cwd: '/tmp/x', kind: 'background', sessionId: 's-1', name: 'n', state }]))[0];
    for (const st of ['running', 'working', 'busy']) expect([st, bg(st).status, bg(st).waitingFor]).toEqual([st, 'busy', undefined]);
    for (const st of ['blocked', 'waiting', 'needs-input']) expect([st, bg(st).status, bg(st).waitingFor]).toEqual([st, 'idle', 'input']);
    for (const st of ['done', 'stopped', 'finished', 'idle', 'weird', undefined, 7]) expect([st, bg(st).status, bg(st).waitingFor]).toEqual([st, 'idle', undefined]);
  });

  it('drops entries without a string sessionId and coerces bad fields, keeping the rest', () => {
    const good = { pid: 1659, cwd: '/tmp/x', kind: 'interactive', sessionId: 's-good', name: 'good', status: 'busy' };
    const sessions = parseAgentsJson(JSON.stringify([
      null, 7, 'x', [], {}, { ...good, sessionId: 42 }, { ...good, sessionId: undefined },
      { sessionId: 's-bare' },
      { ...good, sessionId: 's-odd', pid: '1659', cwd: 3, name: null, status: 'busy' },
      good
    ]));
    expect(sessions).toEqual([
      { id: 's-bare', name: 's-bare', cwd: '', pid: null, status: 'idle', tmuxPaneHint: null, entrypoint: null },
      { id: 's-odd', name: 's-odd', cwd: '', pid: null, status: 'busy', tmuxPaneHint: null, entrypoint: null },
      { id: 's-good', name: 'good', cwd: '/tmp/x', pid: 1659, status: 'busy', tmuxPaneHint: null, entrypoint: null }
    ]);
  });

  // Not JSON (an error, a partial write, a CLI change) says nothing about the sessions: null, not "none".
  it('output that is not a JSON list is null; an empty list is no sessions', () => {
    for (const out of ['', 'Error: something broke', '[{"sessionId": "s-1", "cwd": "/tm', '{"not":"a list"}', 'null', '7'])
      expect([out, parseAgentsJson(out)]).toEqual([out, null]);
  });

  it('handles empty JSON array', () => {
    const sessions = parseAgentsJson('[]');
    expect(sessions).toHaveLength(0);
  });
});
