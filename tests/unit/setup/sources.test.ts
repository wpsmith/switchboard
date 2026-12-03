// Where each tool's latest version comes from, and its checksum (setup spec 3.5), against the release JSON, manifests
// and checksum files captured in tests/fixtures/setup/. MOCK: a stub fetch serves those files by URL; no network.
import { describe, expect, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { claudeLatest, ghSource, herdrSource, modelLatest, ollamaSource, tmuxSource } from '../../../src/main/setup/sources';
import { pinFor, PINS } from '../../../src/main/setup/pins';

const fixture = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../fixtures/setup', f), 'utf8');
const json = (f: string) => JSON.parse(fixture(f));

const URLS: Record<string, () => string> = {
  'https://herdr.dev/latest.json': () => fixture('herdr-latest.json'),
  'https://api.github.com/repos/herdrdev/herdr/releases/tags/v0.9.5': () => fixture('herdr-release.json'),
  'https://api.github.com/repos/cli/cli/releases/latest': () => fixture('gh-release.json'),
  'https://github.com/cli/cli/releases/download/v2.106.0/gh_2.106.0_checksums.txt': () => fixture('gh-checksums.txt'),
  'https://api.github.com/repos/ollama/ollama/releases/latest': () => fixture('ollama-release.json'),
  'https://github.com/ollama/ollama/releases/download/v0.40.19/sha256sum.txt': () => fixture('ollama-sha256sum.txt'),
  'https://downloads.claude.ai/claude-code-releases/latest': () => fixture('claude-latest.txt'),
  'https://registry.ollama.ai/v2/library/qwen3/manifests/latest': () => fixture('ollama-qwen3-manifest.json')
};

interface Call { url: string; init?: RequestInit }
function stub(over: Record<string, () => string | Response> = {}, calls: Call[] = []): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const f = over[url] ?? URLS[url];
    if (!f) return new Response('not found', { status: 404 });
    const r = f();
    return typeof r === 'string' ? new Response(r) : r;
  }) as typeof fetch;
}
/** A fixture as JSON, changed by `edit`. */
const edited = (f: string, edit: (v: any) => void) => () => {
  const v = json(f);
  edit(v);
  return JSON.stringify(v);
};

test('tmux: the pin', () => {
  expect(tmuxSource()).toEqual({ version: '3.8', url: PINS.tmux.url, sha256: PINS.tmux.sha256, size: PINS.tmux.size, verify: {} });
  expect(tmuxSource(pinFor('x64')).url).toMatch(/tmux-3\.8-macos-x86_64\.tar\.gz$/);
});

