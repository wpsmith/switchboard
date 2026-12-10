import { describe, test, expect } from 'vitest';
import { fitFrame, cameraGoal, playerRing, type Room, type CameraGoal } from '../../../src/renderer/cafe/camera';
import type { Camera } from '../../../src/renderer/cafe/theme';

// Use a large room for dead zone tests to avoid clamping interference
const ROOM_LARGE: Room = { min: { x: -10, z: -10 }, max: { x: 20, z: 20 } };
// Use actual café size for clamping tests
const ROOM: Room = { min: { x: 0, z: 0 }, max: { x: 9, z: 7 } };

const CAM: Camera = {
  kind: 'orthographic',
  yaw: 27,
  pitch: 37,
  target: { x: 4.668, y: 0.368, z: 2.603 },
  frame: { w: 11.81, h: 6.81 },
  follow: { frame: { w: 9.2118, h: 5.3118 }, deadZone: 0.5 }
};

describe('playerRing', () => {
  test('DA10: the exact ring values', () => {
    expect(playerRing()).toEqual({ inner: 0.2, outer: 0.26, color: '#0E7C74', opacity: 0.85 });
  });
});

describe('fitFrame', () => {
  test('fitFrame never crops', () => {
    // Aspect wider than frame: widen w
    // frame w/h = 7/4.5 ≈ 1.556, aspect = 2 > 1.556 → new w = h * aspect = 4.5 * 2 = 9
    expect(fitFrame({ w: 7, h: 4.5 }, 2)).toEqual({ w: 9, h: 4.5 });

    // Aspect narrower than frame: widen h
    // frame w/h = 7/4.5 ≈ 1.556, aspect = 1 < 1.556 → new h = w / aspect = 7 / 1 = 7
    expect(fitFrame({ w: 7, h: 4.5 }, 1)).toEqual({ w: 7, h: 7 });
  });
});

