// threeRig (spec 4.4): one character the scene drives, over a BuiltCharacter from the asset cache. Poses only, for now:
// walk jumps to the path's end (ruling 14), and beat and talking wait for T3.4. It has no loop of its own: the
// scene calls update(dt) only while awake(), so a settled rig's mixer is never touched (5.12).
import { AnimationClip, AnimationMixer, Box3, Group, Vector3, type AnimationAction, type Material, type Object3D } from 'three';
import { freeCharacter, type BuiltCharacter } from '../assets';
import type { CastMember, Cell, Clips, Dir, Rig, RigHost } from '../theme';

/** A Rig with the root the scene adds to its graph. */
export type ThreeRig = Rig & { readonly object: Object3D };

const D2R = Math.PI / 180;
/** three's rotation.y for each way of facing: 0 looks at the camera (+z, south), 90 to the right (R4). */
const FACE: Record<Dir, number> = { south: 0, east: 90, north: 180, west: 270 };
/** The design's characters stand at 0.82 of the kit's size (CHAR_K, cafe-scene.js:39). */
const CHAR_K = 0.82;
/** The overlay's head height above the feet (cafe-scene.js:577). */
const HEAD = 0.82 * CHAR_K;
const FADE = 0.2;
/**
 * The work prop, as the design's laptops sit (cafe-scene.js:48-50): a seat at t.x - 0.43 has its laptop at t.x - 0.1,
 * so 0.33 m ahead, on the table top 0.33 m up, at 0.42 scale, turned to face the seat (the model's screen faces +z).
 */
const PROP = { ahead: 0.33, y: 0.33, scale: 0.42 };

/** The grey for an offline rig: a step after the texture, mixing towards its luminance by one uniform. */
function greyable(m: Material): { value: number } {
  const grey = { value: 0 };
  m.userData.cafeGrey = grey;
  m.onBeforeCompile = (s) => {
    s.uniforms.cafeGrey = grey;
    s.fragmentShader =
      'uniform float cafeGrey;\n' +
      s.fragmentShader.replace(
        '#include <map_fragment>',
        '#include <map_fragment>\n\tdiffuseColor.rgb = mix(diffuseColor.rgb, vec3(dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11))), cafeGrey);'
      );
  };
  return grey;
}

/** A prop centred on its footprint and standing on its holder's origin, as the scene's put() does. */
function centred(o: Object3D): Group {
  const box = new Box3().setFromObject(o), c = box.getCenter(new Vector3());
  o.position.set(-c.x, -box.min.y, -c.z);
  const holder = new Group().add(o);
  holder.name = o.name;
  holder.scale.setScalar(PROP.scale);
  holder.rotation.y = Math.PI;
  return holder;
}

