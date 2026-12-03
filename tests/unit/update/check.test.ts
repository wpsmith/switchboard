// Update checks (spec 6.12): version compare, the repo slug, what GitHub's releases/latest answers mean, and the
// downloaded bundle's Info.plist check.
// MOCK: a fake fetch returns canned GitHub API answers (tests/integration/update.int.test.ts uses a real HTTPS server).
import { describe, expect, test } from 'vitest';
import path from 'node:path';
import { findRelease, isNewer, repoSlug, updateArch, verifyInfo, zipName } from '../../../src/main/update/check';

const SLUG = 'example/switchboard';

/** A fetch that answers every request with `status` and `body` (JSON unless a string), recording the requests. */
function fakeFetch(status: number, body: unknown = {}): typeof fetch & { calls: { url: string; init?: RequestInit }[] } {
  const calls: { url: string; init?: RequestInit }[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  }) as typeof fetch & { calls: typeof calls };
  f.calls = calls;
  return f;
}

const URL0 = 'https://github.com/example/switchboard/releases/download';
const asset = (name: string) => ({ name, browser_download_url: `${URL0}/${name}` });
const release = (tag: string, names: string[] = [`Switchboard-${tag.slice(1)}-arm64.zip`]) => ({ fetch: fakeFetch(200, { tag_name: tag, assets: names.map(asset) }) });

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
  test("asks GitHub's API for the latest release, with no token, and a timeout", async () => {
    const http = release('v0.2.0');
    await findRelease(SLUG, '0.1.0', 'arm64', http);
    expect(http.fetch.calls.map((c) => c.url)).toEqual([`https://api.github.com/repos/${SLUG}/releases/latest`]);
    const headers = http.fetch.calls[0].init?.headers as Record<string, string>;
    expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain('authorization');
    expect(http.fetch.calls[0].init?.signal).toBeInstanceOf(AbortSignal);
  });

  test('a newer tag is an update, with its zip to download', async () => {
    expect(await findRelease(SLUG, '0.1.0', 'arm64', release('v0.2.0'))).toEqual({
      kind: 'newer',
      version: '0.2.0',
      tag: 'v0.2.0',
      url: `${URL0}/Switchboard-0.2.0-arm64.zip`
    });
  });

  test('the same or an older tag is none', async () => {
    expect(await findRelease(SLUG, '0.1.0', 'arm64', release('v0.1.0'))).toEqual({ kind: 'none' });
    expect(await findRelease(SLUG, '0.1.0', 'arm64', release('v0.0.9'))).toEqual({ kind: 'none' });
  });

  test('a repo with no releases yet (404) is none', async () => {
    expect(await findRelease(SLUG, '0.1.0', 'arm64', { fetch: fakeFetch(404, { message: 'Not Found' }) })).toEqual({ kind: 'none' });
  });

  test('a release without the zip is a problem', async () => {
    const got = await findRelease(SLUG, '0.1.0', 'arm64', release('v0.2.0', ['Switchboard-0.2.0-arm64.dmg']));
    expect(got).toEqual({ kind: 'problem', problem: 'Switchboard 0.2.0 has no update file (Switchboard-0.2.0-arm64.zip).' });
  });

  const problem = async (http: Parameters<typeof findRelease>[3]) => ((await findRelease(SLUG, '0.1.0', 'arm64', http)) as { problem: string }).problem;

  test('offline, or GitHub took too long', async () => {
    const offline = "Can't reach GitHub. Updates are checked again later.";
    expect(await problem({ fetch: (async () => { throw new TypeError('fetch failed'); }) as typeof fetch })).toBe(offline);
    expect(await problem({ fetch: (async () => { throw new DOMException('timed out', 'TimeoutError'); }) as typeof fetch })).toBe(offline);
  });

  test("GitHub's rate limit (403 or 429) says checks go on later; nothing mentions gh", async () => {
    for (const status of [403, 429]) {
      const p = await problem({ fetch: fakeFetch(status, { message: 'API rate limit exceeded' }) });
      expect(p).toBe("GitHub's limit on update checks was reached. Updates are checked again later.");
      expect(p).not.toMatch(/\bgh\b|GitHub CLI/);
    }
  });

  test('any other answer says what GitHub answered', async () => {
    expect(await problem({ fetch: fakeFetch(502, 'bad gateway') })).toBe("Couldn't check for updates: GitHub answered 502.");
  });

  test("an answer that isn't JSON is a problem", async () => {
    expect(await problem({ fetch: fakeFetch(200, '<html>') })).toBe("Couldn't check for updates: GitHub's answer wasn't JSON.");
  });

  test('a tag that is not v<version> is a problem', async () => {
    expect(await problem({ fetch: fakeFetch(200, { tag_name: 'latest', assets: [] }) })).toBe("Couldn't check for updates: the latest release's tag, latest, isn't v<version>.");
  });

  test('a zip whose download link is not https is no update file', async () => {
    const http = { fetch: fakeFetch(200, { tag_name: 'v0.2.0', assets: [{ name: 'Switchboard-0.2.0-arm64.zip', browser_download_url: 'http://example.com/z.zip' }] }) };
    expect(await problem(http)).toBe('Switchboard 0.2.0 has no update file (Switchboard-0.2.0-arm64.zip).');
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
    expect(await findRelease(SLUG, '0.83.0', 'x64', both)).toEqual({ kind: 'newer', version: '0.84.0', tag: 'v0.84.0', url: `${URL0}/Switchboard-0.84.0-x64.zip` });
    expect(await findRelease(SLUG, '0.83.0', 'x64', release('v0.84.0'))).toEqual({
      kind: 'problem',
      problem: 'Switchboard 0.84.0 has no update file (Switchboard-0.84.0-x64.zip).'
    });
  });

  test('an Apple silicon copy needs only the arm64 zip', async () => {
    expect(await findRelease(SLUG, '0.83.0', 'arm64', release('v0.84.0', ['Switchboard-0.84.0-x64.zip']))).toEqual({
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
