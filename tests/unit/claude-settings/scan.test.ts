import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeFolder, candidateDirs, scanProject, runScan, type ScanResult } from '../../../src/main/claude-settings/scan';
import { buildScan } from '../../helpers/scan-build';

const FIXTURE = readFileSync(join(__dirname, '../../fixtures/transcript-permissions.jsonl'), 'utf8');

let tmp: string;
let projects: string;
let api: string;
const home = '/Users/me';

function transcript(folder: string, name: string, text: string) {
  const dir = join(projects, encodeFolder(folder));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), text);
  return join(dir, name);
}
const ts = (s: number) => new Date(Date.UTC(2026, 10, 20, 12, 0, s)).toISOString();
const toolUse = (cwd: string, sessionId: string, id: string, command: string, s = 0) =>
  JSON.stringify({ type: 'assistant', uuid: `a-${id}`, sessionId, cwd, timestamp: ts(s), message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
const toolResult = (cwd: string, sessionId: string, id: string, s = 0) =>
  JSON.stringify({ type: 'user', uuid: `r-${id}`, sessionId, cwd, timestamp: ts(s), message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'sb-scan-'));
  projects = join(tmp, 'projects');
  api = join(tmp, 'api-7a');
  transcript(api, 's0000001.jsonl', FIXTURE.replaceAll('/Users/me/Projects/demo/api-7a', api));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('encodeFolder and candidateDirs', () => {
  it('encodes like Claude Code, and finds parents and children by prefix', async () => {
    expect(encodeFolder('/Users/me/Projects/demo/api-7a.x_y')).toBe('-Users-me-Projects-demo-api-7a-x-y');
    const dirs = await candidateDirs(projects, api);
    expect(dirs).toContain(join(projects, encodeFolder(api)));
    expect(await candidateDirs(join(tmp, 'missing'), api)).toEqual([]);
  });
});

describe('scanProject', () => {
  let r: ScanResult;
  beforeAll(async () => {
    // A worktree session filed under the parent folder's encoding, and the parent's own session.
    transcript(tmp, 'parent.jsonl', [toolUse(join(api, 'wt'), 'wt-1', 'wt_01', 'npm run lint', 1), toolResult(join(api, 'wt'), 'wt-1', 'wt_01', 2), toolUse(tmp, 'p-1', 'p_01', 'ls', 3)].join('\n'));
    // A prefix sibling: read, but dropped by the cwd check.
    transcript(join(tmp, 'api-7ab'), 'sib.jsonl', toolUse(join(tmp, 'api-7ab'), 'sib-1', 'sib_01', 'make', 4));
    // A malformed line and an empty file.
    transcript(join(api, 'docs'), 'bad.jsonl', `{"type":"assistant","tool_use" not json\n${toolUse(join(api, 'docs'), 'd-1', 'd_01', 'cat README.md', 5)}\n`);
    transcript(join(api, 'docs'), 'empty.jsonl', '');
    r = await scanProject({ projectsDir: projects, folder: api, home });
  });

  it("gives the fixture's uses with their outcomes and modes", () => {
    const fixture = r.uses.filter((u) => u.sessionId === 's0000001-0000-4000-8000-000000000001');
    expect(fixture.map((u) => [u.tool, u.command ?? u.path ?? u.domain ?? '', u.outcome, u.mode])).toEqual([
      ['Bash', 'npm test', 'ran', 'default'],
      ['Bash', 'npm publish', 'rejected', 'default'],
      ['Edit', join(api, 'src/app.ts'), 'ran', 'default'],
      ['WebFetch', 'docs.example.com', 'ran', 'default'],
      ['mcp__github__search_repositories', '', 'ran', 'default'],
      ['Read', '/etc/hosts', 'ran', 'default'],
      ['Bash', 'git status && git diff', 'unknown', 'bypassPermissions']
    ]);
  });

  it('includes a worktree filed under the parent, and drops the parent and a prefix sibling by cwd', () => {
    expect(r.uses.find((u) => u.command === 'npm run lint')).toMatchObject({ outcome: 'ran', sessionId: 'wt-1' });
    expect(r.uses.some((u) => u.command === 'ls')).toBe(false);
    expect(r.uses.some((u) => u.command === 'make')).toBe(false);
    expect(r.files.map((f) => f.path)).toContain(join(projects, encodeFolder(join(tmp, 'api-7ab')), 'sib.jsonl'));
  });

  it('skips a malformed line and an empty file', () => {
    expect(r.uses.find((u) => u.command === 'cat README.md')).toMatchObject({ outcome: 'unknown' });
  });

  it('lists each file read with its size and mtime, the oldest line and the sessions', () => {
    expect(r.files).toHaveLength(5);
    for (const f of r.files) expect(f).toEqual({ path: f.path, size: statSync(f.path).size, mtimeMs: statSync(f.path).mtimeMs });
    expect(r.oldest).toBe(Date.parse('2026-11-20T10:00:00.000Z'));
    expect(r.sessions).toBe(3); // the fixture's, wt-1 and d-1
  });
});

describe('runScan', () => {
  it('scans in the main thread, and says so once, when the Worker cannot start', async () => {
    // Unbuilt, `?nodeWorker` gives no Worker factory: the fallback path.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const o = { projectsDir: projects, folder: api, home };
    const expected = await scanProject(o);
    expect(await runScan(o)).toEqual(expected);
    expect(await runScan(o)).toEqual(expected);
    expect(warn.mock.calls).toEqual([['claude-settings: scan worker unavailable; scanning in the main thread']]);
    warn.mockRestore();
  });

  describe('a huge history', () => {
    let big: string;
    let built: Awaited<ReturnType<typeof buildScan>>;
    beforeAll(async () => {
      big = mkdtempSync(join(tmpdir(), 'sb-scan-big-'));
      built = await buildScan(join(big, 'build'));
      const folder = join(big, 'web-b8');
      const dir = join(big, 'projects', encodeFolder(folder));
      mkdirSync(dir, { recursive: true });
      const prose = 'The change keeps the parser small and moves the check into the shared function. '.repeat(6);
      for (let f = 0; f < 40; f++) {
        const session = `big-${f}`;
        const lines: string[] = [];
        for (let i = 0; i < 5000; i++) {
          if (i % 50 === 0) lines.push(toolUse(folder, session, `t_${f}_${i}`, `npm run build -- --step ${i}`, i % 60));
          else if (i % 50 === 1) lines.push(toolResult(folder, session, `t_${f}_${i - 1}`, i % 60));
          else lines.push(JSON.stringify({ type: 'assistant', uuid: `x-${f}-${i}`, sessionId: session, cwd: folder, timestamp: ts(i % 60), message: { content: [{ type: 'text', text: prose }] } }));
        }
        writeFileSync(join(dir, `${session}.jsonl`), lines.join('\n') + '\n');
      }
    }, 120_000);
    afterAll(() => rmSync(big, { recursive: true, force: true }));

    it('takes under 10 s in a Worker, and never blocks this thread', async () => {
      let last = performance.now();
      let worst = 0;
      const tick = setInterval(() => {
        const now = performance.now();
        worst = Math.max(worst, now - last - 20);
        last = now;
      }, 20);
      const t0 = performance.now();
      const r = (await built.runScan({ projectsDir: join(big, 'projects'), folder: join(big, 'web-b8'), home })) as ScanResult & { thread?: number };
      const took = performance.now() - t0;
      clearInterval(tick);
      console.log(`scan of 40 x 5,000 lines: ${Math.round(took)} ms, worst timer delay ${Math.round(worst)} ms`);
      expect(r.thread).toBeGreaterThan(0);
      expect(r.uses).toHaveLength(40 * 100);
      expect(r.uses.every((u) => u.outcome === 'ran')).toBe(true);
      expect(r.files).toHaveLength(40);
      expect(took).toBeLessThan(10_000);
      expect(worst).toBeLessThan(200);
    }, 30_000);
  });
});