describe('herdr', () => {
  const HERDR = { version: '0.9.5', url: 'https://github.com/herdrdev/herdr/releases/download/v0.9.5/herdr-macos-aarch64', sha256: 'fb77c2232a05a8035421382c894392f4174e4e38a18e48af3dd0290157c3a7e2', size: 22536176, verify: {} };

  test('herdr.dev\'s manifest, agreed by GitHub\'s release', async () => {
    const calls: Call[] = [];
    expect(await herdrSource({ fetch: stub({}, calls) })).toEqual(HERDR);
    expect(calls.map((c) => c.url)).toEqual(['https://herdr.dev/latest.json', 'https://api.github.com/repos/herdrdev/herdr/releases/tags/v0.9.5']);
    for (const c of calls) expect((c.init?.headers as Record<string, string>)['user-agent']).toBe('Switchboard');
    for (const c of calls) expect(c.init?.signal).toBeInstanceOf(AbortSignal); // the 15 s limit
  });

  test('GitHub\'s digest or URL differing from herdr.dev\'s: refused, before any download', async () => {
    const DISAGREE = 'herdr.dev and GitHub disagree about herdr 0.9.5. Nothing was downloaded.';
    const release = 'https://api.github.com/repos/herdrdev/herdr/releases/tags/v0.9.5';
    const asset = (v: any) => v.assets.find((a: any) => a.name === 'herdr-macos-aarch64');
    await expect(herdrSource({ fetch: stub({ [release]: edited('herdr-release.json', (v) => (asset(v).digest = `sha256:${'0'.repeat(64)}`)) }) })).rejects.toThrow(DISAGREE);
    await expect(herdrSource({ fetch: stub({ [release]: edited('herdr-release.json', (v) => (asset(v).browser_download_url = 'https://github.com/someone/else/herdr')) }) })).rejects.toThrow(DISAGREE);
    await expect(herdrSource({ fetch: stub({ [release]: edited('herdr-release.json', (v) => (v.assets = v.assets.filter((a: any) => a !== asset(v)))) }) })).rejects.toThrow(DISAGREE);
    await expect(herdrSource({ fetch: stub({ 'https://herdr.dev/latest.json': edited('herdr-latest.json', (v) => (v.sha256['macos-aarch64'] = 'abc')) }) })).rejects.toThrow(DISAGREE);
  });

  test('an Intel Mac gets the macos-x86_64 build, and Apple silicon the aarch64 one, whatever this Mac is', async () => {
    expect(await herdrSource({ fetch: stub(), arch: 'x64' })).toEqual({
      version: '0.9.5',
      url: 'https://github.com/herdrdev/herdr/releases/download/v0.9.5/herdr-macos-x86_64',
      sha256: '5fb0a908ec7f6745e3e245738b06bfad56c46391c391ab3c0955fbead01f1369',
      size: 24367600,
      verify: {}
    });
    expect(await herdrSource({ fetch: stub(), arch: 'arm64' })).toEqual(HERDR);
    const x64 = (v: any) => v.assets.find((a: any) => a.name === 'herdr-macos-x86_64');
    const release = 'https://api.github.com/repos/herdrdev/herdr/releases/tags/v0.9.5';
    await expect(herdrSource({ arch: 'x64', fetch: stub({ [release]: edited('herdr-release.json', (v) => (x64(v).digest = `sha256:${'0'.repeat(64)}`)) }) })).rejects.toThrow('disagree');
  });

  test('a version that isn\'t one is never put in a URL', async () => {
    const calls: Call[] = [];
    await expect(herdrSource({ fetch: stub({ 'https://herdr.dev/latest.json': edited('herdr-latest.json', (v) => (v.version = '../../x')) }, calls) })).rejects.toThrow('herdr.dev');
    expect(calls).toHaveLength(1);
  });
});

describe('gh', () => {
  test('the latest release\'s arm64 zip, its SHA-256 from checksums.txt, signed by GitHub and notarized', async () => {
    expect(await ghSource({ fetch: stub() })).toEqual({
      version: '2.106.0',
      url: 'https://github.com/cli/cli/releases/download/v2.106.0/gh_2.106.0_macOS_arm64.zip',
      sha256: '22b2b723dfbc69b6022b1b08604ff51c0db5aa8b6774b4ced1a47b8413a995d6',
      size: 14183624,
      verify: { teamId: 'VEKTX9H2N7', notarized: true }
    });
  });

  test('an Intel Mac gets the macOS_amd64 zip, with its own line in checksums.txt; Apple silicon the arm64 one', async () => {
    expect(await ghSource({ fetch: stub(), arch: 'x64' })).toEqual({
      version: '2.106.0',
      url: 'https://github.com/cli/cli/releases/download/v2.106.0/gh_2.106.0_macOS_amd64.zip',
      sha256: 'f43a04a5ffe0717e2e39d7591cbc50db24c6c38d09d0ea4998be27cd197758e3',
      size: 15785124,
      verify: { teamId: 'VEKTX9H2N7', notarized: true }
    });
    expect((await ghSource({ fetch: stub(), arch: 'arm64' })).url).toMatch(/gh_2\.106\.0_macOS_arm64\.zip$/);
    const sums = 'https://github.com/cli/cli/releases/download/v2.106.0/gh_2.106.0_checksums.txt';
    await expect(ghSource({ arch: 'x64', fetch: stub({ [sums]: () => fixture('gh-checksums.txt').replace(/.*macOS_amd64\.zip\n/, '') }) })).rejects.toThrow('gh');
  });

  test('the API\'s digest must agree with checksums.txt; with no digest, checksums.txt alone', async () => {
    const latest = 'https://api.github.com/repos/cli/cli/releases/latest';
    const zip = (v: any) => v.assets.find((a: any) => a.name.endsWith('macOS_arm64.zip'));
    await expect(ghSource({ fetch: stub({ [latest]: edited('gh-release.json', (v) => (zip(v).digest = `sha256:${'1'.repeat(64)}`)) }) })).rejects.toThrow('disagree about gh 2.106.0');
    expect((await ghSource({ fetch: stub({ [latest]: edited('gh-release.json', (v) => delete zip(v).digest) }) })).sha256).toBe('22b2b723dfbc69b6022b1b08604ff51c0db5aa8b6774b4ced1a47b8413a995d6');
  });

  test('a checksums file without the zip, a tag that isn\'t v<version>, or a release without the zip: refused', async () => {
    const sums = 'https://github.com/cli/cli/releases/download/v2.106.0/gh_2.106.0_checksums.txt';
    const latest = 'https://api.github.com/repos/cli/cli/releases/latest';
    await expect(ghSource({ fetch: stub({ [sums]: () => fixture('gh-checksums.txt').replace(/.*macOS_arm64\.zip\n/, '') }) })).rejects.toThrow('gh');
    await expect(ghSource({ fetch: stub({ [latest]: edited('gh-release.json', (v) => (v.tag_name = 'nightly')) }) })).rejects.toThrow('nightly');
    await expect(ghSource({ fetch: stub({ [latest]: edited('gh-release.json', (v) => (v.assets = v.assets.slice(0, 2))) }) })).rejects.toThrow('gh_2.106.0_macOS_arm64.zip');
  });

  test('a checksums URL off the download list isn\'t fetched', async () => {
    const latest = 'https://api.github.com/repos/cli/cli/releases/latest';
    const calls: Call[] = [];
    const f = stub({ [latest]: edited('gh-release.json', (v) => (v.assets[0].browser_download_url = 'https://evil.example/sums.txt')) }, calls);
    await expect(ghSource({ fetch: f })).rejects.toThrow("Won't download from https://evil.example");
    expect(calls.map((c) => c.url)).toEqual([latest]);
  });

  test('a GitHub error says so', async () => {
    await expect(ghSource({ fetch: stub({ 'https://api.github.com/repos/cli/cli/releases/latest': () => new Response('rate limited', { status: 403 }) }) })).rejects.toThrow('https://api.github.com answered 403');
  });
});

