import { expect, test, vi } from 'vitest';
import { AnimationClip, Bone, BoxGeometry, Float32BufferAttribute, Group, MeshStandardMaterial, Quaternion, QuaternionKeyframeTrack, Skeleton, SkinnedMesh, Uint16BufferAttribute, Vector3 } from 'three';
import { threeRig } from '../../../src/renderer/cafe/rigs/three';
import type { BuiltCharacter } from '../../../src/renderer/cafe/assets';
import type { CastMember, Cell, Clips, RigHost } from '../../../src/renderer/cafe/theme';
const X = new Vector3(1, 0, 0);
const qx = (d: number) => new Quaternion().setFromAxisAngle(X, (d * Math.PI) / 180);
const track = (a: number, b: number) => new QuaternionKeyframeTrack('root.quaternion', [0, 1], [...qx(a).toArray(), ...qx(b).toArray()]);
function built(): BuiltCharacter {
  const root = new Bone(); root.name = 'root';
  const geo = new BoxGeometry(0.3, 0.8, 0.2), n = geo.attributes.position.count;
  geo.setAttribute('skinIndex', new Uint16BufferAttribute(new Array(n * 4).fill(0), 4));
  geo.setAttribute('skinWeight', new Float32BufferAttribute(Array.from({ length: n }, () => [1, 0, 0, 0]).flat(), 4));
  const mesh = new SkinnedMesh(geo, new MeshStandardMaterial()); mesh.add(root); mesh.bind(new Skeleton([root]));
  return { object: new Group().add(mesh), clips: [new AnimationClip('idle', 1, [track(-30, -30)]), new AnimationClip('walk', 1, [track(0, 90)]), new AnimationClip('talk', 1, [track(0, 60)]), new AnimationClip('wave', 1, [track(0, 45)])], materials: [mesh.material as MeshStandardMaterial], props: {} };
}
const CLIPS: Clips = { idle: 'idle', walk: 'walk', sit: 'idle', work: 'idle', wave: 'wave', talk: 'talk' } as Clips;
const member = { id: 'p', name: 'A', personality: '', voice: '', model: 'm', variant: {}, scale: 1 } as CastMember;
// the real scene's world: an origin and the half-cell offset
const world = (c: Cell) => ({ x: -6 + (c.x + 0.5) * 0.5, z: -4 + (c.z + 0.5) * 0.5 });
const host = (): RigHost => ({ world, project: () => ({ x: 0, y: 0 }), wake: vi.fn(), reduced: () => false, player: () => world({ x: 1, z: 5 }) });
const rootQ = (b: BuiltCharacter) => b.object.getObjectByName('root')!.quaternion.clone();

test('PROBE walk clip keeps playing past the 0.2 s cross-fade', () => {
  const b = built(), r = threeRig(member, host(), b, CLIPS);
  r.pose('idle', 'south', { animate: false });
  void r.walk(Array.from({ length: 12 }, (_, i) => ({ x: i, z: 0 })), { animate: true });
  for (let i = 0; i < 4; i++) r.update(0.1);
  const q1 = rootQ(b); r.update(0.2); const q2 = rootQ(b);
  expect(q1.angleTo(q2)).toBeGreaterThan(0.01);
});
test('PROBE talk clip keeps playing while talking', () => {
  const b = built(), r = threeRig(member, host(), b, CLIPS);
  r.pose('idle', 'south', { animate: false });
  r.talking(true);
  for (let i = 0; i < 4; i++) r.update(0.1);
  const q1 = rootQ(b); r.update(0.2); const q2 = rootQ(b);
  expect(q1.angleTo(q2)).toBeGreaterThan(0.01);
});
test('PROBE interrupted walk: cell is the stopping cell with the real world()', async () => {
  const r = threeRig(member, host(), built(), CLIPS);
  await r.walk([{ x: 0, z: 0 }], { animate: false }); for (let i = 0; i < 3; i++) r.update(0.1);
  const first = r.walk([{ x: 0, z: 0 }, { x: 10, z: 0 }], { animate: true });
  r.update(0.5);
  void r.walk([{ x: 2, z: 0 }], { animate: true });
  await first;
  expect(r.cell).toEqual({ x: 2, z: 0 });
});
test('PROBE destroy mid-walk resolves the walk', async () => {
  const r = threeRig(member, host(), built(), CLIPS);
  let done = false;
  void r.walk([{ x: 0, z: 0 }, { x: 10, z: 0 }], { animate: true }).then(() => (done = true));
  r.update(0.1); r.destroy();
  await new Promise((res) => setImmediate(res));
  expect(done).toBe(true);
});
test('PROBE offline placement keeps 0.4 opacity (cafe.ts posed: walk then faded(true))', async () => {
  const b = built(), r = threeRig(member, host(), b, CLIPS);
  void r.walk([{ x: 3, z: 3 }], { animate: false });
  r.pose('idle', 'south', { animate: false });
  r.faded(true);
  while (r.awake()) r.update(0.016);
  expect(b.materials[0]!.opacity).toBe(0.4);
  expect(b.materials[0]!.transparent).toBe(true);
});
test('PROBE online placement fade is visible (posed: walk then faded(false))', async () => {
  const b = built(), r = threeRig(member, host(), b, CLIPS);
  void r.walk([{ x: 3, z: 3 }], { animate: false });
  r.pose('idle', 'south', { animate: false });
  r.faded(false);
  expect(b.materials[0]!.opacity).toBeLessThan(1);
});
test('PROBE during a walk, cell is the destination (spec 4.4)', () => {
  const r = threeRig(member, host(), built(), CLIPS);
  void r.walk([{ x: 0, z: 0 }, { x: 1, z: 0 }, { x: 2, z: 0 }], { animate: true });
  r.update(0.05);
  expect(r.cell).toEqual({ x: 2, z: 0 });
});
test('PROBE a second beat resolves the first', async () => {
  const r = threeRig(member, host(), built(), CLIPS);
  let done = false;
  void r.beat('thank', { animate: true }).then(() => (done = true));
  void r.beat('thank', { animate: true });
  for (let i = 0; i < 14; i++) r.update(0.1);
  await new Promise((res) => setImmediate(res));
  expect(done).toBe(true);
});
test('PROBE talking(false) returns to the earlier clip', () => {
  const b = built(), r = threeRig(member, host(), b, CLIPS);
  r.pose('idle', 'south', { animate: false });
  const q0 = rootQ(b);
  r.talking(true); r.update(0.5); r.talking(false);
  while (r.awake()) r.update(0.05);
  expect(rootQ(b).angleTo(q0)).toBeLessThan(0.01);
});
test('PROBE no-clip nod moves the head', () => {
  const b = built(), r = threeRig(member, host(), b, { ...CLIPS, talk: undefined } as Clips);
  r.pose('idle', 'south', { animate: false });
  const before = b.object.clone(true); const q0 = rootQ(b); const rot0 = r.object.rotation.y;
  r.talking(true); r.update(0.3);
  const moved = rootQ(b).angleTo(q0) > 0.01 || r.object.rotation.y !== rot0;
  expect(moved).toBe(true); void before;
});
