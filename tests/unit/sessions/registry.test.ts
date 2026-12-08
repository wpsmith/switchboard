// Registry.poll on a remote machine: one channel per tick (final review Important 8), and a `claude` that
// won't run there shows why (final review Minor).
// MOCK: the remote runner is a fake that answers the poll's one `sh -c` the way sh would: each command's output,
// then a `--switchboard-exit <code>` line, with claude's stderr as the run's stderr. Its outputs are the
// tests/fixtures files. The script itself runs on a real sshd in tests/integration/remote-channels.int.test.ts.
import { describe, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Registry } from '../../../src/main/sessions/registry';
import { parseAgentsJson } from '../../../src/main/sessions/discover';
import type { CommandRunner, RunResult } from '../../../src/shared/types';

const fx = (f: string) => fs.readFileSync(path.resolve(import.meta.dirname, '../../fixtures', f), 'utf8');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-reg-'));

/** [stdout, exit code] per command: claude agents, tmux list-panes, ps, herdr. */
type Outputs = [string, number][];
const OK: Outputs = [[fx('agents.json'), 0], [fx('tmux-list-panes.txt'), 0], [fx('ps.txt'), 0], ['', 127]];

function remote(answer: () => RunResult) {
  const calls: string[][] = [];
  const runner: CommandRunner = {
    machine: 'box',
    run: async (argv) => {
      calls.push(argv);
      if (argv[0] === 'sh' && argv[2].includes('claude agents --json')) return answer();
      return { code: 1, stdout: '', stderr: '' }; // per-session transcript lookups: none found
    },
    stream: () => {
      throw new Error('not used');
    }
  };
  return { calls, registry: new Registry({ runner, projectsDir: tmp, offset: () => 0, onLines: () => {} }) };
}
const shell = (outputs: Outputs, stderr = ''): RunResult => ({
  code: 0,
  stdout: outputs.map(([out, code]) => `${out}\n--switchboard-exit ${code}\n`).join(''),
  stderr
});

describe('Registry.poll on a remote machine', () => {
  test('claude agents, tmux, ps and herdr go in one command, and their outputs are told apart', async () => {
    const { calls, registry } = remote(() => shell(OK));
    const live = await registry.poll();
    const polls = calls.filter((c) => c[2].includes('claude agents'));
    expect(polls).toHaveLength(1);
    expect(polls[0].slice(0, 2)).toEqual(['sh', '-c']);
    expect(polls[0].slice(2).join(' ')).toMatch(/tmux list-panes.*ps -A.*herdr agent list/s);
    expect(live?.map((s) => s.id)).toEqual(parseAgentsJson(fx('agents.json')).map((a) => a.id));
    // Matched by pane pid through ps's tree, so tmux's and ps's outputs came through whole.
    expect(live?.find((s) => s.name === 'pa-fx-tmux')?.target).toMatchObject({ kind: 'tmux', pane: '%0', label: 'pa-fx-tmux:1.1' });
    expect(registry.problem).toBeNull();
  });

  test("claude missing from the remote's PATH is a problem with its error text, and no session list", async () => {
    const { registry } = remote(() => shell([['', 127], ...OK.slice(1)], 'sh: 1: claude: not found\n'));
    expect(await registry.poll()).toBeNull();
    expect(registry.problem).toBe('sh: 1: claude: not found');
  });

  test('claude failing with no error text says how it exited', async () => {
    const { registry } = remote(() => shell([['', 3], ...OK.slice(1)]));
    expect(await registry.poll()).toBeNull();
    expect(registry.problem).toBe('claude agents --json exited 3');
  });

  test('a working poll clears the problem', async () => {
    let missing = true;
    const { registry } = remote(() => (missing ? shell([['', 127], ...OK.slice(1)], 'sh: 1: claude: not found\n') : shell(OK)));
    await registry.poll();
    expect(registry.problem).not.toBeNull();
    missing = false;
    expect(await registry.poll()).not.toBeNull();
    expect(registry.problem).toBeNull();
  });

  test('ssh failing (255), timing out (124) or output cut short lists nothing and leaves the problem as it was', async () => {
    const answers: RunResult[] = [
      { code: 255, stdout: '', stderr: 'Connection closed' },
      { code: 124, stdout: '', stderr: '' },
      { ...shell(OK.slice(0, 2)) }
    ];
    for (const a of answers) {
      const { registry } = remote(() => a);
      registry.problem = 'sh: 1: claude: not found';
      expect(await registry.poll()).toBeNull();
      expect(registry.problem).toBe('sh: 1: claude: not found');
    }
  });

  test('agents output that is not JSON lists nothing (null), keeps the problem, and is logged once per streak', async () => {
    let out = 'Error: something broke';
    const { registry } = remote(() => shell([[out, 0], ...OK.slice(1)]));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      registry.problem = 'earlier';
      for (let i = 0; i < 3; i++) expect(await registry.poll()).toBeNull();
      expect(registry.problem).toBe('earlier');
      expect(warn).toHaveBeenCalledTimes(1);
      out = fx('agents.json');
      expect(await registry.poll()).toHaveLength(3);
      out = '[{"sessionId": "s-1", "cw'; // a partial write: a new streak
      expect(await registry.poll()).toBeNull();
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });
});
