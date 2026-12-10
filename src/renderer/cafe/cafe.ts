// The Café's lazy chunk (spec 4.6, 5.1-5.6, 5.12, 6.3): mount and unmount, the room and its characters, the overlay,
// the pills, the text equivalent and the chip. views/home.ts import()s this module; everything three.js touches is
// behind it. Phase 2 has no motion: every character is placed where the model says (ruling 14).
import './cafe.css';
import type { Session, Snapshot } from '../../shared/types';
import { esc } from '../format';
import { kindOf } from '../home/cards';
import { home, homePrefs } from '../home/state';
import { machineOf, navigate, online, snapshot } from '../router';
import { pendingAsk } from '../views/status';
import { clipsOf, createAssetCache, freeCharacter, swapKey, type AssetCache } from './assets';
import { assignCast, castKey, placeKey, playerOf, readStored, restorePlace, type CastMap, type Place } from './cast';
import { createHeader, type Header } from './header';
import { cafeModel, dependencies, type CafeModel } from './model';
import { cellCentre, navGrid, type Grid } from './nav';
import { createOverlay, type Overlay, type OverlayInfo } from './overlay';
import { createPortraits, type Portraits } from './portrait';
import { threeRig } from './rigs/three';
import { createScene, type CafeScene } from './scene';
import type { CafeTheme, CastMember, Cell, Dir, Rig, Seat } from './theme';
import { themeFor } from './themes';
import { cafeSentence } from './words';

const NO_WEBGL = "The café needs 3D graphics, which aren't available right now.";
/** The player's key among the rigs: no session id is empty. */
const ME = '';
/** The line sign (DA9, cafe-view.html:352): the chalkboard, 34 × 44, aria-hidden (D5). */
const SIGN = '<svg viewBox="0 0 40 50" aria-hidden="true"><path d="M8 50L16 2h8l8 48" fill="none" stroke="#6B4129" stroke-width="3"/><rect x="3" y="6" width="34" height="34" rx="3" fill="#2D3532" stroke="#6B4129" stroke-width="2.5"/><text x="20" y="16" text-anchor="middle" font-size="7.5" font-weight="700" fill="#F1ECE0" letter-spacing=".5">LINE</text></svg><span class="n"></span>';

/** Where and how a character is put: a seat, or a cell standing; faded when offline. */
interface Spot { anim: 'idle' | 'sit' | 'work'; face: Dir; cell: Cell; seat?: Seat; offline: boolean }
/** A character's look and pose, so a rig is rebuilt only for a new look and re-posed only for a new pose. */
interface Slot { look: string; pose: string; spot: Spot }

interface Visit {
  pane: HTMLElement;
  theme: CafeTheme;
  grid: Grid;
  map: HTMLElement;
  live: HTMLElement;
  more: HTMLButtonElement;
  list: HTMLElement;
  sign: HTMLElement;
  notice: HTMLElement;
  cache: AssetCache;
  portraits: Portraits;
  overlay: Overlay;
  header: Header;
  scene: CafeScene | null;
  listHtml: string;
  gone: boolean;
  // the per-visit state (spec 5.1)
  model: CafeModel | null;
  seated: string | null;
  talkingTo: string | null;
  rigs: Map<string, Rig>;
  place: Place;
  slots: Map<string, Slot>;
}
let visit: Visit | null = null;

/**
 * Mounts the Café into `root`'s `.hpane.cafe`, built once per visit. On a later render (a Snapshot, the 30 s tick)
 * only what changed is rewritten, and the scene is woken only for a character that moved or changed (P5).
 */
export function mountCafe(root: HTMLElement): void {
  const pane = root.querySelector<HTMLElement>(':scope > .hpane.cafe');
  if (!pane) return;
  if (visit?.pane !== pane) {
    unmountCafe();
    visit = open(pane);
  }
  write(visit, snapshot());
}

