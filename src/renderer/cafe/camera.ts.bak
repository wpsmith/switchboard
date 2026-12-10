import type { Camera } from './theme';

export interface Room {
  min: { x: number; z: number };
  max: { x: number; z: number };
}

export interface CameraGoal {
  target: { x: number; z: number };
  frame: { w: number; h: number };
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

  const yawRad = (cam.yaw * Math.PI) / 180;
  const right = { x: Math.cos(yawRad), z: -Math.sin(yawRad) };
  const forward = { x: -Math.sin(yawRad), z: -Math.cos(yawRad) };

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

  const halfFrame = { w: fitted.w / 2, h: fitted.h / 2 };
  const roomW = room.max.x - room.min.x;
  const roomH = room.max.z - room.min.z;

  if (halfFrame.w >= roomW / 2) {
    target.x = (room.min.x + room.max.x) / 2;
  } else {
    if (target.x - halfFrame.w < room.min.x) {
      target.x = room.min.x + halfFrame.w;
    }
    if (target.x + halfFrame.w > room.max.x) {
      target.x = room.max.x - halfFrame.w;
    }
  }

  if (halfFrame.h >= roomH / 2) {
    target.z = (room.min.z + room.max.z) / 2;
  } else {
    if (target.z - halfFrame.h < room.min.z) {
      target.z = room.min.z + halfFrame.h;
    }
    if (target.z + halfFrame.h > room.max.z) {
      target.z = room.max.z - halfFrame.h;
    }
  }

  return { target, frame: fitted };
}
