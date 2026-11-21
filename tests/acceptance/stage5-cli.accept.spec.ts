// Stage 1 of the commands plan: the `switchboard` terminal command (spec 5.6 of 2026-11-21-commands-config-cli-plugins-design).
// Written first and committed red (A5); plan Task 7 turns them green. Each test quotes the spec lines it proves.
// MOCK: tests/stubs/claude stands in for Claude Code (spec 7). tmux is real, on a private server.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launchAccept, type Accept } from './harness';

let acc: Accept;
test.beforeEach(async () => { acc = await launchAccept(); });
test.afterEach(async () => { await acc?.close(); });

const DETECT_MS = 15_000;   // as stage1.accept.spec.ts (Ruling 40)
const QUESTION = 'Which SMTP port should it use locally, 1025 or 2525?';   // stage 1's ask

test.describe('stage 1: the switchboard command', () => {
  // Spec 5.6: "`waiting [--json]` → `asks.listWaiting`. ... `--json` prints the asks as JSON."
  test('switchboard waiting --json lists an ask raised from a transcript', async () => {
    const s = await acc.addSession('cli-asks');
    await s.say(QUESTION);
    await expect(acc.window.getByText('Waiting on you (1)')).toBeVisible({ timeout: DETECT_MS });
    const r = await acc.runCli(['waiting', '--json']);
    expect(r.code, r.stderr).toBe(0);
    const asks = JSON.parse(r.stdout) as { question: string }[];
    expect(asks).toHaveLength(1);
    expect(asks[0].question).toBe(QUESTION);
  });

  // Spec 5.6: "`new [folder] [--name x] ...` → `agent.newSession`. The folder defaults to the current directory.
  //           It prints the new agent's name and where it runs."
  test('switchboard new . --name x starts a session in the test tmux', async () => {
    const dir = path.join(acc.root, 'work', 'cli-new');
    fs.mkdirSync(dir, { recursive: true });
    const r = await acc.runCli(['new', '.', '--name', 'cli-x'], dir);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain('cli-x');
    await expect.poll(() => acc.tmux('list-sessions', '-F', '#{session_name}')).toContain('cli-x');
  });

  // Plan, Global Constraints: "CLI exit codes: 0 for success, 1 for a command error (message on stderr), 2 for bad usage."
  test('switchboard with a bad subcommand exits 2', async () => {
    const r = await acc.runCli(['nosuch']);
    expect(r.code, r.stderr).toBe(2);
    expect(r.stderr).toContain('switchboard --help');
  });
});
