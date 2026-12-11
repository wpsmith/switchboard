import type { Dir } from './theme';

export type ScreenDir = 'up' | 'down' | 'left' | 'right';
export type KeyAction = { walk: Dir } | { talk: true } | { quests: true } | { you: true } | null;

/** Returns the camera's screen axes on the floor at the given yaw (degrees): forward points away from camera, right points to the right. */
export function cameraAxes(yaw: number): { forward: { x: number; z: number }; right: { x: number; z: number } } {
  const rad = (yaw * Math.PI) / 180;
  return {
    forward: { x: -Math.sin(rad), z: -Math.cos(rad) },
    right: { x: Math.cos(rad), z: -Math.sin(rad) }
  };
}

/** Maps each screen direction to the nearest grid direction at the given camera yaw (degrees). Ties go clockwise. */
export function screenDirs(yaw: number): Record<ScreenDir, Dir> {
  const { forward: fwd, right } = cameraAxes(yaw);

  return {
    up: nearest(fwd),
    down: nearest({ x: -fwd.x, z: -fwd.z }),
    left: nearest({ x: -right.x, z: -right.z }),
    right: nearest(right)
  };
}

/** Returns the grid direction nearest to the given vector. Ties go clockwise (N → E → S → W). */
export function nearest(v: { x: number; z: number }): Dir {
  const abs = { x: Math.abs(v.x), z: Math.abs(v.z) };
  const eps = 1e-9;
  if (abs.x > abs.z + eps) return v.x > 0 ? 'east' : 'west';
  if (abs.z > abs.x + eps) return v.z > 0 ? 'south' : 'north';
  // Tie: clockwise N → E → S → W. Check quadrant: NE→E, SE→S, SW→W, NW→N
  if (v.x > 0 && v.z < 0) return 'east';   // NE
  if (v.x > 0 && v.z > 0) return 'south';  // SE
  if (v.x < 0 && v.z > 0) return 'west';   // SW
  return 'north';                           // NW (or exact zero)
}

/** Maps a keyboard event to a game action. Returns null if the key is not mapped or should be ignored. */
export function mapKey(
  e: { key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; isComposing: boolean; target: EventTarget | null },
  ctx: { map: EventTarget; typing: boolean; points?: boolean },
  dirs: Record<ScreenDir, Dir>
): KeyAction {
  if (e.metaKey || e.ctrlKey || e.altKey) return null;
  if (e.isComposing) return null;
  if (e.target !== ctx.map) return null;
  if (ctx.typing) return null;

  switch (e.code) {
    case 'ArrowUp':
    case 'KeyW':
      return { walk: dirs.up };
    case 'ArrowDown':
    case 'KeyS':
      return { walk: dirs.down };
    case 'ArrowLeft':
    case 'KeyA':
      return { walk: dirs.left };
    case 'ArrowRight':
    case 'KeyD':
      return { walk: dirs.right };
    case 'Space':
    case 'Enter':
      return { talk: true };
    case 'KeyQ':
      return { quests: true };
    case 'KeyY':
      return ctx.points ? { you: true } : null;
    default:
      return null;
  }
}