/** Leaves the Café: every rig, the asset cache, both renderers and the overlay are disposed. Safe to call twice. */
export function unmountCafe(): void {
  const v = visit;
  if (!v) return;
  visit = null;
  v.gone = true;
  v.cache.dispose(); // a scene still loading resolves at once, and is disposed when it does
  v.scene?.dispose(); // and every rig with it
  v.rigs.clear();
  v.portraits.dispose();
  v.overlay.dispose();
  v.pane.querySelector('canvas')?.remove();
  const g = globalThis as { cafeCache?: AssetCache; cafePortraits?: Portraits };
  delete g.cafeCache;
  delete g.cafePortraits;
}

function open(pane: HTMLElement): Visit {
  const theme = themeFor(snapshot().settings.beta?.cafeTheme);
  pane.setAttribute('aria-live', 'off'); // overrides the main pane's polite region (A6)
  // A2's Tab order is the DOM's: the map, the characters by group, the noticeboard, then the pills (ruling 17)
  pane.innerHTML = `<div class="cafe-stage">
  <canvas aria-hidden="true"></canvas>
  <div class="cafe-map" tabindex="0" role="application" aria-label="${esc(theme.copy.place)}. Arrow keys or WASD walk; Space or Enter talks; Q opens your quests."></div>
  <div class="cafe-sign" aria-hidden="true">${SIGN}</div>
  <div class="hint3d" aria-hidden="true"><kbd>WASD</kbd> or arrows to walk (the camera follows) · click the floor to go there · <kbd>Space</kbd> to talk · <kbd>Q</kbd> quests</div>
  <div class="cafe-chars"></div>
  <div class="cafe-pills">
    <div class="cafe-head"></div>
    <button type="button" class="cafe-more" aria-expanded="false" aria-controls="cafe-morelist" hidden></button>
    <div class="cafe-morelist" id="cafe-morelist" hidden></div>
  </div>
  <p class="cafe-notice">Opening the café…</p>
</div>
<p class="cafe-live sr" aria-live="polite"></p>`;
  const $ = <T extends HTMLElement>(s: string) => pane.querySelector<T>(s)!;
  const cache = createAssetCache(theme), grid = navGrid(theme.nav, theme.scene.place);
  // ponytail: Quests opens nothing until T2.8's quest log; the dialogue (onTalk, onNote) is T2.8's too
  const header = createHeader($('.cafe-head'), { onQuests() {} });
  const v: Visit = {
    pane, theme, grid, map: $('.cafe-map'), live: $('.cafe-live'), more: $('.cafe-more'), list: $('.cafe-morelist'), sign: $('.cafe-sign'),
    notice: $('.cafe-notice'), cache, portraits: createPortraits(theme, cache),
    overlay: createOverlay($('.cafe-chars'), { onTalk() {}, onNote() {}, onOpen: (id) => navigate({ kind: 'session', id, tab: 'thread' }) }),
    header, scene: null, listHtml: '', gone: false,
    model: null, seated: null, talkingTo: null, rigs: new Map(), slots: new Map(),
    place: restorePlace(readStored(localStorage, placeKey(theme.manifest.id)), grid, theme.spots)
  };
  const g = globalThis as { cafeCache?: AssetCache; cafePortraits?: Portraits };
  g.cafeCache = cache;
  g.cafePortraits = v.portraits;
  pane.addEventListener('click', (e) => {
    const t = e.target as Element;
    if (t.closest('.cafe-more')) {
      const show = v.list.hidden;
      v.list.hidden = !show;
      v.more.setAttribute('aria-expanded', String(show));
    }
    const agent = t.closest<HTMLElement>('[data-open]');
    if (agent) navigate({ kind: 'session', id: agent.dataset.open!, tab: 'thread' });
  });
  void start(v);
  return v;
}

async function start(v: Visit): Promise<void> {
  const canvas = v.pane.querySelector('canvas')!;
  try {
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    const scene = await createScene(canvas, v.theme, v.cache, { dark, onFrame: () => placeAll(v) });
    if (v.gone) return scene.dispose();
    v.scene = scene;
    v.notice.hidden = true;
    write(v, snapshot()); // now the characters can be dressed
  } catch (e) {
    console.error(e);
    v.cache.dispose();
    if (v.gone) return;
    canvas.remove();
    v.notice.textContent = NO_WEBGL;
  }
}

