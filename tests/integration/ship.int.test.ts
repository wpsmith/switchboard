// `npm run ship`, only ever with --dry-run: it prints each step instead of running it.
// Runs scripts/ship.sh for real in a throwaway git repo (a copy of the script and a package.json), so the
// clean-tree and branch checks see real git. HOME is a temp dir. No mocks; nothing is built or installed.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// An integration test, not a unit one: every test forks git and bash dozens of times (a throwaway repo, then the
// script), and on a Mac at load 100-400 one fork can take seconds, so a test's run time is that many forks' worth and
// nothing else: nothing here waits on a clock. It ran in the unit step, with no retry and every other unit file beside
// it, and hit 60 s there. Here files run one at a time, a failure gets one retry, and the limit only catches a hang.
vi.setConfig({ testTimeout: 300_000 });

const SCRIPT = path.resolve(__dirname, '../../scripts/ship.sh');
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-ship-'));
  dirs.push(dir);
  return dir;
}

const git = (dir: string, ...a: string[]) => spawnSync('git', a, { cwd: dir, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' });

function repo(branch = 'main'): string {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.copyFileSync(SCRIPT, path.join(dir, 'scripts/ship.sh'));
  fs.copyFileSync(path.join(path.dirname(SCRIPT), 'personal-names.mjs'), path.join(dir, 'scripts/personal-names.mjs'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'switchboard', repository: { url: 'https://github.com/someone/switchboard.git' }, version: '0.1.0' }));
  git(dir, 'init', '-q', '-b', branch);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'init');
  record(dir, '0.1.0');
  return dir;
}

