// Setup's installs end to end (setup spec 3.5-3.7, 6): an in-process HTTP server on 127.0.0.1 serves fake archives
// built here with tar and ditto, and the manifests and checksum files that point at them; a temp HOME and a temp bin
// folder take the installs. The real tar, ditto, codesign and plutil run. No real download, no network: the only
// origin allowed besides the defaults is the fixture server's. Not Testcontainers: these steps are macOS-only, and
// the server is in-process.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { LocalRunner } from '../../src/main/exec/runner';
import { SHA_MISMATCH } from '../../src/main/setup/fetch';
import { installGh, installHerdr, installOllama, installTmux, type InstallContext } from '../../src/main/setup/install';
import { isManaged, readManaged } from '../../src/main/setup/managed';
import { ghSource, herdrSource, type Source } from '../../src/main/setup/sources';
import { verifyCode } from '../../src/main/setup/verify';
import type { CommandRunner, SetupRow } from '../../src/shared/types';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-setup-int-')));
const home = path.join(tmp, 'home');
const bin = path.join(home, '.local/bin');
const data = path.join(home, 'data');
const cache = path.join(home, 'cache');
const built = path.join(tmp, 'built'); // what the server serves
const runner = new LocalRunner();
const sha = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(path.join(built, f))).digest('hex');
const size = (f: string) => fs.statSync(path.join(built, f)).size;
const sh = (cmd: string, args: string[], cwd = built) => execFileSync(cmd, args, { cwd, stdio: 'pipe' });

/** A stand-in program that prints `out`. */
function program(p: string, out: string): void {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, `#!/bin/sh\necho "${out}"\n`, { mode: 0o755 });
}

function build(): void {
  fs.mkdirSync(built, { recursive: true });
  for (const [name, out] of [['tmux-3.8', 'tmux 3.8'], ['tmux-3.9', 'tmux 3.9']]) {
    const d = path.join(tmp, name);
    program(path.join(d, 'tmux'), out);
    sh('tar', ['-czf', path.join(built, `${name}.tar.gz`), '-C', d, 'tmux']);
  }
  const two = path.join(tmp, 'two');
  program(path.join(two, 'tmux'), 'tmux 3.8');
  program(path.join(two, 'extra'), 'extra');
  sh('tar', ['-czf', path.join(built, 'two.tar.gz'), '-C', two, 'tmux', 'extra']);
  sh('tar', ['-czPf', path.join(built, 'unsafe.tar.gz'), '-s', ',^,../,', 'tmux'], path.join(tmp, 'tmux-3.8')); // the entry is ../tmux
  program(path.join(built, 'herdr-macos-aarch64'), 'herdr 0.9.5');
  const gh = path.join(tmp, 'gh', 'gh_2.106.0_macOS_arm64');
  program(path.join(gh, 'bin/gh'), 'gh version 2.106.0 (2026-11-01)');
  sh('ditto', ['-c', '-k', '--keepParent', gh, path.join(built, 'gh_2.106.0_macOS_arm64.zip')]);
  fs.writeFileSync(path.join(built, 'gh_2.106.0_checksums.txt'), `${'0'.repeat(64)}  gh_2.106.0_linux_amd64.tar.gz\n${sha('gh_2.106.0_macOS_arm64.zip')}  gh_2.106.0_macOS_arm64.zip\n`);
  const app = path.join(tmp, 'ollama', 'Ollama.app');
  fs.mkdirSync(path.join(app, 'Contents/MacOS'), { recursive: true });
  fs.writeFileSync(path.join(app, 'Contents/Info.plist'), '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>0.40.19</string></dict></plist>\n');
  program(path.join(app, 'Contents/MacOS/Ollama'), 'ollama');
  sh('ditto', ['-c', '-k', '--keepParent', app, path.join(built, 'Ollama-darwin.zip')]);
}

let server: http.Server;
let base = '';
const hits: { url: string; host: string }[] = [];
const held: http.ServerResponse[] = [];

