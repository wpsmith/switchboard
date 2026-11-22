// `npm run release` (spec 6.12), with --dry-run: it prints each command instead of running it. One test runs it for real
// with npm as a logging stub, to check the guard before `npm version --force`.
// Runs scripts/release.sh for real in a throwaway git repo (a copy of the script and a package.json), so the
// clean-tree and branch checks see real git. No mocks; nothing is built, pushed or released.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Every test runs git and bash several times over (a throwaway repo, then the script); on a busy Mac that takes
// well over vitest's 5 s default.
vi.setConfig({ testTimeout: 60_000 });

const SCRIPT = path.resolve(__dirname, '../../../scripts/release.sh');
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

function repo(branch = 'main'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-release-'));
  dirs.push(dir);
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.copyFileSync(SCRIPT, path.join(dir, 'scripts/release.sh'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'switchboard', version: '0.1.0' }));
  const git = (...a: string[]) => spawnSync('git', a, { cwd: dir, env: { ...process.env, ...GIT_ENV } });
  git('init', '-q', '-b', branch);
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  return dir;
}

function release(dir: string, args: string[], env: Record<string, string> = {}) {
  const base = { ...process.env, ...GIT_ENV };
  delete base.SWITCHBOARD_SIGN_IDENTITY;
  delete base.SWITCHBOARD_NOTARY_PROFILE;
  delete base.npm_config_dry_run;
  const r = spawnSync('bash', [path.join(dir, 'scripts/release.sh'), ...args], { cwd: dir, env: { ...base, ...env }, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe('release.sh --dry-run', () => {
  test('refuses on a dirty tree', () => {
    const dir = repo();
    fs.writeFileSync(path.join(dir, 'stray.txt'), 'x');
    const r = release(dir, ['--dry-run']);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/uncommitted changes/);
    expect(r.out).toBe('');
  });

  test('refuses off main', () => {
    const r = release(repo('feature'), ['--dry-run']);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/only from main/);
    expect(r.out).toBe('');
  });

  test('on a clean main, prints every command of an unsigned patch release in order', () => {
    const r = release(repo(), ['--dry-run']);
    expect(r.code).toBe(0);
    const cmds = r.out.split('\n').filter((l) => /^(node|npm|electron-builder|env|git|gh) /.test(l));
    expect(cmds).toEqual([
      'npm run typecheck',
      'npm test',
      'node scripts/refresh-schema.mjs',
      'git add resources/schemas',
      "npm version patch -m 'chore(release): %s' --force",
      'npm run build',
      'electron-builder --mac dmg zip --arm64 -c.mac.notarize=false',
      'git push --atomic origin main v0.1.1',
      expect.stringMatching(/^gh release create v0\.1\.1 dist\/Switchboard-0\.1\.1-arm64\.dmg dist\/Switchboard-0\.1\.1-arm64\.zip --title 'Switchboard 0\.1\.1' --notes-file \S+$/)
    ]);
    expect(r.out).not.toMatch(/identity|APPLE_KEYCHAIN_PROFILE/);
  });

  test('the generated notes explain the first open of an unsigned app', () => {
    const r = release(repo(), ['--dry-run']);
    expect(r.out).toContain('Switchboard-0.1.1-arm64.dmg');
    expect(r.out).toContain('System Settings → Privacy & Security');
    expect(r.out).toContain('Open Anyway');
  });

  test('minor and major bump the right part', () => {
    expect(release(repo(), ['minor', '--dry-run']).out).toContain('git push --atomic origin main v0.2.0');
    expect(release(repo(), ['--dry-run', 'major']).out).toContain('git push --atomic origin main v1.0.0');
  });

  test('signs and notarizes only when both signing variables are set', () => {
    const identity = 'Developer ID Application: Example (TEAM123456)';
    const both = release(repo(), ['--dry-run'], { SWITCHBOARD_SIGN_IDENTITY: identity, SWITCHBOARD_NOTARY_PROFILE: 'sb-notary' });
    // electron-builder refuses the "Developer ID Application: " prefix, so the script drops it.
    expect(both.out).toContain("env APPLE_KEYCHAIN_PROFILE=sb-notary electron-builder --mac dmg zip --arm64 '-c.mac.identity=Example (TEAM123456)' -c.mac.notarize=true");
    expect(both.out).not.toContain('-c.mac.notarize=false');
    for (const one of [{ SWITCHBOARD_SIGN_IDENTITY: identity }, { SWITCHBOARD_NOTARY_PROFILE: 'sb-notary' }]) {
      const r = release(repo(), ['--dry-run'], one);
      expect(r.out).toContain('electron-builder --mac dmg zip --arm64 -c.mac.notarize=false');
      expect(r.out).not.toMatch(/identity=|APPLE_KEYCHAIN_PROFILE/);
    }
  });

  test('npm run release --dry-run (without --) is a dry run too: npm keeps the flag and sets npm_config_dry_run', () => {
    const r = release(repo(), [], { npm_config_dry_run: 'true' });
    expect(r.code).toBe(0);
    expect(r.out).toContain('npm version patch');
  });

  test('rejects an unknown argument', () => {
    const r = release(repo(), ['--dry-run', 'huge']);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/usage/);
  });
});

describe('release.sh before npm version --force', () => {
  // Not a dry run: npm is a stub on PATH that logs its arguments, and `npm test` leaves a stray file in the tree,
  // so the check before --force is the only thing that can stop the version commit.
  test('refuses when anything but resources/schemas changed after the first check', () => {
    const dir = repo();
    fs.writeFileSync(path.join(dir, 'scripts/refresh-schema.mjs'), ''); // a no-op refresh
    fs.mkdirSync(path.join(dir, 'resources/schemas'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'resources/schemas/claude-code-settings.json'), '{}');
    spawnSync('git', ['add', '.'], { cwd: dir, env: { ...process.env, ...GIT_ENV } });
    spawnSync('git', ['commit', '-q', '-m', 'schemas'], { cwd: dir, env: { ...process.env, ...GIT_ENV } });
    const bin = path.join(dir, '.bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'npm'), `#!/bin/sh\necho "$*" >> "${dir}/npm.log"\n[ "$1" = test ] && echo x > "${dir}/stray.txt"\nexit 0\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(dir, '.git/info/exclude'), '.bin/\nnpm.log\n');
    const r = release(dir, [], { PATH: `${bin}:${process.env.PATH}` });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/other than resources\/schemas changed/);
    expect(fs.readFileSync(path.join(dir, 'npm.log'), 'utf8')).not.toMatch(/^version/m);
  });
});
