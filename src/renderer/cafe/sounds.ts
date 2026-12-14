// Sounds for the Café (spec §5.13): door, bell, thanks and dialogue blip, with the soundGate.
import type { CafeCanvas } from './scene';
import type { CafeTheme } from './theme';
import { assetUrl } from './themes';
import type { Move } from './moves';

export type SoundName = 'door' | 'bell' | 'thanks' | 'blip';

export interface SoundGateInput {
  on: boolean;
  /** The Café is the view on screen with nothing over it: no Settings modal, dialog or palette. */
  shown: boolean;
  focused: boolean;
  visible: boolean;
  now: number;
  last: number;
  move?: string;
}

/**
 * Pure: true only when on && shown && focused && visible, at most one every 2s, never for move 'place'.
 */
export function soundGate(o: SoundGateInput): boolean {
  if (!o.on || !o.shown || !o.focused || !o.visible) return false;
  if (o.move === 'place') return false;
  if (o.now - o.last < 2000) return false;
  return true;
}

/** The sound a move makes (5.13): door as someone comes in or goes out, thanks on a thank, bell as someone joins the line
 *  (not as the line moves up). Null for the rest (place, fade, a walk inside), which mustn't use up the 2 s throttle. */
export function soundOf(m: Move, joinsLine: boolean): SoundName | null {
  if (m.kind === 'thank') return 'thanks';
  if (m.kind === 'enter' || m.kind === 'exit' || (m.kind === 'walk' && m.via.length)) return 'door';
  return m.kind === 'walk' && joinsLine ? 'bell' : null;
}

export interface Sounds {
  play(name: SoundName): void;
  dispose(): void;
}

/**
 * Creates the sound system: one AudioContext created on first play after a user gesture,
 * each file decoded once per visit, every play pushed to canvas.cafeSounds. `audible` is asked again as a file's load
 * resolves: one that resolves after leaving the Café, or with something over it, plays nothing.
 */
export function createSounds(theme: CafeTheme, canvas: CafeCanvas, audible: () => boolean): Sounds {
  let context: AudioContext | null = null, gone = false;
  const buffers = new Map<SoundName, AudioBuffer>();
  const loading = new Map<SoundName, Promise<AudioBuffer | null>>();

  async function getBuffer(name: SoundName): Promise<AudioBuffer | null> {
    // Return cached buffer if we have it
    if (buffers.has(name)) return buffers.get(name)!;

    // Return in-flight promise if loading
    if (loading.has(name)) return loading.get(name)!;

    // Check if theme has this sound
    const path = theme.sounds?.[name];
    if (!path) return null;

    // Start loading
    const promise = (async () => {
      try {
        const url = assetUrl(theme, path);
        const response = await fetch(url);
        const arrayBuffer = await response.arrayBuffer();
        if (gone) return null; // disposed meanwhile: no new AudioContext

        // Create context if needed (first sound after user gesture)
        if (!context) {
          context = new AudioContext();
        }

        const audioBuffer = await context.decodeAudioData(arrayBuffer);
        buffers.set(name, audioBuffer);
        canvas.cafeSoundsDecoded = (canvas.cafeSoundsDecoded || 0) + 1;
        loading.delete(name);
        return audioBuffer;
      } catch (err) {
        // Failed load: drop from in-flight and stay silent (sounds are optional)
        loading.delete(name);
        console.warn(`Failed to load sound ${name}:`, err);
        return null;
      }
    })();

    loading.set(name, promise);
    return promise;
  }

  return {
    play(name: SoundName): void {
      // Record to canvas for e2e testing
      canvas.cafeSounds.push(name);

      // Play the sound
      void getBuffer(name).then(buffer => {
        if (!buffer || !context || gone || !audible()) return;

        const source = context.createBufferSource();
        source.buffer = buffer;

        const gain = context.createGain();
        gain.gain.value = 0.5;

        source.connect(gain);
        gain.connect(context.destination);
        source.start(0);
      });
    },

    dispose(): void {
      gone = true;
      if (context) {
        void context.close();
        context = null;
      }
      buffers.clear();
      loading.clear();
    }
  };
}
