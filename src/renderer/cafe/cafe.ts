// The Café's lazy chunk (spec 4.6, 5.5, 5.12, 6.3): mount and unmount, the room, the text equivalent and the chip.
// views/home.ts import()s this module; everything three.js touches is behind it.
import './cafe.css';
import type { Session, Snapshot } from '../../shared/types';
import { esc } from '../format';
import { homePrefs } from '../home/state';
import { needsOrder, openNeeds } from '../home/order';
import { machineOf, navigate, online, snapshot } from '../router';
import { createAssetCache, type AssetCache } from './assets';
import { createScene, type CafeScene } from './scene';
import type { CafeTheme } from './theme';
import { themeFor } from './themes';
import { cafeSentence, lineWords } from './words';

const NO_WEBGL = "The café needs 3D graphics, which aren't available right now.";

interface Visit {
  pane: HTMLElement;
  theme: CafeTheme;
  live: HTMLElement;
  more: HTMLButtonElement;
  list: HTMLElement;
  notice: HTMLElement;
  cache: AssetCache;
  scene: CafeScene | null;
  watch: MutationObserver;
  listHtml: string;
  gone: boolean;
}
let visit: Visit | null = null;

/**
 * Mounts the Café into `root`'s `.hpane.cafe`, built once per visit. On a later render (a Snapshot, the 30 s tick)
 * only the sentence and the chip are rewritten, and only when their text changed.
 */
export function mountCafe(root: HTMLElement): void {
  const pane = root.querySelector<HTMLElement>(':scope > .hpane.cafe');
  if (!pane) return;
  if (visit?.pane !== pane) {
    unmountCafe();
    visit = open(root, pane);
  }
  write(visit, snapshot());
}

/** Leaves the Café: the scene, its assets and its renderer are disposed, and the canvas goes. Safe to call twice. */
export function unmountCafe(): void {
  const v = visit;
  if (!v) return;
  visit = null;
  v.gone = true;
  v.watch.disconnect();
  v.cache.dispose(); // a scene still loading resolves at once, and is disposed when it does
  v.scene?.dispose();
  v.pane.querySelector('canvas')?.remove();
}

function open(root: HTMLElement, pane: HTMLElement): Visit {
  const theme = themeFor(snapshot().settings.beta?.cafeTheme);
  pane.setAttribute('aria-live', 'off'); // overrides the main pane's polite region (A6)
  pane.innerHTML = `<div class="cafe-head"></div>
<div class="cafe-stage">
  <canvas aria-hidden="true"></canvas>
  <div class="cafe-map" tabindex="0" role="application" aria-label="${esc(theme.copy.place)}. Arrow keys or WASD walk; Space or Enter talks; Q opens your quests."></div>
  <div class="hint3d" aria-hidden="true"><kbd>WASD</kbd> or arrows to walk (the camera follows) · click the floor to go there · <kbd>Space</kbd> to talk · <kbd>Q</kbd> quests</div>
  <div class="cafe-overlay">
    <button type="button" class="cafe-more" aria-expanded="false" aria-controls="cafe-morelist" hidden></button>
    <div class="cafe-morelist" id="cafe-morelist" hidden></div>
  </div>
  <p class="cafe-notice">Opening the café…</p>
</div>
<p class="cafe-live sr" aria-live="polite"></p>`;
  const $ = <T extends HTMLElement>(s: string) => pane.querySelector<T>(s)!;
  const v: Visit = {
    pane, theme, live: $('.cafe-live'), more: $('.cafe-more'), list: $('.cafe-morelist'), notice: $('.cafe-notice'),
    cache: createAssetCache(theme), scene: null, listHtml: '', gone: false,
    // Opening an agent (or any other view) replaces the pane without views/home.ts hearing of it: leave then too
    watch: new MutationObserver(() => {
      if (!pane.isConnected && visit === v) unmountCafe();
    })
  };
  v.watch.observe(root, { childList: true });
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
    const scene = await createScene(canvas, v.theme, v.cache, { dark: matchMedia('(prefers-color-scheme: dark)').matches });
    if (v.gone) return scene.dispose();
    v.scene = scene;
    v.notice.hidden = true;
  } catch (e) {
    console.error(e);
    v.cache.dispose();
    if (v.gone) return;
    canvas.remove();
    v.notice.textContent = NO_WEBGL;
  }
}

