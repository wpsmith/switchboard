// The Café's scene (spec 5.12): one renderer, the theme's set, lit and framed, rendered only when asked.
// Ported from the approved design's buildSet, applyLights and fitCamera (docs/designs/cafe/cafe-scene.js:176-218,
// :255-323), without its shadow map (D7) or free-running loop (D10).
import {
  Box3, BoxGeometry, Color, CylinderGeometry, DirectionalLight, DoubleSide, Group, HemisphereLight, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  OrthographicCamera, Plane, PlaneGeometry, PointLight, Raycaster, RingGeometry, Scene, Vector2, Vector3, WebGLRenderer, type Material, type Object3D
} from 'three';
import { countRenderer, type AssetCache } from './assets';
import { fitFrame, playerRing, type CameraGoal } from './camera';
import { cellAt, cellCentre } from './nav';
import type { CafeTheme, Cell, Lighting, Nav, Placement, Rig, RigHost } from './theme';

export type CafeCanvas = HTMLCanvasElement & {
  cafeFrames: number;
  /** `ring`: the player ring's world position (DA10), tracking data-player-cell; null before the player is placed. */
  cafeInfo: { calls: number; triangles: number; textures: number; ring: { x: number; z: number } | null };
  cafeTimers: number;
  cafeMoves: { id: string; kind: string }[];
  cafeSounds: string[];
  /** The rigs in the scene: the agents and you. */
  cafeRigs: number;
  /** Rigs ever added this visit: a rebuilt character (a new look) adds one. */
  cafeBuilt: number;
  /** Settled (P1): nothing loading through load(), no frame asked for, no rig or stepper moving, no later() pending. Still from here until something changes. */
  cafeSettled: boolean;
  /** The CPU time (ms) of the last ≤ 300 frames: rig updates, the camera, steppers, render submission and the overlay sync (P3). */
  cafeFrameMs: number[];
};

export interface CafeScene {
  canvas: CafeCanvas;
  host: RigHost;
  /** Adds a character (a rig with an `object`, as threeRig's), replacing any under the same id, and renders. */
  addRig(id: string, rig: Rig): void;
  /** Destroys and removes a character, and renders. */
  removeRig(id: string): void;
  wake(): void;
  /** A stepper (the player, say): called with dt each frame, it returns true while it still moves. Returns its remover. */
  onFrame(fn: (dt: number) => boolean): () => void;
  /** The player's live world position (5.14, DA10): host.player() returns it, the ring sits there, cafeInfo.ring reports it. */
  setPlayer(at: { x: number; z: number }): void;
  /** The nav cell under a client point, by raycasting the floor plane only (5.8); null when the ray misses the grid. */
  floorCell(clientX: number, clientY: number): Cell | null;
  /** The camera's current eased target, for cameraGoal's dead zone. */
  viewTarget(): { x: number; z: number };
  /** The camera's current eased frame (world metres), so a test can see follow↔whole flip the zoom. */
  viewFrame(): { w: number; h: number };
  /** The pane's current aspect ratio (width / height), for fitFrame. */
  viewAspect(): number;
  /** Eases the camera to `goal` (critically damped, within 1% in `settle` s), or jumps there with animate: false or reduced motion. */
  setCamera(goal: CameraGoal, o: { animate: boolean; settle: number }): void;
  /** The Café's only timer: counted in cafeTimers; pausing and dispose() clear it, and none starts while hidden. */
  later(fn: () => void, ms: number): void;
  /** Called when the window hides, after the frame is cancelled: the typing text finishes, sounds stop, held keys drop. */
  onHide(fn: () => void): () => void;
  /** Holds cafeSettled false until `p` and what it chains (a character's addRig, say) are done. */
  load<T>(p: Promise<T>): Promise<T>;
  resize(): void;
  dispose(): void;
}

const D2R = Math.PI / 180;
// The design's lamp falloff (cafe-scene.js:189): the theme gives each lamp's place, colour and intensity only.
const LAMP_DISTANCE = 4.2, LAMP_DECAY = 1.6;


/** The light set, with `dark`'s overrides over it (DA13). */
const lightingFor = (l: Lighting, dark: boolean): Omit<Lighting, 'dark'> => (dark ? { ...l, ...l.dark } : l);

