// Portraits (spec 5.10) and Your character's live preview (DA12). views/beta.ts import()s this module; so does the
// dialogue. One small offscreen renderer draws both: a portrait once per character per visit, into a render target
// copied to a 2D canvas (cafe-scene.js:678-693); the preview as the design's card renderer does (cast-sheet.js:52-142).
import {
  AnimationClip, AnimationMixer, Box3, CircleGeometry, DirectionalLight, Group, HemisphereLight, Mesh, MeshBasicMaterial, PerspectiveCamera,
  SRGBColorSpace, Scene, WebGLRenderTarget, WebGLRenderer, type AnimationAction
} from 'three';
import { clipsOf, countRenderer, createAssetCache, swapKey, type AssetCache, type BuiltCharacter } from './assets';
import type { CafeTheme, CastMember, Clips } from './theme';

export interface Preview { set(member: CastMember): void; dispose(): void }
export interface Portraits { of(member: CastMember): Promise<HTMLCanvasElement>; preview(canvas: HTMLCanvasElement, member: CastMember): Preview; dispose(): void }

const SIZE = 128;
/** The preview's cycle, 3 s a pose, capped at 30 frames a second (cast-sheet.js:127-133, :337). */
const CYCLE = ['idle', 'walk', 'wave'] as const;
const HOLD = 3, STEP = 1 / 30;

const clipName = (w: Clips[keyof Clips]) => (typeof w === 'string' ? w : w!.clip);
const free = (b: BuiltCharacter) => b.materials.forEach((m) => m.dispose()); // the textures are the cache's
const lookOf = (m: CastMember) => `${m.id}|${swapKey(m.model, m.variant.swaps)}|${(m.variant.accessories ?? []).join(',')}|${m.variant.wheelchair === true}`;