function serve(req: http.IncomingMessage, res: http.ServerResponse): void {
  const url = req.url ?? '/';
  hits.push({ url, host: req.headers.host ?? '' });
  const asset = (f: string) => `${base}/dl/${f}`;
  const ghAsset = (name: string) => ({ name, browser_download_url: asset(name), size: size(name), digest: `sha256:${sha(name)}` });
  const routes: Record<string, () => void> = {
    '/latest.json': () => res.end(JSON.stringify({ version: '0.9.5', assets: { 'macos-aarch64': asset('herdr-macos-aarch64') }, sha256: { 'macos-aarch64': sha('herdr-macos-aarch64') } })),
    '/repos/herdrdev/herdr/releases/tags/v0.9.5': () => res.end(JSON.stringify({ tag_name: 'v0.9.5', assets: [ghAsset('herdr-macos-aarch64')] })),
    '/repos/cli/cli/releases/latest': () => res.end(JSON.stringify({ tag_name: 'v2.106.0', assets: [ghAsset('gh_2.106.0_checksums.txt'), ghAsset('gh_2.106.0_macOS_arm64.zip')] })),
    // Like github.com's download links: a redirect to where the file is.
    '/redirect/tmux': () => res.writeHead(302, { location: asset('tmux-3.8.tar.gz') }).end(),
    '/redirect/off-list': () => res.writeHead(302, { location: `http://localhost:${new URL(base).port}/dl/tmux-3.8.tar.gz` }).end(),
    '/slow': () => {
      res.writeHead(200, { 'content-length': String(1 << 20) });
      res.write(Buffer.alloc(64 * 1024));
      held.push(res); // the rest never comes
    }
  };
  if (routes[url]) return routes[url]();
  const f = url.startsWith('/dl/') && path.join(built, path.basename(url));
  if (f && fs.existsSync(f)) return void res.writeHead(200, { 'content-length': String(fs.statSync(f).size) }).end(fs.readFileSync(f));
  res.writeHead(404).end();
}

beforeAll(async () => {
  build();
  server = http.createServer(serve);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  for (const r of held) r.destroy();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
  fs.mkdirSync(bin, { recursive: true });
  hits.length = 0;
});

const ctx = (o: Partial<InstallContext> = {}): InstallContext => ({ runner, dataDir: data, cacheDir: cache, toolDir: bin, allow: [base], ...o });
const tmuxAt = (f: string, o: Partial<Source> = {}): Source => ({ version: '3.8', url: `${base}/dl/${f}`, sha256: sha(f), size: size(f), verify: {}, ...o });
const never = new AbortController().signal;
const steps: SetupRow['progress'][] = [];
const progress = (p: SetupRow['progress']) => steps.push(p);
/** Nothing left of a download: no scratch folder, no half file next to the destination. */
function clean(): void {
  expect(fs.existsSync(path.join(cache, 'setup')) ? fs.readdirSync(path.join(cache, 'setup')) : []).toEqual([]);
  expect(fs.readdirSync(bin).filter((n) => n.includes('.new-'))).toEqual([]);
}
/** MOCK: codesign and spctl answer yes for the fake gh and Ollama.app, which no Team ID signed; all else runs for real. */
const signedOk: CommandRunner = {
  machine: 'local',
  run: (argv, o) => (argv[0] === 'codesign' || argv[0] === 'spctl' ? Promise.resolve({ code: 0, stdout: '', stderr: 'accepted\nsource=Notarized Developer ID\n' }) : runner.run(argv, o)),
  stream: (argv, on) => runner.stream(argv, on)
};

