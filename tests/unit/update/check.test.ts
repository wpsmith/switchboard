// Update checks (spec 6.12): version compare, the repo slug, what `gh release view` results mean, and the
// downloaded bundle's Info.plist check.
// MOCK: a fake CommandRunner returns canned gh results; the stderr texts are the real gh CLI's.
import { describe, expect, test } from 'vitest';
import path from 'node:path';
import { findRelease, isNewer, repoSlug, updateArch, verifyInfo, zipName } from '../../../src/main/update/check';
import type { CommandRunner, RunResult } from '../../../src/shared/types';

const SLUG = 'example/switchboard';

function fakeRunner(r: Partial<RunResult>): CommandRunner & { argv: string[][] } {
  const argv: string[][] = [];
  return {
    machine: 'local',
    argv,
    run: async (a) => {
      argv.push(a);
      return { code: 0, stdout: '', stderr: '', ...r };
    },
    stream: () => {
      throw new Error('not used');
    }
  };
}

const release = (tag: string, assets: string[] = [`Switchboard-${tag.slice(1)}-arm64.zip`]) =>
  fakeRunner({ stdout: JSON.stringify({ tagName: tag, assets: assets.map((name) => ({ name })) }) });

describe('isNewer', () => {
  test.each([
    ['0.1.1', '0.1.0', true],
    ['0.2.0', '0.1.9', true],
    ['1.0.0', '0.99.99', true],
    ['0.10.0', '0.9.0', true],
    ['0.1.0', '0.1.0', false],
    ['0.1.0', '0.1.1', false],
    ['0.9.0', '0.10.0', false]
  ])('%s over %s: %s', (a, b, want) => expect(isNewer(a, b)).toBe(want));
});

describe('repoSlug', () => {
  test.each([
    [{ type: 'git', url: 'https://github.com/example/switchboard.git' }, 'example/switchboard'],
    ['https://github.com/example/switchboard', 'example/switchboard'],
    ['git+https://github.com/example/switchboard.git', 'example/switchboard'],
    ['github:example/switchboard', 'example/switchboard'],
    ['example/switchboard', 'example/switchboard']
  ])('%j', (repo, want) => expect(repoSlug(repo)).toBe(want));

  test('is null when there is none', () => {
    expect(repoSlug(undefined)).toBeNull();
    expect(repoSlug({ url: 'https://gitlab.com/example/switchboard' })).toBeNull();
  });
});

describe('findRelease', () => {
  test('asks gh for the latest release of the repo, with a timeout', async () => {
    const r = release('v0.2.0');
    await findRelease(r, SLUG, '0.1.0');
    expect(r.argv).toEqual([['gh', 'release', 'view', '--repo', SLUG, '--json', 'tagName,assets']]);
  });

  test('a newer tag is an update', async () => {
    expect(await findRelease(release('v0.2.0'), SLUG, '0.1.0')).toEqual({ kind: 'newer', version: '0.2.0', tag: 'v0.2.0' });
  });

  test('the same or an older tag is none', async () => {
    expect(await findRelease(release('v0.1.0'), SLUG, '0.1.0')).toEqual({ kind: 'none' });
    expect(await findRelease(release('v0.0.9'), SLUG, '0.1.0')).toEqual({ kind: 'none' });
  });

  test('a repo with no releases yet is none', async () => {
    expect(await findRelease(fakeRunner({ code: 1, stderr: 'release not found\n' }), SLUG, '0.1.0')).toEqual({ kind: 'none' });
  });

  test('a release without the zip is a problem', async () => {
    const got = await findRelease(release('v0.2.0', ['Switchboard-0.2.0-arm64.dmg']), SLUG, '0.1.0');
    expect(got).toEqual({ kind: 'problem', problem: 'Switchboard 0.2.0 has no update file (Switchboard-0.2.0-arm64.zip).' });
  });

  const problem = async (r: Partial<RunResult>) => ((await findRelease(fakeRunner(r), SLUG, '0.1.0')) as { problem: string }).problem;

  test('gh missing', async () => {
    expect(await problem({ code: 127, stderr: 'spawn gh ENOENT' })).toBe("Updates need the GitHub CLI (gh), and it isn't installed.");
  });

  test('gh not signed in', async () => {
    const stderr = 'To get started with GitHub CLI, please run:  gh auth login\nAlternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.\n';
    expect(await problem({ code: 4, stderr })).toBe('Updates need gh to be signed in. Run gh auth login in Terminal.');
  });

  test('no access to the repo', async () => {
    const stderr = 'HTTP 404: Not Found (https://api.github.com/repos/example/switchboard/releases/latest)\n';
    expect(await problem({ code: 1, stderr })).toBe(`This GitHub account can't see ${SLUG}. Updates need access to it.`);
  });

  test('offline, or gh took too long', async () => {
    const offline = "Can't reach GitHub. Updates are checked again later.";
    expect(await problem({ code: 1, stderr: 'error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com\n' })).toBe(offline);
    expect(await problem({ code: 124, stderr: '' })).toBe(offline);
  });

  test('anything else says what gh said', async () => {
    expect(await problem({ code: 1, stderr: 'something odd\nmore\n' })).toBe("Couldn't check for updates: something odd");
  });

  test('a tag that is not v<version> is a problem', async () => {
    expect(await problem({ stdout: JSON.stringify({ tagName: 'latest', assets: [] }) })).toBe("Couldn't check for updates: the latest release's tag, latest, isn't v<version>.");
  });
});

