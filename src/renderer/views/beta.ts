// The Beta screen: The Café switch and its group (scene, sounds, archived count, your character slot, and About the
// art). The group shows only when the switch is on. Your character (phase 2) loads the cast lazily while visible.
import { esc } from '../format';
import { registerView, snapshot, type View } from '../router';
import type { DeepPartial, Settings } from '../../shared/types';
import type { Cast, CafeTheme, CastMember } from '../cafe/theme';
import type { Portraits, Preview } from '../cafe/portrait';

let last: { root: HTMLElement; v: View & { kind: 'beta' } } | null = null;
let creditsOpen = false;

export function renderBeta(root: HTMLElement, v: View & { kind: 'beta' }): void {
  last = { root, v };
  const beta = snapshot().settings.beta ?? {};
  const on = beta.cafe === true;
  const fresh = !root.querySelector('.bset');
  const kept = on && pc?.slot.isConnected && root.contains(pc.slot) ? pc.slot : null; // Your character survives redraws

  root.innerHTML = `<div class="head"><div class="ttl"><span class="name">Beta</span></div></div>
  <div class="bset">
    <div class="srow"><div><h4>The Café</h4>
        <p class="hint">A playful fourth view: a little 3D game where your agents are characters in a coffeehouse. ⌘4 opens it.</p></div>
      <span class="switch"><input type="checkbox" name="cafe" role="switch" aria-label="The Café" ${on ? 'checked' : ''}></span></div>
    <span class="beta-tag" aria-hidden="true">Beta</span>
    <p class="hint">Beta features may change or go away.</p>
    <div class="beta-cafe" ${on ? '' : 'hidden'}>
      <p><b>Scene:</b> Corner Café</p>
      <div class="srow"><div><h4>Sounds</h4>
          <p class="hint">The door, the line, thank-yous and dialogue.</p></div>
        <span class="switch"><input type="checkbox" name="cafeSounds" role="switch" aria-label="Sounds" ${beta.cafeSounds === true ? 'checked' : ''}></span></div>
      <div><h4>Archived agents outside</h4>
        <p class="hint">The most recently archived stand outside the window. 0 hides them.</p>
        <input type="number" name="cafeArchivedShown" aria-label="Archived agents outside" min="0" max="10" value="${beta.cafeArchivedShown ?? 5}"></div>
      <div class="srow"><div><h4>Points and levels</h4>
          <p class="hint">Track your responses and earn badges.</p></div>
        <span class="switch"><input type="checkbox" name="cafePoints" role="switch" aria-label="Points and levels" ${beta.cafePoints === true ? 'checked' : ''}></span></div>
      <div>
        <button type="button" class="btn-reset-points">Reset progress…</button>
      </div>
      <div data-slot="character"></div>
      <details ${creditsOpen ? 'open' : ''}><summary role="button" aria-label="About the art">About the art</summary>
        <section aria-label="About the art" class="credits">${renderCredits()}</section></details>
    </div>
  </div>`;

  const slot = root.querySelector<HTMLElement>('[data-slot="character"]')!;
  if (kept) {
    slot.replaceWith(kept);
    sync();
  } else if (on) void mountCharacter(root, slot);
  else disposeCharacter();

  if (fresh || !root.dataset.listening) {
    root.addEventListener('change', handleChange);
    root.addEventListener('input', handleInput);
    root.addEventListener('click', handleClick);
    root.dataset.listening = 'true';
  }
}

function renderCredits(): string {
  return `<div><p><a href="https://kenney.nl/assets/mini-characters" target="_blank" rel="noopener noreferrer">Mini Characters (2.0)</a> by Kenney (CC0-1.0)</p></div>
  <div><p><a href="https://kenney.nl/assets/furniture-kit" target="_blank" rel="noopener noreferrer">Furniture Kit (2.0)</a> by Kenney (CC0-1.0)</p></div>
  <div><p>Switchboard Café Sounds by Switchboard (CC0-1.0)</p></div>`;
}

function handleChange(e: Event): void {
  const t = e.target;
  if (!(t instanceof HTMLInputElement)) return;

  if (t.name === 'cafe') {
    save({ beta: { cafe: t.checked } });
  } else if (t.name === 'cafeSounds') {
    save({ beta: { cafeSounds: t.checked } });
  } else if (t.name === 'cafePoints') {
    save({ beta: { cafePoints: t.checked } });
  }
}

