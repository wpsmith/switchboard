// The AWS CLI in Setup (aws spec 4.1): where its pkg comes from, how it's checked, and how it's installed.
// MOCK: a stub fetch serves the CHANGELOG fixture and the pkg's bytes; the runner fakes pkgutil, spctl and installer
// with captured output. `installer` never runs for real: it would install onto this Mac.
import { afterEach, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { awsSource, AWS_TEAM, type Source } from '../../../src/main/setup/sources';
import { verifyPkg } from '../../../src/main/setup/verify';
import { awsHome, installAws } from '../../../src/main/setup/install';
import { hashOf, readManaged, recordManaged } from '../../../src/main/setup/managed';
import type { CommandRunner, RunResult } from '../../../src/shared/types';

const fixture = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../fixtures/setup', f), 'utf8');
const PKG = 'https://awscli.amazonaws.com/AWSCLIV2-2.43.2.pkg';
const BYTES = Buffer.from('xar! not really a pkg');
const ok = (stdout = '', stderr = ''): RunResult => ({ code: 0, stdout, stderr });

interface Call { url: string; headers: Record<string, string> }
function stub(calls: Call[] = [], o: { size?: string | null } = {}): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    if (url === 'https://raw.githubusercontent.com/aws/aws-cli/v2/CHANGELOG.rst') return new Response(fixture('aws-changelog.rst'), { status: 206 });
    if (url === PKG) {
      const range = (init?.headers as Record<string, string>)?.range;
      if (range === 'bytes=0-0') return new Response('x', { status: 206, headers: o.size === null ? {} : { 'content-range': `bytes 0-0/${o.size ?? '66123456'}` } });
      return new Response(BYTES, { headers: { 'content-length': String(BYTES.length) } });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
}

describe('awsSource', () => {
  test("the CHANGELOG's first version, its versioned pkg and size; no SHA-256, AWS's Team ID instead", async () => {
    const calls: Call[] = [];
    expect(await awsSource({ fetch: stub(calls) })).toEqual({ version: '2.43.2', url: PKG, size: 66123456, sha256: '', verify: { pkgTeamId: '94KV3E626L' } });
    expect(calls).toEqual([
      { url: 'https://raw.githubusercontent.com/aws/aws-cli/v2/CHANGELOG.rst', headers: expect.objectContaining({ range: 'bytes=0-2047' }) },
      { url: PKG, headers: expect.objectContaining({ range: 'bytes=0-0' }) }
    ]);
  });

  test('no version or no size: an error, nothing downloaded', async () => {
    const bare = (async () => new Response('CHANGELOG\n\nnext release\n')) as unknown as typeof fetch;
    await expect(awsSource({ fetch: bare })).rejects.toThrow("The AWS CLI's CHANGELOG names no version.");
    await expect(awsSource({ fetch: stub([], { size: null }) })).rejects.toThrow('awscli.amazonaws.com gave no size for AWS CLI 2.43.2.');
  });
});

/** pkgutil and spctl answer with the captured output, unless the test changes it. */
function signer(o: { pkgutil?: string; pkgutilCode?: number; spctl?: string; spctlCode?: number } = {}) {
  const calls: string[][] = [];
  const runner: CommandRunner = {
    machine: 'local',
    run: async (argv) => {
      calls.push(argv);
      if (argv[0] === 'pkgutil') return { code: o.pkgutilCode ?? 0, stdout: o.pkgutil ?? fixture('aws-pkgutil.txt'), stderr: '' };
      if (argv[0] === 'spctl') return { code: o.spctlCode ?? 0, stdout: '', stderr: o.spctl ?? fixture('aws-spctl.txt') };
      return ok();
    },
    stream: () => ({ stop: () => {}, done: new Promise(() => {}) })
  };
  return { runner, calls };
}

describe('verifyPkg', () => {
  test("AWS's notarized Developer ID Installer: pkgutil, then spctl's install check", async () => {
    const s = signer();
    await verifyPkg(s.runner, 'The AWS CLI', '/x/AWSCLIV2.pkg', AWS_TEAM);
    expect(s.calls).toEqual([['pkgutil', '--check-signature', '/x/AWSCLIV2.pkg'], ['spctl', '-a', '-vv', '-t', 'install', '/x/AWSCLIV2.pkg']]);
  });

  test('refused: another team, not notarized, unsigned, or spctl says no', async () => {
    const no = "The AWS CLI's signature didn't check out:";
    const other = fixture('aws-pkgutil.txt').replace('AMZN Mobile LLC (94KV3E626L)', 'Someone Else (ABCDE12345)');
    await expect(verifyPkg(signer({ pkgutil: other }).runner, 'The AWS CLI', 'p', AWS_TEAM)).rejects.toThrow(`${no} not notarized by Apple, or not signed by Team ID 94KV3E626L`);
    const loose = fixture('aws-pkgutil.txt').replace('   Notarization: trusted by the Apple notary service\n', '');
    await expect(verifyPkg(signer({ pkgutil: loose }).runner, 'The AWS CLI', 'p', AWS_TEAM)).rejects.toThrow(no);
    await expect(verifyPkg(signer({ pkgutil: 'Package "p":\n   Status: no signature\n', pkgutilCode: 1 }).runner, 'The AWS CLI', 'p', AWS_TEAM)).rejects.toThrow(`${no} Package "p":`);
    await expect(verifyPkg(signer({ spctl: 'p: rejected\nsource=Unnotarized Developer ID\n', spctlCode: 3 }).runner, 'The AWS CLI', 'p', AWS_TEAM)).rejects.toThrow(`${no} p: rejected`);
    // A pkg signed by another team that spctl still accepts.
    await expect(verifyPkg(signer({ spctl: 'p: accepted\nsource=Notarized Developer ID\norigin=Developer ID Installer: X (ABCDE12345)\n' }).runner, 'The AWS CLI', 'p', AWS_TEAM)).rejects.toThrow(no);
  });
});

describe('installAws', () => {
  let tmp: string;
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  function world(o: { installerCode?: number; version?: string } = {}) {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-aws-'));
    const home = path.join(tmp, 'home'), bin = path.join(home, '.local/bin'), dataDir = path.join(tmp, 'data');
    fs.mkdirSync(bin, { recursive: true });
    const cli = awsHome(home), calls: string[][] = [];
    let choices = '';
    const s = signer();
    const runner: CommandRunner = {
      machine: 'local',
      run: async (argv, opts) => {
        calls.push(argv);
        if (argv[0] === 'installer') {
          choices = fs.readFileSync(argv[argv.indexOf('-applyChoiceChangesXML') + 1], 'utf8');
          if (o.installerCode) return { code: o.installerCode, stdout: '', stderr: 'installer: Error - the package path specified was invalid\n' };
          fs.mkdirSync(cli, { recursive: true });
          for (const f of ['aws', 'aws_completer']) fs.writeFileSync(path.join(cli, f), `#!/bin/sh\n# ${f}\n`, { mode: 0o755 });
          return ok('installer: Package name is AWS Command Line Interface\ninstaller: The install was successful.\n');
        }
        if (argv[0] === path.join(cli, 'aws')) return ok(o.version ?? 'aws-cli/2.43.2 Python/3.13.9 Darwin/25.6.0 exe/arm64\n');
        return s.runner.run(argv, opts);
      },
      stream: () => ({ stop: () => {}, done: new Promise(() => {}) })
    };
    const source: Source = { version: '2.43.2', url: PKG, size: BYTES.length, sha256: '', verify: { pkgTeamId: AWS_TEAM } };
    const steps: string[] = [];
    const install = () =>
      installAws({ runner, dataDir, cacheDir: path.join(tmp, 'cache'), toolDir: bin, home, fetch: stub() }, source, new AbortController().signal, (p) => {
        if (steps.at(-1) !== p.step) steps.push(p.step);
      });
    return { home, bin, dataDir, cli, calls, steps, install, choices: () => choices };
  }

  test('download, check the signature, install for this user only into ~/.local/share/aws-cli, link, record', async () => {
    const w = world();
    const got = await w.install();
    expect(w.steps).toEqual(['download', 'verify', 'install']);
    const installer = w.calls.find((c) => c[0] === 'installer')!;
    expect(installer).toEqual(['installer', '-pkg', expect.stringMatching(/\/AWSCLIV2\.pkg$/), '-target', 'CurrentUserHomeDirectory', '-applyChoiceChangesXML', expect.stringMatching(/\/choices\.xml$/)]);
    expect(w.calls.findIndex((c) => c[0] === 'spctl')).toBeLessThan(w.calls.indexOf(installer)); // checked before it's installed
    expect(w.choices()).toContain(`<string>customLocation</string>`);
    expect(w.choices()).toContain(`<string>${path.join(w.home, '.local/share')}</string>`);
    expect(fs.readlinkSync(path.join(w.bin, 'aws'))).toBe(path.join(w.cli, 'aws'));
    expect(fs.readlinkSync(path.join(w.bin, 'aws_completer'))).toBe(path.join(w.cli, 'aws_completer'));
    expect(got).toEqual({ path: path.join(w.cli, 'aws'), version: '2.43.2', sha256: await hashOf(path.join(w.cli, 'aws')) });
    expect(readManaged(w.dataDir).aws).toMatchObject({ path: path.join(w.cli, 'aws'), version: '2.43.2' });
    // Again, over its own install and links: an update.
    await w.install();
    expect(w.calls.filter((c) => c[0] === 'installer')).toHaveLength(2);
  });

  test("never over an aws-cli folder or an aws command Setup didn't put there; nothing is downloaded", async () => {
    const w = world();
    fs.mkdirSync(w.cli, { recursive: true });
    fs.writeFileSync(path.join(w.cli, 'aws'), 'theirs');
    await expect(w.install()).rejects.toThrow(`${w.cli} already exists and Switchboard didn't put it there. Nothing was changed.`);
    recordManaged(w.dataDir, 'aws', { path: path.join(w.cli, 'aws'), version: '', sha256: await hashOf(path.join(w.cli, 'aws')), at: 0 });
    fs.writeFileSync(path.join(w.bin, 'aws'), '#!/bin/sh\n', { mode: 0o755 });
    await expect(w.install()).rejects.toThrow(`${path.join(w.bin, 'aws')} already exists and Switchboard didn't put it there. Nothing was changed.`);
    expect(w.steps).toEqual([]);
    expect(w.calls).toEqual([]);
  });

  test("installer's failure, or an aws that doesn't run: the reason, and nothing linked or recorded", async () => {
    let w = world({ installerCode: 1 });
    await expect(w.install()).rejects.toThrow('The AWS CLI installer failed: installer: Error - the package path specified was invalid');
    expect(fs.existsSync(path.join(w.bin, 'aws'))).toBe(false);
    fs.rmSync(tmp, { recursive: true, force: true });
    w = world({ version: 'garbage' });
    await expect(w.install()).rejects.toThrow("The installed AWS CLI didn't run on this Mac.");
    expect(fs.existsSync(path.join(w.bin, 'aws'))).toBe(false);
    expect(readManaged(w.dataDir).aws).toBeUndefined();
  });
});
