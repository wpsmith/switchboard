// The release half of `npm run ship` (`npm run release` is the same script, spec 6.12), with --dry-run: it prints each
// command instead of running it. Runs scripts/ship.sh for real in a throwaway git repo (a copy of the script and a
// package.json), so the git checks see real git. HOME is a temp dir. No mocks; nothing is built, pushed or released.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Every test runs git and bash several times over (a throwaway repo, then the script); on a busy Mac (load in the
// hundreds) that takes well over vitest's 5 s default, and over a minute.
vi.setConfig({ testTimeout: 300_000 });

const SCRIPT = path.resolve(__dirname, '../../scripts/ship.sh');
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
  fs.copyFileSync(path.join(path.dirname(SCRIPT), 'personal-names.mjs'), path.join(dir, 'scripts/personal-names.mjs'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'switchboard', repository: { url: 'https://github.com/someone/switchboard.git' }, version: '0.1.0' }));
  fs.writeFileSync(path.join(dir, '.gitignore'), 'dist/\n.superpowers/\n');
  const git = (...a: string[]) => spawnSync('git', a, { cwd: dir, env: { ...process.env, ...GIT_ENV } });
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  git('commit', '-q', '--allow-empty', '-m', 'feat(home): a Focus view');
  // ship.sh refuses without a recent full test run on main's own line (tests/integration/ship.int.test.ts covers that).
  fs.mkdirSync(path.join(dir, '.superpowers'));
  fs.writeFileSync(path.join(dir, '.superpowers/last-full-gate'), `0.1.0 ${git('rev-parse', 'HEAD').stdout.toString().trim()} 2026-11-23T00:00:00Z\n`);
  return dir;
}

function shipEnv(env: Record<string, string>): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = { ...process.env, ...GIT_ENV, HOME: tmp() };
  delete base.SWITCHBOARD_SIGN_IDENTITY;
  delete base.SWITCHBOARD_NOTARY_PROFILE;
  delete base.npm_config_dry_run;
  return { ...base, ...env };
}