type Row = { s: Session; words: string };

/**
 * Who is where, in phase 1 (spec 5.2, 5.3): the line is each agent's first open ask in Home's order, then the
 * working and the relaxing, each by last activity, newest first. Archived agents are outside, the most recently
 * archived first, as many as beta.cafeArchivedShown and the outside spots allow; the rest are away.
 * ponytail: phase 2's model.ts (T2.1) replaces this with the full state table.
 */
function facts(snap: Snapshot, theme: CafeTheme) {
  const sessions = snap.sessions.filter((s) => !s.trashedAt);
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const needs = openNeeds(snap.asks, snap.sessions);
  const offline = (s: Session) => (online(s) ? '' : ', offline');
  const queued = new Set<string>(), line: Row[] = [];
  for (const a of needsOrder(needs, homePrefs(snap.settings).sortOrder)) {
    const s = a.sessionId ? byId.get(a.sessionId) : undefined;
    if (!s || queued.has(s.id)) continue;
    queued.add(s.id);
    line.push({ s, words: lineWords(line.length, a.blocked) + offline(s) });
  }
  const rest = sessions.filter((s) => !queued.has(s.id) && s.status !== 'ended').sort((x, y) => y.lastActivity - x.lastActivity);
  const inside = (status: Session['status'], words: string): Row[] =>
    rest.filter((s) => s.archivedAt == null && s.status === status).map((s) => ({ s, words: words + offline(s) }));
  const archived = rest.filter((s) => s.archivedAt != null).sort((x, y) => y.archivedAt! - x.archivedAt!);
  const shown = Math.min(snap.settings.beta?.cafeArchivedShown ?? 5, theme.spots.outside.length, archived.length);
  const label = (id: string) => snap.machines.find((m) => m.id === id)?.label ?? id;
  return {
    line, working: inside('busy', 'working'), relaxing: inside('idle', 'relaxing'), shown,
    outside: archived.map((s) => ({ s, words: `outside (archived)${offline(s)}` })),
    signedOut: [...new Set(needs.filter((a) => a.kind === 'machine').map((a) => label(a.machine)))]
  };
}

const item = ({ s, words }: Row): string =>
  `<li><button type="button" data-open="${esc(s.id)}"><b>${esc(s.name)}</b><span class="mlabel">${esc(machineOf(s)?.label ?? s.machine)}</span><span class="s">${esc(words)}</span></button></li>`;

/** The sentence and the chip, each written only when its text changed (P5). */
function write(v: Visit, snap: Snapshot): void {
  const f = facts(snap, v.theme);
  const sentence = cafeSentence({ line: f.line.map((r) => r.s.name), working: f.working.length, relaxing: f.relaxing.length, outside: f.shown, signedOut: f.signedOut });
  if (v.live.textContent !== sentence) v.live.textContent = sentence;
  // In phase 1 nobody is drawn, so the chip lists every agent; the archived are under "Outside" and not counted (5.5)
  const inside = [...f.line, ...f.working, ...f.relaxing];
  const label = v.theme.copy.moreInside.replace('{n}', String(inside.length));
  if (v.more.textContent !== label) v.more.textContent = label;
  const none = !inside.length && !f.outside.length;
  if (v.more.hidden !== none) v.more.hidden = none;
  const html = `<ul>${inside.map(item).join('')}</ul>${f.outside.length ? `<h3>Outside</h3><ul>${f.outside.map(item).join('')}</ul>` : ''}`;
  if (html !== v.listHtml) v.list.innerHTML = v.listHtml = html;
}
