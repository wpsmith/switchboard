// The asset cache (spec 4.4, 4.6, 5.12, 6.2 M1): one GLTFLoader per visit, its loads shared, the characters dressed from
// them, and everything disposed on leaving. The dressing ports the approved design's recolor and build
// (docs/designs/cafe/characters.js:285-348).
import { CanvasTexture, Group, LoadingManager, type AnimationClip, type Material, type Mesh, type MeshStandardMaterial, type Object3D, type Skeleton, type SkinnedMesh, type Texture } from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { CafeTheme, CastMember, Clips } from './theme';
import { assetUrl } from './themes';

/** One character, ready for a rig: its own skeleton and materials over the cache's geometry and textures. */
export interface BuiltCharacter {
  object: Object3D;
  clips: AnimationClip[];
  /** The materials cloned for this character (the body's, then each accessory's): the rig fades and frees them. */
  materials: Material[];
  /** A clone of each prop the member's clips name (the laptop for work), sharing the cache's geometry. */
  props: Record<string, Object3D>;
}

export interface AssetCache {
  gltf(file: string): Promise<GLTF>;
  prop(model: string): Promise<Object3D>;
  character(member: CastMember): Promise<BuiltCharacter>;
  dispose(): void;
}

/**
 * Frees what dressing made for one character: its cloned materials, and its own skeletons, whose bone textures the
 * renderer makes on first draw (WebGLRenderer.js:2707) and only Skeleton.dispose() frees. Textures and geometry stay
 * the cache's.
 */
export function freeCharacter(b: BuiltCharacter): void {
  const skeletons = new Set<Skeleton>();
  b.object.traverse((o) => {
    if ((o as SkinnedMesh).isSkinnedMesh) skeletons.add((o as SkinnedMesh).skeleton);
  });
  for (const s of skeletons) s.dispose();
  for (const m of b.materials) m.dispose();
}

/** Live WebGL renderers (the scene's and the portraits'), for Review Focus 1's e2e check: a plain property, never the DOM. */
export const countRenderer = (d: number): void => {
  const g = globalThis as { cafeRenderers?: number };
  g.cafeRenderers = (g.cafeRenderers ?? 0) + d;
};

/** A look's identity: the model plus its swaps, sorted, colours in lower case. Equal looks share one texture. */
export function swapKey(model: string, swaps: Record<string, string> | undefined): string {
  const s = swaps ?? {};
  return model + '|' + Object.keys(s).sort().map((k) => `${k}=${s[k]!.toLowerCase()}`).join(';');
}

/** A member's clips: the cast's, the wheelchair's for a wheelchair user (R10), then the member's own. */
export function clipsOf(theme: CafeTheme, m: CastMember): Clips {
  return { ...theme.cast.clips, ...(m.variant.wheelchair ? theme.cast.wheelchairClips : {}), ...m.clips };
}

/**
 * The palette texture with some cells recoloured, each keeping its own shading (characters.js:285-302). A Kenney mini
 * character's one texture is 16 × 4 colour cells, and `swaps` maps 'col,row' to '#rrggbb'.
 */
export function recolor(image: CanvasImageSource & { width: number; height: number }, swaps: Record<string, string>): HTMLCanvasElement {
  const cv = document.createElement('canvas');
  cv.width = image.width;
  cv.height = image.height;
  const x = cv.getContext('2d', { willReadFrequently: true })!;
  x.drawImage(image, 0, 0);
  const cw = image.width / 16, ch = image.height / 4;
  for (const [cell, hex] of Object.entries(swaps)) {
    const [col, row] = cell.split(',').map(Number) as [number, number];
    const t = parseInt(hex.slice(1), 16), tr = t >> 16, tg = (t >> 8) & 255, tb = t & 255;
    const img = x.getImageData(col * cw, row * ch, cw, ch), d = img.data;
    let sum = 0;
    for (let k = 0; k < d.length; k += 4) sum += 0.3 * d[k]! + 0.59 * d[k + 1]! + 0.11 * d[k + 2]!;
    const mean = sum / (d.length / 4) || 1;
    for (let k = 0; k < d.length; k += 4) {
      const f = (0.3 * d[k]! + 0.59 * d[k + 1]! + 0.11 * d[k + 2]!) / mean; // keep the cell's own shading
      d[k] = Math.min(255, tr * f);
      d[k + 1] = Math.min(255, tg * f);
      d[k + 2] = Math.min(255, tb * f);
    }
    x.putImageData(img, col * cw, row * ch);
  }
  return cv;
}

/** The recoloured palettes, one per swapKey (M1: under 25 for 25 characters), owned here and freed together. */
export function paletteTextures(): { paint(model: string, swaps: Record<string, string> | undefined, map: Texture): Texture; dispose(): void } {
  const made = new Map<string, Texture>();
  let gone = false;
  return {
    paint(model, swaps, map) {
      if (gone || !swaps || !Object.keys(swaps).length) return map; // no swaps: the GLB's own texture
      const key = swapKey(model, swaps);
      let t = made.get(key);
      if (!t) {
        const c = new CanvasTexture(recolor(map.image as HTMLImageElement, swaps));
        c.flipY = map.flipY;
        c.colorSpace = map.colorSpace;
        c.magFilter = map.magFilter;
        c.minFilter = map.minFilter;
        c.wrapS = map.wrapS;
        c.wrapT = map.wrapT;
        c.generateMipmaps = map.generateMipmaps;
        made.set(key, (t = c));
      }
      return t;
    },
    dispose() {
      gone = true;
      for (const t of made.values()) t.dispose();
      made.clear();
    }
  };
}