const setAttr = (el: Element, name: string, value: string) => {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
};
const setText = (el: Element, text: string) => {
  if (el.textContent !== text) el.textContent = text;
};

/** A look's identity: who, the model and its colours, the accessories and the wheelchair. */
const lookOf = (m: CastMember) => `${m.id}|${swapKey(m.model, m.variant.swaps)}|${(m.variant.accessories ?? []).join(',')}|${m.variant.wheelchair === true}`;

/** Everything a render changes, each part written only when it differs (P5). */
function write(v: Visit, snap: Snapshot): void {
  const t = v.theme, sessions = snap.sessions, byId = new Map(sessions.map((s) => [s.id, s]));

  // Who is who (5.4): stored claims first, written back only when they changed
  const key = castKey(t.manifest.id), raw = localStorage.getItem(key), stored = readStored(localStorage, key);
  const cast = assignCast(sessions, t.cast, stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as CastMap) : {});
  const json = JSON.stringify(cast.stored);
  if (json !== raw) localStorage.setItem(key, json);

  const model = (v.model = cafeModel({
    sessions, asks: snap.asks, sortOrder: homePrefs(snap.settings).sortOrder, archivedShown: snap.settings.beta?.cafeArchivedShown ?? 5,
    seated: v.seated, visit: home.visit, dependencies: dependencies(snap), prevSeats: v.model?.seats ?? new Map(),
    online, pending: (s) => pendingAsk(s) !== null, spots: t.spots, grid: v.grid
  }));
  const label = (s: Session) => machineOf(s)?.label ?? s.machine;
  const machine = (id: string) => snap.machines.find((m) => m.id === id)?.label ?? id;

  // The characters, and you at your table's player seat (phase 2: no walking)
  const seats = [...t.spots.seats, t.spots.myTable.player, t.spots.myTable.guest];
  const want = new Map<string, { member: CastMember; spot: Spot }>();
  for (const c of model.characters) {
    const seat = c.seat ? seats.find((s) => s.id === c.seat) : undefined;
    want.set(c.id, { member: cast.members.get(c.id)!, spot: { anim: c.anim, face: c.face, cell: c.cell, seat, offline: c.offline } });
  }
  const me = playerOf(t.cast, snap.settings.beta?.cafePlayer), mySeat = t.spots.myTable.player;
  want.set(ME, { member: me, spot: { anim: 'sit', face: mySeat.face, cell: mySeat, seat: mySeat, offline: false } });
  setAttr(v.map, 'data-player-cell', `${mySeat.x},${mySeat.z}`);
  setAttr(v.map, 'data-player-look', swapKey(me.model, me.variant.swaps));
  if (v.scene) characters(v, want);

  // The overlay, the pills, the sign, the sentence and the chip
  const info: OverlayInfo = {
    session: (id) => byId.get(id), member: (id) => cast.members.get(id)!, machineLabel: label, machine, kindWords: (a) => kindOf(a)[1],
    moreInside: t.copy.moreInside, moreInLine: t.copy.moreInLine, notes: model.notes
  };
  v.overlay.update(model, info);
  v.overlay.tick();
  v.header.update({ open: model.quests.length, questsOpen: false });
  setText(v.sign.querySelector('.n')!, String(model.line.length));
  const sentence = cafeSentence({
    line: model.line.map((a) => byId.get(a.sessionId!)?.name ?? a.sessionId!), working: model.counts.working, relaxing: model.counts.resting,
    outside: model.counts.outside, signedOut: [...new Set(model.notes.map((a) => machine(a.machine)))]
  });
  setText(v.live, sentence);
  chip(v, model, label);
}

