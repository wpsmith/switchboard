// The lightingFor function: dark mode lighting overlay (R25, DA13).

import { describe, test, expect } from 'vitest';
import { lightingFor } from '../../../src/renderer/cafe/lighting.ts';
import { themeFor } from '../../../src/renderer/cafe/themes.ts';

const T = themeFor('corner-cafe');

describe('lightingFor', () => {
  test('dark replaces what it names and keeps the rest', () => {
    const l = lightingFor(T.lighting, true);
    // Dark should overlay ambient from the dark sub-object
    expect(l.ambient).toEqual(T.lighting.dark!.ambient);
    // But blobShadows should stay from the base
    expect(l.blobShadows).toBe(T.lighting.blobShadows);
  });

  test('light ignores dark', () => {
    const l = lightingFor(T.lighting, false);
    // Should return base lighting without the dark property
    const { dark, ...expected } = T.lighting;
    expect(l).toEqual(expected);
  });

  test('DA13: Corner Café\'s dark lamps are #ffb066 at 2.6 and its street lamp #ffd28a at 2.2; light has 0.25 and 0', () => {
    const light = lightingFor(T.lighting, false);
    const dark = lightingFor(T.lighting, true);

    // Light mode: lamps at 0.25, street lamp at 0
    expect(light.lamps).toBeDefined();
    const lightInnerLamps = light.lamps!.slice(0, 4);
    const lightStreetLamp = light.lamps![4];

    for (const lamp of lightInnerLamps) {
      expect(lamp.intensity).toBe(0.25);
      expect(lamp.color).toBe('#ffb066');
    }
    expect(lightStreetLamp.intensity).toBe(0);
    expect(lightStreetLamp.color).toBe('#ffd28a');

    // Dark mode: lamps at 2.6, street lamp at 2.2
    expect(dark.lamps).toBeDefined();
    const darkInnerLamps = dark.lamps!.slice(0, 4);
    const darkStreetLamp = dark.lamps![4];

    for (const lamp of darkInnerLamps) {
      expect(lamp.intensity).toBe(2.6);
      expect(lamp.color).toBe('#ffb066');
    }
    expect(darkStreetLamp.intensity).toBe(2.2);
    expect(darkStreetLamp.color).toBe('#ffd28a');
  });
});
