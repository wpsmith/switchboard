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

export function cameraGoal(
  player: { x: number; z: number },
  current: { x: number; z: number } | null,
  room: Room,
  cam: Camera,
  aspect: number,
  whole: boolean
): CameraGoal {
  if (whole) {
    return {
      target: { x: cam.target.x, z: cam.target.z },
      frame: fitFrame(cam.frame, aspect)
    };
  }

  const fitted = fitFrame(cam.follow.frame, aspect);
  const deadZone = { w: fitted.w * cam.follow.deadZone, h: fitted.h * cam.follow.deadZone };
  const halfDz = { w: deadZone.w / 2, h: deadZone.h / 2 };

  const { right, forward } = cameraAxes(cam.yaw);

  let target: { x: number; z: number };

  if (current === null) {
    target = { x: player.x, z: player.z };
  } else {
    const offset = { x: player.x - current.x, z: player.z - current.z };
    const offsetRight = offset.x * right.x + offset.z * right.z;
    const offsetFwd = offset.x * forward.x + offset.z * forward.z;

    if (Math.abs(offsetRight) <= halfDz.w && Math.abs(offsetFwd) <= halfDz.h) {
      target = { x: current.x, z: current.z };
    } else {
      let newRight = offsetRight;
      let newFwd = offsetFwd;

      if (Math.abs(offsetRight) > halfDz.w) {
        newRight = offsetRight > 0 ? halfDz.w : -halfDz.w;
      }
      if (Math.abs(offsetFwd) > halfDz.h) {
        newFwd = offsetFwd > 0 ? halfDz.h : -halfDz.h;
      }

      target = {
        x: player.x - (right.x * newRight + forward.x * newFwd),
        z: player.z - (right.z * newRight + forward.z * newFwd)
      };
    }
  }

  // Clamp target to keep all view frame corners inside room bounds
  // The view frame is axis-aligned in camera space but rotated in world space
  const halfFrame = { w: fitted.w / 2, h: fitted.h / 2 };

  // For each of the four frame corners (in camera space), compute the constraint on target
  // Corner at camera-space offset (signW * halfW, signH * halfH) becomes world offset:
  //   (signW * halfW * right + signH * halfH * forward)
  // So world corner = target + that offset
  // Constraint: room.min <= target + offset <= room.max
  // => room.min - offset <= target <= room.max - offset

  const eps = 1e-4; // Epsilon for floating point tolerance
  let minX = -Infinity, maxX = Infinity, minZ = -Infinity, maxZ = Infinity;

  for (const signW of [-1, 1]) {
    for (const signH of [-1, 1]) {
      const offsetX = signW * halfFrame.w * right.x + signH * halfFrame.h * forward.x;
      const offsetZ = signW * halfFrame.w * right.z + signH * halfFrame.h * forward.z;

      // This corner must satisfy: room.min <= target + offset <= room.max
      // Add epsilon to tighten bounds slightly to avoid floating point errors
      minX = Math.max(minX, room.min.x - offsetX + eps);
      maxX = Math.min(maxX, room.max.x - offsetX - eps);
      minZ = Math.max(minZ, room.min.z - offsetZ + eps);
      maxZ = Math.min(maxZ, room.max.z - offsetZ - eps);
    }
  }

  // Clamp target to the feasible region
  // If no feasible region exists (frame too big), center in the room
  if (minX > maxX) {
    target.x = (room.min.x + room.max.x) / 2;
  } else {
    target.x = Math.max(minX, Math.min(maxX, target.x));
  }

  if (minZ > maxZ) {
    target.z = (room.min.z + room.max.z) / 2;
  } else {
    target.z = Math.max(minZ, Math.min(maxZ, target.z));
  }

  return { target, frame: fitted };
}