/** Dresses new characters, re-poses moved ones and removes gone ones; the scene renders once for all of it. */
function characters(v: Visit, want: Map<string, { member: CastMember; spot: Spot }>): void {
  const scene = v.scene!;
  for (const [id, slot] of v.slots) {
    if (want.has(id)) continue;
    v.slots.delete(id);
    v.rigs.delete(id);
    scene.removeRig(id);
  }
  for (const [id, { member, spot }] of want) {
    const look = lookOf(member), pose = JSON.stringify([spot.anim, spot.face, spot.cell.x, spot.cell.z, spot.seat?.id, spot.offline]);
    let slot = v.slots.get(id);
    if (!slot || slot.look !== look) {
      // a new character, or a new look (Your character changed): built afresh, the old one gone when it's ready
      slot = { look, pose: '', spot };
      v.slots.set(id, slot);
      const mine = slot;
      v.cache.character(member).then((b) => {
        if (v.gone || v.slots.get(id) !== mine || !b.object.children.length) return freeCharacter(b);
        const rig = threeRig(member, scene.host, b, clipsOf(v.theme, member));
        v.rigs.set(id, rig);
        scene.addRig(id, rig);
        posed(rig, mine);
      }, console.error);
      continue;
    }
    slot.spot = spot;
    const rig = v.rigs.get(id);
    if (rig && slot.pose !== pose) posed(rig, slot);
  }
}

/** Puts a rig where its slot says, at once (ruling 14), faded when offline. */
function posed(rig: Rig, slot: Slot): void {
  const s = slot.spot;
  slot.pose = JSON.stringify([s.anim, s.face, s.cell.x, s.cell.z, s.seat?.id, s.offline]);
  if (s.seat) rig.pose(s.anim, s.face, { animate: false, seat: s.seat });
  else {
    void rig.walk([s.cell], { animate: false });
    rig.pose(s.anim, s.face, { animate: false });
  }
  rig.faded(s.offline);
}

/** After each frame: every character's button over it, the noticeboard's note on the wall, the sign by the line. */
function placeAll(v: Visit): void {
  const host = v.scene?.host, m = v.model;
  if (!host || !m) return;
  for (const [id, rig] of v.rigs) if (id !== ME) v.overlay.place(id, rig.box, rig.head);
  const { cell, origin } = v.theme.nav;
  // the note hangs 0.86 m up on the wall behind the noticeboard cell, as the design's over the door (cafe-scene.js:27)
  // ponytail: "the wall behind" is a cell and a half north; a theme spot when a theme's board isn't by a wall
  const nb = cellCentre(v.theme.nav, v.theme.spots.noticeboard), np = host.project(nb.x, 0.86, nb.z - 1.5 * cell);
  for (const a of m.notes) v.overlay.place(`note-${a.id}`, { x: np.x, y: np.y, w: 0, h: 0 }, np);
  // the sign stands a cell east of the line's head (the design's is beside your table, cafe-scene.js:33), 0.42 m tall
  const q = v.theme.spots.queue[0]!, sx = origin.x + (q.x + 1.5) * cell, sz = origin.z + (q.z + 0.5) * cell;
  const f = host.project(sx, 0, sz), h = host.project(sx, 0.42, sz), k = (f.y - h.y) / 44;
  const at = `translate(${f.x - 17}px, ${f.y - 44}px) scale(${k.toFixed(3)})`;
  if (v.sign.style.transform !== at) v.sign.style.transform = at;
}

/** "+N more inside" (5.5): the agents not drawn, then the away ones under "Outside", not counted. */
function chip(v: Visit, m: CafeModel, label: (s: Session) => string): void {
  const word = (s: Session) => (s.archivedAt != null ? 'outside (archived)' : s.status === 'busy' ? 'working' : 'relaxing') + (online(s) ? '' : ', offline');
  const item = (s: Session) =>
    `<li><button type="button" data-open="${esc(s.id)}"><b>${esc(s.name)}</b><span class="mlabel">${esc(label(s))}</span><span class="s">${esc(word(s))}</span></button></li>`;
  const { inside, away } = m.chip;
  setText(v.more, v.theme.copy.moreInside.replace('{n}', String(inside.length)));
  const none = !inside.length && !away.length;
  if (v.more.hidden !== none) v.more.hidden = none;
  const html = `${inside.length ? `<ul>${inside.map(item).join('')}</ul>` : ''}${away.length ? `<h3>Outside</h3><ul>${away.map(item).join('')}</ul>` : ''}`;
  if (html !== v.listHtml) v.list.innerHTML = v.listHtml = html;
}