// test:impact records a passing full run here (the real checkout git-ignores .superpowers/); ship.sh refuses without one,
// and counts it only when its commit (HEAD unless given) is on main's own first-parent line.
function record(dir: string, version: string, sha = git(dir, 'rev-parse', 'HEAD').stdout.trim()) {
  const exclude = path.join(dir, '.git/info/exclude');
  if (!fs.readFileSync(exclude, 'utf8').includes('.superpowers/')) fs.appendFileSync(exclude, '.superpowers/\n');
  fs.mkdirSync(path.join(dir, '.superpowers'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.superpowers/last-full-gate'), `${version} ${sha} 2026-11-23T00:00:00Z\n`);
}

function ship(dir: string, args: string[]) {
  const env = { ...process.env, ...GIT_ENV, HOME: tmp() };
  delete env.npm_config_dry_run;
  const r = spawnSync('bash', [path.join(dir, 'scripts/ship.sh'), ...args], { cwd: dir, env, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe('ship.sh --dry-run', () => {
  test('refuses on a dirty tree', () => {
    const dir = repo();
    fs.writeFileSync(path.join(dir, 'stray.txt'), 'x');
    const r = ship(dir, ['--dry-run']);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/uncommitted changes/);
    expect(r.out).not.toMatch(/npm version|ditto/);
  });

  test('refuses off main', () => {
    const r = ship(repo('feature'), ['--dry-run']);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/only from main; this is feature/);
    expect(r.out).not.toMatch(/npm version|ditto/);
  });

  test('allows untracked design drafts under docs/', () => {
    const dir = repo();
    fs.mkdirSync(path.join(dir, 'docs/designs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'docs/designs/draft.html'), 'x');
    expect(ship(dir, ['--dry-run']).code).toBe(0);
  });

  test('allows a modified tracked file under docs/', () => {
    const dir = repo();
    fs.mkdirSync(path.join(dir, 'docs/designs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'docs/designs/x.html'), 'x');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'design');
    fs.writeFileSync(path.join(dir, 'docs/designs/x.html'), 'y');
    expect(ship(dir, ['--dry-run']).code).toBe(0);
  });

  test('refuses a modified tracked file outside docs/, listing it', () => {
    const dir = repo();
    fs.mkdirSync(path.join(dir, 'src'));
    fs.writeFileSync(path.join(dir, 'src/x.ts'), 'x');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'src');
    fs.writeFileSync(path.join(dir, 'src/x.ts'), 'y');
    const r = ship(dir, ['--dry-run']);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/uncommitted changes/);
    expect(r.err).toContain('src/x.ts');
    expect(r.out).not.toMatch(/npm version|ditto/);
  });

  test('on a clean main, prints every step with the next minor version, and changes nothing', () => {
    const dir = repo();
    const r = ship(dir, ['--dry-run']);
    expect(r.code).toBe(0);
    const cmds = r.out.split('\n').filter((l) => /^(node|npm|npx|git|osascript|ditto|xattr|open|env) /.test(l));
    expect(cmds).toEqual([
      'node scripts/refresh-schema.mjs',
      'npm version minor --no-git-tag-version',
      'git add package.json package-lock.json CHANGELOG.md',
      "git commit -q -m 'chore: version 0.2.0' -- package.json package-lock.json CHANGELOG.md",
      "git tag -a v0.2.0 -m 'Switchboard 0.2.0'",
      'npm run build',
      'npx electron-builder --mac dmg zip --arm64 -c.mac.notarize=false',
      // The Intel build, after the arm64 one: Electron's x64 release zip, since node_modules has only arm64's.
      expect.stringMatching(/^npx electron-builder --mac dmg zip --x64 '-c\.electronDist=\S+\/Library\/Caches\/electron-builder\/electron\/electron-v[^']+-darwin-x64\.zip' -c\.mac\.notarize=false$/),
      `osascript -e 'tell application "/Applications/Switchboard.app" to quit'`,
      'ditto dist/mac-arm64/Switchboard.app /Applications/Switchboard.app',
      'xattr -dr com.apple.quarantine /Applications/Switchboard.app',
      'open /Applications/Switchboard.app',
      "env -u GITHUB_TOKEN git -c http.postBuffer=524288000 -c credential.helper= -c 'credential.helper=!env -u GITHUB_TOKEN gh auth git-credential' push -q https://github.com/someone/switchboard.git main v0.2.0",
      expect.stringMatching(/^env -u GITHUB_TOKEN gh release create v0\.2\.0 dist\/Switchboard-0\.2\.0-arm64\.dmg dist\/Switchboard-0\.2\.0-arm64\.zip dist\/Switchboard-0\.2\.0-x64\.dmg dist\/Switchboard-0\.2\.0-x64\.zip -R someone\/switchboard --title 'Switchboard 0\.2\.0' --notes-file \S+\/Library\/Logs\/Switchboard\/release-0\.2\.0\.notes\.md --latest=false$/)
    ]);
    expect(r.out).toMatch(/^mv \/Applications\/Switchboard\.app '.*\/Library\/Application Support\/Switchboard\/app-backups\/Switchboard \S+ \d{4}-\d\d-\d\d \d{4}\.app'$/m);
    expect(r.out).toContain('/tmp/switchboard-ship.lock');
    expect(r.out).toMatch(/would upload in the background \(log: \S+\/Library\/Logs\/Switchboard\/release-0\.2\.0\.log\)/);
    expect(r.out).toMatch(/Shipped Switchboard 0\.2\.0 \(\w+\): installed and pushed; its release is uploading in the background/);
    expect(r.out).not.toMatch(/kill|--force/);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version).toBe('0.1.0');
    expect(fs.existsSync(path.join(dir, 'CHANGELOG.md'))).toBe(false);
    expect(git(dir, 'rev-list', '--count', 'HEAD').stdout.trim()).toBe('1');
    expect(git(dir, 'tag').stdout).toBe('');
  });

  test('the changelog entry covers the commits since the last tag, grouped by type', () => {
    const dir = repo();
    git(dir, 'tag', '-a', 'v0.1.0', '-m', 'Switchboard 0.1.0');
    // A name in personal-names.sha256 keeps its commit out of the notes.
    fs.writeFileSync(path.join(dir, 'personal-names.sha256'), `# a comment\n\n${createHash('sha256').update('acme').digest('hex')}\n`);
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'chore: personal names');
    for (const m of ['feat(home): a Focus view', 'fix: a stuck ask closes', 'refactor(core): one sender', 'chore: bump a dependency', 'test: steadier e2e', 'docs: a spec', 'not conventional', 'feat: built with ACME kit']) {
      git(dir, 'commit', '-q', '--allow-empty', '-m', m);
    }
    const r = ship(dir, ['--dry-run']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('the commits since v0.1.0');
    const entry = r.out.slice(r.out.indexOf('## [0.2.0] - '), r.out.indexOf('npm version'));
    expect(entry).toMatch(/^## \[0\.2\.0\] - \d{4}-\d\d-\d\d\n\n### Added\n\n- \*\*home:\*\* A Focus view\n\n### Changed\n\n- \*\*core:\*\* One sender\n\n### Fixed\n\n- A stuck ask closes\n$/);
  });

  test('docs make the entry only when nothing else changed; with neither, it says so', () => {
    const docs = repo();
    git(docs, 'tag', '-a', 'v0.1.0', '-m', 'x');
    git(docs, 'commit', '-q', '--allow-empty', '-m', 'docs(readme): how to install');
    git(docs, 'commit', '-q', '--allow-empty', '-m', 'test: more');
    expect(ship(docs, ['--dry-run']).out).toContain('### Changed\n\n- **readme:** How to install\n');
    const none = repo();
    git(none, 'tag', '-a', 'v0.1.0', '-m', 'x');
    git(none, 'commit', '-q', '--allow-empty', '-m', 'chore: tidy');
    expect(ship(none, ['--dry-run']).out).toContain('Maintenance only: no changes to the app.');
  });

  test('--no-bump skips the bump and ships the current version, tagging it when it has no tag', () => {
    const dir = repo();
    let r = ship(dir, ['--dry-run', '--no-bump']);
    expect(r.code).toBe(0);
    expect(r.out).not.toMatch(/npm version|git commit|refresh-schema/);
    expect(r.out).toContain("git tag -a v0.1.0 -m 'Switchboard 0.1.0'");
    expect(r.out).toContain('npx electron-builder --mac dmg zip --arm64');
    expect(r.out).toMatch(/gh release create v0\.1\.0 /);
    expect(r.out).toMatch(/Shipped Switchboard 0\.1\.0 /);
    git(dir, 'tag', '-a', 'v0.1.0', '-m', 'x');
    r = ship(dir, ['--dry-run', '--no-bump']);
    expect(r.out).not.toContain('git tag');
  });

  test('rejects an unknown argument', () => {
    const r = ship(repo(), ['--dry-run', '--force']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/usage/);
  });
});

describe('ship.sh full test gate', () => {
  test('with no record it refuses before the bump', () => {
    const dir = repo();
    fs.renameSync(path.join(dir, '.superpowers/last-full-gate'), path.join(dir, '.superpowers/old'));
    const r = ship(dir, ['--dry-run']);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/no full test run is recorded.*npm run test:full first/);
    expect(r.out).not.toMatch(/npm version|refresh-schema/);
  });

  test('--release-only publishes a version already shipped: no record needed', () => {
    const dir = repo();
    fs.renameSync(path.join(dir, '.superpowers/last-full-gate'), path.join(dir, '.superpowers/old'));
    const r = ship(dir, ['--dry-run', '--release-only']);
    expect(r.err).not.toMatch(/full test run/);
    expect(r.err).toMatch(/isn't there to release/); // it got past the gate, to the release's own checks
  });

  test('a record within N versions passes quietly', () => {
    const dir = repo(); // at 0.1.0, shipping 0.2.0
    record(dir, '0.1.0');
    const r = ship(dir, ['--dry-run', '--require-full-every=1']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('the last full test run was at 0.1.0');
    expect(r.err).not.toMatch(/warning/);
  });

  test('a record more than 5 versions back refuses; --require-full-every changes the 5', () => {
    const dir = repo();
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'switchboard', repository: { url: 'https://github.com/someone/switchboard.git' }, version: '0.6.0' }));
    git(dir, 'commit', '-q', '-am', 'v');
    record(dir, '0.1.0'); // shipping 0.7.0: six versions on
    const strict = ship(dir, ['--dry-run']);
    expect(strict.code).not.toBe(0);
    expect(strict.err).toMatch(/last full test run was at 0\.1\.0, more than 5 versions before 0\.7\.0/);
    expect(ship(dir, ['--dry-run', '--require-full-every', '6']).code).toBe(0);
  });

  test("a branch's full pass (its commit is not on main) refuses, even within N versions", () => {
    const dir = repo();
    git(dir, 'checkout', '-q', '-b', 'feature');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'feature work');
    const branchSha = git(dir, 'rev-parse', 'HEAD').stdout.trim();
    git(dir, 'checkout', '-q', 'main');
    record(dir, '0.1.0', branchSha);
    const r = ship(dir, ['--dry-run']);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(new RegExp(`recorded full test run \\(0\\.1\\.0 at ${branchSha}\\) is not on main's own history`));
    expect(r.out).not.toMatch(/npm version/);
  });

  test("a merged branch's pass still refuses: only main's first-parent line counts", () => {
    const dir = repo();
    git(dir, 'checkout', '-q', '-b', 'feature');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'feature work');
    const branchSha = git(dir, 'rev-parse', 'HEAD').stdout.trim();
    git(dir, 'checkout', '-q', 'main');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'main moves on');
    git(dir, 'merge', '-q', '--no-ff', '--no-edit', 'feature');
    record(dir, '0.1.0', branchSha);
    expect(ship(dir, ['--dry-run']).err).toMatch(/is not on main's own history/);
    record(dir, '0.1.0', git(dir, 'rev-parse', 'HEAD~1').stdout.trim()); // main's commit before the merge counts
    expect(ship(dir, ['--dry-run']).code).toBe(0);
  });

  test('a record whose commit is unknown refuses', () => {
    const dir = repo();
    record(dir, '0.1.0', 'abc1234');
    expect(ship(dir, ['--dry-run']).err).toMatch(/recorded full test run \(0\.1\.0 at \?\) is not on main's own history/);
  });

  test('--require-full-every needs a number', () => {
    expect(ship(repo(), ['--dry-run', '--require-full-every']).code).toBe(2);
    expect(ship(repo(), ['--dry-run', '--require-full-every=x']).code).toBe(2);
  });
});