/**
 * Dresses one character from loaded GLBs (characters.js:307-332): a SkeletonUtils clone, so its skinned meshes get
 * their own skeleton; one cloned material over `paint`'s palette; each accessory on the head bone at the theme's
 * offset and the wheelchair on the root, each with a cloned material, so fading reaches the whole character.
 */
export function dressCharacter(
  theme: CafeTheme,
  m: CastMember,
  g: { body: GLTF; wheelchair?: GLTF; accessories: Record<string, GLTF>; props: Record<string, Object3D> },
  paint: (map: Texture) => Texture
): BuiltCharacter {
  const object = clone(g.body.scene), materials: Material[] = [];
  let body: MeshStandardMaterial | undefined;
  object.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    if (!body) {
      body = (mesh.material as MeshStandardMaterial).clone();
      if (body.map) body.map = paint(body.map);
      materials.push(body);
    }
    mesh.material = body;
  });
  const own = (src: Object3D) => {
    const o = src.clone(true);
    o.traverse((x) => {
      const mesh = x as Mesh;
      if (mesh.isMesh) materials.push((mesh.material = (mesh.material as Material).clone()));
    });
    return o;
  };
  if (m.variant.wheelchair && g.wheelchair) object.add(own(g.wheelchair.scene));
  const head = object.getObjectByName('head') ?? object;
  for (const a of m.variant.accessories ?? []) {
    const spec = theme.cast.accessories[a], gl = g.accessories[a];
    if (!spec || !gl) continue;
    const o = own(gl.scene);
    o.position.set(...spec.pos);
    head.add(o);
  }
  object.scale.setScalar(m.scale || 1);
  return { object, clips: g.body.animations, materials, props: g.props };
}

/** What a load gives once the cache is disposed: a scene with nothing in it, so nothing is placed. */
const nothing = (): GLTF => ({ scene: new Group(), scenes: [], animations: [], cameras: [], asset: {}, parser: null as never, userData: {} });

/** Frees an object's geometries, materials and their textures. Clones share them, so one call frees every clone. */
export function disposeObject(root: Object3D): void {
  root.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh) return;
    m.geometry.dispose();
    for (const mat of ([] as Material[]).concat(m.material)) {
      for (const v of Object.values(mat)) if ((v as Texture | null)?.isTexture) (v as Texture).dispose();
      mat.dispose();
    }
  });
}

/**
 * Loads a theme's GLBs by their theme-relative paths ('furniture/table.glb'). Vite hashes and flattens asset names,
 * so a GLB's relative 'Textures/colormap.png' resolves to 'characters/Textures/colormap.png', which the URL modifier
 * maps through assetUrl like the GLB itself (R12). After dispose(), every pending load resolves to nothing placed.
 */
export function createAssetCache(theme: CafeTheme): AssetCache {
  const manager = new LoadingManager();
  manager.setURLModifier((url) => {
    try {
      return assetUrl(theme, url);
    } catch {
      return url; // already a real URL
    }
  });
  const loader = new GLTFLoader(manager);
  const loads = new Map<string, Promise<GLTF>>();
  const palettes = paletteTextures();
  let disposed = false;
  let stop: () => void;
  const stopped = new Promise<GLTF>((done) => (stop = () => done(nothing())));

  const gltf = (file: string): Promise<GLTF> => {
    if (disposed) return Promise.resolve(nothing());
    let p = loads.get(file);
    if (!p) {
      const load = loader.loadAsync(file).then((g) => {
        if (disposed) disposeObject(g.scene); // it arrived after leaving: freed at once
        return g;
      });
      p = Promise.race([load, stopped]);
      loads.set(file, p);
    }
    return p;
  };

  const prop = async (model: string): Promise<Object3D> => {
    const file = theme.scene.models[model];
    return file ? (await gltf(file)).scene.clone(true) : new Group();
  };
  const optional = (file: string | undefined) => (file ? gltf(file) : Promise.resolve(undefined));

  return {
    gltf,
    prop,
    async character(m) {
      const c = theme.cast, v = m.variant, names = [...new Set(Object.values(clipsOf(theme, m)).flatMap((w) => (typeof w === 'object' ? [w.prop] : [])))];
      const [body, wheelchair, accessories, props] = await Promise.all([
        optional(c.models[m.model]?.file).then((g) => g ?? nothing()),
        optional(v.wheelchair ? c.accessories.wheelchair?.file : undefined),
        Promise.all((v.accessories ?? []).map(async (a) => [a, await optional(c.accessories[a]?.file)] as const)),
        Promise.all(names.map(async (p) => [p, await prop(p)] as const))
      ]);
      const acc: Record<string, GLTF> = {};
      for (const [a, g] of accessories) if (g) acc[a] = g;
      return dressCharacter(theme, m, { body, wheelchair, accessories: acc, props: Object.fromEntries(props) }, (map) => palettes.paint(m.model, v.swaps, map));
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stop();
      palettes.dispose();
      for (const p of loads.values()) void p.then((g) => disposeObject(g.scene), () => {});
      loads.clear();
    }
  };
}