function handleInput(e: Event): void {
  const t = e.target;
  if (!(t instanceof HTMLInputElement)) return;

  if (t.name === 'cafeArchivedShown') {
    const n = parseInt(t.value, 10);
    if (!isNaN(n) && n >= 0 && n <= 10) {
      save({ beta: { cafeArchivedShown: n } });
    }
  }
}

function handleClick(e: Event): void {
  const t = e.target;
  if (t instanceof HTMLElement && t.closest('details summary')) {
    creditsOpen = !creditsOpen;
  }
  if (t instanceof HTMLElement && t.closest('.btn-reset-points')) {
    if (confirm("Clear your tally, experience and badges? This can't be undone.")) {
      void window.inbox.resetPoints().catch(console.error);
    }
  }
}

// ---------- Your character (DA12, D6/D14, R10, R11) ----------
// The form is the truth while it's open: picks change it and the preview only. Dirty is the form's value against the
// saved one, recomputed on every input and change. cast.ts, the theme and the portraits load with import() (ruling 10).

type Form = { model: string; colours: Record<string, string>; accessories: string[]; wheelchair: boolean };
type Mods = { theme: CafeTheme; playerOf: (c: Cast, saved: unknown) => CastMember; lookClash: (c: Cast, model: string, swaps: Record<string, string>) => string | null };

const PARTS = ['hair', 'skin', 'top', 'bottom', 'shoes']; // the design's rows; a model's other slots (sleeves, hat) follow
const label = (part: string) => part[0]!.toUpperCase() + part.slice(1);
/** Where a part is only a detail of the outfit, which (cast-sheet.js:299). */
const DETAIL: Record<string, Record<string, string>> = {
  'male-d': { top: 'the tie' }, 'male-e': { top: 'the braces' }, 'female-f': { top: 'the vest' }, 'female-d': { top: 'the suit' },
  worker: { top: 'the overalls' }, 'male-b': { hair: 'the beard' }, 'male-c': { top: 'the cap and shirt' }
};
const ACCESSORIES: [string, string][] = [['', 'None'], ['glasses', 'Glasses'], ['sunglasses', 'Sunglasses'], ['hearing', 'Hearing aid']];

type Picker = { slot: HTMLElement; shown: string; m: Mods | null; portraits: Portraits | null; preview: Preview | null; mo: MutationObserver; said: boolean };
let pc: Picker | null = null;

/** Draws the group once its modules land, whether the switch was on at boot or turned on since. */
async function mountCharacter(root: HTMLElement, slot: HTMLElement): Promise<void> {
  disposeCharacter();
  // Settings closing, another screen, or the switch going off takes the slot away: the renderer goes with it
  const mo = new MutationObserver(() => {
    if (pc?.mo === mo && !pc.slot.isConnected) disposeCharacter();
  });
  mo.observe(root, { childList: true });
  const me: Picker = { slot, shown: '', m: null, portraits: null, preview: null, mo, said: false };
  pc = me;
  try {
    const [{ themeFor }, { playerOf, lookClash }, { createPortraits }] = await Promise.all([import('../cafe/themes'), import('../cafe/cast'), import('../cafe/portrait')]);
    if (pc !== me) return; // left while loading
    const m: Mods = { theme: themeFor(snapshot().settings.beta?.cafeTheme), playerOf, lookClash };
    me.m = m;
    drawCharacter(m, saved(m));
    me.portraits = createPortraits(m.theme);
    const look = playerOf(m.theme.cast, formValue());
    me.shown = JSON.stringify(look);
    me.preview = me.portraits.preview(slot.querySelector('canvas')!, look);
  } catch (e) {
    console.error(e);
    if (pc === me) slot.innerHTML = '<p class="hint">Your character couldn’t load.</p>';
  }
}

function disposeCharacter(): void {
  const p = pc;
  if (!p) return;
  pc = null;
  p.mo.disconnect();
  p.portraits?.dispose(); // disposes the preview too, and the renderer
  p.slot.replaceChildren();
}

/** A player as the form shows it: one colour per part (its slot's first cell), one accessory, hex in upper case. */
function formOf(cast: Cast, p: CastMember): Form {
  const colours: Record<string, string> = {};
  for (const [part, cells] of Object.entries(cast.slots[p.model] ?? {})) {
    const hex = cells[0] && p.variant.swaps?.[cells[0]];
    if (hex) colours[part] = hex.toUpperCase();
  }
  return { model: p.model, colours, accessories: p.variant.accessories ?? [], wheelchair: p.variant.wheelchair === true };
}
const saved = (m: Mods): Form => formOf(m.theme.cast, m.playerOf(m.theme.cast, snapshot().settings.beta?.cafePlayer));
const theirs = (m: Mods): Form => formOf(m.theme.cast, m.playerOf(m.theme.cast, null)); // the theme's own player
const same = (a: Form, b: Form) => {
  const k = (f: Form) => JSON.stringify([f.model, Object.entries(f.colours).sort(), f.accessories, f.wheelchair]);
  return k(a) === k(b);
};

