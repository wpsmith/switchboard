// threeRig's poses, the character's dressing and the palette textures (plan Task T2.3).
// No Testcontainers, no WebGL: three's Object3D, AnimationClip and AnimationMixer run in Node. The rig runs on a
// tiny skinned model built here; the dressing runs on the theme's real GLBs, parsed with GLTFLoader.parse.
import { afterEach, describe, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  AnimationClip, Bone, BoxGeometry, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial, Quaternion, QuaternionKeyframeTrack,
  Skeleton, SkinnedMesh, Texture, Uint16BufferAttribute, Vector3, type Material, type Object3D
} from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clipsOf, dressCharacter, paletteTextures, recolor, swapKey, type BuiltCharacter } from '../../../src/renderer/cafe/assets';
import { threeRig, type ThreeRig } from '../../../src/renderer/cafe/rigs/three';
import type { CafeTheme, CastMember, Cell, Clips, Dir, RigHost, Seat } from '../../../src/renderer/cafe/theme';

const DIR = path.join(import.meta.dirname, '../../../src/renderer/cafe/themes/corner-cafe');
const theme = JSON.parse(fs.readFileSync(path.join(DIR, 'theme.json'), 'utf8')) as CafeTheme;

// ---------- the tiny skinned model: a root bone and a head bone, its clips moving the root ----------

const X = new Vector3(1, 0, 0);
const qx = (deg: number) => new Quaternion().setFromAxisAngle(X, (deg * Math.PI) / 180);
const track = (from: number, to: number) => new QuaternionKeyframeTrack('root.quaternion', [0, 1], [...qx(from).toArray(), ...qx(to).toArray()]);
/** sit turns the root from 10° to 100° over its 1 s; idle holds it at -30°; emote-yes nods. */
const sitAt = (t: number) => qx(10 + 90 * t);
const CLIPS: Clips = { idle: 'idle', walk: 'walk', sit: 'sit', work: { clip: 'sit', prop: 'laptop' }, wave: 'emote-yes' };
const member: CastMember = { id: 'patron-1', name: 'Ade', personality: '', voice: '', model: 'male-a', variant: {}, scale: 1 };

let texture: Texture;
function built(): BuiltCharacter {
  const root = new Bone(), head = new Bone();
  root.name = 'root';
  head.name = 'head';
  head.position.y = 0.6;
  root.add(head);
  const geo = new BoxGeometry(0.3, 0.8, 0.2), n = geo.attributes.position.count;
  geo.setAttribute('skinIndex', new Uint16BufferAttribute(new Array(n * 4).fill(0), 4));
  geo.setAttribute('skinWeight', new Float32BufferAttribute(Array.from({ length: n }, () => [1, 0, 0, 0]).flat(), 4));
  texture = new Texture();
  const mat = new MeshStandardMaterial({ map: texture });
  const mesh = new SkinnedMesh(geo, mat);
  mesh.add(root);
  mesh.bind(new Skeleton([root, head]));
  const object = new Group().add(mesh);
  const laptop = new Group().add(new Mesh(new BoxGeometry(0.34, 0.02, 0.24)));
  const clips = [
    new AnimationClip('idle', 1, [track(-30, -30)]),
    new AnimationClip('walk', 1, [track(0, 90)]),
    new AnimationClip('sit', 1, [track(10, 100)]),
    new AnimationClip('emote-yes', 1, [track(0, 20)])
  ];
  return { object, clips, materials: [mat], props: { laptop } };
}
const bone = (b: BuiltCharacter) => b.object.getObjectByName('root')!;

const world = (c: Cell) => ({ x: c.x * 0.5, z: c.z * 0.5 });
function host(o: { reduced?: boolean } = {}): RigHost & { wake: ReturnType<typeof vi.fn> } {
  return { world, project: (x, y, z) => ({ x: 100 * x, y: 400 - 200 * y + 50 * z }), wake: vi.fn(), reduced: () => o.reduced === true, player: () => ({ x: 1, z: 5 }) };
}
const seat = (face: Dir): Seat => ({ id: 'table-0', area: 'table', face, x: 7, z: 9, y: 0.17 });

// ---------- reading directions back out of the world ----------

const dirOf = (v: Vector3): Dir => (Math.abs(v.x) > Math.abs(v.z) ? (v.x > 0 ? 'east' : 'west') : v.z > 0 ? 'south' : 'north');
const opposite = (d: Dir): Dir => ({ north: 'south', south: 'north', east: 'west', west: 'east' })[d] as Dir;
const root = (r: ThreeRig) => r.object;
/** The one child the rig added beside the character: the laptop's holder, or undefined. */
function laptopOf(r: ThreeRig, b: BuiltCharacter): Object3D | undefined {
  const added = r.object.children.filter((c) => c !== b.object);
  expect(added.length).toBeLessThanOrEqual(1);
  return added[0];
}
/** Which way the laptop's screen (the model's +z, cafe-scene.js:49) faces in the world. */
function facingOf(o: Object3D): Dir {
  o.updateWorldMatrix(true, false);
  return dirOf(o.getWorldDirection(new Vector3()));
}
/** Which side of `from` the object stands on, in the world. */
const stepOf = (o: Object3D, from: Object3D): Dir => dirOf(o.getWorldPosition(new Vector3()).sub(from.getWorldPosition(new Vector3())));

// ---------- threeRig ----------

