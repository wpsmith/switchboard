// The asset cache (spec 4.6, 5.12): one GLTFLoader per visit, its loads shared, everything disposed on leaving.
import { Group, LoadingManager, type Material, type Mesh, type Object3D, type Texture } from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { CafeTheme } from './theme';
import { assetUrl } from './themes';

export interface AssetCache { gltf(file: string): Promise<GLTF>; prop(model: string): Promise<Object3D>; dispose(): void }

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

  return {
    gltf,
    async prop(model) {
      const file = theme.scene.models[model];
      return file ? (await gltf(file)).scene.clone(true) : new Group();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stop();
      for (const p of loads.values()) void p.then((g) => disposeObject(g.scene), () => {});
      loads.clear();
    }
  };
}