describe('install', () => {
  test('tmux from its pin: in the bin folder, runnable, managed, through each step, and the scratch folder gone', async () => {
    steps.length = 0;
    const r = await installTmux(ctx(), tmuxAt('tmux-3.8.tar.gz'), never, progress);
    const dest = path.join(bin, 'tmux');
    expect(r).toEqual({ path: dest, version: '3.8', sha256: crypto.createHash('sha256').update(fs.readFileSync(dest)).digest('hex') });
    expect(fs.statSync(dest).mode & 0o777).toBe(0o755);
    expect(execFileSync(dest, ['-V'], { encoding: 'utf8' })).toBe('tmux 3.8\n');
    expect(readManaged(data).tmux).toMatchObject({ path: dest, version: '3.8', sha256: r.sha256 });
    expect(await isManaged(data, 'tmux', dest)).toBe(true);
    expect([...new Set(steps.map((s) => s?.step))]).toEqual(['download', 'verify', 'install']);
    clean();
  });

  test('a redirect to a file on the list is followed', async () => {
    await installTmux(ctx(), tmuxAt('tmux-3.8.tar.gz', { url: `${base}/redirect/tmux` }), never, progress);
    expect(fs.existsSync(path.join(bin, 'tmux'))).toBe(true);
  });

  test('herdr and gh from their manifests and checksums, served like the real ones', async () => {
    const o = { base: { herdr: base, github: base }, allow: [base] };
    const herdr = await installHerdr(ctx(), await herdrSource(o), never, progress);
    expect(herdr).toMatchObject({ path: path.join(bin, 'herdr'), version: '0.9.5' });
    const gh = await installGh(ctx({ runner: signedOk }), await ghSource(o), never, progress);
    expect(gh).toMatchObject({ path: path.join(bin, 'gh'), version: '2.106.0' });
    expect(execFileSync(gh.path, ['--version'], { encoding: 'utf8' })).toMatch(/^gh version 2\.106\.0/);
    expect(Object.keys(readManaged(data)).sort()).toEqual(['gh', 'herdr']);
    clean();
  });

  test('Ollama.app into the first Applications folder that has none, never over one', async () => {
    const sys = path.join(home, 'Applications-system'), user = path.join(home, 'Applications');
    fs.mkdirSync(sys);
    const src: Source = { version: '0.40.19', url: `${base}/dl/Ollama-darwin.zip`, sha256: sha('Ollama-darwin.zip'), size: size('Ollama-darwin.zip'), verify: { teamId: '3MU9H2V9Y9', notarized: true, deep: true } };
    const o = ctx({ runner: signedOk, appDirs: [sys, user], toolDir: null }); // Ollama doesn't need the bin folder
    expect(await installOllama(o, src, never, progress)).toMatchObject({ path: path.join(sys, 'Ollama.app'), version: '0.40.19' });
    expect(await installOllama(o, src, never, progress)).toMatchObject({ path: path.join(user, 'Ollama.app') }); // made
    await expect(installOllama(o, src, never, progress)).rejects.toThrow(`${path.join(user, 'Ollama.app')} is already there. Nothing was changed.`);
    fs.rmSync(path.join(user, 'Ollama.app/Contents/Info.plist')); // not the managed copy any more
    await expect(installOllama(o, src, never, progress)).rejects.toThrow("already exists and Switchboard didn't put it there");
  });

  test('no command folder: nothing is downloaded', async () => {
    await expect(installTmux(ctx({ toolDir: null }), tmuxAt('tmux-3.8.tar.gz'), never, progress)).rejects.toThrow('Needs the command folder first');
    expect(hits).toEqual([]);
  });
});

describe('update', () => {
  test('a managed copy is replaced in place by the newer one', async () => {
    await installTmux(ctx(), tmuxAt('tmux-3.8.tar.gz'), never, progress);
    const r = await installTmux(ctx(), tmuxAt('tmux-3.9.tar.gz', { version: '3.9' }), never, progress);
    expect(r.version).toBe('3.9');
    expect(execFileSync(path.join(bin, 'tmux'), ['-V'], { encoding: 'utf8' })).toBe('tmux 3.9\n');
    expect(readManaged(data).tmux).toMatchObject({ version: '3.9', sha256: r.sha256 });
    clean();
  });
});

