// No Testcontainers: nothing external. Reads package.json, the notices file and electron-builder.yml.
import { describe, expect, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const read = (file: string) => fs.readFileSync(path.resolve(import.meta.dirname, '../../../', file), 'utf8');

describe('Café dependencies', () => {
  test('three is a devDependency pinned to 0.187.0, never a runtime one', async () => {
    const pkg = JSON.parse(read('package.json'));
    expect(pkg.devDependencies.three).toBe('0.187.0');
    expect(pkg.dependencies?.three).toBeUndefined();
    expect((await import('three')).REVISION).toBe('187');
  });

  test('@types/three is pinned to an exact version', () =>
    expect(JSON.parse(read('package.json')).devDependencies['@types/three']).toMatch(/^\d+\.\d+\.\d+$/));

  test('the notices name three.js 0.187.0 and monaco-editor with their MIT notices, and ship', () => {
    const n = read('resources/THIRD-PARTY-NOTICES.md');
    expect(n).toContain('three.js 0.187.0');
    expect(n).toContain('monaco-editor');
    expect(n.match(/MIT License/g)?.length).toBeGreaterThanOrEqual(2);
    expect(read('electron-builder.yml')).toMatch(/from: resources\/THIRD-PARTY-NOTICES\.md/);
  });
});
