// Pure soundGate logic (spec §5.13): sounds only while on, shown, focused and visible; at most one every 2 s; never for 'place'.
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { soundGate, createSounds } from '../../../src/renderer/cafe/sounds';
import type { CafeTheme } from '../../../src/renderer/cafe/theme';
import type { CafeCanvas } from '../../../src/renderer/cafe/scene';
import * as themes from '../../../src/renderer/cafe/themes';

const OK = { on: true, shown: true, focused: true, visible: true, now: 3000, last: 0, move: 'enter' as const };

describe('soundGate', () => {
  test('sounds only while on, shown, focused and visible', () => {
    for (const k of ['on', 'shown', 'focused', 'visible']) {
      expect(soundGate({ ...OK, [k]: false })).toBe(false);
    }
    expect(soundGate(OK)).toBe(true);
  });

  test('at most one every 2 s; never for place', () => {
    expect(soundGate({ ...OK, now: 1999, last: 0 })).toBe(false);
    expect(soundGate({ ...OK, now: 2000, last: 0 })).toBe(true);
    expect(soundGate({ ...OK, move: 'place' })).toBe(false);
  });
});

describe('createSounds', () => {
  let mockFetch: ReturnType<typeof vi.fn>;
  let mockAssetUrl: ReturnType<typeof vi.fn>;
  let mockCanvas: CafeCanvas;
  let mockTheme: CafeTheme;
  let mockAudioContext: { decodeAudioData: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    mockFetch = vi.fn();
    mockAssetUrl = vi.fn();
    global.fetch = mockFetch;
    vi.spyOn(themes, 'assetUrl').mockImplementation(mockAssetUrl);

    mockCanvas = { cafeSounds: [], cafeSoundsDecoded: 0 } as unknown as CafeCanvas;
    mockTheme = {
      manifest: { id: 'test-theme', name: 'Test', version: '1.0', api: 1 },
      sounds: { bell: 'sounds/bell.ogg', door: 'sounds/door.ogg' }
    } as CafeTheme;

    mockAudioContext = { decodeAudioData: vi.fn() };
    global.AudioContext = class {
      decodeAudioData = mockAudioContext.decodeAudioData;
      createBufferSource = () => ({
        buffer: null,
        connect: vi.fn(),
        start: vi.fn()
      });
      createGain = () => ({
        gain: { value: 0 },
        connect: vi.fn()
      });
      get destination() {
        return {};
      }
    } as any;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('fetches sound through assetUrl, not raw theme path', async () => {
    const hashedUrl = '/assets/bell-abc123.ogg';
    mockAssetUrl.mockReturnValue(hashedUrl);
    mockFetch.mockResolvedValue({
      arrayBuffer: async () => new ArrayBuffer(100)
    });
    mockAudioContext.decodeAudioData.mockResolvedValue({} as AudioBuffer);

    const sounds = createSounds(mockTheme, mockCanvas);
    sounds.play('bell');

    await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledWith(hashedUrl));
    expect(mockAssetUrl).toHaveBeenCalledWith(mockTheme, 'sounds/bell.ogg');
    expect(mockFetch).not.toHaveBeenCalledWith('sounds/bell.ogg');
  });

  test('failed fetch does not throw and allows retry', async () => {
    mockAssetUrl.mockReturnValue('/assets/bell-abc123.ogg');
    mockFetch.mockRejectedValueOnce(new Error('Network error'));

    const sounds = createSounds(mockTheme, mockCanvas);

    // First play fails silently
    sounds.play('bell');
    await vi.waitFor(() => expect(mockFetch).toHaveBeenCalled());

    // Reset and configure success
    mockFetch.mockClear();
    mockFetch.mockResolvedValue({
      arrayBuffer: async () => new ArrayBuffer(100)
    });
    mockAudioContext.decodeAudioData.mockResolvedValue({} as AudioBuffer);

    // Second play succeeds (retry works)
    sounds.play('bell');
    await vi.waitFor(() => expect(mockFetch).toHaveBeenCalled());
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  test('failed decode does not throw and allows retry', async () => {
    mockAssetUrl.mockReturnValue('/assets/bell-abc123.ogg');
    mockFetch.mockResolvedValue({
      arrayBuffer: async () => new ArrayBuffer(100)
    });
    mockAudioContext.decodeAudioData.mockRejectedValueOnce(new Error('Unable to decode audio data'));

    const sounds = createSounds(mockTheme, mockCanvas);

    // First play fails silently
    sounds.play('bell');
    await vi.waitFor(() => expect(mockAudioContext.decodeAudioData).toHaveBeenCalled());

    // Reset and configure success
    mockAudioContext.decodeAudioData.mockClear();
    mockAudioContext.decodeAudioData.mockResolvedValue({} as AudioBuffer);

    // Second play succeeds (retry works)
    sounds.play('bell');
    await vi.waitFor(() => expect(mockAudioContext.decodeAudioData).toHaveBeenCalled());
    expect(mockAudioContext.decodeAudioData).toHaveBeenCalledTimes(1);
  });
});