function ship(dir: string, args: string[], env: Record<string, string> = {}) {
  const r = spawnSync('bash', [path.join(dir, 'scripts/ship.sh'), ...args], { cwd: dir, env: shipEnv(env), encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

// The script running in the background, so a test can wait for a line, change the world, then wait for the next.
function shipRunning(dir: string, args: string[], env: Record<string, string> = {}) {
  const child = spawn('bash', [path.join(dir, 'scripts/ship.sh'), ...args], { cwd: dir, env: shipEnv(env) });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const done = new Promise<number | null>((resolve) => child.on('close', resolve));
  // Waits for a line matching re; fails with the output so far if the script exits first or 240 s pass.
  const until = async (re: RegExp) => {
    const deadline = Date.now() + 240_000;
    while (!re.test(out)) {
      if (child.exitCode !== null) throw new Error(`exited before ${re}: ${out}`);
      if (Date.now() > deadline) throw new Error(`no ${re} after 240 s: ${out}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  return { out: () => out, done, until };
}

// A process that lives until the test ends it, standing in for another upload. It isn't this process's child (sh
// starts it and exits), so it's reaped by launchd, not left a zombie that looks alive.
const holders: number[] = [];
function holder(): string {
  const pid = Number(spawnSync('sh', ['-c', 'sleep 600 >/dev/null 2>&1 & echo $!'], { encoding: 'utf8' }).stdout.trim());
  holders.push(pid);
  return String(pid);
}
function end(pid: string) {
  try { process.kill(Number(pid)); } catch { /* already gone */ }
}
afterEach(() => {
  for (const pid of holders.splice(0)) end(String(pid));
});

describe('ship.sh release --dry-run', () => {
  test('the notes are the changelog entry, then how to install and the first open of an unsigned app', () => {
    const r = ship(repo(), ['--dry-run']);
    expect(r.code).toBe(0);
    const notes = r.out.slice(r.out.indexOf('--- release notes ---'));
    expect(notes).toContain('### Added\n\n- **home:** A Focus view');
    expect(notes).toContain('## Install');
    expect(notes).toContain('- Switchboard-0.2.0-arm64.dmg: a Mac with Apple silicon (M1 or newer)\n- Switchboard-0.2.0-x64.dmg: an Intel Mac\n');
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
      expect.stringMatching(/^env -u GITHUB_TOKEN git .* push -q https:\/\/github\.com\/someone\/switchboard\.git main v0\.1\.0$/),
      expect.stringMatching(/^env -u GITHUB_TOKEN gh release create v0\.1\.0 dist\/Switchboard-0\.1\.0-arm64\.dmg dist\/Switchboard-0\.1\.0-arm64\.zip /)
    ]);
    expect(r.out).toMatch(/Pushed Switchboard 0\.1\.0 \(\w+\); its release is uploading in the background/);
  });

  // Every installed copy from 0.1 to 0.83 updates from Switchboard-<version>-arm64.zip, found by the pattern
  // Switchboard-*-arm64.zip, so every release keeps that file with that name; the Intel files only join it.
  test('a release with the Intel build has the arm64 DMG and zip under their old names, then the x64 ones', () => {
    const dir = repo();
    fs.mkdirSync(path.join(dir, 'dist'));
    for (const f of ['arm64.dmg', 'arm64.zip', 'x64.dmg', 'x64.zip']) fs.writeFileSync(path.join(dir, `dist/Switchboard-0.1.0-${f}`), 'x');
    const r = ship(dir, ['--dry-run', '--release-only']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/gh release create v0\.1\.0 dist\/Switchboard-0\.1\.0-arm64\.dmg dist\/Switchboard-0\.1\.0-arm64\.zip dist\/Switchboard-0\.1\.0-x64\.dmg dist\/Switchboard-0\.1\.0-x64\.zip -R /);
    expect(r.out).toContain('- Switchboard-0.1.0-x64.dmg: an Intel Mac');
    expect(r.out).not.toMatch(/no Intel/);
  });

  test('a version built before the Intel build (arm64 only) still releases, saying so, and its notes name only arm64', () => {
    const dir = repo();
    fs.mkdirSync(path.join(dir, 'dist'));
    for (const ext of ['dmg', 'zip']) fs.writeFileSync(path.join(dir, `dist/Switchboard-0.1.0-arm64.${ext}`), 'x');
    const r = ship(dir, ['--dry-run', '--release-only']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('no Intel (x64) DMG and zip for 0.1.0 in dist/; releasing the arm64 ones only');
    expect(r.out).not.toContain('x64.dmg: an Intel Mac');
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

  test('--release-only takes a version; a version needs --release-only, and only one', () => {
    const dir = repo();
    fs.mkdirSync(path.join(dir, 'dist'));
    for (const ext of ['dmg', 'zip']) fs.writeFileSync(path.join(dir, `dist/Switchboard-0.0.9-arm64.${ext}`), 'x');
    const r = ship(dir, ['--dry-run', '--release-only', '0.0.9']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/gh release create v0\.0\.9 dist\/Switchboard-0\.0\.9-arm64\.dmg /);
    expect(ship(dir, ['--dry-run', '0.0.9']).code).toBe(2);
    expect(ship(dir, ['--dry-run', '--release-only', '0.0.9', '0.0.8']).code).toBe(2);
  });
});

// The upload a ship starts in the background (--upload <version>), run for real with gh as a stub on PATH that logs its
// arguments and keeps the release's state (none, draft, published) in a file.
describe('ship.sh --upload', () => {
  function stubs(dir: string, state = ''): { env: Record<string, string>; log: string; home: string; calls: () => string[] } {
    const bin = path.join(dir, '.bin');
    const log = path.join(dir, 'gh.log');
    const st = path.join(dir, 'gh.state');
    const fails = path.join(dir, 'gh.fails');
    fs.mkdirSync(bin);
    fs.appendFileSync(path.join(dir, '.git/info/exclude'), '.bin/\ngh.*\n');
    if (state) fs.writeFileSync(st, state);
    // GH_ASSETS: the draft's assets as "name state size" lines. GH_PUBLISHED: the published tags.
    // GH_FAIL_UPLOADS: how many `gh release upload` calls fail (as a dropped network does) before they work.
    const gh = [
      '#!/bin/sh',
      `echo "$*" >> "${log}"`,
      'case "$1 $2" in',
      `  "release view") st=$(cat "${st}" 2>/dev/null); [ -n "$st" ] || { echo "release not found" >&2; exit 1; }`,
      '    case "$*" in *isDraft*) [ "$st" = published ] && echo false || echo true ;; *assets*) printf "%s" "$GH_ASSETS" ;; esac ;;',
      `  "release create") echo draft > "${st}" ;;`,
      `  "release upload") n=$(cat "${fails}" 2>/dev/null || echo 0); if [ "$n" -lt "\${GH_FAIL_UPLOADS:-0}" ]; then echo $((n + 1)) > "${fails}"; echo "HTTP 408: Upload body timed out" >&2; exit 1; fi ;;`,
      `  "release edit") case "$*" in *--draft=false*) echo published > "${st}" ;; esac ;;`,
      '  "release list") printf "%s\\n" ${GH_PUBLISHED:-v0.9.0 v0.10.0 v0.1.0} ;;',
      'esac',
      'exit 0',
      ''
    ];
    fs.writeFileSync(path.join(bin, 'gh'), gh.join('\n'), { mode: 0o755 });
    fs.mkdirSync(path.join(dir, 'dist'));
    for (const ext of ['dmg', 'zip']) fs.writeFileSync(path.join(dir, `dist/Switchboard-0.1.0-arm64.${ext}`), 'x');
    const home = tmp();
    const calls = () => fs.readFileSync(log, 'utf8').trim().split('\n');
    return { env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, SWITCHBOARD_UPLOAD_PAUSE: '0' }, log, home, calls };
  }

  test('makes a draft, uploads the DMG then the zip, publishes it unmarked, then marks the highest release latest', () => {
    const dir = repo();
    const { env, calls } = stubs(dir);
    const r = ship(dir, ['--upload', '0.1.0'], env);
    expect(r.code).toBe(0);
    const c = calls();
    expect(c[0]).toMatch(/^release view v0\.1\.0 .*--json isDraft/);
    expect(c[1]).toMatch(/^release create v0\.1\.0 -R someone\/switchboard --draft --verify-tag --title Switchboard 0\.1\.0 --notes-file \S+release-0\.1\.0\.notes\.md$/);
    expect(c.filter((l) => l.startsWith('release upload'))).toEqual([
      'release upload v0.1.0 dist/Switchboard-0.1.0-arm64.dmg -R someone/switchboard --clobber',
      'release upload v0.1.0 dist/Switchboard-0.1.0-arm64.zip -R someone/switchboard --clobber'
    ]);
    expect(c).toContainEqual(expect.stringMatching(/^release edit v0\.1\.0 .*--draft=false --latest=false/));
    expect(c.at(-1)).toMatch(/^release edit v0\.10\.0 .*--latest$/);
    expect(r.out).toMatch(/released v0\.1\.0; latest is v0\.10\.0/);
  });

  test('uploads the x64 DMG and zip after the arm64 ones when the version has them', () => {
    const dir = repo();
    const { env, calls } = stubs(dir);
    for (const ext of ['dmg', 'zip']) fs.writeFileSync(path.join(dir, `dist/Switchboard-0.1.0-x64.${ext}`), 'x');
    expect(ship(dir, ['--upload', '0.1.0'], env).code).toBe(0);
    expect(calls().filter((l) => l.startsWith('release upload')).map((l) => l.split(' ')[3])).toEqual([
      'dist/Switchboard-0.1.0-arm64.dmg',
      'dist/Switchboard-0.1.0-arm64.zip',
      'dist/Switchboard-0.1.0-x64.dmg',
      'dist/Switchboard-0.1.0-x64.zip'
    ]);
  });

  test('a failed upload is tried again; one that keeps failing gives up with the retry command', () => {
    const dir = repo();
    const { env, calls } = stubs(dir);
    let r = ship(dir, ['--upload', '0.1.0'], { ...env, GH_FAIL_UPLOADS: '2' });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/try 1 of 5 failed; trying again in 0 s/);
    expect(calls().filter((l) => l.startsWith('release upload')).length).toBe(4);
    const again = repo();
    const s = stubs(again);
    r = ship(again, ['--upload', '0.1.0'], { ...s.env, GH_FAIL_UPLOADS: '99', SWITCHBOARD_UPLOAD_TRIES: '3' });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/uploading dist\/Switchboard-0\.1\.0-arm64\.dmg failed; retry with: npm run ship -- --release-only 0\.1\.0/);
    expect(s.calls().filter((l) => l.startsWith('release upload')).length).toBe(3);
    expect(s.calls().some((l) => /--draft=false/.test(l))).toBe(false);
  });

  test('a retry pause is spent out of the queue, so another upload can go meanwhile; then it queues again', async () => {
    const dir = repo();
    const { env, home } = stubs(dir);
    const lock = path.join(home, 'Library/Logs/Switchboard/upload.lock');
    const run = shipRunning(dir, ['--upload', '0.1.0'], { ...env, GH_FAIL_UPLOADS: '1', SWITCHBOARD_UPLOAD_PAUSE: '3' });
    await run.until(/try 1 of 5 failed; trying again in 3 s, out of the queue meanwhile/);
    expect(fs.existsSync(lock)).toBe(false);
    expect(await run.done).toBe(0);
    expect(run.out().match(/uploading v0\.1\.0/g)?.length).toBe(2);
    expect(run.out()).toMatch(/released v0\.1\.0/);
    expect(fs.existsSync(lock)).toBe(false);
  });

  test('a draft a failed upload left is carried on, not made again; a published release is left alone', () => {
    const dir = repo();
    const { env, calls } = stubs(dir, 'draft');
    expect(ship(dir, ['--upload', '0.1.0'], env).code).toBe(0);
    expect(calls().some((l) => /^release (create|delete)/.test(l))).toBe(false);
    expect(calls()).toContainEqual(expect.stringMatching(/^release edit v0\.1\.0 .*--draft=false/));
    const done = repo();
    const s = stubs(done, 'published');
    const r = ship(done, ['--upload', '0.1.0'], s.env);
    expect(r.code).toBe(0);
    expect(r.out).toContain('already published; leaving it');
    expect(s.calls().some((l) => /^release (create|upload)|--draft=false/.test(l))).toBe(false);
  });

  test('uploads run one at a time: one waits while another version is uploading', async () => {
    const dir = repo();
    const { env, home } = stubs(dir);
    const queue = path.join(home, 'Library/Logs/Switchboard/upload.lock');
    fs.mkdirSync(queue, { recursive: true });
    const ahead = holder();
    fs.writeFileSync(path.join(queue, 'pid'), ahead);
    fs.writeFileSync(path.join(queue, 'version'), 'v0.0.5');
    const run = shipRunning(dir, ['--upload', '0.1.0'], { ...env, SWITCHBOARD_QUEUE_POLL: '0.1' });
    await run.until(/queued behind v0\.0\.5$/m);
    expect(run.out()).not.toMatch(/uploading v0\.1\.0/);
    end(ahead);
    expect(await run.done).toBe(0);
    expect(run.out()).toMatch(/queued behind v0\.0\.5\n.*uploading v0\.1\.0/s);
    expect(fs.existsSync(queue)).toBe(false);
  });

  test('the newest waiting version goes first: an older one waits for a newer waiter as well as the running upload', async () => {
    const dir = repo();
    const { env, home } = stubs(dir);
    const logs = path.join(home, 'Library/Logs/Switchboard');
    fs.mkdirSync(path.join(logs, 'upload.lock'), { recursive: true });
    const running = holder();
    fs.writeFileSync(path.join(logs, 'upload.lock/pid'), running);
    fs.writeFileSync(path.join(logs, 'upload.lock/version'), 'v0.0.5');
    fs.mkdirSync(path.join(logs, 'upload-queue'));
    const newer = holder();
    fs.writeFileSync(path.join(logs, 'upload-queue/0.2.0'), newer);
    const run = shipRunning(dir, ['--upload', '0.1.0'], { ...env, SWITCHBOARD_QUEUE_POLL: '0.1' });
    await run.until(/queued behind v0\.0\.5, then v0\.2\.0 \(newer\)/);
    // The running upload ends: 0.1.0 still waits, now for the newer version alone.
    end(running);
    await run.until(/queued behind v0\.2\.0 \(newer\)$/m);
    expect(run.out()).not.toMatch(/uploading v0\.1\.0/);
    // The newer one goes away (its entry is stale now): 0.1.0's turn.
    end(newer);
    expect(await run.done).toBe(0);
    expect(run.out()).toMatch(/uploading v0\.1\.0/);
    expect(fs.readdirSync(path.join(logs, 'upload-queue'))).toEqual([]);
  });

  test('a partial asset is deleted before its upload; a complete one is not uploaded again', () => {
    const dir = repo();
    const { env, calls } = stubs(dir, 'draft');
    const r = ship(dir, ['--upload', '0.1.0'], { ...env, GH_ASSETS: 'Switchboard-0.1.0-arm64.dmg starter 0\nSwitchboard-0.1.0-arm64.zip uploaded 1' });
    expect(r.code).toBe(0);
    const c = calls().filter((l) => /^release (delete-asset|upload)/.test(l));
    expect(c).toEqual([
      'release delete-asset v0.1.0 Switchboard-0.1.0-arm64.dmg -R someone/switchboard --yes',
      'release upload v0.1.0 dist/Switchboard-0.1.0-arm64.dmg -R someone/switchboard --clobber'
    ]);
  });

  test("an upload whose DMG or zip is gone from dist/ says so and how to rebuild, touching nothing", () => {
    const dir = repo();
    const { env, log } = stubs(dir);
    fs.rmSync(path.join(dir, 'dist/Switchboard-0.1.0-arm64.zip'));
    const r = ship(dir, ['--upload', '0.1.0'], env);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/v0\.1\.0's DMG or zip isn't in dist\/ any more; build and release it with: npm run ship -- --no-bump/);
    expect(fs.existsSync(log)).toBe(false);
  });

  test('one upload per version: a live upload of it makes another refuse, and --release-only too', () => {
    const dir = repo();
    const { env, log, home } = stubs(dir);
    const lock = path.join(home, 'Library/Logs/Switchboard/release-0.1.0.lock');
    fs.mkdirSync(lock, { recursive: true });
    fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
    let r = ship(dir, ['--upload', '0.1.0'], env);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/another upload of 0\.1\.0 \(pid \d+\) is running/);
    expect(fs.existsSync(log)).toBe(false);
    r = ship(dir, ['--dry-run', '--release-only'], env);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/an upload of v0\.1\.0 \(pid \d+\) is already running/);
  });

  test('a stale lock (its pid gone) is taken over, and the locks are gone afterwards', () => {
    const dir = repo();
    const { env, home } = stubs(dir);
    const lock = path.join(home, 'Library/Logs/Switchboard/release-0.1.0.lock');
    fs.mkdirSync(lock, { recursive: true });
    fs.writeFileSync(path.join(lock, 'pid'), '999999');
    expect(ship(dir, ['--upload', '0.1.0'], env).code).toBe(0);
    expect(fs.existsSync(lock)).toBe(false);
    expect(fs.existsSync(path.join(home, 'Library/Logs/Switchboard/upload.lock'))).toBe(false);
  });
});

describe('ship.sh DMG step failing on "Resource busy"', () => {
  // Not a dry run: npm, npx and hdiutil are stubs on PATH. npx logs its arguments and fails the way dmgbuild does when
  // hdiutil can't unmount its image, BUSY times; the build then stops at the check of the app (none is built).
  function busy(times: number) {
    const dir = repo();
    const bin = path.join(dir, '.bin');
    const log = path.join(dir, 'builder.log');
    const count = path.join(dir, 'builder.count');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'npm'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const npx = [
      '#!/bin/sh',
      `echo "$*" >> "${log}"`,
      'mkdir -p dist && : > dist/Switchboard-0.1.0-arm64.zip',
      `n=$(cat "${count}" 2>/dev/null || echo 0); echo $((n + 1)) > "${count}"`,
      `[ "$n" -lt ${times} ] && { echo "hdiutil: couldn't unmount disk6 - Resource busy" >&2; exit 1; }`,
      'exit 0',
      ''
    ];
    fs.writeFileSync(path.join(bin, 'npx'), npx.join('\n'), { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'hdiutil'), `#!/bin/sh\necho "hdiutil $*" >> "${log}"\n`, { mode: 0o755 });
    fs.appendFileSync(path.join(dir, '.git/info/exclude'), '.bin/\nbuilder.*\ndist/\n');
    const volumes = tmp();
    fs.mkdirSync(path.join(volumes, 'Switchboard 0.1.0-arm64'));
    const r = ship(dir, ['--no-bump'], {
      PATH: `${bin}:${process.env.PATH}`,
      SWITCHBOARD_SHIP_LOCK: path.join(tmp(), 'ship.lock'),
      SWITCHBOARD_VOLUMES: volumes,
      SWITCHBOARD_DMG_RETRY_WAIT: '0'
    });
    return { r, calls: fs.readFileSync(log, 'utf8').trim().split('\n'), volumes };
  }

  test('detaches the leftover image and makes only the DMG again, from the built app', () => {
    const { r, calls, volumes } = busy(1);
    expect(r.out).toMatch(/hdiutil: Resource busy\); detaching any image left mounted and making the DMG again \(1 of 2\)/);
    expect(calls).toEqual([
      'electron-builder --mac dmg zip --arm64 -c.mac.notarize=false',
      `hdiutil detach ${volumes}/Switchboard 0.1.0-arm64`,
      'electron-builder --mac dmg --arm64 -c.mac.notarize=false --prepackaged dist/mac-arm64/Switchboard.app'
    ]);
    // The build went through; it stops at the app check only because the stub built no app.
    expect(r.err).not.toMatch(/the build failed/);
    expect(r.err).toMatch(/dist\/mac-arm64\/Switchboard\.app is version/);
  });

  test('gives up after two more tries, as a failed build', () => {
    const { r, calls } = busy(99);
    expect(calls.filter((c) => c.startsWith('electron-builder'))).toHaveLength(3);
    expect(r.out).toMatch(/\(2 of 2\)/);
    expect(r.err).toMatch(/the build failed/);
    expect(r.code).not.toBe(0);
  });
});