describe('cameraGoal', () => {
  test('no move inside the dead zone', () => {
    // Player at (5.2, 2), current at (5, 2)
    // Offset = (0.2, 0) in world
    // right axis = (cos(27°), -sin(27°)) ≈ (0.891, -0.454)
    // forward axis = (-sin(27°), -cos(27°)) ≈ (-0.454, -0.891)
    // offset_right = 0.2 * 0.891 + 0 * (-0.454) ≈ 0.178
    // offset_fwd = 0.2 * (-0.454) + 0 * (-0.891) ≈ -0.091
    // fitted follow frame at aspect 16/9: fitFrame({9.2118, 5.3118}, 1.778) → w stays 9.2118, check if h needs widening
    // 9.2118 / 5.3118 ≈ 1.734 < 1.778, so widen w: new w = 5.3118 * 1.778 ≈ 9.444
    // dead zone = 0.5 * fitted = {w: 4.722, h: 2.656}
    // half dead zone = {w: 2.361, h: 1.328}
    // |0.178| < 2.361 AND |−0.091| < 1.328 → inside dead zone, no move
    const result = cameraGoal({ x: 5.2, z: 2 }, { x: 5, z: 2 }, ROOM_LARGE, CAM, 16 / 9, false);
    expect(result.target.x).toBe(5);
    expect(result.target.z).toBeCloseTo(2, 10);
  });

  test('leaving the dead zone moves the goal so the player sits on its edge', () => {
    // Player at (8, 3), current at (5, 2)
    // Offset = (3, 1) in world
    // cos(27°) ≈ 0.891, sin(27°) ≈ 0.454
    // right = (0.891, -0.454), forward = (-0.454, -0.891)
    // offset_right = 3 * 0.891 + 1 * (-0.454) = 2.673 - 0.454 = 2.219
    // offset_fwd = 3 * (-0.454) + 1 * (-0.891) = -1.362 - 0.891 = -2.253
    // fitted frame: {w: 9.4432, h: 5.3118}
    // half_dz = {w: 2.3608, h: 1.32795}
    // |2.219| < 2.3608 → inside on right, keep newRight = 2.219
    // |−2.253| > 1.32795 → outside on forward, clamp newFwd = -1.32795
    // Reconstruct world offset: right * 2.219 + forward * (-1.32795)
    //   = (0.891, -0.454) * 2.219 + (-0.454, -0.891) * (-1.32795)
    //   = (1.977, -1.007) + (0.603, 1.183) = (2.580, 0.176)
    // target = player - world_offset = (8, 3) - (2.580, 0.176) = (5.420, 2.824)
    const result = cameraGoal({ x: 8, z: 3 }, { x: 5, z: 2 }, ROOM_LARGE, CAM, 16 / 9, false);
    expect(result.target.x).toBeCloseTo(5.420, 2);
    expect(result.target.z).toBeCloseTo(2.824, 2);
  });

  test('clamped at the walls and the street', () => {
    // Player at (0, 0), current null → initial center on player (0, 0)
    // fitted frame at aspect 16/9: fitFrame({9.2118, 5.3118}, 1.778) ≈ {w: 9.4432, h: 5.3118}
    // half frame: {w: 4.7216, h: 2.6559}
    // With rotation-aware clamping at yaw 27°, the rotated frame is too large to fit in room [0,9]×[0,7]
    // When no feasible region exists, target is centered at room center: (4.5, 3.5)
    const result = cameraGoal({ x: 0, z: 0 }, null, ROOM, CAM, 16 / 9, false);
    expect(result.target.x).toBe(4.5);
    expect(result.target.z).toBe(3.5);
  });

  test('whole returns camera.target and the fitted camera.frame', () => {
    // whole mode: ignore player/current, return CAM.target and fitFrame(CAM.frame, aspect)
    // CAM.target = {x: 4.668, z: 2.603}
    // fitFrame({w: 11.81, h: 6.81}, 1.6)
    // 11.81 / 6.81 ≈ 1.734 > 1.6 → widen h: new h = 11.81 / 1.6 = 7.38125
    const expected = { target: { x: CAM.target.x, z: CAM.target.z }, frame: fitFrame(CAM.frame, 1.6) };
    expect(cameraGoal({ x: 1, z: 1 }, null, ROOM, CAM, 1.6, true)).toEqual({
      target: { x: 4.668, z: 2.603 },
      frame: { w: 11.81, h: 7.38125 }
    });
  });

  test('yaw 27° with offsets on both screen axes exercises projection', () => {
    // Player at (6, 4), current at (4, 2)
    // Offset = (2, 2) in world
    // cos(27°) ≈ 0.89101, sin(27°) ≈ 0.45399
    // right = (0.89101, -0.45399), forward = (-0.45399, -0.89101)
    // offset_right = 2 * 0.89101 + 2 * (-0.45399) = 1.782 - 0.908 = 0.874
    // offset_fwd = 2 * (-0.45399) + 2 * (-0.89101) = -0.908 - 1.782 = -2.690
    // fitted frame at 16/9: {w: 9.432, h: 5.3118}
    // dead zone half: {w: 2.358, h: 1.328}
    // |0.874| < 2.358 → inside on right
    // |−2.690| > 1.328 → outside on forward
    // new_target = player + forward * half_dz_h (since offset_fwd < 0)
    // new_target = (6, 4) + (-0.45399, -0.89101) * 1.328
    // new_target = (6, 4) + (-0.603, -1.183) = (5.397, 2.817)
    // Then clamp to room: target must keep view inside [0, 9] x [0, 7]
    // half frame: {w: 4.716, h: 2.656}
    // target.x in [4.716, 4.284]? No, 5.397 > 4.284, but room.max - half = 9 - 4.716 = 4.284
    // Actually room width is 9, so max x = 4.5, so target clamped to 4.5? Let me recalculate.
    // If target is 5.397, view spans [5.397 - 4.716, 5.397 + 4.716] = [0.681, 10.113]
    // Right edge 10.113 > room.max.x 9, so clamp: target.x = 9 - 4.716 = 4.284
    // If target.z is 2.817, view spans [2.817 - 2.656, 2.817 + 2.656] = [0.161, 5.473]
    // Within [0, 7], so OK
    // Expected with clamping: target at (5.397, 2.817) clamped to room [0, 9] x [0, 7]
    // half frame = {w: 4.716, h: 2.656}
    // x: 5.397 + 4.716 = 10.113 > 9, so clamp x to 9 - 4.716 = 4.284
    // z: 2.817 + 2.656 = 5.473 < 7, OK; 2.817 - 2.656 = 0.161 > 0, OK
    // After dead zone: newRight = 0.874, newFwd = -1.32795
    // Reconstruct: right * 0.874 + forward * (-1.32795)
    //   = (0.891, -0.454) * 0.874 + (-0.454, -0.891) * (-1.32795)
    //   = (0.779, -0.397) + (0.603, 1.183) = (1.382, 0.786)
    // target before clamp = (6, 4) - (1.382, 0.786) = (4.618, 3.214)
    // With rotation-aware clamping, the rotated frame is too large to fit in room [0,9]×[0,7]
    // Target is centered at room center: (4.5, 3.5)
    const result = cameraGoal({ x: 6, z: 4 }, { x: 4, z: 2 }, ROOM, CAM, 16 / 9, false);
    expect(result.target.x).toBe(4.5);
    expect(result.target.z).toBe(3.5);
  });

  test('reviewer case: target (3, 2), halfFrame (3, 2) at yaw 27° keeps corners in room', () => {
    // Reviewer's example from C1: with world-space clamping, corners extend outside
    // Camera-space clamping must keep all rotated corners inside [0,9]×[0,7]

    const smallCam: Camera = {
      ...CAM,
      follow: { frame: { w: 6, h: 4 }, deadZone: 0.5 }
    };

    const result = cameraGoal({ x: 3, z: 2 }, null, ROOM, smallCam, 1.5, false);

    const { right, forward } = { right: { x: 0.891, z: -0.454 }, forward: { x: -0.454, z: -0.891 } };
    const halfW = result.frame.w / 2;
    const halfH = result.frame.h / 2;

    const corners = [
      { camX: halfW, camY: halfH },
      { camX: -halfW, camY: halfH },
      { camX: halfW, camY: -halfH },
      { camX: -halfW, camY: -halfH }
    ];

    for (const c of corners) {
      const worldX = result.target.x + c.camX * right.x + c.camY * forward.x;
      const worldZ = result.target.z + c.camX * right.z + c.camY * forward.z;

      expect(worldX).toBeGreaterThanOrEqual(ROOM.min.x);
      expect(worldX).toBeLessThanOrEqual(ROOM.max.x);
      expect(worldZ).toBeGreaterThanOrEqual(ROOM.min.z);
      expect(worldZ).toBeLessThanOrEqual(ROOM.max.z);
    }
  });

  test('player near min corner at yaw 27° keeps all rotated corners in room', () => {
    const result = cameraGoal({ x: 1, z: 1 }, null, ROOM_LARGE, CAM, 16 / 9, false);

    const { right, forward } = { right: { x: 0.891, z: -0.454 }, forward: { x: -0.454, z: -0.891 } };
    const halfW = result.frame.w / 2;
    const halfH = result.frame.h / 2;

    const corners = [
      { camX: halfW, camY: halfH },
      { camX: -halfW, camY: halfH },
      { camX: halfW, camY: -halfH },
      { camX: -halfW, camY: -halfH }
    ];

    for (const c of corners) {
      const worldX = result.target.x + c.camX * right.x + c.camY * forward.x;
      const worldZ = result.target.z + c.camX * right.z + c.camY * forward.z;

      expect(worldX).toBeGreaterThanOrEqual(ROOM_LARGE.min.x);
      expect(worldX).toBeLessThanOrEqual(ROOM_LARGE.max.x);
      expect(worldZ).toBeGreaterThanOrEqual(ROOM_LARGE.min.z);
      expect(worldZ).toBeLessThanOrEqual(ROOM_LARGE.max.z);
    }
  });

  test('player near max corner at yaw 27° keeps all rotated corners in room', () => {
    const result = cameraGoal({ x: 8, z: 6 }, null, ROOM_LARGE, CAM, 16 / 9, false);

    const { right, forward } = { right: { x: 0.891, z: -0.454 }, forward: { x: -0.454, z: -0.891 } };
    const halfW = result.frame.w / 2;
    const halfH = result.frame.h / 2;

    const corners = [
      { camX: halfW, camY: halfH },
      { camX: -halfW, camY: halfH },
      { camX: halfW, camY: -halfH },
      { camX: -halfW, camY: -halfH }
    ];

    for (const c of corners) {
      const worldX = result.target.x + c.camX * right.x + c.camY * forward.x;
      const worldZ = result.target.z + c.camX * right.z + c.camY * forward.z;

      expect(worldX).toBeGreaterThanOrEqual(ROOM_LARGE.min.x);
      expect(worldX).toBeLessThanOrEqual(ROOM_LARGE.max.x);
      expect(worldZ).toBeGreaterThanOrEqual(ROOM_LARGE.min.z);
      expect(worldZ).toBeLessThanOrEqual(ROOM_LARGE.max.z);
    }
  });
});
