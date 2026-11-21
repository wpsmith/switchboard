// Core's to-do and saved-answer handlers (spec 6.6, prototype markers 6, 10, 14).
// MOCK: the classifier and sender are inert fakes (no runners, so nothing is ever sent). The Repo is real,
// on in-memory SQLite, and the AskDetector is the real one.
import { afterEach, beforeEach, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Core } from '../../src/main/core';
import { Repo } from '../../src/main/store/repo';
import { openDb } from '../../src/main/store/db';
import { AskDetector } from '../../src/main/asks/detector';
import { Sender } from '../../src/main/send/sender';
import type { Ask, Session } from '../../src/shared/types';
import { tempSettings } from '../helpers/settings';

const SESSION: Session = {
  id: 's1', machine: 'local', name: 'keeper', cwd: '/tmp/keeper', transcriptPath: '/tmp/keeper/s1.jsonl', pid: null,
  status: 'ended', target: { kind: 'none' }, muted: false, lastActivity: 1_000
};
const ASK: Ask = {
  id: 'a1', sessionId: 's1', machine: 'local', kind: 'text', itemId: 'i1', question: 'Which SMTP port should it use locally, 1025 or 2525?',
  context: '', options: ['1025', '2525'], blocked: true, since: 1_000, state: 'open', answerItemId: null, closedAt: null
};

let repo: Repo, core: Core, tmp: string;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-todos-'));
  repo = new Repo(openDb(':memory:'));
  repo.upsertSession(SESSION);
  repo.addItems([
    { id: 'i1', sessionId: 's1', kind: 'agent', ts: 1_000, text: ASK.question },
    { id: 'i2', sessionId: 's1', kind: 'user', ts: 2_000, text: '1025', source: 'app', askId: 'a1' }
  ]);
  repo.upsertAsk(ASK);
  const classify = async () => null;
  core = new Core({
    repo,
    settings: tempSettings(tmp),
    runners: new Map(),
    sender: new Sender({ runnerFor: () => undefined as never, machineState: () => 'connected' }),
    detector: new AskDetector({ classify, minModelChars: 10, idGen: () => 'x' }),
    classifier: { status: () => 'model' },
    pollMs: 60_000,
    now: () => 5_000,
    projectsDir: tmp
  });
  await core.start();
});

afterEach(async () => {
  await core.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('toggleTodo adds a to-do the first time and removes it the second time', async () => {
  await core.api.toggleTodo('i1');
  expect(core.snapshot().todos).toEqual([{ itemId: 'i1', sessionId: 's1', done: false, createdAt: 5_000, text: ASK.question }]);
  await core.api.toggleTodo('i1');
  expect(core.snapshot().todos).toEqual([]);
});

test('toggleTodo on a done to-do puts it back on the list (prototype marker 14)', async () => {
  await core.api.toggleTodo('i1');
  await core.api.setTodoDone('i1', true);
  expect(core.snapshot().todos[0]?.done).toBe(true);
  await core.api.toggleTodo('i1');
  expect(core.snapshot().todos.map((t) => t.done)).toEqual([false]);
});

test("saveAnswer stores the ask's question, the answer item's text and the session name", async () => {
  repo.upsertAsk({ ...ASK, state: 'answered', answerItemId: 'i2', closedAt: 3_000 });
  await core.api.saveAnswer('a1');
  expect(await core.api.searchSaved('port')).toEqual([
    { id: 'a1', askId: 'a1', question: ASK.question, answer: '1025', sessionName: 'keeper', savedAt: 5_000 }
  ]);
  expect(await core.api.searchSaved('keeper')).toHaveLength(1);
  expect(await core.api.searchSaved('nothing like it')).toEqual([]);
});

test("saveAnswer on an unanswered ask throws 'not answered'", async () => {
  await expect(core.api.saveAnswer('a1')).rejects.toThrow('not answered');
});
