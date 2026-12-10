import type { Camera } from './theme';
import { cameraAxes } from './keys';

export interface Room {
  min: { x: number; z: number };
  max: { x: number; z: number };
}

export interface CameraGoal {
  target: { x: number; z: number };
  frame: { w: number; h: number };
}

export interface PlayerRing {
  inner: number;
  outer: number;
  color: string;
  opacity: number;
}

/** DA10: the teal disc under the player's feet (inner/outer radii in metres), drawn by the scene. */
export function playerRing(): PlayerRing {
  return { inner: 0.2, outer: 0.26, color: '#0E7C74', opacity: 0.85 };
}

export function fitFrame(frame: { w: number; h: number }, aspect: number): { w: number; h: number } {
  const frameAspect = frame.w / frame.h;
  if (aspect > frameAspect) {
    return { w: frame.h * aspect, h: frame.h };
  }
  if (aspect < frameAspect) {
    return { w: frame.w, h: frame.w / aspect };
  }
  return { w: frame.w, h: frame.h };
}

/**
 * Where the camera looks and how much it shows (spec 5.15, DA2). Whole café returns the fixed `camera.frame`/`target`.
 * Following centres on the player, clamped in the camera's SCREEN space (the floor projection of its right/up axes, via
 * cameraAxes) so the follow rect slides inside the whole view's rect — per axis, independently. This is the design's
 * `applyCamera` model (docs/designs/cafe/cafe-scene.js), and it supersedes T3.3's world-space corner clamp, whose
 * feasible region went empty (and so pinned the camera to centre) whenever the rotated follow frame was larger than the
 * room in any axis — which it always is in the small corner-café. `room` is kept for the signature/callers; the clamp
 * bounds are the whole view's own rect, which by construction sits at the café bounds.
 */
export function cameraGoal(
  player: { x: number; z: number },
  room: Room,
  cam: Camera,
  aspect: number,
  whole: boolean
): CameraGoal {
  void room;
  if (whole) {
    return {
      target: { x: cam.target.x, z: cam.target.z },
      frame: fitFrame(cam.frame, aspect)
    };
  }

  const { right, forward } = cameraAxes(cam.yaw);
  // The camera's screen axes are orthonormal on the floor, so a floor point maps to screen (u, v) and back by dot/sum.
  const screen = (p: { x: number; z: number }) => ({ u: p.x * right.x + p.z * right.z, v: p.x * forward.x + p.z * forward.z });

  const whv = fitFrame(cam.frame, aspect); // the whole view's extent (the clamp bounds, = the café bounds)
  const fit = fitFrame(cam.follow.frame, aspect); // the follow view's extent (78% of the whole)
  const centre = screen({ x: cam.target.x, z: cam.target.z });
  const p = screen(player);

  // Slide the follow rect inside the whole rect on each axis; an axis the follow can't fit (>= whole) is centred.
  const slide = (c: number, mid: number, whole: number, follow: number): number => {
    const room = whole - follow; // the half-range the follow centre may travel from `mid`
    return room <= 0 ? mid : Math.max(mid - room, Math.min(mid + room, c));
  };
  const cu = slide(p.u, centre.u, whv.w / 2, fit.w / 2);
  const cv = slide(p.v, centre.v, whv.h / 2, fit.h / 2);

  return {
    target: { x: cu * right.x + cv * forward.x, z: cu * right.z + cv * forward.z },
    frame: fit
  };
}
