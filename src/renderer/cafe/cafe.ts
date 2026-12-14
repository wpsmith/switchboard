// The Café's lazy chunk (spec 4.6, 5.1-5.6, 5.10, 5.11, 5.12, 6.3): mount and unmount, the room and its characters, the
// overlay, the pills, the text equivalent, the chips, the dialogue and the quest log. views/home.ts import()s this
// module; everything three.js touches is behind it. Each Snapshot's moves (5.7) are played by the director: walk-ins,
// thank-yous, the line moving and leaving. Talking to anyone opens the dialogue where they are, the player staying at
// your table (A4) until T3.8 walks it.
import './cafe.css';
import type { Ask, Session, Snapshot } from '../../shared/types';
import { esc } from '../format';
import { kindOf, sortToggle } from '../home/cards';
import { stripMarkdown } from '../markdown';
import { home, homePrefs } from '../home/state';
import { currentView, machineOf, navigate, online, snapshot } from '../router';
import { pendingAsk } from '../views/status';
import { clipsOf, createAssetCache, freeCharacter, swapKey, type AssetCache } from './assets';
import { assignCast, castKey, heldKey, placeKey, playerOf, readStored, restorePlace, type CastMap, type Place } from './cast';
import { createDialogue, type Dialogue, type Talk } from './dialogue';
import { createDirector, type Director } from './director';
import { createHeader, type Header, type HeaderState } from './header';
import { BREAK } from './copy';
import { cafeModel, dependencies, type CafeModel } from './model';
import { moves, type Move } from './moves';
import { mapKey, screenDirs } from './keys';
import { createPlayer, type Player } from './player';
import { cellCentre, idx, navGrid, step as stepCell, type Grid } from './nav';
import { typing } from '../commands';
import { createOverlay, type Overlay, type OverlayInfo } from './overlay';
import { createPortraits, type Portraits } from './portrait';
import type { QuestRow } from './quest-rows';
import { createQuests, type Quests } from './quests';
import { threeRig } from './rigs/three';
import { createScene, type CafeScene } from './scene';
import { createSounds, soundGate, soundOf, type SoundName, type Sounds } from './sounds';
import type { CafeTheme, CastMember, Cell, Dir, Rig, Seat } from './theme';
import { themeFor } from './themes';
import { cafeSentence, chipLabel, thanksLine, tallyText, levelText } from './words';
import { createYouPanel, type YouPanel } from './you';
import { regularBadgesDue } from './points';
import { BADGES, type BadgeId } from '../../shared/points';
import './you.css';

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
  /** A one-shot polite region, separate from `live` so a newly-earned badge (5.16) isn't clobbered by the next census update. */
  announce: HTMLElement;
  more: HTMLButtonElement;
  list: HTMLElement;
  /** The line's tail chip, "+N more in line" (5.3), and its list. */
  inline: HTMLButtonElement;
  inlineList: HTMLElement;
  sign: HTMLElement;
  /** The sign's last transform, as written: the browser's own reading of it is normalised, so never equal. */
  signAt: string;
  notice: HTMLElement;
  cache: AssetCache;
  portraits: Portraits;
  overlay: Overlay;
  header: Header;
  quests: Quests;
  dialogue: Dialogue;
  you: YouPanel;
  scene: CafeScene | null;
  director: Director | null;
  sounds: Sounds | null;
  /** When the last sound played (ms since epoch), for soundGate's 2 s throttle. */
  lastSound: number;
  /** The player (5.8-5.10, 5.15): created once the ME rig is built, re-made when its look changes. */
  player: Player | null;
  /** The current talk made the player walk away from the table, so closing it walks the player home (5.10). */
  away: boolean;
  /** Bumped per talk, so a walk-up that finishes after the talk was abandoned doesn't open a stale box. */
  talkSeq: number;
  listHtml: string;
  inlineHtml: string;
  gone: boolean;
  // the per-visit state (spec 5.1)
  model: CafeModel | null;
  seated: string | null;
  /** Who the dialogue is with: a session (and the ask it opened on, null for none), or a machine ask. */
  /** `ended`: the agent had ended when the talk began (an ended agent with an open ask still queues, 5.2). */
  talk: { id: string; askId: string | null; ended: boolean } | { note: string } | null;
  members: Map<string, CastMember>;
  rigs: Map<string, Rig>;
  place: Place;
  slots: Map<string, Slot>;
  // what the last write saw, for the next one's moves (5.7)
  /** The Café was shown (on screen and visible). */
  shown: boolean;
  /** The connected machines' ids. */
  connected: Set<string>;
  /** The open asks: ask id to session id. */
  open: Map<string, string>;
  /** Your badge ids from the last render (undefined before the first), so a newly-earned one is announced once (5.16). */
  youBadges?: Set<BadgeId>;
  /** The regulars' badges this visit has asked main to record ('id|scope'), so each is asked for once (5.16). */
  badgesAsked: Set<string>;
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
  v.dialogue.close('closed'); // stop typing and close dialogue
  v.cache.dispose(); // a scene still loading resolves at once, and is disposed when it does
  v.scene?.dispose(); // and every rig with it
  v.sounds?.dispose();
  v.rigs.clear();
  v.portraits.dispose();
  v.overlay.dispose();
  v.pane.querySelector('canvas')?.remove();
  const g = globalThis as { cafeCache?: AssetCache; cafePortraits?: Portraits; cafeScene?: CafeScene };
  delete g.cafeCache;
  delete g.cafePortraits;
  delete g.cafeScene;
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
    <div class="cafe-tail" hidden><button type="button" class="cafe-inline" aria-expanded="false" aria-controls="cafe-inlinelist"></button><div class="cafe-inlinelist" id="cafe-inlinelist" hidden></div></div>
  </div>
  <p class="cafe-notice">Opening the café…</p>