describe('ship.sh build failing on EBADF', () => {
  // Not a dry run: npm and npx are stubs on PATH, npx failing the way electron-builder does when Node can't connect.
  test("prints the curl commands that put the missing build tools in electron-builder's cache", () => {
    const dir = repo();
    fs.symlinkSync(path.resolve(__dirname, '../../node_modules'), path.join(dir, 'node_modules'));
    const bin = path.join(dir, '.bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'npm'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'npx'), '#!/bin/sh\necho "RequestError: connect EBADF 140.82.112.4:443"\nexit 1\n', { mode: 0o755 });
    fs.appendFileSync(path.join(dir, '.git/info/exclude'), '.bin/\nnode_modules\n');
    const home = tmp();
    const r = ship(dir, ['--no-bump'], { PATH: `${bin}:${process.env.PATH}`, HOME: home, SWITCHBOARD_SHIP_LOCK: path.join(tmp(), 'ship.lock') });
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/couldn't download its build tools \(connect EBADF/);
    const cache = path.join(home, 'Library/Caches/electron-builder');
    expect(r.err).toContain(`curl -fsSL --create-dirs -o '${cache}/7zip@1.0.0/7zip-darwin-arm64.tar.gz' https://github.com/electron-userland/electron-builder-binaries/releases/download/7zip@1.0.0/7zip-darwin-arm64.tar.gz`);
    expect(r.err).toMatch(/dmg-builder@[\d.]+\/dmgbuild-bundle-arm64-[0-9a-f]+\.tar\.gz/);
    expect(r.err).toMatch(/the build failed/);
  });
});

describe('ship.sh --release-pending', () => {
  function tagged(): { dir: string; env: Record<string, string> } {
    const dir = repo();
    const git = (...a: string[]) => spawnSync('git', a, { cwd: dir, env: { ...process.env, ...GIT_ENV } });
    for (const v of ['0.1.0', '0.2.0', '0.3.0']) {
      git('commit', '-q', '--allow-empty', '-m', `chore: version ${v}`);
      git('tag', '-a', `v${v}`, '-m', `Switchboard ${v}`);
    }
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'switchboard', repository: { url: 'https://github.com/someone/switchboard.git' }, version: '0.3.0' }));
    git('commit', '-q', '-am', 'later');
    fs.mkdirSync(path.join(dir, 'dist'));
    for (const v of ['0.1.0', '0.2.0']) for (const ext of ['dmg', 'zip']) fs.writeFileSync(path.join(dir, `dist/Switchboard-${v}-arm64.${ext}`), 'x');
    const bin = path.join(dir, '.bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\n[ "$1 $2" = "release list" ] && printf "%s\\n" $GH_PUBLISHED\nexit 0\n', { mode: 0o755 });
    return { dir, env: { PATH: `${bin}:${process.env.PATH}` } };
  }
  const sha = (dir: string, tag: string) => spawnSync('git', ['rev-parse', '--short', `${tag}^{commit}`], { cwd: dir, encoding: 'utf8' }).stdout.trim();

  test('finds the tags without a published release, oldest first, and skips those whose files are gone with how to rebuild', () => {
    const { dir, env } = tagged();
    const r = ship(dir, ['--dry-run', '--release-pending'], { ...env, GH_PUBLISHED: 'v0.1.0' });
    expect(r.code).toBe(0);
    expect(r.out).toContain(`pending: v0.2.0 (${sha(dir, 'v0.2.0')})`);
    // v0.3.0 is the current version, so its rebuild is a ship.
    expect(r.out).toContain(`skipping v0.3.0 (${sha(dir, 'v0.3.0')}): its DMG or zip isn't in dist/; build and release it with: npm run ship -- --no-bump`);
    expect(r.out).toMatch(/^env -u GITHUB_TOKEN git .* push -q https:\/\/github\.com\/someone\/switchboard\.git v0\.2\.0$/m);
    expect(r.out).toContain('would upload 0.2.0 in the background, one at a time, newest first');
    expect(r.out).not.toMatch(/pending: v0\.1\.0/);
  });

  test('lists the pending versions newest first', () => {
    const { dir, env } = tagged();
    const r = ship(dir, ['--dry-run', '--release-pending'], { ...env, GH_PUBLISHED: '' });
    expect(r.out.indexOf('pending: v0.2.0')).toBeGreaterThan(-1);
    expect(r.out.indexOf('pending: v0.2.0')).toBeLessThan(r.out.indexOf('pending: v0.1.0'));
    expect(r.out).toContain('would upload 0.2.0 0.1.0 in the background');
  });

  test('an older version with no files gets the worktree rebuild; with nothing pending it says so', () => {
    const { dir, env } = tagged();
    fs.rmSync(path.join(dir, 'dist/Switchboard-0.2.0-arm64.dmg'));
    let r = ship(dir, ['--dry-run', '--release-pending'], { ...env, GH_PUBLISHED: 'v0.1.0 v0.3.0' });
    expect(r.out).toContain('git worktree add /tmp/switchboard-v0.2.0 v0.2.0');
    expect(r.out).toContain('nothing to release');
    r = ship(dir, ['--dry-run', '--release-pending'], { ...env, GH_PUBLISHED: 'v0.1.0 v0.2.0 v0.3.0' });
    expect(r.out).toContain('nothing to release');
    expect(r.out).not.toMatch(/push|skipping/);
  });
});