/**
 * One step of a critically damped ease of `s.x` towards `goal`, exact for any dt, so it never overshoots: within 1% of
 * the way after `settle` s. At the goal (1 mm, 1 cm/s) it snaps there and returns false, so the loop can sleep.
 */
export function ease(s: { x: number; v: number }, goal: number, settle: number, dt: number): boolean {
  const w = 6.64 / settle, e = s.x - goal, k = Math.exp(-w * dt), j = (s.v + w * e) * dt;
  s.v = (s.v - w * j) * k;
  s.x = goal + (e + j) * k;
  if (Math.abs(s.x - goal) >= 1e-3 || Math.abs(s.v) >= 1e-2) return true;
  s.x = goal;
  s.v = 0;
  return false;
}

/**
 * Builds Corner Café's room into `canvas`, renders it once, and then renders only on wake() or a resize.
 * Throws when WebGL can't be had (the renderer throws, or the context is null), before anything is loaded.
 */
export async function createScene(
  el: HTMLCanvasElement, theme: CafeTheme, cache: AssetCache,
  o: {
    dark: boolean;
    /** After each render: the ids of the rigs that moved, or null when the camera did and every overlay moves. */
    onDrawn?(moved: ReadonlySet<string> | null): void;
    /** The WebGL context was lost, came back, or stayed away 2 s (5.12): the scene is still, and is disposed after 'gone'. */
    onContext?(state: 'lost' | 'restored' | 'gone'): void;
  }
): Promise<CafeScene> {
  const canvas = Object.assign(el, { cafeFrames: 0, cafeInfo: { calls: 0, triangles: 0, textures: 0, ring: null }, cafeTimers: 0, cafeMoves: [], cafeSounds: [], cafeRigs: 0, cafeBuilt: 0, cafeSettled: false, cafeFrameMs: [] }) as CafeCanvas;
  const renderer = new WebGLRenderer({ canvas, antialias: true });
  countRenderer(1);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const stage = canvas.parentElement!;
  const scene = new Scene();
  scene.background = new Color(theme.scene.background[o.dark ? 'dark' : 'light']); // the stage gradient's middle (DA13)
  const own: { geometry: { dispose(): void }; material: Material }[] = [];
  const rigs = new Map<string, Rig>();
  let raf = 0, last = 0, ready = false, gone = false, size = '', loading = 0, aspect = 1;
  let hidden = document.visibilityState === 'hidden', lost = false, all = true, breakAt = 0;
  const steppers = new Set<(dt: number) => boolean>(), onHides = new Set<() => void>(), timers = new Set<number>();
  /** Each rig's cell when its overlay was last placed: one that changed (a new pose, a jump) is placed again. */
  const placed = new WeakMap<Rig, string>();
  const settle = () => (canvas.cafeSettled = ready && !gone && !raf && !loading && !timers.size);

  // Lights (cafe-scene.js:185-198): the hemisphere, the sun from `dir`, and the lamps
  const L = lightingFor(theme.lighting, o.dark);
  const c = theme.camera, target = new Vector3(c.target.x, c.target.y, c.target.z);
  scene.add(new HemisphereLight(L.ambient.color, L.ambient.ground ?? L.ambient.color, L.ambient.intensity));
  const sun = new DirectionalLight(L.sun.color, L.sun.intensity);
  sun.position.copy(target).addScaledVector(new Vector3(L.sun.dir.x, L.sun.dir.y, L.sun.dir.z), 12);
  sun.target.position.copy(target);
  scene.add(sun, sun.target);
  for (const p of L.lamps ?? []) {
    const lamp = new PointLight(p.color, p.intensity, LAMP_DISTANCE, LAMP_DECAY);
    lamp.position.set(p.pos.x, p.pos.y, p.pos.z);
    scene.add(lamp);
  }

  // The camera (spec 4.2, cafe-scene.js:202-224): orthographic from yaw and pitch, the whole frame fitted to the pane
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
  const yaw = c.yaw * D2R, pitch = c.pitch * D2R;
  const back = new Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)).multiplyScalar(30);
  camera.position.copy(target).add(back);
  camera.lookAt(target);
  // Where the camera is and where it's going (5.15): its target's x and z and its frame, each eased on its own
  let goal: CameraGoal = { target: { x: c.target.x, z: c.target.z }, frame: c.frame }, settleIn = 0.3, easing = false;
  const cam = { x: { x: goal.target.x, v: 0 }, z: { x: goal.target.z, v: 0 }, w: { x: goal.frame.w, v: 0 }, h: { x: goal.frame.h, v: 0 } };

  // The player ring (DA10): a flat teal disc under the player's feet. `playerAt` is the player's live world position
  // (host.player, 5.14), set by setPlayer each step; null means the player hasn't been placed, so cafeInfo.ring is null.
  let playerAt: { x: number; z: number } | null = null;
  const rspec = playerRing();
  const ringGeo = new RingGeometry(rspec.inner, rspec.outer, 32);
  const ringMat = new MeshBasicMaterial({ color: rspec.color, transparent: true, opacity: rspec.opacity, depthWrite: false, side: DoubleSide });
  const ring = new Mesh(ringGeo, ringMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.02;
  ring.visible = false;
  own.push({ geometry: ringGeo, material: ringMat });
  scene.add(ring);
  // The floor raycast (5.8): one plane, no skinned meshes, so a click is one cheap intersection.
  const raycaster = new Raycaster();
  const floorPlane = new Plane(new Vector3(0, 1, 0), 0);
  /** Puts the camera where `cam` says, its frame fitted to the pane. Only the position moves: yaw and pitch never change. */
  const aim = () => {
    camera.position.set(cam.x.x, c.target.y, cam.z.x).add(back);
    const f = fitFrame({ w: cam.w.x, h: cam.h.x }, aspect);
    Object.assign(camera, { left: -f.w / 2, right: f.w / 2, top: f.h / 2, bottom: -f.h / 2 });
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    all = true;
  };
  const jump = () => {
    for (const [k, to] of [['x', goal.target.x], ['z', goal.target.z], ['w', goal.frame.w], ['h', goal.frame.h]] as const) cam[k] = { x: to, v: 0 };
    easing = false;
    aim();
  };
  const step = (dt: number) => {
    const moving = [ease(cam.x, goal.target.x, settleIn, dt), ease(cam.z, goal.target.z, settleIn, dt), ease(cam.w, goal.frame.w, settleIn, dt), ease(cam.h, goal.frame.h, settleIn, dt)];
    aim();
    return moving.includes(true);
  };

  // One render per wake (5.12): only awake rigs, a moving camera and the steppers are stepped, and another frame is
  // asked for only while one of them still moves
  const frame = (t: number) => {
    raf = 0;
    const t0 = performance.now();
    const dt = last ? Math.min((t - last) / 1000, 0.1) : 0;
    let more = false;
    const moved = new Set<string>();
    for (const [id, r] of rigs) {
      if (r.awake()) {
        r.update(dt);
        moved.add(id);
        more ||= r.awake();
      }
      const at = `${r.cell.x},${r.cell.z}`;
      if (placed.get(r) !== at) {
        placed.set(r, at);
        moved.add(id);
      }
    }
    if (easing) more = (easing = step(dt)) || more;
    for (const s of [...steppers]) more = s(dt) || more;
    renderer.render(scene, camera);
    canvas.cafeFrames++;
    canvas.cafeInfo = { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, textures: renderer.info.memory.textures, ring: playerAt };
    o.onDrawn?.(all ? null : moved);
    // P3: the whole frame's CPU cost, overlay sync included; keep the last 300 so a run can read the p95
    const ms = canvas.cafeFrameMs;
    ms.push(performance.now() - t0);
    if (ms.length > 300) ms.shift();
    all = false;
    last = more ? t : 0;
    if (more) wake();
    settle();
  };
  const wake = () => {
    if (!raf && ready && !gone && !hidden && !lost) raf = requestAnimationFrame(frame);
    settle();
  };
  const stop = () => {
    cancelAnimationFrame(raf);
    raf = 0;
    last = 0;
  };

  const count = () => {
    canvas.cafeTimers = timers.size;
    settle();
  };
  const later = (fn: () => void, ms: number): number => {
    if (gone || hidden) return 0;
    const id = window.setTimeout(() => {
      timers.delete(id);
      count();
      fn();
    }, ms);
    timers.add(id);
    count();
    return id;
  };
  const unlater = (id: number) => {
    clearTimeout(id);
    timers.delete(id);
    count();
  };
  const finishAll = () => {
    for (const r of rigs.values()) r.finish();
    if (easing) jump();
  };

  // Paused when hidden (5.12, P4): no frame and no timer; shown again, everything is where it's going, in one frame
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') {
      if (hidden) return;
      hidden = true;
      stop();
      for (const id of [...timers]) unlater(id);
      for (const fn of [...onHides]) fn();
    } else if (hidden) {
      hidden = false;
      finishAll();
      all = true;
      if (lost) breakAt = later(gave, 2000);
      else wake();
    }
    settle();
  };
  /** On blur, walks finish (5.12): what was moving jumps to its end, and is drawn there. */
  const onBlur = () => {
    let any = false;
    for (const r of rigs.values()) {
      if (!r.awake()) continue;
      r.finish();
      any = true;
    }
    if (any) wake();
  };
  // Context loss (5.12): still, with the break notice, until the context is back; after 2 s without it, the no-WebGL
  // notice. three's own listener keeps the context restorable (preventDefault) and rebuilds its GL state when it's back.
  const gave = () => lost && o.onContext?.('gone');
  const onLost = () => {
    lost = true;
    stop();
    o.onContext?.('lost');
    breakAt = later(gave, 2000);
    settle();
  };
  const onRestored = () => {
    lost = false;
    unlater(breakAt);
    o.onContext?.('restored');
    all = true;
    wake();
  };
  const load = <T>(p: Promise<T>) => {
    loading++;
    settle();
    return p.finally(() => {
      loading--;
      settle();
    });
  };
  const resize = () => {
    const r = stage.getBoundingClientRect();
    if (!ready || gone || !r.width || !r.height || size === `${r.width}x${r.height}`) return; // the same size: nothing to draw
    size = `${r.width}x${r.height}`;
    renderer.setSize(r.width, r.height, false);
    aspect = r.width / r.height;
    aim();
    wake();
  };
  const ro = new ResizeObserver(resize);
  const dispose = () => {
    if (gone) return;
    gone = true;
    canvas.cafeSettled = false;
    stop();
    for (const id of [...timers]) unlater(id);
    steppers.clear();
    onHides.clear();
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('blur', onBlur);
    canvas.removeEventListener('webglcontextlost', onLost);
    canvas.removeEventListener('webglcontextrestored', onRestored);
    ro.disconnect();
    for (const r of rigs.values()) r.destroy();
    rigs.clear();
    cache.dispose();
    for (const m of own) {
      m.geometry.dispose();
      m.material.dispose();
    }
    renderer.dispose();
    if (!lost) renderer.forceContextLoss(); // the GPU context goes now, not at garbage collection (M2)
    countRenderer(-1);
  };

  try {
    // The street, kerbs, trees and lamp posts (ruling 1, cafe-scene.js:283-303)
    for (const s of theme.scene.shapes ?? []) {
      const geometry = s.kind === 'box' ? new BoxGeometry(s.size.w, s.size.h, s.size.d ?? s.size.w) : new CylinderGeometry(s.size.w / 2, s.size.w / 2, s.size.h, 12);
      const m = new Mesh(geometry, new MeshStandardMaterial({ color: s.color, roughness: 0.95 }));
      m.position.set(s.position.x, s.position.y, s.position.z);
      m.rotation.y = (s.rotation?.y ?? 0) * D2R;
      own.push(m);
      scene.add(m);
    }
    const placed = await Promise.all(theme.scene.place.map((p) => cache.prop(p.model).then((obj) => put(p, obj, theme.nav), (e) => console.error(e))));
    for (const obj of placed) if (obj) scene.add(obj);
    const glass = L.glass && glassPlane(theme, L.glass);
    if (glass) {
      own.push(glass);
      scene.add(glass);
    }
  } catch (e) {
    dispose();
    throw e;
  }
  ready = true;
  ro.observe(stage);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('blur', onBlur);
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);
  resize();

  const host: RigHost = {
    world: (cell) => cellCentre(theme.nav, cell),
    project(x, y, z) {
      const v = new Vector3(x, y, z).project(camera), r = stage.getBoundingClientRect();
      return { x: ((v.x + 1) / 2) * r.width, y: ((1 - v.y) / 2) * r.height };
    },
    wake,
    reduced: () => matchMedia('(prefers-reduced-motion: reduce)').matches,
    player: () => playerAt ?? cellCentre(theme.nav, theme.spots.myTable.player)
  };
  const setPlayer = (at: { x: number; z: number }) => {
    playerAt = at;
    ring.position.set(at.x, 0.02, at.z);
    ring.visible = true;
    wake();
  };
  const floorCell = (clientX: number, clientY: number): Cell | null => {
    const r = stage.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    const ndc = new Vector2(((clientX - r.left) / r.width) * 2 - 1, -(((clientY - r.top) / r.height) * 2 - 1));
    raycaster.setFromCamera(ndc, camera);
    const hit = raycaster.ray.intersectPlane(floorPlane, new Vector3());
    if (!hit) return null;
    const c = cellAt(theme.nav, hit.x, hit.z);
    if (c.x < 0 || c.x >= theme.nav.cols || c.z < 0 || c.z >= theme.nav.rows) return null;
    return c;
  };
  const removeRig = (id: string) => {
    const r = rigs.get(id);
    if (!r) return;
    rigs.delete(id);
    r.destroy(); // takes its object out of the scene
    canvas.cafeRigs = rigs.size;
    wake();
  };
  const addRig = (id: string, rig: Rig) => {
    if (gone) return rig.destroy();
    removeRig(id);
    rigs.set(id, rig);
    const obj = (rig as Rig & { object?: Object3D }).object;
    if (obj) scene.add(obj);
    canvas.cafeRigs = rigs.size;
    canvas.cafeBuilt++;
    wake();
  };
  const onFrame = (fn: (dt: number) => boolean) => {
    steppers.add(fn);
    wake();
    return () => void steppers.delete(fn);
  };
  const setCamera = (g: CameraGoal, opt: { animate: boolean; settle: number }) => {
    goal = g;
    settleIn = opt.settle;
    if (!opt.animate || host.reduced()) jump();
    else easing = true;
    wake();
  };
  const onHide = (fn: () => void) => {
    onHides.add(fn);
    return () => void onHides.delete(fn);
  };
  return { canvas, host, addRig, removeRig, wake, onFrame, setCamera, later, onHide, load, resize, dispose, setPlayer, floorCell, viewTarget: () => ({ x: cam.x.x, z: cam.z.x }), viewFrame: () => ({ w: cam.w.x, h: cam.h.x }), viewAspect: () => aspect };
}