</div>
<p class="cafe-live sr" aria-live="polite"></p>
<p class="cafe-announce sr" aria-live="polite"></p>`;
  const $ = <T extends HTMLElement>(s: string) => pane.querySelector<T>(s)!;
  const cache = createAssetCache(theme), grid = navGrid(theme.nav, theme.scene.place);
  const stage = $('.cafe-stage'), portraits = createPortraits(theme, cache);
  const v: Visit = { // the handlers run later, so they can name the visit they're part of
    pane, theme, grid, map: $('.cafe-map'), live: $('.cafe-live'), announce: $('.cafe-announce'), more: $<HTMLButtonElement>('.cafe-more'), list: $('.cafe-morelist'), sign: $('.cafe-sign'), signAt: '', badgesAsked: new Set(),
    inline: $<HTMLButtonElement>('.cafe-inline'), inlineList: $('.cafe-inlinelist'),
    notice: $('.cafe-notice'), cache, portraits,
    overlay: createOverlay($('.cafe-chars'), {
      onTalk: (id) => onCharacter(v, id),
      onNote: (askId) => talkNote(v, askId),
      onOpen: (id) => navigate({ kind: 'session', id, tab: 'thread' })
    }),
    header: createHeader($('.cafe-head'), {
      onQuests: () => showQuests(v, !v.quests.isOpen()),
      onWhole: (on) => setWhole(v, on),
      onSounds: (on) => { void window.inbox.updateSettings({ beta: { cafeSounds: on } }).catch(console.error); }
    }),
    quests: createQuests(stage, { onChoose: (askId) => chooseQuest(v, askId) }),
    dialogue: createDialogue(stage, {
      // no scene (no WebGL, or still loading): no portrait, and the box keeps the character's initial
      portrait: (m) => (v.scene ? portraits.of(m) : Promise.reject(new Error('no 3D yet'))), bye: theme.copy.bye, themeId: theme.manifest.id,
      talking: (on) => {
        if (on) sound(v, 'blip');
      },
      onClose: () => {
        v.talk = null;
        v.talkSeq++; // a walk-up still in flight must not open a stale box
        const away = v.away;
        v.away = false;
        // focus comes back to the map from the box, or from nowhere (a rewrite took it); never from elsewhere
        const ae = document.activeElement;
        if (!ae || ae === document.body || stage.querySelector('.cafe-dlg')!.contains(ae)) v.map.focus({ preventScroll: true });
        // away from the table, the player walks home (5.10); a walk the user starts meanwhile cancels it (player.hold)
        if (away) void v.player?.home();
      },
      onPick: (id) => pickMore(v, id) // the "+N more inside" list: start a talk with the chosen overflow agent
    }),
    you: createYouPanel(stage, {
      onClose: () => v.map.focus({ preventScroll: true }), // what opened it is gone: focus returns to the map (A4)
      onToggle: (open) => v.header.update({ youOpen: open } as HeaderState) // merged into the header's state
    }),
    scene: null, director: null, sounds: null, lastSound: 0, player: null, away: false, talkSeq: 0, listHtml: '', inlineHtml: '', gone: false,
    model: null, seated: null, talk: null, members: new Map(), rigs: new Map(), slots: new Map(), shown: false, connected: new Set(), open: new Map(),
    place: restorePlace(readStored(localStorage, placeKey(theme.manifest.id)), grid, theme.spots)
  };
  const g = globalThis as { cafeCache?: AssetCache; cafePortraits?: Portraits };
  g.cafeCache = cache;
  g.cafePortraits = v.portraits;
  pane.addEventListener('click', (e) => {
    const t = e.target as Element;
    if (t.closest('.cafe-more')) toggle(v.more, v.list, !!v.list.hidden);
    if (t.closest('.cafe-inline')) toggle(v.inline, v.inlineList, !!v.inlineList.hidden);
    const agent = t.closest<HTMLElement>('[data-open]');
    if (agent) navigate({ kind: 'session', id: agent.dataset.open!, tab: 'thread' });
    const talker = t.closest<HTMLElement>('[data-talk]');
    if (talker) {
      toggle(v.inline, v.inlineList, false);
      talkTo(v, talker.dataset.talk!);
    }
  });
  // The map's keys (5.8): WASD/arrows walk (held keeps walking, repeats ignored), Space/Enter talks, Q opens the quests, Y opens You panel (while points on).
  // The listener is on the map only and preventDefault's when it acts, so every ⌘ binding passes through untouched.
  v.map.addEventListener('keydown', (e) => {
    const snap = snapshot();
    const points = snap.settings.beta?.cafePoints && snap.points;
    const act = mapKey(e, { map: v.map, typing: typing(document.activeElement), points: !!points }, screenDirs(v.theme.camera.yaw));
    if (!act) return;
    e.preventDefault();
    if ('walk' in act) {
      if (!e.repeat) v.player?.hold(act.walk); // held from keydown to keyup; OS auto-repeats are ignored
    } else if ('talk' in act) onTalkKey(v);
    else if ('quests' in act) showQuests(v, !v.quests.isOpen());
    else if ('you' in act && points) {
      if (v.you.isOpen()) v.you.close();
      else v.you.open(points);
    }
  });
  v.map.addEventListener('keyup', (e) => {
    const act = mapKey(e, { map: v.map, typing: false }, screenDirs(v.theme.camera.yaw));
    if (act && 'walk' in act) v.player?.release(act.walk);
  });
  // Held keys are dropped when focus leaves the map or the window hides (5.8, 5.12), so the player never walks on.
  v.map.addEventListener('blur', () => v.player?.clear());
  // Click-to-walk: a click on the map raycasts the floor plane only and walks there by the path-finder (5.8).
  v.map.addEventListener('click', (e) => {
    const c = v.scene?.floorCell(e.clientX, e.clientY);
    if (c) void v.player?.walkTo(c);
  });
  // Focusing a character's overlay button out of the follow view pans the camera to it (5.15, A4).
  $('.cafe-chars').addEventListener('focusin', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('.ch[data-cell]');
    if (!b || !v.player) return;
    const [x, z] = b.dataset.cell!.split(',').map(Number);
    v.player.focus({ x, z });
  });
  // Escape in the quest log closes it, and focus goes back to the map
  stage.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !(e.target as Element).closest('.cafe-quests')) return;
    e.preventDefault();
    showQuests(v, false);
    v.map.focus({ preventScroll: true });
  });
  void start(v);
  return v;
}

/**
 * A Café sound may play now (5.13): sounds on, the Café the view on screen with nothing over it (no Settings modal,
 * dialog or palette), in a visible, focused window; and none within 2 s of `last`. Asked as a sound starts, and again
 * as its file's load resolves (createSounds).
 */
function audible(v: Visit, last = -Infinity): boolean {
  const shown = !v.gone && v.pane.isConnected && home.mode === 'cafe' && currentView()?.kind === 'home' && !document.querySelector('dialog[open], .pal-wrap');
  const on = snapshot().settings.beta?.cafeSounds === true; // muted unless turned on
  return soundGate({ on, shown, focused: document.hasFocus(), visible: document.visibilityState === 'visible', now: Date.now(), last });
}

function sound(v: Visit, name: SoundName): void {
  if (!v.sounds || !audible(v, v.lastSound)) return;
  v.sounds.play(name);
  v.lastSound = Date.now();
}

async function start(v: Visit): Promise<void> {
  const canvas = v.pane.querySelector('canvas')!;
  try {
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    const scene = await createScene(canvas, v.theme, v.cache, { dark, onDrawn: (moved) => placeAll(v, moved), onContext: (s) => context(v, s) });
    if (v.gone) return scene.dispose();
    v.scene = scene;
    v.sounds = createSounds(v.theme, scene.canvas, () => audible(v));
    v.director = createDirector({
      scene, grid: v.grid, spots: v.theme.spots, rigs: v.rigs,
      onClosesTalk: () => v.dialogue.close('closed'),
      land: (id, animate) => {
        const rig = v.rigs.get(id), slot = v.slots.get(id);
        if (!rig || !slot) return false;
        (animate ? arrived : posed)(rig, slot);
        return true;
      },
      thanks: (id, on) => v.overlay.thanks(id, on ? thanksLine(v.members.get(id)?.id ?? id, v.theme.copy.thanks) : null)
    });
    (globalThis as { cafeScene?: CafeScene }).cafeScene = scene; // the e2e hook, as cafeCache is
    scene.onHide(() => {
      v.dialogue.finishTyping();
      v.player?.clear(); // drop held keys (5.12); ponytail: T4.x stops any sound here too
    });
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

/** The WebGL context (5.12): the break notice while it's lost; after 2 s, no 3D, as when there was none to start with. */
function context(v: Visit, s: 'lost' | 'restored' | 'gone'): void {
  if (v.gone) return;
  if (s === 'restored') v.notice.hidden = true;
  else if (s === 'lost') {
    v.notice.textContent = BREAK;
    v.notice.hidden = false;
  } else {
    v.scene?.dispose(); // the asset cache with it
    v.scene = null;
    v.director = null;
    v.player = null; // the rig is gone; a fresh scene re-creates it
    v.rigs.clear();
    v.slots.clear();
    delete (globalThis as { cafeScene?: CafeScene }).cafeScene;
    v.pane.querySelector('canvas')?.remove();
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
  const heldMapKey = heldKey(t.manifest.id);
  const heldRaw = readStored(localStorage, heldMapKey);
  const heldMap = heldRaw && typeof heldRaw === 'object' && !Array.isArray(heldRaw)
    ? new Map(Object.entries(heldRaw as Record<string, string[]>))
    : new Map<string, string[]>();
  const cast = assignCast(sessions, t.cast, stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as CastMap) : {}, heldMap);
  const json = JSON.stringify(cast.stored);
  if (json !== raw) localStorage.setItem(key, json);
  const heldJson = JSON.stringify(Object.fromEntries(cast.held));
  const heldStoredRaw = localStorage.getItem(heldMapKey);
  if (heldJson !== heldStoredRaw) localStorage.setItem(heldMapKey, heldJson);

  v.members = cast.members;

  // Record badges for regulars (spec 5.16)
  if (snap.settings.beta?.cafePoints && snap.points) {
    const haveBadges = new Set(snap.points.badges.map(b => `${b.id}|${b.scope}`));
    const due = regularBadgesDue(snap.points.bySession, cast.stored, cast.held, haveBadges, t.manifest.id);
    for (const badge of due) {
      const key = `${badge.id}|${badge.scope}`;
      if (v.badgesAsked.has(key)) continue; // asked already; renders before main's push would ask again
      v.badgesAsked.add(key);
      void window.inbox.recordBadge(badge.id, badge.scope).catch(console.error);
    }
  }
  // The guest's ask closed, here or anywhere: the table is free, and nobody is seated until you call them (5.10)
  if (v.seated && !isOpen(snap, v.seated)) v.seated = null;

  const prev = v.model;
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
  // Where ME stands now: the player's live cell once it owns the rig, else the remembered place (5.1). A fresh build is
  // placed there; the player drives it from then on, so write() never re-poses ME (it would jump a walk).
  const pcell = v.player ? v.player.cell : v.place.cell, pface = v.player ? v.player.face : v.place.face;
  const atHome = pcell.x === mySeat.x && pcell.z === mySeat.z;
  want.set(ME, {
    member: me,
    spot: atHome
      ? { anim: 'sit', face: mySeat.face, cell: mySeat, seat: mySeat, offline: false }
      : { anim: 'idle', face: pface, cell: { x: pcell.x, z: pcell.z }, offline: false }
  });
  if (!v.player) setAttr(v.map, 'data-player-cell', `${pcell.x},${pcell.z}`); // once it exists, the player writes it per step
  setAttr(v.map, 'data-player-look', swapKey(me.model, me.variant.swaps));
  // The moves from the last write's model to this one (5.7), with what that write saw
  const shown = document.visibilityState === 'visible', openNow = new Set(snap.asks.filter((a) => a.state === 'open').map((a) => a.id));
  const ms = moves(prev, model, {
    shownBoth: v.shown && shown, importing: !!snap.importing, spots: t.spots,
    talkingTo: v.talk && 'id' in v.talk ? v.talk.id : null,
    prevOnline: (id) => v.connected.has(byId.get(id)?.machine ?? ''),
    closed: new Set([...v.open].filter(([a]) => !openNow.has(a)).map(([, sid]) => sid))
  });
  v.shown = shown;
  v.connected = new Set(snap.machines.filter((m) => m.state === 'connected').map((m) => m.id));
  v.open = new Map(snap.asks.filter((a) => a.state === 'open' && a.sessionId).map((a) => [a.id, a.sessionId!]));
  const play = v.scene ? characters(v, want, ms) : [];

  // The overlay, the pills, the sign, the sentence and the chip
  const info: OverlayInfo = {
    session: (id) => byId.get(id), member: (id) => cast.members.get(id)!, machineLabel: label, machine, kindWords: (a) => kindOf(a)[1], kindIcon: (a) => kindOf(a)[0],
    moreInside: t.copy.moreInside, moreInLine: t.copy.moreInLine, notes: model.notes, snap, themeId: t.manifest.id
  };
  v.overlay.update(model, info);
  v.overlay.tick();
  if (v.player) near(v, v.player.cell, v.player.face); // a character that moved may now be beside the player, or not
  v.director?.play(play); // after the overlay, so a thanks mark is drawn on its new button
  // Play sounds for moves (spec §5.13). From every move, not only `play`: a walk-in is a fresh character the director
  // plays once its rig loads, so characters() leaves it out of `play`. Only a move with a sound takes the throttle.
  if (v.sounds && v.scene) {
    const was = new Map(prev?.characters.map((c) => [c.id, c.state]));
    const queued = new Set(model.characters.filter((c) => c.state === 'queued').map((c) => c.id));
    const hit = ms.map((m) => soundOf(m, queued.has(m.id) && was.get(m.id) !== 'queued')).find((n) => n);
    if (hit) sound(v, hit);
  }
  // Update header with points if enabled
  const points = snap.settings.beta?.cafePoints && snap.points;
  // Always set tally/level/onYou (undefined when off): header.update() merges into prior state, so omitting them would
  // carry the old values forward and never remove the pills when points is toggled off.
  const headerState: HeaderState = {
    open: model.quests.length, questsOpen: v.quests.isOpen(), whole: v.place.whole, sounds: snap.settings.beta?.cafeSounds === true,
    tally: points ? tallyText(points.today) : undefined,
    level: points ? `Level ${points.level}` : undefined,
    onYou: points ? () => { if (v.you.isOpen()) v.you.close(); else v.you.open(points); } : undefined
  };
  v.header.update(headerState);
  if (points) v.you.update(points);
  else v.you.close(false); // points went off: the panel goes with the pill (5.16)
  v.quests.update(questRows(v, model, byId, machine), sortToggle());
  v.quests.tick();
  setText(v.sign.querySelector('.n')!, String(model.line.length));
  const sentence = cafeSentence({
    line: model.line.map((a) => byId.get(a.sessionId!)?.name ?? a.sessionId!), working: model.counts.working, relaxing: model.counts.resting,
    outside: model.counts.outside, signedOut: [...new Set(model.notes.map((a) => machine(a.machine)))]
  });
  // Announce a newly-earned "you" badge once in the text equivalent (5.16): only badges that appear since the last
  // render (undefined before the first, so pre-existing badges aren't announced), and only on that render — the next
  // render drops it, so crossing midnight or a reset never re-announces it.
  let earned = '';
  if (points) {
    const now = new Set(points.badges.filter((b) => BADGES[b.id].for === 'you').map((b) => b.id));
    if (v.youBadges) for (const id of now) if (!v.youBadges.has(id)) earned += `You earned ${BADGES[id].name}. `;
    v.youBadges = now;
  } else v.youBadges = undefined;
  setText(v.live, sentence);
  // The badge goes in its own polite region, set only on the render that earns it: it persists (announced once) instead
  // of being wiped by the next census update to `live` (5.16).
  if (earned) setText(v.announce, earned.trim());
  chip(v, model, label);
  tail(v, model, byId);
  talking(v, snap, byId);
}

/** True while `askId` is open and not answered or handled in this visit (whose receipt shows in Home). */
const isOpen = (snap: Snapshot, askId: string) => !home.visit.has(askId) && snap.asks.some((a) => a.id === askId && a.state === 'open');

/** The quest log's rows (5.11): the model's quests, in the line's and Home's order. */
function questRows(v: Visit, m: CafeModel, byId: Map<string, Session>, machine: (id: string) => string): QuestRow[] {
  const drawn = new Set(m.characters.map((c) => c.id));
  return m.quests.map((a) => {
    const s = a.sessionId ? byId.get(a.sessionId) : undefined, [icon, words] = kindOf(a);
    return {
      askId: a.id, icon, words, agent: s?.name ?? machine(a.machine), character: s ? (v.members.get(s.id)?.name ?? '') : '',
      firstLine: stripMarkdown(a.question).split('\n')[0]!.trim(), since: a.since, blocked: a.blocked, hasCharacter: !s || drawn.has(s.id)
    };
  });
}

/** Keeps the open dialogue in step with the Snapshot: it closes when its ask closes or its agent goes or ends (Review Focus 4). */
function talking(v: Visit, snap: Snapshot, byId: Map<string, Session>): void {
  const t = v.talk;
  if (!t) return;
  const talk = talkFor(v, snap, byId, t);
  if (talk) v.dialogue.update(talk);
  else v.dialogue.close('closed'); // no thank-you in phase 2 (thank is T3.7's); the player is already home
}

/** The dialogue's Talk for `t` now, or null when it's over. */
function talkFor(v: Visit, snap: Snapshot, byId: Map<string, Session>, t: NonNullable<Visit['talk']>): Talk | null {
  if ('note' in t) {
    const ask = snap.asks.find((a) => a.id === t.note);
    return ask && isOpen(snap, ask.id) ? { kind: 'note', ask } : null;
  }
  const session = byId.get(t.id), member = v.members.get(t.id);
  // gone, trashed, or ending during the talk (Review Focus 4); one that had already ended still talks about its open ask
  if (!session || !member || session.trashedAt != null || (session.status === 'ended' && !t.ended)) return null;
  if (t.askId === null) return { kind: 'agent', session, member, ask: null };
  const ask = snap.asks.find((a) => a.id === t.askId);
  return ask && isOpen(snap, ask.id) ? { kind: 'agent', session, member, ask } : null;
}

/**
 * Talks to an agent (5.10): a drawn character the player isn't already beside, the player walks up to (and faces) first,
 * then the box opens where it stands; otherwise it opens at once. Without a scene (no WebGL) it opens at once.
 */
function talkTo(v: Visit, id: string, askId?: string): void {
  const c = v.model?.characters.find((x) => x.id === id), p = v.player;
  if (!p || !v.scene || !c || beside(p.cell, c.cell)) return openTalk(v, id, askId, false);
  const my = ++v.talkSeq;
  void p.walkBeside(c.cell, takenCells(v, id)).then(() => {
    if (!v.gone && v.talkSeq === my) openTalk(v, id, askId, true);
  });
}

/** Opens the box on `askId` or the agent's first open ask (none: its status and thread); `away` means a walk-up (5.10). */
function openTalk(v: Visit, id: string, askId: string | undefined, away: boolean): void {
  const snap = snapshot(), byId = new Map(snap.sessions.map((s) => [s.id, s]));
  const first = v.model?.characters.find((c) => c.id === id)?.ask ?? v.model?.line.find((a) => a.sessionId === id);
  const t = { id, askId: askId ?? first?.id ?? null, ended: byId.get(id)?.status === 'ended' }, talk = talkFor(v, snap, byId, t);
  if (!talk) return;
  v.talk = t;
  v.away = away;
  v.dialogue.open(talk);
}

/** True when `a` is the same cell as `b` or one step from it: the player can talk without walking. */
const beside = (a: Cell, b: Cell): boolean => Math.abs(a.x - b.x) + Math.abs(a.z - b.z) <= 1;

/** The cells other drawn characters stand on, for besideCell to avoid (the player stops one short, 5.10). */
function takenCells(v: Visit, exclude: string): ReadonlySet<number> {
  const s = new Set<number>();
  for (const c of v.model?.characters ?? []) if (c.id !== exclude) s.add(idx(v.grid, c.cell));
  return s;
}

/** Space/Enter on the map (5.8): from your seat, call the first in line; walked up to someone/the board, open it. */
function onTalkKey(v: Visit): void {
  const p = v.player, seat = v.theme.spots.myTable.player;
  if (!p || (p.cell.x === seat.x && p.cell.z === seat.z)) return callFirst(v);
  const chars = v.model?.characters ?? [], f = stepCell(p.cell, p.face);
  const near1 = (c: Cell) => Math.abs(c.x - p.cell.x) + Math.abs(c.z - p.cell.z) === 1;
  const c = chars.find((x) => x.cell.x === f.x && x.cell.z === f.z) ?? chars.find((x) => near1(x.cell));
  if (c) return talkTo(v, c.id, c.ask?.id);
  const nb = v.theme.spots.noticeboard; // next to the board: open it (5.10)
  if (Math.abs(p.cell.x - nb.x) + Math.abs(p.cell.z - nb.z) === 1) talkBoard(v);
}

/**
 * Walking up to the noticeboard (5.10): opens the "+N more inside" list ({kind:'more'}) — a button per overflow agent,
 * each starting a talk. With nothing overflowing, the first pinned machine-ask note opens instead.
 */
function talkBoard(v: Visit): void {
  const m = v.model;
  if (!m) return;
  const overflow = [...m.chip.inside, ...m.chip.away];
  if (!overflow.length) {
    const note = m.notes[0];
    if (note) talkNote(v, note.id);
    return;
  }
  const word = (s: Session) => (s.archivedAt != null ? 'outside' : s.status === 'busy' ? 'working' : 'relaxing');
  const items = overflow.map((s) => ({ id: s.id, name: s.name, sub: word(s) }));
  v.talk = null; // a static list; Snapshots don't drive it
  v.away = true; // the player walked to the board; closing it walks home
  v.dialogue.open({ kind: 'more', items });
}

/** Picking an overflow agent from the noticeboard list starts a talk with it (undrawn: its box opens in place). */
function pickMore(v: Visit, id: string): void {
  v.away = false; // don't walk home between the list and the talk
  v.dialogue.close('closed');
  talkTo(v, id);
}

/** Creates (or re-makes, on a look change) the player for the live ME rig, keeping its place (5.1). */
function setupPlayer(v: Visit, rig: Rig): void {
  if (!v.scene) return;
  const prev = v.player;
  prev?.dispose(); // drop the old rig's stepper before the new rig takes over
  const place: Place = prev ? { cell: { x: prev.cell.x, z: prev.cell.z }, face: prev.face, whole: v.place.whole } : v.place;
  v.player = createPlayer({
    scene: v.scene, grid: v.grid, theme: v.theme, rig, place,
    save: (pl) => savePlace(v, pl),
    busy: () => v.talk != null || v.quests.isOpen(),
    step: (cell, face) => onPlayerStep(v, cell, face)
  });
}

const savePlace = (v: Visit, pl: Place): void => {
  v.place = pl;
  localStorage.setItem(placeKey(v.theme.manifest.id), JSON.stringify(pl));
};

/** On each cell the player enters: data-player-cell (once per step, 5.1) and the .near adjacency tag (5.14, A4). */
function onPlayerStep(v: Visit, cell: Cell, face: Dir): void {
  setAttr(v.map, 'data-player-cell', `${cell.x},${cell.z}`);
  near(v, cell, face);
}

/** The .near tag on the character the player stands beside (the faced neighbour, else any), cleared when it moves away. */
function near(v: Visit, cell: Cell, face: Dir): void {
  const chars = v.model?.characters ?? [], f = stepCell(cell, face);
  const adj = chars.filter((c) => Math.abs(c.cell.x - cell.x) + Math.abs(c.cell.z - cell.z) === 1);
  const pick = adj.find((c) => c.cell.x === f.x && c.cell.z === f.z) ?? adj[0];
  v.overlay.near(pick?.id ?? null);
}

/** Whole café (5.15, D1): remembered as `whole`, the camera eases to the fixed view or back to following. */
function setWhole(v: Visit, on: boolean): void {
  savePlace(v, { ...v.place, whole: on });
  v.player?.setWhole(on);
  const snap = snapshot();
  v.header.update({ open: v.model?.quests.length ?? 0, questsOpen: v.quests.isOpen(), whole: on, sounds: snap.settings.beta?.cafeSounds === true });
}

/** The noticeboard's note: its machine ask's dialogue (5.10). */
function talkNote(v: Visit, askId: string): void {
  const snap = snapshot(), t = { note: askId }, talk = talkFor(v, snap, new Map(), t);
  if (!talk) return;
  v.talk = t;
  v.dialogue.open(talk);
}

/**
 * Calls the first in line to your table (5.10): `seated` is its ask, so a guest already there goes back to its place in
 * line, and the dialogue opens. With nobody in line, the guest's dialogue reopens.
 */
function callFirst(v: Visit): void {
  const first = v.model?.line[0];
  if (!first) {
    const guest = v.model?.characters.find((c) => c.state === 'atTable');
    if (guest) talkTo(v, guest.id, guest.ask?.id);
    return;
  }
  v.seated = first.id;
  write(v, snapshot());
  talkTo(v, first.sessionId!, first.id);
}

/** A character's button (A4): the first in line is called to your table; anyone else is talked to where they are. */
function onCharacter(v: Visit, id: string): void {
  const c = v.model?.characters.find((x) => x.id === id);
  if (c?.state === 'queued' && c.queueIndex === 0) return callFirst(v);
  talkTo(v, id, c?.ask?.id);
}

/** Opens or closes the quest log, with every clock fresh; opening it puts focus on the first quest. */
function showQuests(v: Visit, on: boolean): void {
  v.quests.open(on);
  const snap = snapshot();
  v.header.update({ open: v.model?.quests.length ?? 0, questsOpen: on, whole: v.place.whole, sounds: snap.settings.beta?.cafeSounds === true });
  if (on) v.pane.querySelector<HTMLElement>('.cafe-quests [data-quest]')?.focus();
}

/** Choosing a quest (5.11) closes the log and opens its dialogue; an agent past the 25 has no character, so its thread. */
function chooseQuest(v: Visit, askId: string): void {
  showQuests(v, false);
  const a: Ask | undefined = snapshot().asks.find((x) => x.id === askId);
  if (!a) return;
  if (!a.sessionId) return talkNote(v, askId);
  if (!v.model?.characters.some((c) => c.id === a.sessionId)) return navigate({ kind: 'session', id: a.sessionId, tab: 'thread' });
  talkTo(v, a.sessionId, askId);
}

const toggle = (b: HTMLElement, list: HTMLElement, show: boolean) => {
  if (list.hidden === show) list.hidden = !show;
  setAttr(b, 'aria-expanded', String(show));
};

/**
 * Dresses new characters, re-poses changed ones and removes gone ones; the scene renders once for all of it. Returns the
 * moves for the director to play: a new character's enter plays once it's built, and an exit's rig stays until it's out.
 */
function characters(v: Visit, want: Map<string, { member: CastMember; spot: Spot }>, ms: Move[]): Move[] {
  const scene = v.scene!, byId = new Map(ms.map((m) => [m.id, m])), fresh = new Set<string>();
  for (const id of v.slots.keys()) {
    if (want.has(id)) continue;
    v.slots.delete(id);
    if (byId.has(id)) continue; // the director walks it out (exit) or takes it away (fade), then removes it
    v.rigs.delete(id);
    scene.removeRig(id);
  }
  for (const [id, { member, spot }] of want) {
    const look = lookOf(member), pose = poseKey(spot);
    let slot = v.slots.get(id);
    if (!slot || slot.look !== look) {
      // a new character, or a new look (Your character changed): built afresh, the old one gone when it's ready
      slot = { look, pose: '', spot };
      v.slots.set(id, slot);
      fresh.add(id);
      const mine = slot, enter = byId.get(id)?.kind === 'enter' ? byId.get(id)! : null;
      void scene.load(v.cache.character(member).then((b) => {
        if (v.gone || v.slots.get(id) !== mine || !b.object.children.length) return freeCharacter(b);
        const rig = threeRig(member, scene.host, b, clipsOf(v.theme, member));
        v.rigs.set(id, rig);
        scene.addRig(id, rig);
        if (id === ME) setupPlayer(v, rig); // the player owns ME's pose and motion from here
        else if (enter && v.director) v.director.play([enter]);
        else posed(rig, mine);
      }, console.error));
      continue;
    }
    slot.spot = spot;
    const rig = v.rigs.get(id);
    if (id === ME) continue; // the player drives ME; write() must not jump it mid-walk
    if (rig && slot.pose !== pose && !byId.has(id)) posed(rig, slot); // a move lands it where it's going
  }
  return ms.filter((m) => !fresh.has(m.id));
}

const poseKey = (s: Spot) => JSON.stringify([s.anim, s.face, s.cell.x, s.cell.z, s.seat?.id, s.offline]);

/** Settles a rig that walked to its slot's spot: into its seat and clip, cross-fading. */
function arrived(rig: Rig, slot: Slot): void {
  const s = slot.spot;
  slot.pose = poseKey(s);
  rig.pose(s.anim, s.face, { animate: true, seat: s.seat });
  rig.faded(s.offline);
}

/** Puts a rig where its slot says, at once (a first draw, hidden, reduced motion: a jump with a fade), faded when offline. */
function posed(rig: Rig, slot: Slot): void {
  const s = slot.spot;
  slot.pose = poseKey(s);
  if (s.seat) rig.pose(s.anim, s.face, { animate: false, seat: s.seat });
  else {
    void rig.walk([s.cell], { animate: false });
    rig.pose(s.anim, s.face, { animate: false });
  }
  rig.faded(s.offline);
}

/**
 * After each frame: the buttons of the characters that moved (`moved`; null: the camera moved, so all of them) over
 * them, the noticeboard's note on the wall, the sign by the line.
 */
function placeAll(v: Visit, moved: ReadonlySet<string> | null): void {
  const host = v.scene?.host, m = v.model;
  if (!host || !m) return;
  for (const [id, rig] of v.rigs) if (id !== ME && (!moved || moved.has(id))) v.overlay.place(id, rig.box, rig.head);
  const { cell, origin } = v.theme.nav;
  // the note hangs 0.86 m up on the wall behind the noticeboard cell, as the design's over the door (cafe-scene.js:27)
  // ponytail: "the wall behind" is a cell and a half north; a theme spot when a theme's board isn't by a wall
  const nb = cellCentre(v.theme.nav, v.theme.spots.noticeboard), np = host.project(nb.x, 0.86, nb.z - 1.5 * cell);
  for (const a of m.notes) v.overlay.place(`note-${a.id}`, { x: np.x, y: np.y, w: 0, h: 0 }, np);
  // the sign stands a cell east of the line's head (the design's is beside your table, cafe-scene.js:33), 0.42 m tall
  const q = v.theme.spots.queue[0]!, sx = origin.x + (q.x + 1.5) * cell, sz = origin.z + (q.z + 0.5) * cell;
  const f = host.project(sx, 0, sz), h = host.project(sx, 0.42, sz), k = (f.y - h.y) / 44;
  const at = `translate(${f.x - 17}px, ${f.y - 44}px) scale(${k.toFixed(3)})`;
  if (v.signAt !== at) v.sign.style.transform = v.signAt = at;
  // the line's tail chip stands a cell past the last queue cell (5.3)
  const tq = cellCentre(v.theme.nav, v.theme.spots.queue.at(-1)!), tp = host.project(tq.x, 0, tq.z - cell), tail = v.inline.parentElement!;
  const ta = `translate(${Math.round(tp.x)}px, ${Math.round(tp.y)}px) translate(-50%, -50%)`;
  if (tail.style.transform !== ta) {
    tail.style.transform = ta;
    tail.dataset.placed = '';
  }
}

/** "+N more inside" (5.5): the agents not drawn, then the away ones under "Outside", not counted. */
function chip(v: Visit, m: CafeModel, label: (s: Session) => string): void {
  const word = (s: Session) => (s.archivedAt != null ? 'outside (archived)' : s.status === 'busy' ? 'working' : 'relaxing') + (online(s) ? '' : ', offline');
  const item = (s: Session) =>
    `<li><button type="button" data-open="${esc(s.id)}"><b>${esc(s.name)}</b><span class="mlabel">${esc(label(s))}</span><span class="s">${esc(word(s))}</span></button></li>`;
  const { inside, away } = m.chip;
  setText(v.more, chipLabel(v.theme.copy.moreInside, inside.length, away.length));
  const none = !inside.length && !away.length;
  if (v.more.hidden !== none) v.more.hidden = none;
  const html = `${inside.length ? `<ul>${inside.map(item).join('')}</ul>` : ''}${away.length ? `<h3>Outside</h3><ul>${away.map(item).join('')}</ul>` : ''}`;
  if (html !== v.listHtml) v.list.innerHTML = v.listHtml = html;
}

/** "+N more in line" (5.3): a chip at the line's tail, whose list starts a talk with each one past the line. */
function tail(v: Visit, m: CafeModel, byId: Map<string, Session>): void {
  const past = m.line.slice(v.theme.spots.queue.length);
  setText(v.inline, v.theme.copy.moreInLine.replace('{n}', String(m.moreInLine)));
  const wrap = v.inline.parentElement!;
  if (wrap.hidden !== !past.length) wrap.hidden = !past.length;
  if (!past.length) toggle(v.inline, v.inlineList, false);
  const item = (a: Ask) => {
    const s = byId.get(a.sessionId!), [, words] = kindOf(a);
    return `<li><button type="button" data-talk="${esc(a.sessionId!)}"><b>${esc(s?.name ?? a.sessionId)}</b><span class="s">${esc(words)}</span></button></li>`;
  };
  const html = past.length ? `<ul>${past.map(item).join('')}</ul>` : '';
  if (html !== v.inlineHtml) v.inlineList.innerHTML = v.inlineHtml = html;
}