function drawCharacter(m: Mods, f: Form): void {
  const { cast } = m.theme;
  pc!.slot.innerHTML = `<section class="pchar" aria-labelledby="pc-title">
    <div class="pc-head"><h4 id="pc-title">Your character</h4>
      <div class="acts"><span class="amod" role="status"></span>
        <button type="button" class="chip ghost" data-pc="reset">Reset</button>
        <button type="button" class="chip pri" data-pc="save" disabled>Save</button></div></div>
    <div class="pc-body">
      <form aria-labelledby="pc-title">
        <div class="arow"><label for="pc-model"><span class="lbl">Model</span><span class="hint">Any of the café's people.</span></label>
          <div class="aed"><select id="pc-model" name="pc-model">${Object.entries(cast.models)
            .map(([id, x]) => `<option value="${esc(id)}">${esc(x.label)}</option>`)
            .join('')}</select></div></div>
        <div class="arow"><label for="pc-wheel"><span class="lbl">Wheelchair</span><span class="hint">You roll instead of walking, and sit in your chair.</span></label>
          <div class="aed"><input type="checkbox" id="pc-wheel" name="pc-wheel"></div></div>
        <div class="pc-parts"></div>
        <fieldset class="arow"><legend class="sr">Accessories</legend><span><span class="lbl" aria-hidden="true">Accessories</span><span class="hint">Glasses or sunglasses, and a hearing aid with either.</span></span>
          <div class="aed">${ACCESSORIES.map(([v, l]) => `<label class="pill"><input type="checkbox" name="pc-acc" value="${v}">${l}</label>`).join('')}</div></fieldset>
      </form>
      <div class="pc-prev"><canvas width="560" height="640" role="img" aria-label="Preview of your character"></canvas><div class="cap"></div></div>
    </div></section>`;
  const sec = pc!.slot.firstElementChild as HTMLElement;
  sec.addEventListener('input', onPick);
  sec.addEventListener('change', onPick);
  sec.addEventListener('click', onButton);
  fill(m, f);
}

/** Puts `f` into the form: the model's parts redrawn, every control set. */
function fill(m: Mods, f: Form): void {
  const sec = pc!.slot;
  sec.querySelector<HTMLSelectElement>('#pc-model')!.value = f.model;
  sec.querySelector<HTMLInputElement>('#pc-wheel')!.checked = f.wheelchair;
  drawParts(m, f);
  const accSet = new Set(f.accessories);
  for (const inp of sec.querySelectorAll<HTMLInputElement>('input[name="pc-acc"]')) {
    inp.checked = accSet.has(inp.value) || (inp.value === '' && accSet.size === 0);
  }
  sync();
}

function drawParts(m: Mods, f: Form): void {
  const { cast } = m.theme, slots = cast.slots[f.model] ?? {};
  pc!.slot.querySelector('.pc-parts')!.innerHTML = [...new Set([...PARTS, ...Object.keys(slots)])]
    .map((part) => {
      const has = !!slots[part]?.length, off = has ? '' : ' disabled', L = label(part), now = f.colours[part] ?? '';
      const sw = [...(cast.swatches[part] ?? [])];
      if (now && !sw.some((s) => s.hex.toUpperCase() === now)) sw.push({ name: now, hex: now }); // a colour off the palette (the theme's own top)
      const hint = !has ? 'Fixed on this model.' : DETAIL[f.model]?.[part] ? `On this model: ${DETAIL[f.model]![part]}.` : '';
      const radio = (v: string, name: string, face: string, cls = 'sw') =>
        `<label class="${cls}" title="${esc(name)}"><input type="radio" name="pc-${part}" value="${esc(v)}"${off}${v.toUpperCase() === now ? ' checked' : ''} aria-label="${L}: ${esc(name)}">${face}</label>`;
      return `<fieldset class="arow"><legend class="sr">${L}</legend><span><span class="lbl" aria-hidden="true">${L}</span><span class="hint">${hint}</span></span>
        <div class="aed">${radio('', 'as the model comes', '<span>—</span>', 'sw own')}${sw.map((s) => radio(s.hex.toUpperCase(), s.name, `<span style="background:${esc(s.hex)}"></span>`)).join('')}</div></fieldset>`;
    })
    .join('');
}

