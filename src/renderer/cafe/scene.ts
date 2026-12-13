// The Café's scene (spec 5.12): one renderer, the theme's set, lit and framed, rendered only when asked.
// Ported from the approved design's buildSet, applyLights and fitCamera (docs/designs/cafe/cafe-scene.js:176-218,
// :255-323), without its shadow map (D7) or free-running loop (D10).
import {
  Box3, BoxGeometry, BufferAttribute, CanvasTexture, Color, ConeGeometry, CylinderGeometry, DirectionalLight, DoubleSide, Group, HemisphereLight, IcosahedronGeometry, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, OrthographicCamera, Plane, PlaneGeometry, PointLight, Raycaster, RingGeometry, Scene, SphereGeometry, SRGBColorSpace, Vector2, Vector3, WebGLRenderer,
  type BufferGeometry, type Material, type Matrix4, type Object3D, type Texture
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { countRenderer, type AssetCache } from './assets';
import { fitFrame, playerRing, type CameraGoal } from './camera';
import { lightingFor } from './lighting';
import { cellAt, cellCentre } from './nav';
import type { CafeTheme, Copy, Cell, Lighting, Nav, Placement, Rig, RigHost, Shape } from './theme';

export type CafeCanvas = HTMLCanvasElement & {
  cafeFrames: number;
  /** `ring`: the player ring's world position (DA10), tracking data-player-cell; null before the player is placed. */
  cafeInfo: { calls: number; triangles: number; textures: number; ring: { x: number; z: number } | null };
  cafeTimers: number;
  cafeMoves: { id: string; kind: string }[];
  /** How many animatable moves (walk/enter/thank/exit) played at once rather than animating — i.e. reduced motion (A7) or a hidden window (5.12). A reorder's walks bump this under reduced motion. */
  cafeJumps: number;
  cafeSounds: string[];
  cafeSoundsDecoded?: number;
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
  const canvas = Object.assign(el, { cafeFrames: 0, cafeInfo: { calls: 0, triangles: 0, textures: 0, ring: null }, cafeTimers: 0, cafeMoves: [], cafeJumps: 0, cafeSounds: [], cafeRigs: 0, cafeBuilt: 0, cafeSettled: false, cafeFrameMs: [] }) as CafeCanvas;
  const renderer = new WebGLRenderer({ canvas, antialias: true });
  countRenderer(1);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const stage = canvas.parentElement!;
  const scene = new Scene();
  scene.background = new Color(theme.scene.background[o.dark ? 'dark' : 'light']); // the stage gradient's middle (DA13)
  const own: { geometry: { dispose(): void }; material: Material }[] = [];
  /** The merged static-room geometry and its cloned materials (P3): the scene owns and frees them; their maps are the cache's. */
  const roomGeoms: BufferGeometry[] = [], roomMats: Material[] = [];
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
  const hemi = new HemisphereLight(L.ambient.color, L.ambient.ground ?? L.ambient.color, L.ambient.intensity);
  scene.add(hemi);
  const sun = new DirectionalLight(L.sun.color, L.sun.intensity);
  sun.position.copy(target).addScaledVector(new Vector3(L.sun.dir.x, L.sun.dir.y, L.sun.dir.z), 12);
  sun.target.position.copy(target);
  scene.add(sun, sun.target);
  const lamps: PointLight[] = [];
  for (const p of L.lamps ?? []) {
    const lamp = new PointLight(p.color, p.intensity, LAMP_DISTANCE, LAMP_DECAY);
    lamp.position.set(p.pos.x, p.pos.y, p.pos.z);
    lamps.push(lamp);
    scene.add(lamp);
  }
  let glass: Mesh<PlaneGeometry, MeshBasicMaterial> | null = null;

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
    colorSchemeQuery.removeEventListener('change', onColorSchemeChange);
    ro.disconnect();
    for (const r of rigs.values()) r.destroy();
    rigs.clear();
    cache.dispose();
    for (const m of own) {
      m.geometry.dispose();
      (m.material as { map?: Texture | null }).map?.dispose(); // a sign's canvas texture is the scene's own
      m.material.dispose();
    }
    for (const g of roomGeoms) g.dispose(); // the merged static room (M2): the geometry is the scene's
    for (const m of roomMats) m.dispose(); // the cloned materials; their maps are the cache's, freed above
    renderer.dispose();
    if (!lost) renderer.forceContextLoss(); // the GPU context goes now, not at garbage collection (M2)
    countRenderer(-1);
  };

  try {
    // The street, kerbs, trees and lamp posts (ruling 1, cafe-scene.js:283-303), then the furniture — all static, so
    // merged by material into a handful of draws (P3) instead of ~234 individual meshes.
    const shapeMeshes: Mesh[] = [];
    for (const s of theme.scene.shapes ?? []) {
      const m = shapeMesh(s, theme.copy);
      m.position.set(s.position.x, s.position.y, s.position.z);
      m.rotation.y = (s.rotation?.y ?? 0) * D2R;
      // a sign keeps its own canvas texture, so it's drawn on its own rather than merged
      if (s.kind === 'sign') {
        own.push(m as Mesh<BufferGeometry, Material>);
        scene.add(m);
      } else shapeMeshes.push(m);
    }
    const placed = await Promise.all(theme.scene.place.map((p) => cache.prop(p.model).then((obj) => put(p, obj, theme.nav), (e) => console.error(e))));
    const staticRoots = [...shapeMeshes, ...placed.filter((o): o is Object3D => !!o)];
    const { merged, unmerged, geoms, mats } = mergeStatic(staticRoots);
    for (const m of merged) scene.add(m);
    for (const o of unmerged) scene.add(o); // a multi-material piece stays whole; its geometry stays the cache's
    roomGeoms.push(...geoms);
    roomMats.push(...mats);
    // the shape sources are the scene's own (not the cache's); merging copied them, so free them now
    for (const m of shapeMeshes) {
      m.geometry.dispose();
      (m.material as Material).dispose();
    }
    glass = (L.glass && glassPlane(theme, L.glass)) || null;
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

  // Watch for prefers-color-scheme changes (T4.1): switch lights and background, then render one frame
  const colorSchemeQuery = matchMedia('(prefers-color-scheme: dark)');
  const onColorSchemeChange = () => {
    const dark = colorSchemeQuery.matches;
    const L = lightingFor(theme.lighting, dark);

    // Update lights
    hemi.color.set(L.ambient.color);
    hemi.groundColor.set(L.ambient.ground ?? L.ambient.color);
    hemi.intensity = L.ambient.intensity;
    sun.color.set(L.sun.color);
    sun.intensity = L.sun.intensity;
    for (let i = 0; i < lamps.length; i++) {
      if (L.lamps && L.lamps[i]) {
        lamps[i].color.set(L.lamps[i].color);
        lamps[i].intensity = L.lamps[i].intensity;
      }
    }
    if (glass && L.glass) {
      glass.material.color.set(L.glass.color);
    }

    // Update background
    scene.background = new Color(theme.scene.background[dark ? 'dark' : 'light']);

    // Render one frame
    wake();
  };
  colorSchemeQuery.addEventListener('change', onColorSchemeChange);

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

/** One theme shape as a mesh at the origin (cafe-scene.js:276-318); the caller places it. */
function shapeMesh(s: Shape, copy: Copy): Mesh {
  if (s.kind === 'sign') {
    const cv = document.createElement('canvas');
    cv.width = Math.round(s.size.w * 256);
    cv.height = Math.round(s.size.h * 256);
    drawSign(cv.getContext('2d')!, s, copy, cv.width, cv.height);
    const map = new CanvasTexture(cv);
    map.colorSpace = SRGBColorSpace;
    map.anisotropy = 4;
    return new Mesh(new PlaneGeometry(s.size.w, s.size.h), new MeshStandardMaterial({ map, roughness: 0.9 }));
  }
  const r = s.size.w / 2;
  const geometry =
    s.kind === 'box' ? new BoxGeometry(s.size.w, s.size.h, s.size.d ?? s.size.w)
    : s.kind === 'cylinder' ? new CylinderGeometry(r, r, s.size.h, 12)
    : s.kind === 'cone' ? new ConeGeometry(r, s.size.h, s.facets ? 6 : 12)
    : s.facets ? new IcosahedronGeometry(r, 0) : new SphereGeometry(r, 12, 8);
  const facets = 'facets' in s && !!s.facets;
  const material = s.glow ? new MeshBasicMaterial({ color: s.color }) : new MeshStandardMaterial({ color: s.color, roughness: facets ? 0.9 : 0.95, flatShading: facets });
  return new Mesh(geometry, material);
}

/** A sign's texts, in order: its copy entry (textFrom), then its lines. */
export function signTexts(s: Extract<Shape, { kind: 'sign' }>, copy: Copy): string[] {
  return [...(s.textFrom === 'copy.place' ? [copy.place] : []), ...(s.lines ?? [])];
}

type Ctx = Pick<CanvasRenderingContext2D, 'createLinearGradient' | 'fillRect' | 'fillText'> & { fillStyle: unknown; font: string; textAlign: CanvasTextAlign };

/** Draws a sign onto a w × h px canvas, as the design's textPlane does (cafe-scene.js:306-318). */
export function drawSign(x: Ctx, s: Extract<Shape, { kind: 'sign' }>, copy: Copy, w: number, h: number): void {
  const [first, ...rest] = signTexts(s, copy);
  x.textAlign = 'center';
  if (s.style === 'sign') {
    const g = x.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, s.color);
    g.addColorStop(1, s.edge);
    x.fillStyle = g;
    x.fillRect(0, 0, w, h);
    x.fillStyle = s.ink;
    x.font = `italic ${h * 0.56}px Georgia, serif`;
    x.fillText(first, w / 2, h * 0.62);
    x.font = `600 ${h * 0.13}px Georgia, serif`;
    if (rest[0]) x.fillText(rest[0], w / 2, h * 0.88);
    return;
  }
  // the chalkboard: a heading, rows ("Item\tprice"), a footer
  const f = '"Chalkboard SE","Marker Felt","Comic Sans MS",cursive', rows = rest.slice(0, -1), foot = rest.at(-1)!;
  x.fillStyle = s.edge;
  x.fillRect(0, 0, w, h);
  x.fillStyle = s.color;
  x.fillRect(w * 0.05, h * 0.05, w * 0.9, h * 0.9);
  x.fillStyle = s.ink;
  x.font = `${h * 0.11}px ${f}`;
  x.fillText(first, w / 2, h * 0.2);
  x.font = `${h * 0.062}px ${f}`;
  rows.forEach((row, i) => {
    const [item, price] = row.split('\t'), y = h * (0.36 + i * 0.13);
    x.textAlign = 'left';
    x.fillText(item, w * 0.1, y);
    if (price) {
      x.textAlign = 'right';
      x.fillText(price, w * 0.9, y);
    }
  });
  x.textAlign = 'center';
  x.font = `italic ${h * 0.05}px ${f}`;
  x.fillText(foot, w / 2, h * 0.88);
}

/**
 * Puts one placement in the world (cafe-scene.js:255-267). `at` (world metres) beats the cell's centre. By default
 * the model's footprint is centred there, standing on the floor, as the design's place() does; anchor 'origin' keeps
 * the kit's own corner origin there instead, as placeRaw() does for walls and floor tiles.
 */
/**
 * A material's visual signature: equal strings render identically, so their geometry can share one draw (P3). All the
 * Kenney room pieces draw from one colormap, so they collapse to a handful of looks. Falls back to the instance id when
 * the look can't be pinned (an unknown material, or a map with no identifiable image source), so nothing merges by
 * accident and the render never changes.
 */
function matSig(m: Material): string {
  const s = m as MeshStandardMaterial;
  const b = m as MeshBasicMaterial;
  if (b.isMeshBasicMaterial && !b.map && !b.transparent) return `basic|${b.color.getHexString()}`; // a theme's glow shapes (the bulbs)
  if (!s.isMeshStandardMaterial) return m.uuid;
  const img = s.map ? ((s.map.source as { data?: { src?: string } } | undefined)?.data?.src ?? null) : 'none';
  if (img === null) return m.uuid; // a map whose image we can't identify: keep it on its own, never guess
  return `std|${img}|${s.color.getHexString()}|${s.roughness}|${s.metalness}|${s.transparent}|${s.opacity}|${s.side}|${s.emissive.getHexString()}|${s.emissiveIntensity}|${s.flatShading}`;
}

/** A copy of `src` baked into world space (`world`), reduced to a uniform layout — non-indexed, position/normal/uv only — so any set of them merges (P3). */
function bakedForMerge(src: BufferGeometry, world: Matrix4): BufferGeometry {
  let g = src.clone();
  g.applyMatrix4(world); // world transform into the vertices (normals by the matrix's normal matrix)
  if (g.index) g = g.toNonIndexed();
  for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal' && name !== 'uv') g.deleteAttribute(name);
  g.morphAttributes = {};
  if (!g.getAttribute('normal')) g.computeVertexNormals();
  if (!g.getAttribute('uv')) g.setAttribute('uv', new BufferAttribute(new Float32Array(g.getAttribute('position').count * 2), 2));
  return g;
}

/**
 * Merges the STATIC room geometry by material (P3: ~234 individual Kenney meshes → ~one draw per material). Each root is
 * merged only if every mesh in it is single-material; a root with a multi-material mesh is left whole (returned to add
 * as is). The merged meshes get a cloned material (textures stay shared, so disposing the clone never frees the cache's
 * texture) and their geometries/materials are owned by the caller to dispose. Characters and anything that moves or
 * recolours are never passed here.
 */
function mergeStatic(roots: Object3D[]): { merged: Mesh[]; unmerged: Object3D[]; geoms: BufferGeometry[]; mats: Material[] } {
  const buckets = new Map<string, { material: Material; geoms: BufferGeometry[] }>();
  const unmerged: Object3D[] = [];
  for (const root of roots) {
    root.updateMatrixWorld(true);
    const meshes: Mesh[] = [];
    let mergeable = true;
    root.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      meshes.push(m);
      if (Array.isArray(m.material)) mergeable = false; // a multi-material mesh: leave the whole root whole
    });
    if (!meshes.length) continue;
    if (!mergeable) {
      unmerged.push(root);
      continue;
    }
    for (const m of meshes) {
      const mat = m.material as Material;
      const key = matSig(mat); // group by LOOK, not instance: the Kenney pieces all share one colormap, loaded once per GLB
      const b = buckets.get(key) ?? { material: mat, geoms: [] };
      b.geoms.push(bakedForMerge(m.geometry as BufferGeometry, m.matrixWorld));
      buckets.set(key, b);
    }
  }
  const merged: Mesh[] = [], geoms: BufferGeometry[] = [], mats: Material[] = [];
  for (const { material, geoms: gs } of buckets.values()) {
    const g = mergeGeometries(gs, false);
    for (const x of gs) x.dispose();
    if (!g) continue;
    const mat = material.clone(); // a clone the scene owns; its maps stay the cache's
    merged.push(new Mesh(g, mat));
    geoms.push(g);
    mats.push(mat);
  }
  return { merged, unmerged, geoms, mats };
}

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
