// historyGone: batched test -e over real SshRunner (Testcontainers).
// The tests/integration/harness ssh image is the real remote; the real script runs over the real SshRunner.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { SshRunner } from '../../src/main/exec/ssh';
import { checkHistory } from '../../src/main/sessions/history';
import type { Session } from '../../src/shared/types';
import { startHarness } from './harness/container';

type Harness = Awaited<ReturnType<typeof startHarness>>;

describe('historyGone integration', () => {
  let h: Harness;
  let runner: SshRunner;
  const root = fs.mkdtempSync('/tmp/sb-history-');
  const controlDir = path.join(root, 'ssh');
  const sshConfig = path.join(root, 'ssh_config');

  beforeAll(async () => {
    h = await startHarness({ beside: true });
    fs.mkdirSync(controlDir, { mode: 0o700 });
    fs.writeFileSync(sshConfig, fs.readFileSync(h.configFile, 'utf8'));
    runner = new SshRunner({
      host: h.host,
      controlDir,
      configFile: sshConfig
    });
  });

  afterAll(async () => {
    await runner.close();
    await h.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('the batched test -e names exactly the missing transcripts, including a path with spaces and a quote', async () => {
    // Create some files in the container
    await h.exec(['sh', '-c', 'mkdir -p /tmp/history-test && touch /tmp/history-test/exists.jsonl']);
    // Don't create: /tmp/history-test/missing.jsonl
    // Don't create: /tmp/history-test/with spaces.jsonl
    // Don't create: /tmp/history-test/with\'quote.jsonl

    const sessions: Session[] = [
      {
        id: 's1',
        machine: h.host,
        status: 'idle',
        name: 's1',
        transcriptPath: '/tmp/history-test/exists.jsonl',
        projectDir: '/tmp/history-test',
        lastActivity: Date.now(),
        cwd: '/tmp/history-test'
      },
      {
        id: 's2',
        machine: h.host,
        status: 'idle',
        name: 's2',
        transcriptPath: '/tmp/history-test/missing.jsonl',
        projectDir: '/tmp/history-test',
        lastActivity: Date.now(),
        cwd: '/tmp/history-test'
      },
      {
        id: 's3',
        machine: h.host,
        status: 'idle',
        name: 's3',
        transcriptPath: '/tmp/history-test/with spaces.jsonl',
        projectDir: '/tmp/history-test',
        lastActivity: Date.now(),
        cwd: '/tmp/history-test'
      },
      {
        id: 's4',
        machine: h.host,
        status: 'idle',
        name: 's4',
        transcriptPath: '/tmp/history-test/with\'quote.jsonl',
        projectDir: '/tmp/history-test',
        lastActivity: Date.now(),
        cwd: '/tmp/history-test'
      }
    ];

    const now = Date.now();
    const result = await checkHistory(sessions, {
      live: () => false,
      machineOnline: (m) => m === h.host,
      runner: (m) => m === h.host ? runner : undefined,
      stat: async () => { throw new Error('stat should not be called for remote'); },
      now,
      known: new Map()
    });

    // s1 exists: not in the result
    expect(result.get('s1')).toBeUndefined();
    // s2, s3, s4 don't exist: should have historyGone set
    expect(result.get('s2')).toBe(now);
    expect(result.get('s3')).toBe(now);
    expect(result.get('s4')).toBe(now);
  });
});
