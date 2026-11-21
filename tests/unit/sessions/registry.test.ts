// Registry.poll on a remote machine: one channel per tick (final review Important 8), and a `claude` that
// won't run there shows why (final review Minor).
// MOCK: the "remote" runner runs the command on this Mac with real sh, with a PATH of temp stub scripts:
// a fake `claude` (prints tests/fixtures/agents.json) and a fake `tmux` (prints tests/fixtures/tmux-list-panes.txt).
// `ps` is the real one; `herdr` is absent, as on most hosts.
import { afterAll, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalRunner } from '../../../src/main/exec/runner';
import { Registry } from '../../../src/main/sessions/registry';
import type { CommandRunner } from '../../../src/shared/types';

const FIXTURES = path.resolve(import.meta.dirname, '../../fixtures');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-reg-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

function remote(stubs: Record<string, string>) {
  const bin = fs.mkdtempSync(path.join(tmp, 'bin-'));
  for (const [name, body] of Object.entries(stubs)) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const local = new LocalRunner({ env: { PATH: `${bin}:/usr/bin:/bin`, HOME: tmp } });
  const calls: string[][] = [];
  const runner: CommandRunner = {
    machine: 'box',
    run: (argv, o) => (calls.push(argv), local.run(argv, o)),
    stream: () => {
      throw new Error('not used');
    }
  };
  return { bin, calls, registry: new Registry({ runner, projectsDir: tmp, offset: () => 0, onLines: () => {} }) };
}

const CLAUDE = `cat '${FIXTURES}/agents.json'`;
const TMUX = `cat '${FIXTURES}/tmux-list-panes.txt'`;

describe('Registry.poll on a remote machine', () => {
  test('claude agents, tmux, ps and herdr go in one command, and their outputs are told apart', async () => {
    const { calls, registry } = remote({ claude: CLAUDE, tmux: TMUX });
    const live = await registry.poll();
    const listed = calls.filter((c) => !(c[0] === 'sh' && c[2]?.includes('.claude/projects'))); // the per-session transcript lookups
    expect(listed).toHaveLength(1);
    expect(listed[0][0]).toBe('sh');
    const agents = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'agents.json'), 'utf8')).filter((a: { kind: string }) => a.kind === 'interactive');
    expect(live?.map((s) => s.id)).toEqual(agents.map((a: { sessionId: string }) => a.sessionId));
    // The fixture's panes, matched by pane pid (tests/fixtures/tmux-list-panes.txt), so tmux's output came through whole.
    expect(live?.find((s) => s.name === 'pa-fx-tmux')?.target).toMatchObject({ kind: 'tmux', pane: '%0', label: 'pa-fx-tmux:1.1' });
    expect(registry.problem).toBeNull();
  });

  test("claude missing from the remote's PATH is a problem with its error text, and no session list", async () => {
    const { registry } = remote({ tmux: TMUX });
    expect(await registry.poll()).toBeNull();
    expect(registry.problem).toMatch(/claude: .*not found/);
  });

  test('claude failing with no error text says how it exited', async () => {
    const { registry } = remote({ claude: 'exit 3', tmux: TMUX });
    expect(await registry.poll()).toBeNull();
    expect(registry.problem).toBe('claude agents --json exited 3');
  });

  test('a working poll clears the problem', async () => {
    const r = remote({ tmux: TMUX });
    await r.registry.poll();
    expect(r.registry.problem).not.toBeNull();
    fs.writeFileSync(path.join(r.bin, 'claude'), `#!/bin/sh\necho '[]'\n`, { mode: 0o755 });
    expect(await r.registry.poll()).toEqual([]);
    expect(r.registry.problem).toBeNull();
  });

  test('ssh itself failing (255) or timing out (124) says nothing, and leaves the problem as it was', async () => {
    for (const code of [255, 124]) {
      const runner: CommandRunner = { machine: 'box', run: async () => ({ code, stdout: '', stderr: 'Connection closed' }), stream: () => ({ stop() {}, done: Promise.resolve({ code: 0, stdout: '', stderr: '' }) }) };
      const registry = new Registry({ runner, projectsDir: tmp, offset: () => 0, onLines: () => {} });
      expect(await registry.poll()).toBeNull();
      expect(registry.problem).toBeNull();
    }
  });
});
