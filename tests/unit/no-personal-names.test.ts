// No tracked file names a real person, host, project, domain or employer, in its path or its text. The names are
// in personal-names.sha256, as hashes only (see scripts/personal-names.mjs); each may list files where it's allowed.
import { describe, expect, test, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { hashesIn, readList, sha } from '../../scripts/personal-names.mjs';

// Reads and hashes every tracked file; on a loaded Mac that takes well over vitest's 5 s default.
vi.setConfig({ testTimeout: 60_000 });

const ROOT = path.resolve(__dirname, '../..');
const list = readList();
const files = spawnSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).stdout.split('\0').filter(Boolean);

describe('personal names', () => {
  test('the list has names in it', () => expect(list.size).toBeGreaterThan(0));

  test('a name is found in any case, alone or as part of a host, path or id', () => {
    const named = (text: string) => [...hashesIn(text)].includes(sha('acme-corp'));
    expect(named('ssh ACME-Corp.example.com')).toBe(true);
    expect(named('~/Projects/acme_corp/x')).toBe(true);
    expect(named('acme corp')).toBe(false);
    expect(named('acmecorp')).toBe(false);
  });

  test('no tracked file names one', () => {
    const found: string[] = [];
    for (const f of files) {
      const p = path.join(ROOT, f);
      if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) continue; // deleted in the working tree, or a submodule
      const buf = fs.readFileSync(p);
      const text = buf.subarray(0, 8000).includes(0) ? '' : buf.toString('utf8'); // binary: its path only
      // line 0 is the path; the report gives path and line, never the name
      [f, ...text.split('\n')].forEach((line, n) => {
        for (const h of hashesIn(line)) if (list.has(h) && !list.get(h).includes(f)) found.push(`${f}:${n}`);
      });
    }
    expect(found).toEqual([]);
  });
});