export function threeRig(member: CastMember, host: RigHost, built: BuiltCharacter, clips: Clips): ThreeRig {
  const object = new Group();
  object.name = member.id;
  built.object.scale.multiplyScalar(CHAR_K);
  object.add(built.object);
  const mixer = new AnimationMixer(built.object);
  const greys = built.materials.map(greyable);
  const holders = new Map<string, Group>();
  let cell: Cell = { x: 0, z: 0 }, current: AnimationAction | null = null, fading = 0, dim = false, prop: Object3D | null = null;
  let walkPath: Cell[] = [], walkSpeed = 0, walkResolve: ((stopped: boolean) => void) | null = null;
  let goalRot: number | null = null;
  let beatLeft = 0, beatResolve: (() => void) | null = null;
  let fadeTo: number | null = null, fadeResolve: (() => void) | null = null;
  let talkOn = false;

  const action = (anim: keyof Clips) => {
    const want = clips[anim] ?? clips.idle;
    const clip = AnimationClip.findByName(built.clips, typeof want === 'string' ? want : want.clip);
    return clip ? mixer.clipAction(clip) : null;
  };
  /** The prop the pose names, in front of the character; any other comes away. */
  const setProp = (name: string | undefined) => {
    const src = name ? built.props[name] : undefined;
    let want: Group | null = null;
    if (name && src) {
      want = holders.get(name) ?? null;
      if (!want) holders.set(name, (want = centred(src)));
    }
    if (prop && prop !== want) object.remove(prop);
    prop = want;
    if (want) {
      want.position.set(0, PROP.y - object.position.y, PROP.ahead);
      object.add(want);
    }
  };
  const feet = () => object.position;

  return {
    object,
    get cell() {
      return cell;
    },
    get head() {
      const p = feet();
      return host.project(p.x, p.y + HEAD, p.z);
    },
    get box() {
      // the design's overlay box (cafe-scene.js:577): feet to head, at least 24 px, 0.62 as wide as high
      const p = feet(), f = host.project(p.x, p.y, p.z), h = host.project(p.x, p.y + HEAD, p.z);
      const ht = Math.max(24, f.y - h.y), w = ht * 0.62;
      return { x: f.x - w / 2, y: f.y - ht, w, h: ht };
    },
    pose(anim, face, o) {
      if (o.seat) {
        cell = { x: o.seat.x, z: o.seat.z };
        const w = o.seat.at ?? host.world(cell); // on the chair itself, when the theme says where it is
        object.position.set(w.x, o.seat.y, w.z);
      } else object.position.y = 0;
      object.rotation.y = FACE[face] * D2R;
      const work = clips.work;
      setProp(anim === 'work' && typeof work === 'object' ? work.prop : undefined);
      const next = action(anim);
      if (next && next !== current) {
        if (o.animate && !dim && !host.reduced()) {
          next.reset().play();
          if (current) current.crossFadeTo(next, FADE, false);
          else next.fadeIn(FADE);
          fading = FADE;
        } else {
          mixer.stopAllAction();
          next.reset().play();
          mixer.update(0);
          fading = 0;
        }
        current = next;
      }
      host.wake();
    },
    walk(path, o) {
      const to = path.at(-1);
      if (!to) return Promise.resolve();

      // resolve earlier walk at its stopping point (current position)
      if (walkResolve) {
        // update cell to nearest position
        const pos = object.position;
        cell = { x: Math.round(pos.x / host.world({ x: 1, z: 0 }).x), z: Math.round(pos.z / host.world({ x: 0, z: 1 }).z) };
        walkResolve(false);
        walkResolve = null;
        walkPath = [];
      }

      setProp(undefined);

      if (!o.animate || host.reduced()) {
        // animate: false or reduced motion: jump with 150ms fade (but resolve immediately)
        cell = { x: to.x, z: to.z };
        const w = host.world(cell);
        object.position.set(w.x, 0, w.z);
        fadeTo = 1;
        for (const m of built.materials) {
          m.opacity = 0;
          m.transparent = true;
        }
        host.wake();
        return Promise.resolve();
      }

      // animated walk: 2 m/s = 4 cells/s, max 6s
      walkPath = [...path];
      let dist = 0;
      let prev = { x: object.position.x, z: object.position.z };
      for (const p of path) {
        const w = host.world(p);
        dist += Math.hypot(w.x - prev.x, w.z - prev.z);
        prev = w;
      }
      const time = dist / 2; // 2 m/s
      walkSpeed = time > 6 ? dist / 6 : 2; // speed up if > 6s

      const act = action('walk');
      if (act && act !== current) {
        act.reset().play();
        if (current) current.crossFadeTo(act, FADE, false);
        else act.fadeIn(FADE);
        fading = FADE;
        current = act;
      }

      host.wake();
      return new Promise((res) => {
        walkResolve = (stopped) => res();
      });
    },
    beat(b, o) {
      if (!o.animate || host.reduced()) {
        return Promise.resolve();
      }

      const act = action('wave');
      if (act && act !== current) {
        act.reset().play().setLoop(2200, 1); // play once
        if (current) current.crossFadeTo(act, FADE, false);
        else act.fadeIn(FADE);
        fading = FADE;
        current = act;
      }

      beatLeft = 1.2;
      host.wake();
      return new Promise((res) => {
        beatResolve = res;
      });
    },
    talking(on) {
      talkOn = on;
      if (on) {
        const act = clips.talk ? action('talk') : null;
        if (act && act !== current) {
          act.reset().play();
          if (current) current.crossFadeTo(act, FADE, false);
          else act.fadeIn(FADE);
          fading = FADE;
          current = act;
        }
        host.wake();
      }
      // when off, just stop - no transition needed
    },
    faded(on) {
      dim = on;
      if (on && fading) mixer.update(fading); // finish the fade now, then hold the clip still
      fading = 0;
      for (const m of built.materials) {
        m.opacity = on ? 0.4 : 1;
        m.transparent = on;
        m.depthWrite = !on;
        m.needsUpdate = true;
      }
      for (const g of greys) g.value = on ? 1 : 0;
      host.wake();
    },
    awake: () => fading > 0 || walkPath.length > 0 || goalRot !== null || beatLeft > 0 || fadeTo !== null || talkOn,
    update(dt) {
      let moving = false;

      // walk along path - process multiple waypoints if step is large enough
      let stepLeft = walkSpeed * dt;
      while (walkPath.length > 0 && stepLeft > 1e-4) {
        const target = walkPath[0]!;
        const w = host.world(target);
        const dx = w.x - object.position.x, dz = w.z - object.position.z;
        const dist = Math.hypot(dx, dz);

        if (dist > 1e-4) goalRot = Math.atan2(dx, dz);

        if (dist <= stepLeft) {
          object.position.set(w.x, 0, w.z);
          cell = { x: target.x, z: target.z };
          stepLeft -= dist;
          walkPath.shift();
          if (walkPath.length === 0 && walkResolve) {
            walkResolve(true);
            walkResolve = null;
          }
        } else {
          object.position.x += (dx / dist) * stepLeft;
          object.position.z += (dz / dist) * stepLeft;
          stepLeft = 0;
          moving = true;
        }
      }

      // turn towards goal
      if (goalRot !== null) {
        const MAX_TURN = (540 * Math.PI / 180) * dt; // 540 deg/s
        let diff = goalRot - object.rotation.y;
        // normalize to [-PI, PI]
        while (diff > Math.PI) diff -= 2 * Math.PI;
        while (diff < -Math.PI) diff += 2 * Math.PI;

        if (Math.abs(diff) < 0.01 || host.reduced()) {
          object.rotation.y = goalRot;
          goalRot = null;
        } else {
          const turn = Math.sign(diff) * Math.min(Math.abs(diff), MAX_TURN);
          object.rotation.y += turn;
          moving = true;
        }
      }

      // beat countdown
      if (beatLeft > 0) {
        beatLeft -= dt;
        if (beatLeft <= 0) {
          beatLeft = 0;
          if (beatResolve) {
            beatResolve();
            beatResolve = null;
          }
        } else {
          moving = true;
        }
      }

      // fade in/out
      if (fadeTo !== null) {
        const FADE_SPEED = 1 / 0.15; // reach 1 in 150ms
        const target = fadeTo;
        let done = true;
        for (const m of built.materials) {
          const v = m.opacity + Math.sign(target - m.opacity) * FADE_SPEED * dt;
          if (Math.abs(target - v) < 0.05) {
            m.opacity = target;
            m.transparent = target < 1;
            m.needsUpdate = true;
          } else {
            m.opacity = v;
            m.transparent = true;
            m.needsUpdate = true;
            done = false;
            moving = true;
          }
        }
        if (done) {
          fadeTo = null;
          if (fadeResolve) {
            fadeResolve();
            fadeResolve = null;
          }
        }
      }

      // animation cross-fades
      if (fading > 0) {
        mixer.update(dt);
        fading = Math.max(0, fading - dt);
        moving = true;
      }

      // talking keeps mixer running
      if (talkOn && !clips.talk) {
        // head nod: no clip, just keep awake
        moving = true;
      }
    },
    destroy() {
      mixer.stopAllAction();
      mixer.uncacheRoot(built.object);
      object.removeFromParent();
      freeCharacter(built); // its materials and skeletons; the textures and geometry are the asset cache's
    }
  };
}