describe('the update file for each Mac', () => {
  // Every copy from 0.1 to 0.84 downloads `--pattern Switchboard-*-arm64.zip` and then opens zipName(version), so
  // the arm64 zip keeps that name and meaning for good, and no other build's zip may match that pattern.
  const OLD_PATTERN = 'Switchboard-*-arm64.zip';

  test('the arm64 zip keeps the name every installed copy looks for, and only it matches their pattern', () => {
    expect(zipName('0.84.0')).toBe('Switchboard-0.84.0-arm64.zip');
    expect(zipName('0.84.0', 'arm64')).toBe('Switchboard-0.84.0-arm64.zip');
    expect(path.matchesGlob(zipName('0.84.0', 'arm64'), OLD_PATTERN)).toBe(true);
    expect(path.matchesGlob(zipName('0.84.0', 'x64'), OLD_PATTERN)).toBe(false);
    expect(path.matchesGlob('Switchboard-0.84.0-arm64.dmg', OLD_PATTERN)).toBe(false);
  });

  test.each([
    ['arm64', false, 'arm64'], // Apple silicon, or a universal copy running natively there
    ['x64', false, 'x64'], // Intel, or a universal copy on Intel
    ['x64', true, 'arm64'] // the Intel build under Rosetta on Apple silicon moves to the native one
  ] as const)('a copy running as %s (translated: %s) updates to the %s zip', (arch, translated, want) => {
    expect(updateArch(arch, translated)).toBe(want);
  });

  test('an Intel copy needs the release to have the x64 zip', async () => {
    const both = release('v0.84.0', ['Switchboard-0.84.0-arm64.zip', 'Switchboard-0.84.0-x64.zip']);
    expect(await findRelease(both, SLUG, '0.83.0', 'x64')).toEqual({ kind: 'newer', version: '0.84.0', tag: 'v0.84.0' });
    expect(await findRelease(release('v0.84.0'), SLUG, '0.83.0', 'x64')).toEqual({
      kind: 'problem',
      problem: 'Switchboard 0.84.0 has no update file (Switchboard-0.84.0-x64.zip).'
    });
  });

  test('an Apple silicon copy needs only the arm64 zip', async () => {
    expect(await findRelease(release('v0.84.0', ['Switchboard-0.84.0-x64.zip']), SLUG, '0.83.0', 'arm64')).toEqual({
      kind: 'problem',
      problem: 'Switchboard 0.84.0 has no update file (Switchboard-0.84.0-arm64.zip).'
    });
  });
});

describe('verifyInfo', () => {
  const info = { CFBundleIdentifier: 'com.switchboard.app', CFBundleShortVersionString: '0.2.0' };

  test('the right bundle and version pass', () => {
    expect(verifyInfo(info, '0.2.0')).toBeNull();
  });

  test('another bundle id fails', () => {
    expect(verifyInfo({ ...info, CFBundleIdentifier: 'com.example.other' }, '0.2.0')).toBe("The downloaded update isn't Switchboard 0.2.0, so it was discarded.");
  });

  test('another version fails', () => {
    expect(verifyInfo({ ...info, CFBundleShortVersionString: '0.1.9' }, '0.2.0')).toBe("The downloaded update isn't Switchboard 0.2.0, so it was discarded.");
  });
});