/**
 * Puts one placement in the world (cafe-scene.js:255-267). `at` (world metres) beats the cell's centre. By default
 * the model's footprint is centred there, standing on the floor, as the design's place() does; anchor 'origin' keeps
 * the kit's own corner origin there instead, as placeRaw() does for walls and floor tiles.
 */
export function put(p: Placement, obj: Object3D, nav: Nav): Object3D | null {
  if (!obj.children.length) return null; // the cache was disposed: nothing to place
  const at = p.at ?? cellCentre(nav, p.cell), s = p.scale ?? 1;
  let holder = obj;
  if (p.anchor !== 'origin') {
    const box = new Box3().setFromObject(obj), ctr = box.getCenter(new Vector3());
    obj.position.set(-ctr.x, -box.min.y, -ctr.z);
    holder = new Group().add(obj);
  }
  if (typeof s === 'number') holder.scale.setScalar(s);
  else holder.scale.set(...s);
  holder.rotation.y = p.rot * D2R;
  holder.position.set(at.x, p.y ?? 0, at.z);
  return holder;
}

/**
 * The theme's tinted pane over the window wall (lighting.glass), on top of the kit's own glass, which stays as it
 * is (cafe-scene.js:304-305). It spans the wallWindow placements, each a 1 m kit tile, at their height scale k.
 * ponytail: assumes the window wall faces the camera (rot 0), as Corner Café's does; a theme rule when one doesn't.
 */
export function glassPlane(theme: CafeTheme, glass: { color: string; opacity: number }): Mesh<PlaneGeometry, MeshBasicMaterial> | null {
  const wins = theme.scene.place.filter((p) => p.model === 'wallWindow' && p.at);
  if (!wins.length) return null;
  const xs = wins.map((p) => p.at!.x), x0 = Math.min(...xs), x1 = Math.max(...xs) + 1;
  const k = typeof wins[0].scale === 'number' ? wins[0].scale : wins[0].scale?.[1] ?? 1;
  const m = new Mesh(new PlaneGeometry(x1 - x0, 0.55 * k), new MeshBasicMaterial({ color: glass.color, transparent: true, opacity: glass.opacity, depthWrite: false }));
  m.position.set((x0 + x1) / 2, 0.66 * k, wins[0].at!.z - 0.03);
  return m;
}
