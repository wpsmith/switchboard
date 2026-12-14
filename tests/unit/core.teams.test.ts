// Team links after a restart (spec 5.14, final review C-M7): a teammate's agent-name line was read in an earlier run,
// so this run learns the name from the transcript's head. No Testcontainers: a temporary folder (the real fs) and an
// in-memory node:sqlite Repo; MOCK: a CommandRunner that lists nothing.
import { afterEach, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Core } from '../../src/main/core';
import { Repo } from '../../src/main/store/repo';
import { openDb } from '../../src/main/store/db';
import { AskDetector } from '../../src/main/asks/detector';
import { Sender } from '../../src/main/send/sender';
import type { CommandRunner, MachineId, Session } from '../../src/shared/types';
import { tempSettings } from '../helpers/settings';

async function until<T>(f: () => T | undefined | null | false, ms = 3000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

let core: Core | null = null;
let tmp = '';
afterEach(async () => {
  await core?.stop();
  core = null;
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('a teammate stored in an earlier run links to its lead by agent name and cwd', async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-teams-'));
  const claudeDir = path.join(tmp, 'claude'), work = path.join(tmp, 'work');
  fs.mkdirSync(path.join(claudeDir, 'teams', 'crew'), { recursive: true });
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(claudeDir, 'teams', 'crew', 'config.json'), JSON.stringify({
    name: 'crew', leadSessionId: 'lead', members: [{ agentId: 'a1', name: 'worker', cwd: work, backendType: 'in-process' }]
  }));
  const transcript = path.join(tmp, 'mate.jsonl');
  fs.writeFileSync(transcript, `${JSON.stringify({ type: 'agent-name', agentName: 'worker', sessionId: 'mate' })}\n`);
  const repo = new Repo(openDb(':memory:'));
  repo.updateSettings({ imported: true }); // not the first launch: nothing re-reads the history
  const stored = (id: string, transcriptPath: string): Session => ({
    id, machine: 'local', status: 'idle', name: id, transcriptPath, cwd: work, lastActivity: Date.now() - 10_000,
    pid: null, target: { kind: 'none' }, muted: false
  } as Session);
  repo.upsertSession(stored('lead', path.join(tmp, 'lead.jsonl')));
  repo.upsertSession(stored('mate', transcript));
  const runner: CommandRunner = { machine: 'local', run: async () => ({ code: 0, stdout: '', stderr: '' }), stream() { throw new Error('not used'); } };
  const runners = new Map<MachineId, CommandRunner>([['local', runner]]);
  core = new Core({
    repo, settings: tempSettings(tmp), runners,
    sender: new Sender({ runnerFor: () => runner, machineState: () => 'connected' }),
    detector: new AskDetector({ classify: null, minModelChars: 40, idGen: () => 'x' }),
    classifier: { status: () => 'rules-only' },
    pollMs: 25, backoffMs: [60_000], now: Date.now, projectsDir: path.join(tmp, 'projects'), claudeDir, pageTitle: async () => null
  });
  await core.start();
  expect(await until(() => core!.snapshot().sessions.find((s) => s.id === 'mate')?.parentId)).toBe('lead');
});
