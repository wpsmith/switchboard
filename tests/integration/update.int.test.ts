// Updates end to end (spec 6.12): check -> download -> verify -> install, with real gh-shaped files, ditto,
// plutil and the real install script, all in temp folders whose paths have spaces (like Application Support).
// MOCK: tests/stubs/gh stands in for the GitHub CLI (it serves a release zipped here from a tiny fake .app);
// a temp `open` stub records the reopen instead of launching anything; one test puts a failing `ditto` stub
// in front of the install script to force a copy failure. The "app" is a `sleep` process the test ends.
// No container: gh, ditto, plutil and open are macOS tools with no container image.
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalRunner } from '../../src/main/exec/runner';
import { Updater } from '../../src/main/update/updater';

const STUBS = path.resolve(__dirname, '../stubs');
const SLUG = 'example/switchboard';
const PATH0 = process.env.PATH;

let root: string, gh: string, bin: string, dataDir: string, bundle: string, appProc: ChildProcess;

function makeApp(at: string, id: string, version: string, marker: string): void {
  fs.mkdirSync(path.join(at, 'Contents/MacOS'), { recursive: true });
  fs.writeFileSync(path.join(at, 'Contents/MacOS/Switchboard'), marker);
  fs.writeFileSync(path.join(at, 'Contents/Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${id}</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
</dict></plist>
`);
}

/** Publishes a release to the gh stub: a zip of a fake Switchboard.app. */
function publish(version: string, id = 'com.switchboard.app', arches = ['arm64']): void {
  fs.mkdirSync(path.join(gh, 'assets'), { recursive: true });
  for (const arch of arches) {
    const build = path.join(root, 'build', version, arch);
    makeApp(path.join(build, 'Switchboard.app'), id, version, `new ${version} ${arch}`);
    expect(spawnSync('ditto', ['-c', '-k', '--keepParent', path.join(build, 'Switchboard.app'), path.join(gh, 'assets', `Switchboard-${version}-${arch}.zip`)]).status).toBe(0);
  }
  fs.writeFileSync(path.join(gh, 'release.json'), JSON.stringify({ tagName: `v${version}`, assets: arches.map((a) => ({ name: `Switchboard-${version}-${a}.zip`, size: 1 })) }));
}

function updater(extraEnv: Record<string, string> = {}, arch?: 'arm64' | 'x64'): { u: Updater; quits: number[] } {
  const quits: number[] = [];
  const runner = new LocalRunner({ env: { ...process.env, PATH: `${STUBS}:${PATH0}`, GH_STUB_DIR: gh, ...extraEnv } });
  const u = new Updater({ runner, slug: SLUG, current: '0.1.0', dataDir, bundle, pid: appProc.pid!, quit: () => quits.push(appProc.kill()), ...(arch && { arch }) });
  return { u, quits };
}

const marker = (app: string) => fs.readFileSync(path.join(app, 'Contents/MacOS/Switchboard'), 'utf8');
const ghCalls = () => fs.readFileSync(path.join(gh, 'calls'), 'utf8').trim().split('\n');
const stub = (name: string, body: string) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });

/** The install log once the script prints its last line, just before it exits. */
async function installLog(): Promise<string> {
  const log = path.join(dataDir, 'updates/install.log');
  // The script starts a dozen processes (its stubs freshly written, so macOS checks each); on a busy Mac that alone has
  // taken over 10 s. Wait well inside the test's 120 s for the line itself, not a fixed number of polls.
  let text = '';
  for (const end = Date.now() + 90_000; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
    text = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
    if (/^(installed|restored|failed)/m.test(text)) return text;
  }
  throw new Error(`the install script never finished; its log: ${JSON.stringify(text)}`);
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-update-'));
  gh = path.join(root, 'gh release');
  bin = path.join(root, 'bin');
  fs.mkdirSync(gh);
  fs.mkdirSync(bin);
  dataDir = path.join(root, 'Library/Application Support/Switchboard');
  bundle = path.join(root, 'My Apps/Switchboard.app');
  makeApp(bundle, 'com.switchboard.app', '0.1.0', 'old');
  stub('open', `printf '%s\\n' "$@" >> "${path.join(root, 'opened')}"`);
  process.env.PATH = `${bin}:${PATH0}`; // the install script inherits it: the open (and ditto) stubs
  appProc = spawn('sleep', ['60']);
});

afterEach(() => {
  appProc.kill();
  process.env.PATH = PATH0;
  fs.rmSync(root, { recursive: true, force: true });
});

describe('Updater', () => {
  test('Restart now: downloads, checks, swaps the bundle in once the app exits, and reopens it', async () => {
    publish('0.2.0');
    makeApp(path.join(dataDir, 'updates/previous.app'), 'com.switchboard.app', '0.0.1', 'older');
    const { u, quits } = updater();
    await u.check();
    expect(u.state()).toEqual({ update: { version: '0.2.0', state: 'ready' } });
    expect(ghCalls()).toEqual([
      `release view --repo ${SLUG} --json tagName,assets`,
      `release download v0.2.0 --repo ${SLUG} --pattern Switchboard-*-arm64.zip --dir ${path.join(dataDir, 'updates/0.2.0')}`
    ]);

    u.install('now');
    expect(quits).toHaveLength(1);
    expect(await installLog()).toMatch(/^installed/m);
    expect(marker(bundle)).toBe('new 0.2.0 arm64');
    expect(marker(path.join(dataDir, 'updates/previous.app'))).toBe('old'); // the older one was replaced
    expect(fs.readFileSync(path.join(root, 'opened'), 'utf8').trim()).toBe(bundle);
  });

  test('each Mac downloads its own build from a release with both', async () => {
    for (const arch of ['arm64', 'x64'] as const) {
      fs.rmSync(gh, { recursive: true, force: true });
      fs.mkdirSync(gh);
      publish('0.2.0', 'com.switchboard.app', ['arm64', 'x64']);
      const { u } = updater({}, arch);
      await u.check();
      expect(u.state()).toEqual({ update: { version: '0.2.0', state: 'ready' } });
      expect(ghCalls()[1]).toBe(`release download v0.2.0 --repo ${SLUG} --pattern Switchboard-*-${arch}.zip --dir ${path.join(dataDir, 'updates/0.2.0')}`);
      expect(fs.readdirSync(path.join(dataDir, 'updates/0.2.0'))).toEqual(['Switchboard.app']); // the other zip never came
      expect(marker(path.join(dataDir, 'updates/0.2.0/Switchboard.app'))).toBe(`new 0.2.0 ${arch}`);
    }
  });

  test('Install when I quit: swaps at quit without reopening, and a failed copy puts the old app back', async () => {
    publish('0.2.0');
    const { u } = updater();
    await u.check();
    u.install('quit');
    expect(u.state().update).toEqual({ version: '0.2.0', state: 'on-quit' });

    stub('ditto', 'mkdir -p "$2" && echo partial > "$2/partial"; echo "ditto: copy failed" >&2; exit 1');
    u.installOnQuit();
    appProc.kill(); // the app exits
    expect(await installLog()).toBe('ditto: copy failed\nrestored: the copy failed, so the previous app is back\n');
    expect(marker(bundle)).toBe('old');
    expect(fs.existsSync(path.join(bundle, 'partial'))).toBe(false);
    expect(fs.readdirSync(path.dirname(bundle))).toEqual(['Switchboard.app']); // the half copy is gone too
    expect(fs.existsSync(path.join(root, 'opened'))).toBe(false);
  });

  test('a failed copy whose half copy cannot be deleted still puts the old app back, and the log says where it is', async () => {
    publish('0.2.0');
    const { u } = updater();
    await u.check();
    u.install('quit');
    stub('ditto', 'mkdir -p "$2/Contents" && echo partial > "$2/partial"; exit 1');
    // rm refuses only the half copy, the way a file it can't remove would stop it part way.
    stub('rm', 'case "$*" in *.failed-*) echo "rm: Permission denied" >&2; exit 1;; esac; exec /bin/rm "$@"');
    u.installOnQuit();
    appProc.kill();
    const log = await installLog();
    const aside = fs.readdirSync(path.dirname(bundle)).find((n) => n.startsWith('Switchboard.app.failed-'))!;
    expect(log).toBe(`rm: Permission denied\nrestored: the copy failed, so the previous app is back; the half copy at ${path.join(path.dirname(bundle), aside)} could not be deleted\n`);
    expect(marker(bundle)).toBe('old');
    expect(fs.existsSync(path.join(bundle, 'partial'))).toBe(false);
    expect(fs.existsSync(path.join(path.dirname(bundle), aside, 'partial'))).toBe(true);
  });

  test('a failed copy whose previous app cannot be moved back says so, and leaves the previous app intact', async () => {
    publish('0.2.0');
    const { u } = updater();
    await u.check();
    u.install('quit');
    stub('ditto', 'mkdir -p "$2" && echo partial > "$2/partial"; exit 1');
    // mv refuses only the move back from previous.app.
    stub('mv', 'case "$1" in */previous.app) echo "mv: Operation not permitted" >&2; exit 1;; esac; exec /bin/mv "$@"');
    u.installOnQuit();
    appProc.kill();
    const prev = path.join(dataDir, 'updates/previous.app');
    expect(await installLog()).toBe(`mv: Operation not permitted\nfailed: the copy failed and the previous app could not be moved back; it is at ${prev}\n`);
    expect(marker(prev)).toBe('old');
  });

  test('a failed copy whose moved-back app has no readable version says so, and does not reopen it', async () => {
    publish('0.2.0');
    const { u } = updater();
    await u.check();
    stub('ditto', 'mkdir -p "$2" && echo partial > "$2/partial"; exit 1');
    stub('plutil', 'echo "plutil: Could not extract value" >&2; exit 1'); // only the script's check reads it from here on
    u.install('now'); // Restart now asks for a reopen, so not reopening is the check's doing
    expect(await installLog()).toBe(`failed: the copy failed, and the app moved back to ${bundle} has no readable version\n`);
    expect(marker(bundle)).toBe('old');
    expect(fs.existsSync(path.join(root, 'opened'))).toBe(false);
  });

  test('Later hides the offer until the next check, which offers it again without downloading twice', async () => {
    publish('0.2.0');
    const { u } = updater();
    await u.check();
    u.install('later');
    expect(u.state().update).toBeUndefined();
    await u.check();
    expect(u.state().update).toEqual({ version: '0.2.0', state: 'ready' });
    expect(ghCalls().filter((c) => c.startsWith('release download'))).toHaveLength(1);
  });

  test('a bundle that is not Switchboard is discarded, and the check says why', async () => {
    publish('0.2.0', 'com.example.other');
    const { u } = updater();
    await u.check();
    expect(u.state()).toEqual({ updateProblem: "The downloaded update isn't Switchboard 0.2.0, so it was discarded." });
    expect(fs.existsSync(path.join(dataDir, 'updates/0.2.0'))).toBe(false);
  });

  test('gh signed out fails quietly with a reason, and nothing is downloaded', async () => {
    publish('0.2.0');
    const { u } = updater({ GH_STUB_FAIL: 'auth' });
    const changes: number[] = [];
    u.onChange(() => changes.push(1));
    await u.check();
    expect(u.state()).toEqual({ updateProblem: 'Updates need gh to be signed in. Run gh auth login in Terminal.' });
    expect(changes).toHaveLength(1);
    expect(fs.existsSync(path.join(dataDir, 'updates'))).toBe(false);
  });

  test('no newer release is no offer and no problem, and the download already installed is deleted', async () => {
    publish('0.1.0');
    makeApp(path.join(dataDir, 'updates/0.1.0/Switchboard.app'), 'com.switchboard.app', '0.1.0', 'installed');
    makeApp(path.join(dataDir, 'updates/previous.app'), 'com.switchboard.app', '0.0.9', 'kept');
    const { u } = updater();
    await u.check();
    expect(u.state()).toEqual({});
    expect(fs.readdirSync(path.join(dataDir, 'updates'))).toEqual(['previous.app']);
  });
});
