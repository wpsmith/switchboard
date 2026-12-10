import { describe, test, expect } from 'vitest';
import { fitFrame, cameraGoal, playerRing, type Room, type CameraGoal } from '../../../src/renderer/cafe/camera';
import type { Camera } from '../../../src/renderer/cafe/theme';

// `room` is ignored by the screen-space cameraGoal (the clamp bounds are the whole view's own rect); kept for callers.
const ROOM: Room = { min: { x: 0, z: 0 }, max: { x: 9, z: 7 } };

const CAM: Camera = {
  kind: 'orthographic',
  yaw: 27,
  pitch: 37,
  target: { x: 4.668, y: 0.368, z: 2.603 },
  frame: { w: 11.81, h: 6.81 },
  follow: { frame: { w: 9.2118, h: 5.3118 }, deadZone: 0.5 }
};

// The design's café extent (ruling N1): the footprint, walls and street strip.
const CAFE: Room = { min: { x: -0.15, z: -1.7 }, max: { x: 9.1, z: 6.15 } };

describe('cameraGoal follow pans (screen-space clamp)', () => {
  const rad = (27 * Math.PI) / 180;
  const right = { x: Math.cos(rad), z: -Math.sin(rad) }, forward = { x: -Math.sin(rad), z: -Math.cos(rad) };
  const screen = (p: { x: number; z: number }) => ({ u: p.x * right.x + p.z * right.z, v: p.x * forward.x + p.z * forward.z });

  test('the follow target pans with the player across the café (not pinned), the view staying inside the whole view', () => {
    // Walk the player across the room in z; its screen-v spans the room, so the follow must slide (not sit at centre).
    const zs = [-1, 0, 1, 2, 3, 4, 5];
    const vs = zs.map((z) => screen(cameraGoal({ x: 4.5, z }, CAFE, CAM, 16 / 9, false).target).v);
    // it MOVES monotonically with the player — the world-space clamp pinned it at centre (span 0) and fails here
    expect(Math.abs(vs[0] - vs[vs.length - 1])).toBeGreaterThan(0.5);
    for (let i = 1; i < vs.length; i++) expect(vs[i]).toBeLessThanOrEqual(vs[i - 1] + 1e-6);
    // every follow view's screen rect stays inside the whole view's screen rect (so its corners never show past the café)
    const whole = fitFrame(CAM.frame, 16 / 9), fit = fitFrame(CAM.follow.frame, 16 / 9), tc = screen(CAM.target);
    for (const z of zs) {
      const c = screen(cameraGoal({ x: 4.5, z }, CAFE, CAM, 16 / 9, false).target);
      expect(c.u + fit.w / 2).toBeLessThanOrEqual(tc.u + whole.w / 2 + 1e-6);
      expect(c.u - fit.w / 2).toBeGreaterThanOrEqual(tc.u - whole.w / 2 - 1e-6);
      expect(c.v + fit.h / 2).toBeLessThanOrEqual(tc.v + whole.h / 2 + 1e-6);
      expect(c.v - fit.h / 2).toBeGreaterThanOrEqual(tc.v - whole.h / 2 - 1e-6);
    }
  });
});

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
  const rad = (27 * Math.PI) / 180;
  const right = { x: Math.cos(rad), z: -Math.sin(rad) }, forward = { x: -Math.sin(rad), z: -Math.cos(rad) };
  const screen = (p: { x: number; z: number }) => ({ u: p.x * right.x + p.z * right.z, v: p.x * forward.x + p.z * forward.z });

  // Screen-space model (the design's applyCamera), replacing T3.3's world-space corner clamp. The old cases below were
  // rewritten: "no move inside the dead zone" / "leaving the dead zone …" — there is no dead zone; the follow now tracks
  // the player 1:1 inside the pan range (see "centres on the player …"). "clamped at the walls" / "yaw 27° offsets" /
  // "reviewer case" / "near min/max corner" expected centring-on-empty-feasible-region or world-AABB corner containment;
  // the new model clamps the follow rect inside the WHOLE view's screen rect, which is the real guarantee (corners never
  // show past the café). `current` was dropped from the signature.

  test('whole café returns camera.target and the fitted camera.frame', () => {
    // CAM.target = {4.668, 2.603}; fitFrame({11.81, 6.81}, 1.6): 1.734 > 1.6 → widen h = 11.81 / 1.6 = 7.38125
    expect(cameraGoal({ x: 1, z: 1 }, ROOM, CAM, 1.6, true)).toEqual({
      target: { x: 4.668, z: 2.603 },
      frame: { w: 11.81, h: 7.38125 }
    });
  });

  test('following tracks the player 1:1 inside the pan range, at the follow frame', () => {
    // A player at the whole-view centre maps to the follow centre; the frame is the 78% follow frame.
    const g = cameraGoal({ x: CAM.target.x, z: CAM.target.z }, ROOM, CAM, 16 / 9, false);
    expect(g.target.x).toBeCloseTo(CAM.target.x, 6);
    expect(g.target.z).toBeCloseTo(CAM.target.z, 6);
    expect(g.frame).toEqual(fitFrame(CAM.follow.frame, 16 / 9));
    // a small step along the screen's right axis moves the follow target the same amount (1:1 inside the range)
    const step = cameraGoal({ x: CAM.target.x + 0.2 * right.x, z: CAM.target.z + 0.2 * right.z }, ROOM, CAM, 16 / 9, false);
    expect(screen(step.target).u - screen(g.target).u).toBeCloseTo(0.2, 6);
  });

  test('following clamps the follow rect inside the whole view near an edge', () => {
    // Player far past the +u / +v corner: the follow centre stops flush with the whole rect's edge on each axis.
    const whole = fitFrame(CAM.frame, 16 / 9), fit = fitFrame(CAM.follow.frame, 16 / 9), c = screen(CAM.target);
    const s = screen(cameraGoal({ x: 100, z: -100 }, ROOM, CAM, 16 / 9, false).target);
    expect(s.u).toBeCloseTo(c.u + whole.w / 2 - fit.w / 2, 6);
    expect(s.v).toBeCloseTo(c.v + whole.h / 2 - fit.h / 2, 6);
    // and so the follow rect's screen corners stay inside the whole rect (never show past the café)
    expect(s.u + fit.w / 2).toBeLessThanOrEqual(c.u + whole.w / 2 + 1e-6);
    expect(s.v + fit.h / 2).toBeLessThanOrEqual(c.v + whole.h / 2 + 1e-6);
  });

  test('an axis whose follow extent is not smaller than the whole extent is centred', () => {
    // A follow frame equal to the whole frame can't pan: both axes stay at the whole-view centre for any player.
    const stuck: Camera = { ...CAM, follow: { frame: { ...CAM.frame }, deadZone: 0.5 } };
    const g = cameraGoal({ x: 100, z: -100 }, ROOM, stuck, 16 / 9, false);
    expect(g.target.x).toBeCloseTo(CAM.target.x, 6);
    expect(g.target.z).toBeCloseTo(CAM.target.z, 6);
  });
});
