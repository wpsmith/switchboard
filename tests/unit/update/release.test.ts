// The release half of `npm run ship` (`npm run release` is the same script, spec 6.12), with --dry-run: it prints each
// command instead of running it. Runs scripts/ship.sh for real in a throwaway git repo (a copy of the script and a
// package.json), so the git checks see real git. HOME is a temp dir. No mocks; nothing is built, pushed or released.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Every test runs git and bash several times over (a throwaway repo, then the script); on a busy Mac that takes
// well over vitest's 5 s default.
vi.setConfig({ testTimeout: 60_000 });

const SCRIPT = path.resolve(__dirname, '../../../scripts/ship.sh');
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-release-'));
  dirs.push(dir);
  return dir;
}

function repo(): string {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.copyFileSync(SCRIPT, path.join(dir, 'scripts/ship.sh'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'switchboard', version: '0.1.0' }));
  fs.writeFileSync(path.join(dir, '.gitignore'), 'dist/\n.superpowers/\n');
  // ship.sh refuses without a recent full test run (tests/unit/ship.test.ts covers that).
  fs.mkdirSync(path.join(dir, '.superpowers'));
  fs.writeFileSync(path.join(dir, '.superpowers/last-full-gate'), '0.1.0 abc1234 2026-11-23T00:00:00Z\n');
  const git = (...a: string[]) => spawnSync('git', a, { cwd: dir, env: { ...process.env, ...GIT_ENV } });
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  git('commit', '-q', '--allow-empty', '-m', 'feat(home): a Focus view');
  return dir;
}

function ship(dir: string, args: string[], env: Record<string, string> = {}) {
  const base = { ...process.env, ...GIT_ENV, HOME: tmp() };
  delete base.SWITCHBOARD_SIGN_IDENTITY;
  delete base.SWITCHBOARD_NOTARY_PROFILE;
  delete base.npm_config_dry_run;
  const r = spawnSync('bash', [path.join(dir, 'scripts/ship.sh'), ...args], { cwd: dir, env: { ...base, ...env }, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe('ship.sh release --dry-run', () => {
  test('the notes are the changelog entry, then how to install and the first open of an unsigned app', () => {
    const r = ship(repo(), ['--dry-run']);
    expect(r.code).toBe(0);
    const notes = r.out.slice(r.out.indexOf('--- release notes ---'));
    expect(notes).toContain('### Added\n\n- **home:** A Focus view');
    expect(notes).toContain('## Install');
    expect(notes).toContain('Switchboard-0.2.0-arm64.dmg');
    expect(notes).toContain('System Settings → Privacy & Security');
    expect(notes).toContain('Open Anyway');
  });

  test('signs and notarizes only when both signing variables are set', () => {
    const identity = 'Developer ID Application: Example (TEAM123456)';
    const both = ship(repo(), ['--dry-run'], { SWITCHBOARD_SIGN_IDENTITY: identity, SWITCHBOARD_NOTARY_PROFILE: 'sb-notary' });
    // electron-builder refuses the "Developer ID Application: " prefix, so the script drops it.
    expect(both.out).toContain("env APPLE_KEYCHAIN_PROFILE=sb-notary npx electron-builder --mac dmg zip --arm64 '-c.mac.identity=Example (TEAM123456)' -c.mac.notarize=true");
    expect(both.out).not.toContain('-c.mac.notarize=false');
    for (const one of [{ SWITCHBOARD_SIGN_IDENTITY: identity }, { SWITCHBOARD_NOTARY_PROFILE: 'sb-notary' }]) {
      const r = ship(repo(), ['--dry-run'], one);
      expect(r.out).toContain('npx electron-builder --mac dmg zip --arm64 -c.mac.notarize=false');
      expect(r.out).not.toMatch(/identity=|APPLE_KEYCHAIN_PROFILE/);
    }
  });

  test('--release-only pushes and releases the built DMG and zip, building and installing nothing', () => {
    const dir = repo();
    fs.mkdirSync(path.join(dir, 'dist'));
    for (const ext of ['dmg', 'zip']) fs.writeFileSync(path.join(dir, `dist/Switchboard-0.1.0-arm64.${ext}`), 'x');
    const r = ship(dir, ['--dry-run', '--release-only']);
    expect(r.code).toBe(0);
    const cmds = r.out.split('\n').filter((l) => /^(node|npm|npx|git|osascript|ditto|xattr|open|env) /.test(l));
    expect(cmds).toEqual([
      "git tag -a v0.1.0 -m 'Switchboard 0.1.0'",
      expect.stringMatching(/^env -u GITHUB_TOKEN git .* push -q https:\/\/github\.com\/wpsmith\/switchboard\.git main v0\.1\.0$/),
      expect.stringMatching(/^env -u GITHUB_TOKEN gh release create v0\.1\.0 dist\/Switchboard-0\.1\.0-arm64\.dmg dist\/Switchboard-0\.1\.0-arm64\.zip /)
    ]);
    expect(r.out).toMatch(/Released Switchboard 0\.1\.0/);
  });

  test('--release-only without the built files says how to build them', () => {
    const r = ship(repo(), ['--dry-run', '--release-only']);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/Switchboard-0\.1\.0-arm64\.dmg isn't there.*npm run ship -- --no-bump/);
    expect(r.out).not.toMatch(/push|release create/);
  });

  test('npm run release --dry-run (without --) is a dry run too: npm keeps the flag and sets npm_config_dry_run', () => {
    const r = ship(repo(), [], { npm_config_dry_run: 'true' });
    expect(r.code).toBe(0);
    expect(r.out).toContain('npm version minor --no-git-tag-version');
    expect(r.out).toContain('gh release create v0.2.0');
  });
});