describe('threeRig', () => {
  test('pose cross-fades 0.2 s, then sleeps holding the new clip, and an asleep rig’s mixer is not touched', () => {
    const b = built(), h = host(), r = threeRig(member, h, b, CLIPS);
    r.pose('idle', 'east', { animate: false });
    expect(bone(b).quaternion.angleTo(qx(-30))).toBeLessThan(1e-3);
    r.pose('sit', 'east', { animate: true });
    expect(r.awake()).toBe(true);
    expect(h.wake).toHaveBeenCalled();
    r.update(0.1);
    expect(r.awake()).toBe(true);
    const mid = bone(b).quaternion.clone(); // half idle, half sit
    expect(mid.angleTo(qx(-30))).toBeGreaterThan(0.1);
    expect(mid.angleTo(sitAt(0.1))).toBeGreaterThan(0.1);
    r.update(0.15);
    expect(r.awake()).toBe(false);
    const held = bone(b).quaternion.clone();
    expect(held.angleTo(sitAt(0.25))).toBeLessThan(1e-3); // all sit, 0.25 s in: idle's weight is gone
    r.update(0.5); // a stray call while asleep: the sit clip would have turned the root a further 45°
    expect(bone(b).quaternion.angleTo(held)).toBe(0);
  });

  test('animate: false snaps to the clip’s first frame, and so does reduced motion', () => {
    const b = built(), r = threeRig(member, host(), b, CLIPS);
    r.pose('sit', 'north', { animate: false });
    expect(r.awake()).toBe(false);
    expect(bone(b).quaternion.angleTo(sitAt(0))).toBeLessThan(1e-3);
    const b2 = built(), r2 = threeRig(member, host({ reduced: true }), b2, CLIPS);
    r2.pose('sit', 'north', { animate: true });
    expect(r2.awake()).toBe(false);
    expect(bone(b2).quaternion.angleTo(sitAt(0))).toBeLessThan(1e-3);
  });

  test.each(['north', 'east', 'south', 'west'] as const)('work puts one laptop in front of a %s-facing seat, its screen towards the character (R18)', (face) => {
    const b = built(), r = threeRig(member, host(), b, CLIPS);
    r.pose('work', face, { animate: false, seat: seat(face) });
    const lap = laptopOf(r, b)!;
    expect(lap).toBeDefined();
    expect(lap.getObjectById(b.props.laptop.id)).toBe(b.props.laptop);
    expect(facingOf(root(r))).toBe(face); // the character faces the seat's way
    expect(facingOf(lap)).toBe(opposite(face)); // the seat's face turned 180°: the screen looks back at the character
    expect(stepOf(lap, root(r))).toBe(face); // it sits on the character's facing side
    const at = lap.getWorldPosition(new Vector3()), me = root(r).getWorldPosition(new Vector3());
    expect(at.distanceTo(new Vector3(me.x, at.y, me.z))).toBeCloseTo(0.33, 6); // 0.33 m ahead, as the design's (cafe-scene.js:48-50)
    expect(at.y).toBeCloseTo(0.33, 6); // on the table top, whatever the seat's height
    expect(me.y).toBeCloseTo(0.17, 6); // the character sits at the seat's height
    expect(r.cell).toEqual({ x: 7, z: 9 });
    r.pose('work', face, { animate: false, seat: seat(face) }); // posed again: still the one laptop
    expect(laptopOf(r, b)).toBe(lap);
  });

  test('a seat with `at` puts the sitter there, on the chair, not on its cell centre (ruling [T2.7])', () => {
    const b = built(), r = threeRig(member, host(), b, CLIPS);
    r.pose('sit', 'east', { animate: false, seat: { ...seat('east'), at: { x: 3.13, z: 4.6 } } });
    expect(root(r).position.toArray()).toEqual([3.13, 0.17, 4.6]);
    expect(r.cell).toEqual({ x: 7, z: 9 }); // the cell is still the seat's
    r.pose('sit', 'east', { animate: false, seat: seat('east') }); // without `at`: the cell's centre
    expect(root(r).position.toArray()).toEqual([3.5, 0.17, 4.5]);
  });

  test('every Corner Café seat has `at` on its chair: within a cell of its cell centre', () => {
    const t = theme.spots, all = [t.myTable.player, t.myTable.guest, ...t.seats];
    expect(all.filter((s) => !s.at).map((s) => s.id)).toEqual([]);
    expect(t.myTable.player.at).toEqual({ x: 1.04, z: 5 }); // cafe-scene.js:55, host.x - 0.04
    expect(t.myTable.guest.at).toEqual({ x: 2.26, z: 5 }); // guest.x + 0.04
    expect(t.seats.find((s) => s.id === 'table-0')!.at).toEqual({ x: 2.83, z: 2.55 }); // the first chairCushion, 3.3 - 0.47 (:45)
    expect(t.seats.find((s) => s.id === 'table-5')!.at).toEqual({ x: 7.47, z: 2.55 }); // its chair, not its moved cell (F4)
  });

  test('standing up removes the laptop, so laptops are only at occupied work seats', () => {
    const b = built(), r = threeRig(member, host(), b, CLIPS);
    r.pose('work', 'east', { animate: false, seat: seat('east') });
    expect(laptopOf(r, b)).toBeDefined();
    r.pose('idle', 'east', { animate: false });
    expect(laptopOf(r, b)).toBeUndefined();
    expect(root(r).position.y).toBe(0);
    r.pose('sit', 'east', { animate: false, seat: seat('east') }); // resting at a table: no laptop
    expect(laptopOf(r, b)).toBeUndefined();
    r.pose('work', 'east', { animate: false, seat: seat('east') });
    void r.walk([{ x: 2, z: 2 }], { animate: false }); // leaving the seat takes it away too
    expect(laptopOf(r, b)).toBeUndefined();
  });

  test('a work clip with no prop adds nothing', () => {
    const b = built(), r = threeRig(member, host(), b, { ...CLIPS, work: 'sit' });
    r.pose('work', 'east', { animate: false, seat: seat('east') });
    expect(laptopOf(r, b)).toBeUndefined();
  });

  test('faded sets opacity 0.4, transparent and grey, and holds the clip', () => {
    const b = built(), h = host(), r = threeRig(member, h, b, CLIPS);
    r.pose('idle', 'east', { animate: false });
    r.pose('sit', 'east', { animate: true });
    h.wake.mockClear();
    r.faded(true);
    expect(r.awake()).toBe(false);
    expect(h.wake).toHaveBeenCalledTimes(1); // one frame to show it
    for (const m of b.materials) {
      expect([m.opacity, m.transparent, m.depthWrite]).toEqual([0.4, true, false]);
      expect((m.userData.cafeGrey as { value: number }).value).toBe(1);
    }
    expect(bone(b).quaternion.angleTo(sitAt(0.2))).toBeLessThan(1e-3); // the fade finished at once, then held
    r.pose('idle', 'east', { animate: true }); // offline poses snap
    expect(r.awake()).toBe(false);
    r.faded(false);
    for (const m of b.materials) {
      expect([m.opacity, m.transparent, m.depthWrite]).toEqual([1, false, true]);
      expect((m.userData.cafeGrey as { value: number }).value).toBe(0);
    }
  });

  test('the grey is a shader step after the texture, behind one uniform per material', () => {
    const b = built(), r = threeRig(member, host(), b, CLIPS);
    const m = b.materials[0]!;
    const shader = { uniforms: {} as Record<string, unknown>, fragmentShader: 'void main() {\n#include <map_fragment>\n}', vertexShader: '' };
    m.onBeforeCompile(shader as never, null as never);
    expect(shader.uniforms.cafeGrey).toBe(m.userData.cafeGrey);
    expect(shader.fragmentShader).toMatch(/^uniform float cafeGrey;/);
    expect(shader.fragmentShader).toMatch(/#include <map_fragment>\n.*mix\(diffuseColor\.rgb, vec3\(dot\(diffuseColor\.rgb, vec3\(0\.3, 0\.59, 0\.11\)\)\), cafeGrey\)/);
    r.destroy();
  });

  test('destroy frees the cloned materials, not the shared textures, and leaves the scene', () => {
    const b = built(), r = threeRig(member, host(), b, CLIPS);
    const parent = new Group().add(r.object);
    const freed = b.materials.map((m: Material) => vi.spyOn(m, 'dispose'));
    const shared = vi.spyOn(texture, 'dispose');
    const prop = vi.spyOn((b.props.laptop.children[0] as Mesh).geometry, 'dispose');
    r.pose('work', 'east', { animate: false, seat: seat('east') });
    r.destroy();
    for (const f of freed) expect(f).toHaveBeenCalledTimes(1);
    expect(shared).not.toHaveBeenCalled();
    expect(prop).not.toHaveBeenCalled(); // the laptop's geometry is the cache's
    expect(parent.children).not.toContain(r.object);
  });

  test('destroy frees each skeleton’s bone texture once, as the renderer made it', async () => {
    const rosa = theme.cast.regulars.find((x) => x.id === 'rosa')!;
    const { b } = await dress(rosa);
    const skeletons = [...new Set((meshes(b.object) as SkinnedMesh[]).map((m) => m.skeleton))];
    expect(skeletons.length).toBe(2); // body and head, each its own after SkeletonUtils.clone
    for (const sk of skeletons) sk.computeBoneTexture(); // what WebGLRenderer does on the first render
    const textures = skeletons.map((sk) => vi.spyOn(sk.boneTexture!, 'dispose'));
    const disposed = skeletons.map((sk) => vi.spyOn(sk, 'dispose'));
    threeRig(rosa, host(), b, clipsOf(theme, rosa)).destroy();
    for (const d of disposed) expect(d).toHaveBeenCalledTimes(1);
    for (const t of textures) expect(t).toHaveBeenCalledTimes(1);
    for (const sk of skeletons) expect(sk.boneTexture).toBeNull();
  });

  test('box and head come from host.project of the root and a head-height point', () => {
    const b = built(), h = host(), r = threeRig(member, h, b, CLIPS);
    const project = vi.spyOn(h, 'project');
    void r.walk([{ x: 4, z: 6 }], { animate: false }); // world (2, 0, 3)
    const head = 0.82 * 0.82; // the design's head height times its character scale (cafe-scene.js:39, :577)
    expect(r.head).toEqual({ x: 200, y: 550 - 200 * head });
    expect(project).toHaveBeenLastCalledWith(2, head, 3);
    const ht = 200 * head, w = ht * 0.62;
    const box = r.box;
    expect(project).toHaveBeenCalledWith(2, 0, 3);
    expect(box.x).toBeCloseTo(200 - w / 2, 9);
    expect(box.y).toBeCloseTo(550 - ht, 9);
    expect(box.w).toBeCloseTo(w, 9);
    expect(box.h).toBeCloseTo(ht, 9);
    r.pose('sit', 'east', { animate: false, seat: { ...seat('east'), x: 4, z: 6 } }); // seated, both rise with the seat
    expect(r.head.y).toBeCloseTo(550 - 200 * (0.17 + head), 9);
    expect(r.box.y + r.box.h).toBeCloseTo(550 - 200 * 0.17, 9);
  });

  test('a far-off character’s box is at least 24 px high', () => {
    const r = threeRig(member, { ...host(), project: (x, y) => ({ x, y: -y }) }, built(), CLIPS);
    expect(r.box.h).toBe(24);
    expect(r.box.w).toBeCloseTo(24 * 0.62, 9);
  });

  test('walk(path=[cell], animate: false) jumps there and resolves at once (ruling 14)', async () => {
    const h = host(), r = threeRig(member, h, built(), CLIPS);
    h.wake.mockClear();
    await expect(r.walk([{ x: 3, z: 4 }, { x: 5, z: 6 }], { animate: false })).resolves.toBeUndefined();
    expect(r.cell).toEqual({ x: 5, z: 6 });
    expect(root(r).position.toArray()).toEqual([2.5, 0, 3]);
    expect(h.wake).toHaveBeenCalled();
    await expect(r.beat('thank', { animate: false })).resolves.toBeUndefined();
  });

  // T3.4: walking, beat and talking
  const cells = (n: number): Cell[] => Array.from({ length: n }, (_, i) => ({ x: i, z: 0 }));

  test('walk follows the path at 4 cells a second and resolves', async () => {
    const r = threeRig(member, host(), built(), CLIPS);
    const p = r.walk(cells(4), { animate: true });
    for (let i = 0; i < 11; i++) r.update(0.1);
    await p;
    expect(r.cell).toEqual(cells(4).at(-1));
    expect(r.awake()).toBe(false);
  });

  test('walk at 2 m/s (I5)', () => {
    const r = threeRig(member, host(), built(), CLIPS);
    void r.walk(cells(4), { animate: true }); // 1 m walk at 2 m/s
    r.update(0.25); // 0.5 m
    expect(root(r).position.x).toBeCloseTo(0.5, 6);
  });

  test('a walk over 6 s is sped up to exactly 6 s (R1-I3: real test with straight path)', async () => {
    const r = threeRig(member, host(), built(), CLIPS);
    r.pose('idle', 'east', { animate: false }); // face east to avoid turn delay
    let done = false;
    const p = r.walk(cells(40), { animate: true }).then(() => { done = true; }); // 19.5 m at 2 m/s = 9.75 s, capped to 6 s
    r.update(5.9);
    expect(done).toBe(false);
    expect(r.awake()).toBe(true);
    expect(root(r).position.x).toBeLessThan(19.5);
    r.update(0.1);
    await p;
    expect(done).toBe(true);
    expect(r.awake()).toBe(false);
    expect(r.cell).toEqual({ x: 39, z: 0 });
  });

  test('reduced motion makes walk jump and fade (I5)', async () => {
    const b = built(), r = threeRig(member, host({ reduced: true }), b, CLIPS);
    r.pose('idle', 'north', { animate: false });
    await r.walk([{ x: 5, z: 6 }], { animate: true });
    expect(r.cell).toEqual({ x: 5, z: 6 });
    expect(root(r).position.toArray()).toEqual([2.5, 0, 3]);
    expect(r.awake()).toBe(true); // fade is active
    expect(b.materials[0]!.opacity).toBe(0);
    while (r.awake()) r.update(0.016);
    expect(b.materials[0]!.opacity).toBe(1);
  });

  test('turns at exactly 540 degrees a second (I5)', async () => {
    const r = threeRig(member, host(), built(), CLIPS);
    r.pose('idle', 'north', { animate: false }); // facing north (PI rad)
    const p = r.walk([{ x: 0, z: 1 }], { animate: true }); // turn to south (0 rad)
    r.update(0.1); // 54 degrees = 0.3 * PI rad
    expect(root(r).rotation.y).toBeCloseTo(Math.PI - 0.3 * Math.PI, 6); // exactly 54 degrees turned
    while (r.awake()) r.update(0.016);
    expect(root(r).rotation.y).toBeCloseTo(0, 6); // reached goal
    expect(r.awake()).toBe(false);
    await p;
  });

  test('beat resolves after turn + 1.2s, at once with animate: false', async () => {
    const r = threeRig(member, host(), built(), CLIPS);
    // Face player to skip turn
    const h = host();
    const player = h.player();
    const goalRot = Math.atan2(player.x - 0, player.z - 0);
    r.pose('idle', 'south', { animate: false });
    r.object.rotation.y = goalRot; // already facing player
    const p = r.beat('thank', { animate: true });
    expect(r.awake()).toBe(true);
    for (let i = 0; i < 11; i++) r.update(0.1);
    expect(r.awake()).toBe(true);
    r.update(0.11);
    await p;
    expect(r.awake()).toBe(false);

    const r2 = threeRig(member, host(), built(), CLIPS);
    await expect(r2.beat('thank', { animate: false })).resolves.toBeUndefined();
    expect(r2.awake()).toBe(false);
  });

  test('animate: false jumps there with a 150 ms fade', async () => {
    const b = built(), r = threeRig(member, host(), b, CLIPS);
    r.pose('idle', 'north', { animate: false });
    await r.walk([{ x: 5, z: 6 }], { animate: false });
    expect(r.cell).toEqual({ x: 5, z: 6 });
    expect(root(r).position.toArray()).toEqual([2.5, 0, 3]);
    expect(r.awake()).toBe(true);
    expect(b.materials[0]!.opacity).toBe(0);
    r.update(0.075);
    expect(b.materials[0]!.opacity).toBeCloseTo(0.5, 1);
    r.update(0.075);
    expect(b.materials[0]!.opacity).toBe(1);
    expect(r.awake()).toBe(false);
  });

  test('a new walk resolves the earlier promise at its stopping point (R1-M1: assert position at interrupt)', async () => {
    const r = threeRig(member, host(), built(), CLIPS);
    const first = r.walk([{ x: 0, z: 0 }, { x: 10, z: 0 }], { animate: true });
    r.update(0.5); // walked 1 m at 2 m/s
    const pos = root(r).position.x;
    expect(pos).toBeCloseTo(1, 1);
    const second = r.walk([{ x: 2, z: 0 }], { animate: true });
    await first;
    expect(r.cell.x).toBeCloseTo(2, 0);
    r.update(1);
    await second;
    expect(r.cell).toEqual({ x: 2, z: 0 });
  });

  test('talking plays the talk clip, or a head nod if none', () => {
    const b = built(), r = threeRig(member, host(), b, { ...CLIPS, talk: 'emote-yes' });
    r.pose('idle', 'north', { animate: false });
    r.talking(true);
    expect(r.awake()).toBe(true);
    const q = bone(b).quaternion.clone();
    r.update(0.5);
    expect(bone(b).quaternion.angleTo(q)).toBeGreaterThan(0.1); // head moved
    r.talking(false);
    while (r.awake()) r.update(0.016); // wait for cross-fade back to idle
    expect(r.awake()).toBe(false);

    // without a talk clip: a small head nod
    const b2 = built(), r2 = threeRig(member, host(), b2, CLIPS);
    r2.pose('idle', 'north', { animate: false });
    r2.talking(true);
    expect(r2.awake()).toBe(true);
    r2.talking(false);
    expect(r2.awake()).toBe(false); // no cross-fade for no-clip nod
  });

  // R1-C1: material.version bumps on transparent flips
  test('placement fade bumps material.version on transparent flip (R1-C1)', async () => {
    const b = built(), r = threeRig(member, host(), b, CLIPS);
    r.pose('idle', 'south', { animate: false });
    const v0 = b.materials[0]!.version;
    void r.walk([{ x: 3, z: 3 }], { animate: false });
    r.pose('idle', 'south', { animate: false });
    r.faded(false);
    while (r.awake()) r.update(0.016);
    expect(b.materials[0]!.version).toBeGreaterThan(v0); // bumped after first placement
    const v1 = b.materials[0]!.version;
    void r.walk([{ x: 5, z: 5 }], { animate: false });
    r.pose('idle', 'south', { animate: false });
    r.faded(false);
    while (r.awake()) r.update(0.016);
    expect(b.materials[0]!.version).toBeGreaterThan(v1); // bumped again on second placement
  });

  test('online→offline bumps material.version (R1-C1)', () => {
    const b = built(), r = threeRig(member, host(), b, CLIPS);
    r.pose('idle', 'south', { animate: false });
    void r.walk([{ x: 3, z: 3 }], { animate: false });
    r.pose('idle', 'south', { animate: false });
    r.faded(false);
    while (r.awake()) r.update(0.016);
    const v0 = b.materials[0]!.version;
    r.faded(true);
    while (r.awake()) r.update(0.016);
    expect(b.materials[0]!.version).toBeGreaterThan(v0);
  });

  // R1-I1: beat turns to player first, then waves
  test('beat turns to player at ≤540°/s, then waves for 1.2s (R1-I1)', async () => {
    const b = built(), h = host(), r = threeRig(member, h, b, CLIPS);
    r.pose('idle', 'north', { animate: false }); // facing north (π rad)
    const p = r.beat('thank', { animate: true }); // player at (1, 5), behind the rig at (0, 0), so turn to ~0.197 rad
    const q0 = bone(b).quaternion.clone();
    r.update(0.1); // 54° turn
    expect(root(r).rotation.y).toBeCloseTo(Math.PI - 0.3 * Math.PI, 6);
    expect(bone(b).quaternion.angleTo(q0)).toBeLessThan(0.01); // wave hasn't started yet
    while (r.awake() && bone(b).quaternion.angleTo(q0) < 0.01) r.update(0.016); // wait for wave to start
    expect(bone(b).quaternion.angleTo(q0)).toBeGreaterThan(0.01); // wave started after turn
    for (let i = 0; i < 80; i++) r.update(0.016); // finish wave
    await p;
    expect(r.awake()).toBe(false);
  });

  // R1-I2: nod is pitch of head bone, 4 Hz, rest pose captured only once
  test('no-clip nod pitches head bone at 4 Hz, not object yaw (R1-I2)', () => {
    const b = built(), r = threeRig(member, host(), b, CLIPS);
    const head = b.object.getObjectByName('head');
    expect(head).toBeTruthy(); // head bone exists
    r.pose('idle', 'south', { animate: false });
    const qHead0 = head!.quaternion.clone();
    const rotY0 = root(r).rotation.y;
    r.talking(true);
    expect(r.awake()).toBe(true); // rig should be awake
    r.update(0.0625); // 1/16 s = 0.25 cycles at 4 Hz (peak of sine wave)
    expect(head!.quaternion.angleTo(qHead0)).toBeGreaterThan(0.01); // head moved
    expect(root(r).rotation.y).toBe(rotY0); // object didn't yaw
    r.talking(false);
    expect(head!.quaternion.angleTo(qHead0)).toBeLessThan(0.01); // rest pose restored
  });

  test('talking(true) twice then talking(false) restores exact rest rotation (R1-I2)', () => {
    const b = built(), r = threeRig(member, host(), b, CLIPS);
    const head = b.object.getObjectByName('head')!;
    r.pose('idle', 'south', { animate: false });
    const qHead0 = head.quaternion.clone();
    r.talking(true);
    r.update(0.1);
    r.talking(true); // second talking(true) shouldn't drift
    r.update(0.1);
    r.talking(false);
    expect(head.quaternion.angleTo(qHead0)).toBeLessThan(1e-6); // exact restoration
  });

  // Folded probe tests with descriptive names
  test('walk clip keeps playing past the 0.2s cross-fade (C1)', () => {
    const b = built(), r = threeRig(member, host(), b, CLIPS);
    r.pose('idle', 'south', { animate: false });
    void r.walk(cells(12), { animate: true });
    for (let i = 0; i < 4; i++) r.update(0.1);
    const q1 = bone(b).quaternion.clone();
    r.update(0.2);
    const q2 = bone(b).quaternion.clone();
    expect(q1.angleTo(q2)).toBeGreaterThan(0.01);
  });

  test('talk clip keeps playing while talking', () => {
    const b = built(), r = threeRig(member, host(), b, { ...CLIPS, talk: 'emote-yes' });
    r.pose('idle', 'south', { animate: false });
    r.talking(true);
    for (let i = 0; i < 4; i++) r.update(0.1);
    const q1 = bone(b).quaternion.clone();
    r.update(0.2);
    const q2 = bone(b).quaternion.clone();
    expect(q1.angleTo(q2)).toBeGreaterThan(0.01);
  });

  test('interrupted walk: cell is the new destination (C4, I4)', async () => {
    const r = threeRig(member, host(), built(), CLIPS);
    await r.walk([{ x: 0, z: 0 }], { animate: false });
    for (let i = 0; i < 3; i++) r.update(0.1);
    const first = r.walk([{ x: 0, z: 0 }, { x: 10, z: 0 }], { animate: true });
    r.update(0.5);
    void r.walk([{ x: 2, z: 0 }], { animate: true });
    await first;
    expect(r.cell).toEqual({ x: 2, z: 0 });
  });

  test('destroy mid-walk resolves the walk (I2)', async () => {
    const r = threeRig(member, host(), built(), CLIPS);
    let done = false;
    void r.walk([{ x: 0, z: 0 }, { x: 10, z: 0 }], { animate: true }).then(() => { done = true; });
    r.update(0.1);
    r.destroy();
    await new Promise((res) => setImmediate(res));
    expect(done).toBe(true);
  });

  test('offline placement keeps 0.4 opacity (C3)', async () => {
    const b = built(), r = threeRig(member, host(), b, CLIPS);
    void r.walk([{ x: 3, z: 3 }], { animate: false });
    r.pose('idle', 'south', { animate: false });
    r.faded(true);
    while (r.awake()) r.update(0.016);
    expect(b.materials[0]!.opacity).toBe(0.4);
    expect(b.materials[0]!.transparent).toBe(true);
  });

  test('online placement fade is visible (C3)', async () => {
    const b = built(), r = threeRig(member, host(), b, CLIPS);
    void r.walk([{ x: 3, z: 3 }], { animate: false });
    r.pose('idle', 'south', { animate: false });
    r.faded(false);
    expect(b.materials[0]!.opacity).toBeLessThan(1);
  });

  test('during a walk, cell is the destination (I4)', () => {
    const r = threeRig(member, host(), built(), CLIPS);
    void r.walk([{ x: 0, z: 0 }, { x: 1, z: 0 }, { x: 2, z: 0 }], { animate: true });
    r.update(0.05);
    expect(r.cell).toEqual({ x: 2, z: 0 });
  });

  test('a second beat resolves the first (I3)', async () => {
    const r = threeRig(member, host(), built(), CLIPS);
    let done = false;
    void r.beat('thank', { animate: true }).then(() => { done = true; });
    void r.beat('thank', { animate: true });
    for (let i = 0; i < 14; i++) r.update(0.1);
    await new Promise((res) => setImmediate(res));
    expect(done).toBe(true);
  });

  test('talking(false) returns to the earlier clip (I1)', () => {
    const b = built(), r = threeRig(member, host(), b, { ...CLIPS, talk: 'emote-yes' });
    r.pose('idle', 'south', { animate: false });
    const q0 = bone(b).quaternion.clone();
    r.talking(true);
    r.update(0.5);
    r.talking(false);
    while (r.awake()) r.update(0.05);
    expect(bone(b).quaternion.angleTo(q0)).toBeLessThan(0.01);
  });

  // N2: walking while already faded stays at 0.4 (R1-M2)
  test('walking while faded stays at 0.4 (N2)', async () => {
    const b = built(), r = threeRig(member, host(), b, CLIPS);
    r.pose('idle', 'south', { animate: false });
    r.faded(true);
    while (r.awake()) r.update(0.016);
    expect(b.materials[0]!.opacity).toBe(0.4);
    await r.walk([{ x: 3, z: 3 }], { animate: false });
    r.pose('idle', 'south', { animate: false });
    while (r.awake()) r.update(0.016);
    expect(b.materials[0]!.opacity).toBe(0.4);
  });

  // N10: depthWrite restored at fade end (R1-M2)
  test('offline fade ends with depthWrite false (N10)', () => {
    const b = built(), r = threeRig(member, host(), b, CLIPS);
    r.pose('idle', 'south', { animate: false });
    void r.walk([{ x: 3, z: 3 }], { animate: false });
    r.pose('idle', 'south', { animate: false });
    r.faded(true);
    while (r.awake()) r.update(0.016);
    expect(b.materials[0]!.depthWrite).toBe(false);
  });

  test('the character stands at the design’s 0.82 scale, times its own', () => {
    const b = built();
    b.object.scale.setScalar(1.04);
    threeRig(member, host(), b, CLIPS);
    expect(b.object.scale.x).toBeCloseTo(0.82 * 1.04, 9);
  });

  test('no head, no talk clip: rig sleeps after talking(true) (R2-M2)', () => {
    function builtNoHead(): BuiltCharacter {
      const root = new Bone();
      root.name = 'root';
      const geo = new BoxGeometry(0.3, 0.8, 0.2), n = geo.attributes.position.count;
      geo.setAttribute('skinIndex', new Uint16BufferAttribute(new Array(n * 4).fill(0), 4));
      geo.setAttribute('skinWeight', new Float32BufferAttribute(Array.from({ length: n }, () => [1, 0, 0, 0]).flat(), 4));
      const mat = new MeshStandardMaterial();
      const mesh = new SkinnedMesh(geo, mat);
      mesh.add(root);
      mesh.bind(new Skeleton([root]));
      const object = new Group().add(mesh);
      const clips = [new AnimationClip('idle', 1, [track(-30, -30)])];
      return { object, clips, materials: [mat], props: {} };
    }
    const b = builtNoHead(), r = threeRig(member, host(), b, CLIPS);
    r.pose('idle', 'north', { animate: false });
    r.talking(true);
    expect(r.awake()).toBe(false);
  });

  test('cafe.ts posed() path: walk then faded bumps version before first update (R2-I1)', () => {
    const b = built(), r = threeRig(member, host(), b, CLIPS);
    r.pose('idle', 'south', { animate: false });
    void r.walk([{ x: 3, z: 3 }], { animate: false });
    r.pose('idle', 'south', { animate: false });
    r.faded(false);
    while (r.awake()) r.update(0.016);
    expect(b.materials[0]!.transparent).toBe(false);
    const v1 = b.materials[0]!.version;
    void r.walk([{ x: 5, z: 5 }], { animate: false });
    r.pose('idle', 'south', { animate: false });
    r.faded(true);
    expect(b.materials[0]!.version).toBeGreaterThan(v1);
    expect(b.materials[0]!.transparent).toBe(true);
    while (r.awake()) r.update(0.016);
    expect(b.materials[0]!.opacity).toBe(0.4);
  });

  test('nod frequency is 4 Hz: at t=0.125s, 4 Hz is at rest but 2 Hz moved (R2-M4, R2e)', () => {
    const b = built(), r = threeRig(member, host(), b, CLIPS);
    const head = b.object.getObjectByName('head')!;
    r.pose('idle', 'south', { animate: false });
    const qHead0 = head.quaternion.clone();
    r.talking(true);
    r.update(0.125);
    expect(head.quaternion.angleTo(qHead0)).toBeLessThan(0.01);
  });

  test('fade end bumps material.version on transparent flip (R2-M4, R2c)', () => {
    const b = built(), r = threeRig(member, host(), b, CLIPS);
    r.pose('idle', 'south', { animate: false });
    void r.walk([{ x: 3, z: 3 }], { animate: false });
    r.pose('idle', 'south', { animate: false });
    r.faded(false);
    expect(b.materials[0]!.transparent).toBe(true);
    const v0 = b.materials[0]!.version;
    while (r.awake()) r.update(0.016);
    expect(b.materials[0]!.transparent).toBe(false);
    expect(b.materials[0]!.version).toBeGreaterThan(v0);
  });

  test('jump during animated walk clears old path and stays at jump cell (R2-M4, M12′)', async () => {
    const r = threeRig(member, host(), built(), CLIPS);
    r.pose('idle', 'east', { animate: false });
    const p = r.walk(cells(40), { animate: true });
    r.update(0.5);
    const jumped = r.walk([{ x: 10, z: 10 }], { animate: false });
    await Promise.all([p, jumped]);
    expect(r.cell).toEqual({ x: 10, z: 10 });
    expect(root(r).position.x).toBeCloseTo(5, 1);
    expect(root(r).position.z).toBeCloseTo(5, 1);
  });

  test('real Kenney GLB: walk plays real clip, nod finds head bone (R2-M3)', async () => {
    const maleB = theme.cast.regulars.find((m) => m.model === 'male-b')!;
    const { b } = await dress(maleB);
    const r = threeRig(maleB, host(), b, clipsOf(theme, maleB));
    r.pose('idle', 'south', { animate: false });
    const head = b.object.getObjectByName('head');
    expect(head).toBeTruthy();

    void r.walk(cells(12), { animate: true });
    for (let i = 0; i < 4; i++) r.update(0.1);
    const skeletons = [...new Set((meshes(b.object) as SkinnedMesh[]).map((m) => m.skeleton))];
    const bones0 = skeletons[0]!.bones.map((b) => b.quaternion.clone());
    r.update(0.2);
    const bones1 = skeletons[0]!.bones.map((b) => b.quaternion.clone());
    let moved = false;
    for (let i = 0; i < bones0.length; i++) {
      if (bones0[i]!.angleTo(bones1[i]!) > 0.01) {
        moved = true;
        break;
      }
    }
    expect(moved).toBe(true);

    const qHead0 = head!.quaternion.clone();
    r.talking(true);
    r.update(0.0625);
    expect(head!.quaternion.angleTo(qHead0)).toBeGreaterThan(0.01);
    r.talking(false);
    expect(head!.quaternion.angleTo(qHead0)).toBeLessThan(0.01);
  });

  test('finish() jumps a walk, a beat, a fade and a cross-fade to their ends, and the rig sleeps (5.12: shown again, blur)', async () => {
    const b = built(), r = threeRig(member, host(), b, CLIPS);
    r.pose('idle', 'south', { animate: false });
    const walked = r.walk([{ x: 1, z: 0 }, { x: 2, z: 0 }, { x: 2, z: 3 }], { animate: true });
    r.update(0.1);
    r.finish();
    await walked;
    expect(root(r).position.toArray()).toEqual([1, 0, 1.5]);
    expect(r.awake()).toBe(false);
    // a beat: no turn, no wave
    const beat = r.beat('thank', { animate: true });
    r.finish();
    await beat;
    expect(r.awake()).toBe(false);
    // a placement fade, offline: straight to 0.4
    r.faded(true);
    void r.walk([{ x: 4, z: 4 }], { animate: false });
    expect(b.materials[0]!.opacity).toBe(0);
    r.finish();
    expect([b.materials[0]!.opacity, b.materials[0]!.transparent, b.materials[0]!.depthWrite]).toEqual([0.4, true, false]);
    expect(r.awake()).toBe(false);
    // a cross-fade
    r.faded(false);
    r.pose('sit', 'north', { animate: true });
    expect(r.awake()).toBe(true);
    r.finish();
    expect(r.awake()).toBe(false);
    expect(bone(b).quaternion.angleTo(sitAt(0.2))).toBeLessThan(1e-3); // all sit, at the fade's end, held
  });
});

// ---------- swapKey, recolor and the palette textures ----------

test('swapKey sorts swaps', () => {
  expect(swapKey('male-a', { '9,2': '#000000', '1,1': '#ffffff' })).toBe(swapKey('male-a', { '1,1': '#ffffff', '9,2': '#000000' }));
  expect(swapKey('male-a', { '1,1': '#FFFFFF' })).toBe(swapKey('male-a', { '1,1': '#ffffff' })); // the same colour is the same texture
  expect(swapKey('male-a', { '1,1': '#ffffff' })).not.toBe(swapKey('male-b', { '1,1': '#ffffff' }));
  expect(swapKey('male-a', { '1,1': '#ffffff' })).not.toBe(swapKey('male-a', { '1,1': '#fffffe' }));
  expect(swapKey('male-a', undefined)).toBe(swapKey('male-a', {}));
});

/** A 2D canvas stand-in over one RGBA buffer: just the calls recolor makes. */
function fakeDocument() {
  return {
    createElement: () => {
      const cv = { width: 0, height: 0, data: new Uint8ClampedArray(0) };
      const ctx = {
        drawImage(img: { data: Uint8ClampedArray }) {
          cv.data = new Uint8ClampedArray(img.data);
        },
        getImageData(x: number, y: number, w: number, h: number) {
          const data = new Uint8ClampedArray(w * h * 4);
          for (let r = 0; r < h; r++) data.set(cv.data.subarray(((y + r) * cv.width + x) * 4, ((y + r) * cv.width + x + w) * 4), r * w * 4);
          return { data, width: w, height: h };
        },
        putImageData(img: { data: Uint8ClampedArray; width: number; height: number }, x: number, y: number) {
          for (let r = 0; r < img.height; r++) cv.data.set(img.data.subarray(r * img.width * 4, (r + 1) * img.width * 4), ((y + r) * cv.width + x) * 4);
        }
      };
      return Object.assign(cv, { getContext: () => ctx });
    }
  };
}
/** A 32 × 8 palette: 16 × 4 cells of 2 × 2 px, every pixel grey 120, except cell (1,1)'s two shades, 100 and 200. */
function palette() {
  const data = new Uint8ClampedArray(32 * 8 * 4).fill(120);
  for (let y = 2; y < 4; y++) for (let x = 2; x < 4; x++) data.fill(x === 2 ? 100 : 200, (y * 32 + x) * 4, (y * 32 + x) * 4 + 3);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return { width: 32, height: 8, data };
}
const px = (cv: { data: Uint8ClampedArray }, x: number, y: number) => [...cv.data.subarray((y * 32 + x) * 4, (y * 32 + x) * 4 + 4)];

describe('recolor and the palette textures', () => {
  afterEach(() => vi.unstubAllGlobals());

  test('recolor paints a cell in the new colour, keeping its shading, and leaves the other cells alone (characters.js:285-302)', () => {
    vi.stubGlobal('document', fakeDocument());
    const cv = recolor(palette() as never, { '1,1': '#ff8040' }) as unknown as { width: number; height: number; data: Uint8ClampedArray };
    expect([cv.width, cv.height]).toEqual([32, 8]);
    // the cell's mean is 150: the darker half is 2/3 of the colour, the lighter 4/3, clamped at 255
    expect(px(cv, 2, 2)).toEqual([170, 85, 43, 255]);
    expect(px(cv, 3, 3)).toEqual([255, 171, 85, 255]);
    expect(px(cv, 0, 0)).toEqual([120, 120, 120, 255]);
    expect(px(cv, 4, 2)).toEqual([120, 120, 120, 255]);
  });

  test('textures are made once per swap set, copy the source’s sampling, and are freed with the cache', () => {
    vi.stubGlobal('document', fakeDocument());
    const t = paletteTextures(), map = new Texture(palette());
    map.flipY = false;
    map.colorSpace = 'srgb';
    const a = t.paint('male-a', { '1,1': '#ff8040', '9,2': '#000000' }, map);
    expect(a).not.toBe(map);
    expect(t.paint('male-a', { '9,2': '#000000', '1,1': '#ff8040' }, map)).toBe(a);
    const other = t.paint('male-a', { '1,1': '#000000' }, map);
    expect(other).not.toBe(a);
    expect(t.paint('male-a', undefined, map)).toBe(map); // no swaps: the GLB's own texture, shared
    expect(t.paint('male-a', {}, map)).toBe(map);
    expect([a.flipY, a.colorSpace]).toEqual([false, 'srgb']);
    const freed = [vi.spyOn(a, 'dispose'), vi.spyOn(other, 'dispose')], own = vi.spyOn(map, 'dispose');
    t.dispose();
    for (const f of freed) expect(f).toHaveBeenCalledTimes(1);
    expect(own).not.toHaveBeenCalled(); // the GLB's texture goes with the GLB
    expect(t.paint('male-a', { '1,2': '#123456' }, map)).toBe(map); // after leaving: nothing new is made
  });
});

// ---------- the dressing, on the real GLBs ----------

/** Parses a theme GLB in Node. The palette image can't decode here, so a stand-in texture of its size takes its place. */
async function glb(file: string): Promise<GLTF> {
  const buf = fs.readFileSync(path.join(DIR, 'assets', file));
  const loader = new GLTFLoader();
  loader.register(() => ({ name: 'node-texture', loadTexture: () => Promise.resolve(new Texture({ width: 512, height: 512 })) }) as never);
  return loader.parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
}
async function dress(m: CastMember) {
  const c = theme.cast, v = m.variant;
  const body = await glb(c.models[m.model]!.file);
  const accessories = Object.fromEntries(await Promise.all((v.accessories ?? []).map(async (a) => [a, await glb(c.accessories[a]!.file)] as const)));
  const wheelchair = v.wheelchair ? await glb(c.accessories.wheelchair!.file) : undefined;
  const laptop = (await glb(theme.scene.models.laptop!)).scene.clone(true);
  const painted: Texture[] = [];
  const b = dressCharacter(theme, m, { body, wheelchair, accessories, props: { laptop } }, (map) => {
    const t = new Texture(map.image);
    painted.push(t);
    return t;
  });
  return { b, body, painted };
}
const meshes = (o: Object3D) => {
  const out: Mesh[] = [];
  o.traverse((x) => (x as Mesh).isMesh && out.push(x as Mesh));
  return out;
};

describe('dressCharacter, on the real GLBs', () => {
  test('a SkeletonUtils clone with its own skeleton, one recoloured material, and the source left as it was', async () => {
    const rosa = theme.cast.regulars.find((r) => r.id === 'rosa')!;
    const { b, body, painted } = await dress(rosa);
    const skinned = meshes(b.object) as SkinnedMesh[];
    expect(skinned.length).toBe(2); // body and head
    const sources = meshes(body.scene) as SkinnedMesh[];
    for (const s of skinned) {
      expect(s.isSkinnedMesh).toBe(true);
      expect(sources.map((x) => x.skeleton)).not.toContain(s.skeleton);
      for (const bone of s.skeleton.bones) expect(b.object.getObjectById(bone.id)).toBe(bone); // its bones are its own
    }
    expect(new Set(skinned.map((s) => s.material)).size).toBe(1); // one material for the character
    expect(b.materials).toEqual([skinned[0]!.material]);
    expect(sources.map((s) => s.material)).not.toContain(skinned[0]!.material);
    expect(painted.length).toBe(1);
    expect((skinned[0]!.material as MeshStandardMaterial).map).toBe(painted[0]);
    for (const s of sources) expect((s.material as MeshStandardMaterial).map).not.toBe(painted[0]);
    expect(b.clips).toBe(body.animations);
    for (const want of ['idle', 'walk', 'sit', 'emote-yes', 'wheelchair-sit']) expect(AnimationClip.findByName(b.clips, want)).toBeTruthy();
    expect(Object.keys(b.props)).toEqual(['laptop']);
    expect(b.object.scale.x).toBe(1);
  });

  test('accessories hang on the head bone at the theme’s offsets, with materials of their own', async () => {
    const dot = theme.cast.regulars.find((r) => r.id === 'dot')!;
    const { b } = await dress(dot);
    const head = b.object.getObjectByName('head')!;
    expect(head.type).toBe('Bone');
    const on = head.children.filter((c) => !(c as Bone).isBone);
    expect(on.length).toBe(2);
    expect(on.map((o) => o.position.toArray())).toEqual([theme.cast.accessories.glasses!.pos, theme.cast.accessories.hearing!.pos]);
    expect(b.materials.length).toBe(3); // the body's, the glasses' and the hearing aid's: faded() reaches all of it
    for (const o of on) for (const m of meshes(o)) expect(b.materials).toContain(m.material);
    expect(b.object.scale.x).toBeCloseTo(0.96, 9);
  });

  test('the wheelchair goes on the root, and a wheelchair member’s clips are the wheelchair’s', async () => {
    const amara = theme.cast.regulars.find((r) => r.id === 'amara')!;
    const { b } = await dress(amara);
    const chair = b.object.children.find((c) => c.name === 'wheelchair' || meshes(c).some((m) => m.name.startsWith('wheelchair')));
    expect(chair).toBeDefined();
    expect(chair!.parent).toBe(b.object);
    expect(b.materials.length).toBe(2);
    expect(clipsOf(theme, amara)).toEqual({ ...theme.cast.clips, ...theme.cast.wheelchairClips });
    expect(clipsOf(theme, { ...theme.cast.player, personality: '', voice: '', variant: { wheelchair: true } }).idle).toBe('wheelchair-sit'); // R10
    expect(clipsOf(theme, theme.cast.regulars[0]!)).toEqual(theme.cast.clips);
  });
});
