// The pins that ship inside the app (setup spec 3.1): the shipped file is valid, and a bad pin is refused. No mocks.
import { describe, expect, test } from 'vitest';
import { checkPin, PINS } from '../../../src/main/setup/pins';

const good = { version: '3.8', url: 'https://github.com/tmux/tmux-builds/releases/download/v3.8/tmux-3.8-macos-arm64.tar.gz', sha256: 'ec926bbf28ddf55d0dc7c9791d43e03e251ddab392d763f7fbb38d4b8408d051', size: 725788, minMacos: 15 };

describe('pins', () => {
  test('the shipped tmux pin: tmux/tmux-builds v3.8', () => {
    expect(PINS.tmux).toEqual(good);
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
