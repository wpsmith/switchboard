// TranscriptSearch over ssh (search spec 5.7, 5.9; Review Focus 5): a real SshRunner on the harness container's sshd,
// running the search script with its sh, find, xargs and GNU grep over ~/.claude/projects, and the real worker thread
// (built by electron-vite). The same fixtures run locally too, with the real LocalRunner and BSD grep, to compare.
import { afterAll, beforeAll, describe, expect, onTestFailed, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalRunner } from '../../src/main/exec/runner';
import { SshRunner } from '../../src/main/exec/ssh';
import { openDb } from '../../src/main/store/db';
import { Repo } from '../../src/main/store/repo';
import { DEFAULT_FILTERS, type SearchHit } from '../../src/shared/search';
import type { MachineId } from '../../src/shared/types';
import { startHarness } from './harness/container';
import { buildTranscripts } from '../helpers/scan-build';
import { SID_A, SID_D, hitsOf, last, session, start } from '../helpers/search-run';

const FIXTURES = path.join(__dirname, '../fixtures/search');
const STORED = 'a0000000-0000-4000-8000-000000000003';
const REMOTE_DIR = '/home/dev/.claude/projects/-home-dev-demo';
const MARKER = '/tmp/sb-search-marker';

let h: Awaited<ReturnType<typeof startHarness>>;
let mod: Awaited<ReturnType<typeof buildTranscripts>>;
let ssh: SshRunner;
let host: MachineId;
let tmp: string;
let src: InstanceType<typeof mod.TranscriptSearch>;
let localSrc: InstanceType<typeof mod.TranscriptSearch>;

beforeAll(async () => {
  tmp = fs.mkdtempSync('/tmp/sb-srch-'); // /tmp: macOS caps socket paths at 104 bytes
  [h, mod] = await Promise.all([startHarness(), buildTranscripts(path.join(tmp, 'build'))]);
  host = h.host;
  await h.exec(['mkdir', '-p', REMOTE_DIR]);
  for (const f of fs.readdirSync(FIXTURES)) {
    await h.exec(['sh', '-c', 'printf %s "$1" > "$0"', `${REMOTE_DIR}/${f}`, fs.readFileSync(path.join(FIXTURES, f), 'utf8')]);
  }
  const projects = path.join(tmp, 'projects');
  fs.cpSync(FIXTURES, path.join(projects, '-Users-me-Projects-demo'), { recursive: true });

  const controlDir = path.join(tmp, 'c');
  fs.mkdirSync(controlDir, { mode: 0o700 });
  ssh = new SshRunner({ host, controlDir, configFile: h.configFile });
  const repo = new Repo(openDb(':memory:'));
  const sessions = [session(SID_A, host), session(SID_D, host)];
  for (const s of sessions) repo.upsertSession(s);
  repo.addItems([{ id: STORED, sessionId: SID_A, kind: 'agent', ts: Date.parse('2026-11-20T10:00:03.000Z'), text: 'I will raise the timeout and rerun the check.' }]);
  src = new mod.TranscriptSearch({ repo, runners: new Map([[host, ssh]]), projectsDir: '/nonexistent', sessions: () => sessions });
  const here = [session(SID_A, 'local'), session(SID_D, 'local')]; // the same ids, listed on This Mac
  localSrc = new mod.TranscriptSearch({ repo, runners: new Map([['local', new LocalRunner()]]), projectsDir: projects, sessions: () => here });
  await h.exec(['sh', '-c', 'sleep 1 && touch "$0"', MARKER]); // every file the searches might write is newer
});

afterAll(async () => {
  await ssh?.close();
  await h?.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** What a hit says, apart from where its file lives. */
const same = (hits: SearchHit[]) =>
  hits.map((x) => JSON.stringify([path.basename(x.file!), x.line, x.role, x.sessionId, x.ts, x.score, x.snippet, x.key.split(':').at(-1)])).sort();

describe('TranscriptSearch over ssh', () => {
  test('finds the same hits as on This Mac, and a command still runs beside the search', async () => {
    for (const toolOutput of [false, true]) {
      const r = start(src, 1, ['timout'], { ...DEFAULT_FILTERS, toolOutput }, [host]);
      const beside = await ssh.run(['true']); // Review Focus 5: the stream holds one channel, polls still run
      expect(beside.code).toBe(0);
      const remote = await r.settled;
      const here = await start(localSrc, 2, ['timout'], { ...DEFAULT_FILTERS, toolOutput }, ['local']).settled;
      expect(same(hitsOf(remote)).length).toBe(toolOutput ? 7 : 6);
      expect(same(hitsOf(remote))).toEqual(same(hitsOf(here)));
      expect(hitsOf(remote)[0].file!.startsWith(`${REMOTE_DIR}/`)).toBe(true);
      expect(hitsOf(remote)[0].key.startsWith(`${host}:`)).toBe(true);
      expect(last(remote, host)!.status).toEqual({ state: 'done', n: toolOutput ? 7 : 6 });
    }
  });

  test('a term with quotes and $(…) is only ever a grep argument', async () => {
    // queryWords would never give this, but TranscriptSearch must still pass it as a value, not as script text.
    const events = await start(src, 3, ["it's\"$(touch /tmp/sb-pwned)"], DEFAULT_FILTERS, [host]).settled;
    expect(last(events, host)!.status.state).toBe('done');
    expect(await h.exec(['sh', '-c', 'ls /tmp/sb-pwned 2>/dev/null || true'])).toBe('');
  });

  test('the searches wrote nothing on the remote outside /tmp', async () => {
    expect(await h.exec(['find', '/home/dev', '-newer', MARKER])).toBe('');
  });

  test('a paused host ends failed within the ssh timeouts, and stop() returns', async () => {
    onTestFailed(() => h.unpause().catch(() => {}));
    expect((await ssh.run(['true'])).code).toBe(0); // the shared connection is up
    // Frozen before the stream's channel opens: from ssh's side the same as mid-stream, a host that stops answering.
    await h.pause();
    const t0 = Date.now();
    const r = start(src, 4, ['timeout'], DEFAULT_FILTERS, [host]);
    const events = await r.settled;
    const status = last(events, host)!.status;
    expect(status.state).toBe('failed');
    expect(status.state === 'failed' && status.error.length > 0).toBe(true);
    expect(Date.now() - t0).toBeLessThan(75_000); // ServerAliveInterval 15 × ServerAliveCountMax 2, plus slack
    r.stop();
    await h.unpause();
  }, 120_000);
});