/** The form's current value, read from its controls. */
function formValue(): Form {
  const sec = pc!.slot, model = sec.querySelector<HTMLSelectElement>('#pc-model')!.value, colours: Record<string, string> = {};
  for (const r of sec.querySelectorAll<HTMLInputElement>('.pc-parts input:checked:not(:disabled)')) if (r.value) colours[r.name.slice(3)] = r.value;
  const checked = [...sec.querySelectorAll<HTMLInputElement>('input[name="pc-acc"]:checked')].map((i) => i.value).filter(Boolean);
  const accessories = ACCESSORIES.map(([v]) => v).filter((v) => v && checked.includes(v));
  return { model, colours, accessories, wheelchair: sec.querySelector<HTMLInputElement>('#pc-wheel')!.checked };
}

/** Save, the status line and the preview, from the form against what's saved. */
function sync(): void {
  const m = pc?.m;
  if (!m) return;
  const f = formValue(), dirty = !same(f, saved(m)), cast = m.theme.cast;
  const look = m.playerOf(cast, f), clash = dirty ? m.lookClash(cast, f.model, look.variant.swaps ?? {}) : null;
  const sec = pc!.slot;
  sec.querySelector<HTMLButtonElement>('[data-pc="save"]')!.disabled = !dirty || !!clash;
  sec.querySelector('[role="status"]')!.textContent = clash ? `That's ${clash}'s look; change a colour` : dirty ? 'Unsaved changes' : pc!.said ? 'Saved' : '';
  const accLabels = f.accessories.map((v) => ACCESSORIES.find(([av]) => av === v)?.[1]).filter(Boolean);
  sec.querySelector('.pc-prev .cap')!.textContent = [cast.models[f.model]?.label, f.wheelchair && 'wheelchair', ...accLabels].filter(Boolean).join(' · ');
  const key = JSON.stringify(look); // a Snapshot redraw doesn't restart the preview's cycle
  if (pc!.preview && key !== pc!.shown) {
    pc!.shown = key;
    pc!.preview.set(look);
  }
}

function onPick(e: Event): void {
  const m = pc?.m;
  if (!m) return;
  const inp = e.target as HTMLInputElement;
  if (inp.name === 'pc-acc' && e.type === 'change') {
    const sec = pc!.slot, all = [...sec.querySelectorAll<HTMLInputElement>('input[name="pc-acc"]')];
    const none = all.find((i) => i.value === ''), glasses = all.find((i) => i.value === 'glasses'), sunglasses = all.find((i) => i.value === 'sunglasses');
    if (inp === none && none.checked) all.forEach((i) => { if (i !== none) i.checked = false; });
    else if (none) none.checked = false;
    if (inp === glasses && glasses?.checked && sunglasses) sunglasses.checked = false;
    if (inp === sunglasses && sunglasses?.checked && glasses) glasses.checked = false;
  }
  if ((e.target as Element).id === 'pc-model' && e.type === 'change') drawParts(m, { ...formValue(), colours: {} }); // a new model comes as it is
  pc!.said = false;
  sync();
}

function onButton(e: Event): void {
  const b = (e.target as Element).closest<HTMLButtonElement>('[data-pc]'), m = pc?.m;
  if (!b || !m) return;
  if (b.dataset.pc === 'reset') {
    pc!.said = false;
    return fill(m, theirs(m));
  }
  const f = formValue();
  if (b.disabled || same(f, saved(m))) return;
  // R11: one full patch. The theme's own look writes nulls (back to the scene's player); else a colour saved before
  // and not chosen now is null, so it really goes.
  const was = snapshot().settings.beta?.cafePlayer?.colours ?? {};
  const colours: Record<string, string | null> = { ...f.colours };
  for (const [k, v] of Object.entries(was)) if (typeof v === 'string' && !(k in colours)) colours[k] = null;
  const cafePlayer = same(f, theirs(m)) ? { model: null, colours: null, accessories: null, wheelchair: null } : { ...f, colours };
  save({ beta: { cafePlayer } } as never);
  pc!.said = true;
  b.disabled = true;
  pc!.slot.querySelector('[role="status"]')!.textContent = 'Saved';
}

registerView('beta', (root, v) => renderBeta(root, v as View & { kind: 'beta' }));

const redraw = () => last && renderBeta(last.root, last.v);
const save = (s: DeepPartial<Settings>) =>
  void window.inbox.updateSettings(s).catch((e: unknown) => {
    console.error(e);
    if (last?.root.querySelector('.bset')) redraw();
  });
