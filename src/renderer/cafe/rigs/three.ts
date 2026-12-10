// threeRig (spec 4.4): one character the scene drives, over a BuiltCharacter from the asset cache. It drives motion
// through update(dt) only while awake(): walking at 2 m/s, turning at ≤ 540°/s, beats (1.2 s wave) and talking.
// It has no loop of its own: the scene calls update(dt) only while awake(), so a settled rig's mixer is never touched (5.12).
import { AnimationClip, AnimationMixer, Box3, Group, LoopOnce, Quaternion, Vector3, type AnimationAction, type Material, type Object3D } from 'three';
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
  let walkPath: Cell[] = [], walkSpeed = 0, walkResolve: (() => void) | null = null;
  let goalRot: number | null = null;
  let beatLeft = 0, beatPending = false, beatResolve: (() => void) | null = null;
  let fadeTo: number | null = null;
  let talkOn = false, nodTime = 0, prevClip: AnimationAction | null = null;
  let headRest: Quaternion | null = null;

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

      // resolve earlier walk (R1-M1: cell is set by the new walk, so just resolve)
      if (walkResolve) {
        walkResolve();
        walkResolve = null;
        walkPath = [];
      }

      setProp(undefined);
      object.position.y = 0; // M3: leave the seat's y

      if (!o.animate || host.reduced()) {
        // animate: false or reduced motion: jump with 150ms fade (but resolve immediately)
        cell = { x: to.x, z: to.z };
        const w = host.world(cell);
        object.position.set(w.x, 0, w.z);
        fadeTo = dim ? 0.4 : 1; // C3: fade to resting opacity
        for (const m of built.materials) {
          m.opacity = 0;
          if (!m.transparent) {
            m.transparent = true;
            m.needsUpdate = true; // R1-C1: bump version on transparent flip
          }
        }
        host.wake();
        return Promise.resolve();
      }

      // I4: cell is the destination during the walk
      cell = { x: to.x, z: to.z };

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
        walkResolve = res;
      });
    },
    beat(b, o) {
      // I3: resolve first beat if any
      if (beatResolve) {
        beatResolve();
        beatResolve = null;
      }

      if (!o.animate || host.reduced()) {
        return Promise.resolve();
      }

      // R1-I1: turn to player first, then wave; the wave starts when goalRot clears in update()
      const player = host.player();
      goalRot = Math.atan2(player.x - object.position.x, player.z - object.position.z);
      beatPending = true;

      host.wake();
      return new Promise((res) => {
        beatResolve = res;
      });
    },
    talking(on) {
      if (on) {
        const wasOff = !talkOn;
        talkOn = true;
        const act = clips.talk ? action('talk') : null;
        if (act) {
          // I1: save current clip to return to
          if (current && current !== act) prevClip = current;
          if (act !== current) {
            act.reset().play();
            if (current) current.crossFadeTo(act, FADE, false);
            else act.fadeIn(FADE);
            fading = FADE;
            current = act;
          }
        } else {
          // R1-I2: no talk clip, start procedural head nod (pitch)
          if (current) prevClip = current;
          nodTime = 0;
          // R1-I2: capture rest pose only when talkOn goes false→true
          if (wasOff) {
            const head = built.object.getObjectByName('head');
            headRest = head ? head.quaternion.clone() : null;
          }
        }
        host.wake();
      } else {
        // I1: talking(false) returns to earlier clip
        talkOn = false;
        nodTime = 0;
        if (prevClip && prevClip !== current) {
          prevClip.reset().play();
          if (current) current.crossFadeTo(prevClip, FADE, false);
          else prevClip.fadeIn(FADE);
          fading = FADE;
          current = prevClip;
        }
        prevClip = null;
        // R1-I2: restore head rest quaternion
        if (headRest) {
          const head = built.object.getObjectByName('head');
          if (head) head.quaternion.copy(headRest);
        }
      }
    },
    faded(on) {
      dim = on;
      // C3: retarget pending fade instead of overwriting
      if (fadeTo !== null) {
        fadeTo = on ? 0.4 : 1;
        // R2-M1: retarget bump is redundant; walk() already set transparent=true, fade end will bump
      } else {
        // no fade pending: set directly
        if (on && fading) mixer.update(fading); // finish the pose cross-fade now, then hold the clip still
        fading = 0;
        for (const m of built.materials) {
          m.opacity = on ? 0.4 : 1;
          m.transparent = on;
          m.depthWrite = !on;
          m.needsUpdate = true;
        }
      }
      for (const g of greys) g.value = on ? 1 : 0;
      host.wake();
    },
    awake: () => fading > 0 || walkPath.length > 0 || goalRot !== null || beatPending || beatLeft > 0 || fadeTo !== null || (talkOn && (!!clips.talk || !!headRest)),
    update(dt) {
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
          stepLeft -= dist;
          walkPath.shift();
          if (walkPath.length === 0 && walkResolve) {
            walkResolve();
            walkResolve = null;
          }
        } else {
          object.position.x += (dx / dist) * stepLeft;
          object.position.z += (dz / dist) * stepLeft;
          stepLeft = 0;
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
          // R1-I1: when turn completes during a beat, start the wave
          if (beatPending) {
            beatPending = false;
            const act = action('wave');
            if (act && act !== current) {
              act.reset().play().setLoop(LoopOnce, 1);
              act.clampWhenFinished = true;
              if (current) current.crossFadeTo(act, FADE, false);
              else act.fadeIn(FADE);
              fading = FADE;
              current = act;
            }
            beatLeft = 1.2;
          }
        } else {
          const turn = Math.sign(diff) * Math.min(Math.abs(diff), MAX_TURN);
          object.rotation.y += turn;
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
        }
      }

      // C3: fade to dim ? 0.4 : 1, restore transparent/depthWrite from dim
      if (fadeTo !== null) {
        const FADE_SPEED = 1 / 0.15; // reach 1 in 150ms
        const target = fadeTo;
        let done = true;
        for (const m of built.materials) {
          const v = m.opacity + Math.sign(target - m.opacity) * FADE_SPEED * dt;
          const wasTransparent = m.transparent;
          if (Math.abs(target - v) < 0.05) {
            m.opacity = target;
            m.transparent = dim || target < 1; // restore from dim
            m.depthWrite = !dim && target >= 1;
            if (m.transparent !== wasTransparent) m.needsUpdate = true; // M3: only when transparent changes
          } else {
            m.opacity = v;
            m.transparent = true;
            if (m.transparent !== wasTransparent) m.needsUpdate = true;
            done = false;
          }
        }
        if (done) {
          fadeTo = null;
        }
      }

      // R1-I2: procedural nod when no talk clip (pitch head bone at 4 Hz)
      if (talkOn && !clips.talk && headRest) {
        nodTime += dt;
        const head = built.object.getObjectByName('head');
        if (head) {
          const pitch = Math.sin(nodTime * Math.PI * 8) * 0.08; // 4 Hz = 8π rad/s
          const pitchQ = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), pitch);
          head.quaternion.copy(headRest).multiply(pitchQ);
        }
      }

      // C1: advance mixer while any clip plays (walk, beat, talk) or during cross-fade
      const hasMotionClip = walkPath.length > 0 || beatLeft > 0 || (talkOn && clips.talk);
      if (fading > 0 || hasMotionClip) {
        mixer.update(dt);
        fading = Math.max(0, fading - dt);
      }
    },
    finish() {
      const to = walkPath.at(-1);
      if (to) {
        const w = host.world(to);
        object.position.set(w.x, 0, w.z);
        walkPath = [];
      }
      if (goalRot !== null) object.rotation.y = goalRot;
      goalRot = null;
      beatPending = false;
      beatLeft = 0;
      walkResolve?.();
      beatResolve?.();
      walkResolve = beatResolve = null;
      if (fadeTo !== null) {
        for (const m of built.materials) {
          const transparent = dim || fadeTo < 1;
          m.opacity = fadeTo;
          m.depthWrite = !transparent;
          if (m.transparent !== transparent) {
            m.transparent = transparent;
            m.needsUpdate = true;
          }
        }
        fadeTo = null;
      }
      if (fading) mixer.update(fading); // the cross-fade's end, held still
      fading = 0;
    },
    destroy() {
      // I2: resolve pending promises
      if (walkResolve) { walkResolve(); walkResolve = null; }
      if (beatResolve) { beatResolve(); beatResolve = null; }
      mixer.stopAllAction();
      mixer.uncacheRoot(built.object);
      object.removeFromParent();
      freeCharacter(built); // its materials and skeletons; the textures and geometry are the asset cache's
    }
  };
}
