// runScan built by electron-vite's main pipeline, `?nodeWorker` and all, runs its scan in a real worker thread.
// Built into a temp folder: nothing imports scan.ts into out/main until Task 7, and test:int runs before build.
import { afterAll, beforeAll, expect, test } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeFolder, type ScanResult } from '../../src/main/claude-settings/scan';
import { buildScan } from '../helpers/scan-build';

let tmp: string;
beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'sb-scan-int-'));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

test('the built runScan scans in a Worker', async () => {
  const { runScan } = await buildScan(join(tmp, 'build'));
  expect(readdirSync(join(tmp, 'build/main/chunks')).some((f) => /^scan-worker-.*\.js$/.test(f))).toBe(true);

  const folder = join(tmp, 'infra-5e');
  const dir = join(tmp, 'projects', encodeFolder(folder));
  mkdirSync(dir, { recursive: true });
  const fixture = readFileSync(join(__dirname, '../fixtures/transcript-permissions.jsonl'), 'utf8');
  writeFileSync(join(dir, 's1.jsonl'), fixture.replaceAll('/Users/me/Projects/demo/api-7a', folder));

  const r = (await runScan({ projectsDir: join(tmp, 'projects'), folder, home: '/Users/me' })) as ScanResult & { thread?: number };
  expect(r.thread).toBeGreaterThan(0);
  expect(r.uses.map((u) => u.outcome)).toEqual(['ran', 'rejected', 'ran', 'ran', 'ran', 'ran', 'unknown']);
});
