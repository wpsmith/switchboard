// listFolders against a real temp tree through the real LocalRunner (no mocks).
import { afterAll, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalRunner } from '../../../src/main/exec/runner';
import { listFolders } from '../../../src/main/launch/folders';

describe('listFolders', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-folders-'));
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  test('lists subfolder names sorted case-insensitively, leaving out dot-folders and files', async () => {
    for (const d of ['song', '.git', 'RR', 'assistant']) fs.mkdirSync(path.join(root, d));
    fs.writeFileSync(path.join(root, 'notes.txt'), '');
    expect(await listFolders(new LocalRunner(), root)).toEqual(['assistant', 'RR', 'song']);
  });

  test('a folder that is not there is an error', async () => {
    await expect(listFolders(new LocalRunner(), path.join(root, 'missing'))).rejects.toThrow(/missing/);
  });
});
