/** Dark mode lighting: overlay dark values onto the base (R25, DA13). */

import type { Lighting } from './theme.ts';

/**
 * Returns the effective lighting for the given mode.
 * When dark=true, overlays the `dark` sub-object's fields onto the base.
 * When dark=false, returns the base lighting without the `dark` property.
 */
export function lightingFor(l: Lighting, dark: boolean): Omit<Lighting, 'dark'> {
  const { dark: darkOverlay, ...base } = l;

  if (!dark || !darkOverlay) {
    return base;
  }

  // Overlay dark values onto base
  return {
    ...base,
    ...(darkOverlay.ambient && { ambient: darkOverlay.ambient }),
    ...(darkOverlay.sun && { sun: { ...base.sun, ...darkOverlay.sun } }),
    ...(darkOverlay.lamps && { lamps: darkOverlay.lamps }),
    ...(darkOverlay.glass && { glass: darkOverlay.glass }),
    ...(darkOverlay.blobShadows !== undefined && { blobShadows: darkOverlay.blobShadows })
  };
}
