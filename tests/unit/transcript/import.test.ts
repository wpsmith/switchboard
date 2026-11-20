// First-launch import (spec 6.2, Review Focus 5).
// MOCK: the classifier is a fake that fails the test if it's called (the import is rules-only).
// Everything else is real: temp projects folder, in-memory SQLite Repo, AskDetector.
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { importAll } from '../../../src/main/transcript/import';
import { Repo } from '../../../src/main/store/repo';
import { openDb } from '../../../src/main/store/db';
import { AskDetector } from '../../../src/main/asks/detector';

const HOUR = 3_600_000;
let tmp: string;
let repo: Repo;
let detector: AskDetector;
let modelCalls = 0;

// Lines as Claude Code 2.1.329 writes them (tests/fixtures/transcript-basic.jsonl).
function line(type: 'user' | 'assistant', text: string, sid: string, ts: number, cwd = '/Users/t/work/app'): string {
  const common = { uuid: randomUUID(), timestamp: new Date(ts).toISOString(), userType: 'external', entrypoint: 'cli', cwd, sessionId: sid, version: '2.1.329' };
  const l = type === 'assistant'
    ? { parentUuid: null, isSidechain: false, type, message: { role: 'assistant', content: [{ type: 'text', text }] }, ...common }
    : { parentUuid: null, isSidechain: false, type, message: { role: 'user', content: text }, origin: { kind: 'human' }, promptSource: 'typed', turnOrigin: 'human', ...common };
  return JSON.stringify(l) + '\n';
}
const meta = (sid: string, name: string) =>
  JSON.stringify({ type: 'custom-title', customTitle: name, sessionId: sid }) + '\n' + JSON.stringify({ type: 'agent-name', agentName: name, sessionId: sid }) + '\n';

