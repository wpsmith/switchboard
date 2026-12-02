// What Setup downloads at a fixed version (setup spec 3.1): pins.json ships inside the app, so a new tmux comes only
// with a Switchboard release that bumps it. Generic: whatever fetches it, the file must match the pin.
import raw from './pins.json';
import { allowed } from './fetch';

export interface Pin {
  version: string;
  url: string;
  sha256: string;
  /** Bytes, exactly; a download is refused past it. */
  size: number;
  /** The oldest macOS major version it runs on. */
  minMacos: number;
}

/** `p` if it's a valid pin: an https URL on the download list, a 64-hex sha256, a size, a plain version. */
export function checkPin(p: unknown): Pin {
  const v = (p ?? {}) as Record<string, unknown>;
  const ok = typeof v.url === 'string' && v.url.startsWith('https://') && allowed(v.url)
    && typeof v.sha256 === 'string' && /^[0-9a-f]{64}$/.test(v.sha256)
    && Number.isSafeInteger(v.size) && (v.size as number) > 0
    && typeof v.version === 'string' && /^[\w.-]+$/.test(v.version)
    && Number.isSafeInteger(v.minMacos);
  if (!ok) throw new Error(`Not a valid pin: ${JSON.stringify(p)}`);
  return { version: v.version, url: v.url, sha256: v.sha256, size: v.size, minMacos: v.minMacos } as Pin;
}

export const PINS: { tmux: Pin } = { tmux: checkPin(raw.tmux) };
