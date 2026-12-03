// The pins that ship inside the app (setup spec 3.1): the shipped file is valid, and a bad pin is refused. No mocks.
import { describe, expect, test } from 'vitest';
import { checkPin, pinFor, PINS } from '../../../src/main/setup/pins';

const good = { version: '3.8', url: 'https://github.com/tmux/tmux-builds/releases/download/v3.8/tmux-3.8-macos-arm64.tar.gz', sha256: 'ec926bbf28ddf55d0dc7c9791d43e03e251ddab392d763f7fbb38d4b8408d051', size: 725788, minMacos: 15 };

describe('pins', () => {
  test('the shipped tmux pins: tmux/tmux-builds v3.8, Apple silicon and Intel; this Mac gets its own', () => {
    expect(pinFor('arm64')).toEqual(good);
    // The macos-x86_64 asset: sha256 and size as GitHub's release lists them (its digest), checked on a download.
    expect(pinFor('x64')).toEqual({
      version: '3.8',
      url: 'https://github.com/tmux/tmux-builds/releases/download/v3.8/tmux-3.8-macos-x86_64.tar.gz',
      sha256: 'e7b92e51d9e9610ce80d1c477da1e6ff6a6398ea6b6b4d4ff7b19cf60f594555',
      size: 760682,
      minMacos: 15
    });
    expect(PINS.tmux).toEqual(pinFor(process.arch));
  });

  test('refused: not https, a host off the list, a short or non-hex sha256, a bad size, version or macOS', () => {
    for (const bad of [
      { url: 'http://github.com/tmux/tmux-builds/x.tar.gz' },
      { url: 'https://example.com/tmux.tar.gz' },
      { sha256: 'ec926bbf' },
      { sha256: 'z'.repeat(64) },
      { size: 0 },
      { size: '725788' },
      { version: '' },
      { version: '3.8; rm' },
      { minMacos: 'fifteen' }
    ]) expect(() => checkPin({ ...good, ...bad }), JSON.stringify(bad)).toThrow('pin');
    expect(() => checkPin(undefined)).toThrow('pin');
  });
});
