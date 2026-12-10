// The Café's scene (spec 5.12): one renderer, the theme's set, lit and framed, rendered only when asked.
// Ported from the approved design's buildSet, applyLights and fitCamera (docs/designs/cafe/cafe-scene.js:176-218,
// :255-323), without its shadow map (D7) or free-running loop (D10).
import {
  Box3, BoxGeometry, Color, CylinderGeometry, DirectionalLight, Group, HemisphereLight, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  OrthographicCamera, PlaneGeometry, PointLight, Scene, Vector3, WebGLRenderer, type Material, type Object3D
} from 'three';
import { countRenderer, type AssetCache } from './assets';
import { cellCentre } from './nav';
import type { CafeTheme, Lighting, Nav, Placement, Rig, RigHost } from './theme';

export type CafeCanvas = HTMLCanvasElement & {
  cafeFrames: number;
  cafeInfo: { calls: number; triangles: number; textures: number };
  cafeTimers: number;
  cafeMoves: { id: string; kind: string }[];
  cafeSounds: string[];
  /** The rigs in the scene: the agents and you. */
  cafeRigs: number;
  /** Rigs ever added this visit: a rebuilt character (a new look) adds one. */
  cafeBuilt: number;
  /** Settled (P1): nothing loading through load(), no frame asked for, no rig moving. Still from here until something changes. */
  cafeSettled: boolean;
};

export interface CafeScene {
  canvas: CafeCanvas;
  host: RigHost;
  /** Adds a character (a rig with an `object`, as threeRig's), replacing any under the same id, and renders. */
  addRig(id: string, rig: Rig): void;
  /** Destroys and removes a character, and renders. */
  removeRig(id: string): void;
  wake(): void;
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
 * Builds Corner Café's room into `canvas`, renders it once, and then renders only on wake() or a resize.
 * Throws when WebGL can't be had (the renderer throws, or the context is null), before anything is loaded.
 */
export async function createScene(
  el: HTMLCanvasElement, theme: CafeTheme, cache: AssetCache, o: { dark: boolean; onFrame?(): void }
): Promise<CafeScene> {
  const canvas = Object.assign(el, { cafeFrames: 0, cafeInfo: { calls: 0, triangles: 0, textures: 0 }, cafeTimers: 0, cafeMoves: [], cafeSounds: [], cafeRigs: 0, cafeBuilt: 0, cafeSettled: false }) as CafeCanvas;
  const renderer = new WebGLRenderer({ canvas, antialias: true });
  countRenderer(1);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const stage = canvas.parentElement!;
  const scene = new Scene();
  scene.background = new Color(theme.scene.background[o.dark ? 'dark' : 'light']); // the stage gradient's middle (DA13)
  const own: { geometry: { dispose(): void }; material: Material }[] = [];
  const rigs = new Map<string, Rig>();
  let raf = 0, last = 0, ready = false, gone = false, size = '', loading = 0;
  const settle = () => (canvas.cafeSettled = ready && !gone && !raf && !loading);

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
  camera.position.copy(target).addScaledVector(new Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)), 30);
  camera.lookAt(target);

  // One render per wake (5.12): only awake rigs are updated, and another frame is asked for only while one is
  const frame = (t: number) => {
    raf = 0;
    const dt = last ? Math.min((t - last) / 1000, 0.1) : 0;
    let more = false;
    for (const r of rigs.values()) {
      if (!r.awake()) continue;
      r.update(dt);
      more ||= r.awake();
    }
    renderer.render(scene, camera);
    canvas.cafeFrames++;
    canvas.cafeInfo = { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, textures: renderer.info.memory.textures };
    o.onFrame?.();
    last = more ? t : 0;
    if (more) wake();
    settle();
  };
  const wake = () => {
    if (!raf && ready && !gone) raf = requestAnimationFrame(frame);
    settle();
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
    const asp = r.width / r.height, hw = Math.max(c.frame.w / 2, (c.frame.h / 2) * asp), hh = hw / asp;
    Object.assign(camera, { left: -hw, right: hw, top: hh, bottom: -hh });
    camera.updateProjectionMatrix();
    wake();
  };
  const ro = new ResizeObserver(resize);
  const dispose = () => {
    if (gone) return;
    gone = true;
    canvas.cafeSettled = false;
    cancelAnimationFrame(raf);
    ro.disconnect();
    for (const r of rigs.values()) r.destroy();
    rigs.clear();
    cache.dispose();
    for (const m of own) {
      m.geometry.dispose();
      m.material.dispose();
    }
    renderer.dispose();
    renderer.forceContextLoss(); // the GPU context goes now, not at garbage collection (M2)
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
  resize();

  const host: RigHost = {
    world: (cell) => cellCentre(theme.nav, cell),
    project(x, y, z) {
      const v = new Vector3(x, y, z).project(camera), r = stage.getBoundingClientRect();
      return { x: ((v.x + 1) / 2) * r.width, y: ((1 - v.y) / 2) * r.height };
    },
    wake,
    reduced: () => matchMedia('(prefers-reduced-motion: reduce)').matches,
    player: () => cellCentre(theme.nav, theme.spots.myTable.player)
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
  return { canvas, host, addRig, removeRig, wake, load, resize, dispose };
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