describe('refused', () => {
  test('a file Setup didn\'t put there is never overwritten, and nothing is downloaded', async () => {
    fs.writeFileSync(path.join(bin, 'tmux'), 'mine');
    await expect(installTmux(ctx(), tmuxAt('tmux-3.8.tar.gz'), never, progress)).rejects.toThrow(
      `${path.join(bin, 'tmux')} already exists and Switchboard didn't put it there. Nothing was changed.`
    );
    expect(fs.readFileSync(path.join(bin, 'tmux'), 'utf8')).toBe('mine');
    expect(hits).toEqual([]);
  });

  test('nor is a managed copy someone changed since, nor a link put in its place', async () => {
    await installTmux(ctx(), tmuxAt('tmux-3.8.tar.gz'), never, progress);
    fs.appendFileSync(path.join(bin, 'tmux'), '# edited\n');
    await expect(installTmux(ctx(), tmuxAt('tmux-3.9.tar.gz', { version: '3.9' }), never, progress)).rejects.toThrow("didn't put it there");
    fs.rmSync(path.join(bin, 'tmux'));
    fs.symlinkSync('/usr/bin/true', path.join(bin, 'tmux'));
    await expect(installTmux(ctx(), tmuxAt('tmux-3.9.tar.gz', { version: '3.9' }), never, progress)).rejects.toThrow("didn't put it there");
    expect(fs.readlinkSync(path.join(bin, 'tmux'))).toBe('/usr/bin/true');
  });

  test('a wrong checksum', async () => {
    await expect(installTmux(ctx(), tmuxAt('tmux-3.8.tar.gz', { sha256: sha('tmux-3.9.tar.gz') }), never, progress)).rejects.toThrow(SHA_MISMATCH);
    expect(fs.readdirSync(bin)).toEqual([]);
    clean();
  });

  test('a download bigger than its size', async () => {
    await expect(installTmux(ctx(), tmuxAt('tmux-3.8.tar.gz', { size: size('tmux-3.8.tar.gz') - 1 }), never, progress)).rejects.toThrow('bigger');
    expect(fs.readdirSync(bin)).toEqual([]);
    clean();
  });

  test('a redirect to a host off the allowlist, which is never asked', async () => {
    await expect(installTmux(ctx(), tmuxAt('tmux-3.8.tar.gz', { url: `${base}/redirect/off-list` }), never, progress)).rejects.toThrow(`Won't download from http://localhost:${new URL(base).port}`);
    expect(hits.map((h) => h.url)).toEqual(['/redirect/off-list']);
    expect(fs.readdirSync(bin)).toEqual([]);
  });

  test('without the fixture server on the list, nothing is fetched from it', async () => {
    await expect(installTmux(ctx({ allow: undefined }), tmuxAt('tmux-3.8.tar.gz'), never, progress)).rejects.toThrow("Won't download from");
    expect(hits).toEqual([]);
  });

  test('an unsafe tar entry: never extracted', async () => {
    await expect(installTmux(ctx(), tmuxAt('unsafe.tar.gz'), never, progress)).rejects.toThrow('outside its folder');
    expect(fs.existsSync(path.join(home, 'tmux'))).toBe(false);
    expect(fs.readdirSync(bin)).toEqual([]);
    clean();
  });

  test('a tmux archive holding more than tmux', async () => {
    await expect(installTmux(ctx(), tmuxAt('two.tar.gz'), never, progress)).rejects.toThrow('tmux and nothing else');
    expect(fs.readdirSync(bin)).toEqual([]);
  });

  test('cancel mid-download: stops, and leaves nothing', async () => {
    const ac = new AbortController();
    const src = tmuxAt('tmux-3.8.tar.gz', { url: `${base}/slow`, size: 1 << 20 });
    const p = installTmux(ctx(), src, ac.signal, (s) => s?.step === 'download' && s.done > 0 && ac.abort());
    await expect(p).rejects.toThrow(/abort/i);
    expect(fs.readdirSync(bin)).toEqual([]);
    clean();
  });
});

describe('verifyCode, for real', () => {
  const fixture = path.join(tmp, 'adhoc', 'gh');
  beforeAll(() => {
    fs.mkdirSync(path.dirname(fixture), { recursive: true });
    fs.copyFileSync('/usr/bin/true', fixture);
    execFileSync('codesign', ['--force', '-s', '-', fixture], { stdio: 'pipe' });
  });

  test('an ad-hoc signed binary passes a plain check and fails a Team ID requirement', async () => {
    await expect(verifyCode(runner, 'gh', fixture, {})).resolves.toBeUndefined();
    await expect(verifyCode(runner, 'gh', fixture, { teamId: 'VEKTX9H2N7' })).rejects.toThrow(
      "gh's code signature didn't check out: test-requirement: code failed to satisfy specified code requirement(s)"
    );
  });

  test('and so gh signed by anyone but GitHub is never installed', async () => {
    const o = { base: { herdr: base, github: base }, allow: [base] };
    await expect(installGh(ctx(), await ghSource(o), never, progress)).rejects.toThrow("gh's code signature didn't check out");
    expect(fs.readdirSync(bin)).toEqual([]);
    clean();
  });
});