/** Portraits and previews for one visit (or one Settings session). Without a cache, it makes its own and frees it. */
export function createPortraits(theme: CafeTheme, cache?: AssetCache): Portraits {
  const assets = cache ?? createAssetCache(theme);
  const done = new Map<string, Promise<HTMLCanvasElement>>(), previews = new Set<Preview>();
  let renderer: WebGLRenderer | null = null, gone = false;
  const gl = () => {
    if (!renderer) {
      renderer = new WebGLRenderer({ antialias: true, alpha: true });
      countRenderer(1);
      renderer.setPixelRatio(1);
      renderer.outputColorSpace = SRGBColorSpace;
    }
    return renderer;
  };

  const blank = () => {
    const out = document.createElement('canvas');
    out.width = out.height = SIZE;
    out.setAttribute('aria-hidden', 'true');
    return out;
  };

  async function portrait(m: CastMember): Promise<HTMLCanvasElement> {
    const out = blank(), b = await assets.character(m);
    if (gone || !b.object.children.length) {
      free(b);
      return out; // left before it loaded: a blank canvas
    }
    // cafe-scene.js:682-689: warm light from the front, idle 0.3 s in, framed on the face
    const s = new Scene(), sun = new DirectionalLight(0xffffff, 1.8);
    sun.position.set(1, 2, 3);
    s.add(new HemisphereLight(0xfff4e2, 0x8a6a50, 2.2), sun, b.object);
    const mixer = new AnimationMixer(b.object), clip = AnimationClip.findByName(b.clips, clipName(clipsOf(theme, m).idle));
    if (clip) mixer.clipAction(clip).play();
    mixer.update(0.3);
    b.object.updateMatrixWorld(true);
    const hgt = new Box3().setFromObject(b.object).max.y, cam = new PerspectiveCamera(30, 1, 0.05, 10);
    cam.position.set(0.25, hgt * 0.78, 1.25);
    cam.lookAt(0, hgt * 0.72, 0);
    const r = gl(), rt = new WebGLRenderTarget(SIZE, SIZE);
    rt.texture.colorSpace = SRGBColorSpace;
    r.setRenderTarget(rt);
    r.setClearColor(0x000000, 0);
    r.clear();
    r.render(s, cam);
    r.setRenderTarget(null);
    const px = new Uint8Array(SIZE * SIZE * 4);
    r.readRenderTargetPixels(rt, 0, 0, SIZE, SIZE, px);
    rt.dispose();
    const x = out.getContext('2d')!, img = x.createImageData(SIZE, SIZE), row = SIZE * 4;
    for (let y = 0; y < SIZE; y++) img.data.set(px.subarray(y * row, y * row + row), (SIZE - 1 - y) * row); // GL rows run bottom up
    x.putImageData(img, 0, 0);
    mixer.stopAllAction();
    mixer.uncacheRoot(b.object);
    free(b);
    return out;
  }

  function preview(canvas: HTMLCanvasElement, first: CastMember): Preview {
    const ctx = canvas.getContext('2d')!;
    // cast-sheet.js:56-64: the card renderer's light and camera, and a blob shadow
    const s = new Scene(), sun = new DirectionalLight('#ffffff', 1.6), holder = new Group();
    sun.position.set(2, 4, 3);
    const blobGeo = new CircleGeometry(0.28, 32), blobMat = new MeshBasicMaterial({ color: '#000', transparent: true, opacity: 0.16, depthWrite: false });
    const blob = new Mesh(blobGeo, blobMat);
    blob.rotation.x = -Math.PI / 2;
    blob.position.y = 0.002;
    holder.add(blob);
    s.add(new HemisphereLight('#fff6ea', '#8a7a6a', 2.1), sun, holder);
    const cam = new PerspectiveCamera(28, canvas.width / canvas.height, 0.1, 20);
    cam.position.set(0, 0.62, 2.25);
    cam.lookAt(0, 0.36, 0);
    const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
    let b: BuiltCharacter | null = null, mixer: AnimationMixer | null = null, clips: Clips | null = null, act: AnimationAction | null = null;
    let token = 0, raf = 0, last = 0, acc = 0, t = 0, i = 0, onScreen = false, dead = false;

    const play = (fade: number) => {
      const clip = AnimationClip.findByName(b!.clips, clipName(clips![CYCLE[i]!]));
      if (!clip) return;
      const next = mixer!.clipAction(clip);
      if (next === act) return;
      next.reset().play();
      if (act && fade) act.crossFadeTo(next, fade, false);
      else act?.stop();
      act = next;
    };
    const draw = () => {
      const r = gl();
      if (r.domElement.width !== canvas.width || r.domElement.height !== canvas.height) r.setSize(canvas.width, canvas.height, false);
      r.setClearColor(0x000000, 0);
      r.render(s, cam);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(r.domElement, 0, 0);
    };
    const live = () => !dead && !gone && b !== null && onScreen && document.visibilityState === 'visible';
    const frame = (now: number) => {
      raf = 0;
      if (!live()) return;
      raf = requestAnimationFrame(frame);
      acc += Math.min((now - last) / 1000, 0.1);
      last = now;
      if (acc < STEP) return;
      const step = acc;
      acc = 0;
      t += step;
      if (t > HOLD) {
        t = 0;
        i = (i + 1) % CYCLE.length;
        play(0.3);
      }
      mixer!.update(step);
      holder.rotation.y += step * 0.6; // the turntable
      draw();
    };
    /** Draws now, then keeps drawing while it's on screen, the page is shown and motion is allowed. */
    const wake = () => {
      if (!live()) return;
      if (reduced()) {
        holder.rotation.y = -0.5;
        draw();
        return;
      }
      if (!raf) {
        last = performance.now();
        raf = requestAnimationFrame(frame);
      }
    };
    const stop = () => {
      cancelAnimationFrame(raf);
      raf = 0;
    };
    const io = new IntersectionObserver((es) => {
      onScreen = es.some((e) => e.isIntersecting);
      if (onScreen) wake();
      else stop();
    });
    io.observe(canvas);
    const vis = () => (document.visibilityState === 'visible' ? wake() : stop());
    document.addEventListener('visibilitychange', vis);

    const p: Preview = {
      set(m) {
        const mine = ++token; // a newer set wins over a slower load (cast-sheet.js:343-350)
        void assets.character(m).then((nb) => {
          if (mine !== token || dead || gone) return free(nb);
          if (b) {
            holder.remove(b.object);
            mixer!.stopAllAction();
            mixer!.uncacheRoot(b.object);
            free(b);
          }
          b = nb;
          clips = clipsOf(theme, m);
          mixer = new AnimationMixer(nb.object);
          act = null;
          t = 0;
          blob.scale.setScalar(m.variant.wheelchair ? 1.3 : 1);
          holder.add(nb.object);
          play(0);
          mixer.update(0);
          if (onScreen && document.visibilityState === 'visible') draw();
          wake();
        }, (e: unknown) => console.error(e));
      },
      dispose() {
        if (dead) return;
        dead = true;
        stop();
        io.disconnect();
        document.removeEventListener('visibilitychange', vis);
        if (b) {
          mixer!.stopAllAction();
          mixer!.uncacheRoot(b.object);
          free(b);
        }
        blobGeo.dispose();
        blobMat.dispose();
        previews.delete(p);
      }
    };
    previews.add(p);
    p.set(first);
    return p;
  }

  return {
    of(m) {
      const key = lookOf(m);
      let job = done.get(key);
      if (!job)
        done.set(
          key,
          (job = portrait(m).catch((e: unknown) => {
            console.error(e);
            return blank(); // a model that won't load leaves an empty frame, not a broken dialogue
          }))
        );
      return job;
    },
    preview,
    dispose() {
      if (gone) return;
      gone = true;
      for (const p of [...previews]) p.dispose();
      done.clear();
      if (!cache) assets.dispose();
      if (renderer) {
        renderer.dispose();
        renderer.forceContextLoss();
        renderer = null;
        countRenderer(-1);
      }
    }
  };
}