function write(folder: string, sid: string, body: string): string {
  const file = path.join(tmp, 'projects', folder, `${sid}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  return file;
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-import-'));
  repo = new Repo(openDb(':memory:'));
  modelCalls = 0;
  let n = 0;
  detector = new AskDetector({ classify: async () => (modelCalls++, null), minModelChars: 1, idGen: () => `ask-${++n}` });
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('importAll', () => {
  const now = Date.now();
  const OLD = randomUUID();
  const NEW = randomUUID();
  const seed = () => ({
    old: write('-Users-t-work-uploads', OLD, meta(OLD, 'old-upload') + line('assistant', 'Should the upload size limit be 10 MB or 25 MB?', OLD, now - 72 * HOUR)),
    fresh: write('-Users-t-work-smtp', NEW, meta(NEW, 'new-smtp') + line('assistant', 'Which SMTP port should it use locally, 1025 or 2525?', NEW, now - HOUR))
  });

  test('asks from a transcript 3 days old come in handled, asks from 1 hour ago stay open', async () => {
    const { old, fresh } = seed();
    const progress: [number, number][] = [];
    const r = await importAll(path.join(tmp, 'projects'), repo, detector, now, (d, t) => progress.push([d, t]));
    expect(r).toEqual({ files: 2, items: 2 });
    expect(progress).toEqual([[1, 2], [2, 2]]);
    const asks = repo.asks();
    expect(asks.find((a) => a.sessionId === OLD)).toMatchObject({ state: 'handled', closedAt: now, options: ['10 MB', '25 MB'] });
    expect(asks.find((a) => a.sessionId === NEW)).toMatchObject({ state: 'open', options: ['1025', '2525'] });
    // Ended sessions, named from the transcript, read-only, with the offset at the end of the file.
    expect(repo.listSessions().find((s) => s.id === OLD)).toMatchObject({
      name: 'old-upload', machine: 'local', cwd: '/Users/t/work/app', transcriptPath: old, status: 'ended', target: { kind: 'none' }, lastActivity: now - 72 * HOUR
    });
    expect(repo.offset(old, 'local')).toBe(fs.statSync(old).size);
    expect(repo.offset(fresh, 'local')).toBe(fs.statSync(fresh).size);
    expect(repo.thread(NEW).map((i) => i.text)).toEqual(['Which SMTP port should it use locally, 1025 or 2525?']);
  });

  test('running it twice adds 0 items and no asks the second time', async () => {
    seed();
    await importAll(path.join(tmp, 'projects'), repo, detector, now);
    const asks = repo.asks().length;
    expect(await importAll(path.join(tmp, 'projects'), repo, detector, now)).toEqual({ files: 2, items: 0 });
    expect(repo.asks()).toHaveLength(asks);
  });

  test('a reply typed later closes a recent ask; a half-written last line is left for the follower', async () => {
    const sid = randomUUID();
    const done = line('assistant', 'Which SMTP port should it use locally, 1025 or 2525?', sid, now - 2 * HOUR) + line('user', 'use 2525', sid, now - HOUR);
    const file = write('-Users-t-work-smtp', sid, done + line('assistant', 'Half written', sid, now).slice(0, 40));
    await importAll(path.join(tmp, 'projects'), repo, detector, now);
    expect(repo.asks()[0]).toMatchObject({ state: 'answered-in-terminal', closedAt: now });
    expect(repo.thread(sid).map((i) => [i.kind, i.source])).toEqual([['agent', null], ['user', 'terminal']]);
    expect(repo.offset(file, 'local')).toBe(Buffer.byteLength(done));
  });

  test('sdk transcripts and subagent folders are skipped', async () => {
    const sdk = randomUUID();
    write('-Users-t-work-app', sdk, JSON.stringify({ ...JSON.parse(line('user', 'go', sdk, now)), entrypoint: 'sdk-ts' }) + '\n');
    write(path.join('-Users-t-work-app', sdk, 'subagents'), 'agent-1', line('assistant', 'sub', sdk, now));
    expect(await importAll(path.join(tmp, 'projects'), repo, detector, now)).toEqual({ files: 0, items: 0 });
    expect(repo.listSessions()).toEqual([]);
  });

  test('a transcript deleted mid-import (Claude cleaning up) is skipped, not fatal', async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    write('a', a, line('assistant', 'First is done.', a, now));
    const gone = write('b', b, line('assistant', 'Second is done.', b, now));
    const r = await importAll(path.join(tmp, 'projects'), repo, detector, now, (d) => d === 1 && fs.rmSync(gone));
    expect(r).toEqual({ files: 2, items: 1 });
  });

  test('a missing projects folder imports nothing', async () => {
    expect(await importAll(path.join(tmp, 'nope'), repo, detector, now)).toEqual({ files: 0, items: 0 });
  });

  // Review Focus 5: tens of MB, streamed with bounded memory, storing only thread text.
  test('a 60 MB transcript (90% tool output) imports with peak RSS growth under 200 MB', { timeout: 120_000 }, async () => {
    const sid = randomUUID();
    const file = path.join(tmp, 'projects', '-big', `${sid}.jsonl`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const fd = fs.openSync(file, 'w');
    const output = 'x'.repeat(45_000); // one tool result
    let bytes = 0;
    let textLines = 0;
    let t = now - 10 * HOUR;
    while (bytes < 60 * 1024 * 1024) {
      const text = line('assistant', `Step ${textLines} is done. ${'y'.repeat(4_800)}`, sid, t++);
      const result = JSON.stringify({ parentUuid: null, isSidechain: false, type: 'user', uuid: randomUUID(), timestamp: new Date(t++).toISOString(), sessionId: sid,
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${textLines}`, content: output }] } }) + '\n';
      fs.writeSync(fd, text + result);
      bytes += Buffer.byteLength(text + result);
      textLines++;
    }
    fs.closeSync(fd);
    expect(Buffer.byteLength(output) / (bytes / textLines)).toBeGreaterThan(0.89);

    globalThis.gc?.();
    const base = process.memoryUsage().rss;
    let peak = base;
    const sample = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 5);
    try {
      const r = await importAll(path.join(tmp, 'projects'), repo, detector, now);
      peak = Math.max(peak, process.memoryUsage().rss);
      expect(r).toEqual({ files: 1, items: textLines });
    } finally {
      clearInterval(sample);
    }
    expect(repo.thread(sid, 1e9)).toHaveLength(textLines);
    expect(repo.offset(file, 'local')).toBe(bytes);
    expect(modelCalls, 'the import never calls the model').toBe(0);
    expect(peak - base).toBeLessThan(200 * 1024 * 1024);
  });
});