test('ollama: the latest release\'s Ollama-darwin.zip, its SHA-256 from sha256sum.txt, Ollama\'s Team ID, deep', async () => {
  expect(await ollamaSource({ fetch: stub() })).toEqual({
    version: '0.40.19',
    url: 'https://github.com/ollama/ollama/releases/download/v0.40.19/Ollama-darwin.zip',
    sha256: '86ece905ada3d389e182426a77ac7dc4311c654ce578810be1a7fdfa9b9a3ef0',
    size: 232385746,
    verify: { teamId: '3MU9H2V9Y9', notarized: true, deep: true }
  });
});

describe('claude', () => {
  test('the version downloads.claude.ai names', async () => {
    expect(await claudeLatest({ fetch: stub() })).toBe('2.1.334');
  });

  test('anything else is refused', async () => {
    await expect(claudeLatest({ fetch: stub({ 'https://downloads.claude.ai/claude-code-releases/latest': () => '<html>' }) })).rejects.toThrow();
  });
});

describe('model', () => {
  test('a library model\'s latest digest is the SHA-256 of its registry manifest, which /api/tags gives for the same pull', async () => {
    const calls: Call[] = [];
    const digest = await modelLatest('qwen3', { fetch: stub({}, calls) });
    expect(digest).toBe(json('ollama-tags.json').models[0].digest);
    expect((calls[0].init?.headers as Record<string, string>).accept).toBe('application/vnd.docker.distribution.manifest.v2+json');
  });

  test('a tag is looked up as that tag', async () => {
    const calls: Call[] = [];
    await modelLatest('qwen3:8b', { fetch: stub({ 'https://registry.ollama.ai/v2/library/qwen3/manifests/8b': () => '{}' }, calls) });
    expect(calls.map((c) => c.url)).toEqual(['https://registry.ollama.ai/v2/library/qwen3/manifests/8b']);
  });

  test('not a library model (hf.co/…, a namespace): null, and nothing is fetched', async () => {
    const calls: Call[] = [];
    expect(await modelLatest('hf.co/owner/repo:Q4_K_M', { fetch: stub({}, calls) })).toBeNull();
    expect(await modelLatest('someone/model', { fetch: stub({}, calls) })).toBeNull();
    expect(calls).toEqual([]);
  });
});

test('the base URLs can be pointed elsewhere, with their own allow list', async () => {
  const calls: Call[] = [];
  const base = 'http://127.0.0.1:9';
  const f = stub({ [`${base}/claude-code-releases/latest`]: () => '9.9.9' }, calls);
  expect(await claudeLatest({ fetch: f, base: { claude: base }, allow: [base] })).toBe('9.9.9');
  await expect(claudeLatest({ fetch: f, base: { claude: base } })).rejects.toThrow("Won't download");
});
