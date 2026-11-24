// The Appearance screen (colour palettes spec 5.8), ported from the mockup's appearanceHTML, card and mini: the
// mode, the ten palettes, Your palettes and the logo-mark switch. Each choice writes at once; the palette's CSS
// comes back from main (spec 5.5), so nothing here paints the app. Each mini window sets its own palette's
// variables inline, in the mode in effect. The editor (`edit` set) is drawn elsewhere (spec 5.9).
import mark from '../../../build/logo-mark.svg?raw';
import { PALETTES, appearanceOf, customPalettes, resolvePalette, type Palette } from '../../shared/appearance';
import type { CustomPalette, DeepPartial, Settings } from '../../shared/types';
import { esc } from '../format';
import { navigate, registerView, snapshot, type View } from '../router';
import { renderEditor } from './appearance-editor';

type Mode = 'light' | 'dark';
const SB = PALETTES[0];
const MODES = [['light', 'Light'], ['dark', 'Dark'], ['system', 'Match system']] as const;
const SWATCHES = ['win', 'side', 'ink', 'teal', 'wait', 'late'];

/** The mark's own variables: the palette's accent, or Switchboard teal in every palette (spec 5.7). */
export const markVars = (follow: boolean, m: Mode) =>
  follow ? '--mark-accent:var(--teal);--mark-dot:var(--mark-wait)' : `--mark-accent:${SB[m].teal};--mark-dot:${SB[m]['mark-wait']}`;
export const MARK = (style: string) => mark.replace('<svg class="mark"', `<svg class="mark" style="${esc(style)}"`);

/** The window in miniature, in `p`'s variables (validated colours only: customToPalette). */
const mini = (p: Palette, m: Mode, follow: boolean) => {
  const style = Object.entries(p[m]).map(([k, x]) => `--${k}:${x}`).join(';') + ';' + markVars(follow, m);
  return `<div class="mini" aria-hidden="true" style="${esc(style)}"><div class="mb"><i></i><i></i><i></i>${MARK('')}</div><div class="mx"><div class="ms"><span class="t"></span><span class="sel"></span><span></span><span class="t"></span><span></span></div>
  <div class="mm2"><div class="mc l"><b>docs-91</b><span class="pill l">1h</span></div><div class="mc"><b>api-7a</b><span class="pill w">4m</span></div><div class="mr"><span class="mdot"></span><span class="mtx">Aa running</span><span class="mbt">Send</span></div></div></div></div>`;
};

const card = (q: Palette, chosen: boolean, m: Mode, follow: boolean) =>
  `<label class="pcard"><input type="radio" name="palette" value="${esc(q.id)}" ${chosen ? 'checked' : ''}>${mini(q, m, follow)}<span class="pn">${esc(q.name)}<span class="ck" aria-hidden="true">✓</span></span><span class="sws" aria-hidden="true">${SWATCHES.map(
    (t) => `<i style="background:${esc(q[m][t])}" title="--${t} ${esc(q[m][t])}"></i>`
  ).join('')}</span><span class="pd">${esc(q.character)}</span></label>`;

const btn = (act: string, from: string, label: string, cls = 'dup') => `<button type="button" class="${cls}" data-act="${act}" data-from="${esc(from)}">${label}</button>`;

let confirming: string | null = null; // the custom palette whose Delete is asking (spec 5.9, "Deleting from a card")
let drawn = ''; // what the pane was last drawn from: a Snapshot that changes nothing here leaves it, and focus, alone
let last: { root: HTMLElement; v: View & { kind: 'appearance' } } | null = null;

/** A control's identity across a redraw: its name and value, or its data-act and data-from. */
const idOf = (el: Element | null): string => {
  if (!(el instanceof HTMLInputElement || el instanceof HTMLButtonElement)) return '';
  if (el.name) return `n ${el.name} ${el.value}`;
  return el.dataset.act ? `a ${el.dataset.act} ${el.dataset.from ?? ''}` : '';
};

export function renderAppearance(root: HTMLElement, v: View & { kind: 'appearance' }, focus?: string): void {
  last = { root, v };
  if (v.edit !== undefined) return renderEditor(root, { edit: v.edit, from: v.from }); // the editor (spec 5.9)
  const fresh = !root.querySelector('.aset');
  if (fresh) confirming = null;
  const a = appearanceOf(snapshot().settings);
  const m: Mode = a.mode === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : a.mode;
  const key = JSON.stringify([a, m, confirming]);
  if (key === drawn && !fresh && !focus) return;
  drawn = key;
  const inPane = root.contains(document.activeElement);
  const want = focus ?? (inPane ? idOf(document.activeElement) : (fresh && document.activeElement === document.body ? 'checked-radio' : ''));

  const p = resolvePalette(a), follow = a.markFollowsAccent;
  const mine = customPalettes(a);
  const yours = mine.map((q) => `<div class="pcw">${card(q, q.id === p.id, m, follow)}<span class="pacts">${
    confirming === q.id
      ? `<span class="pask">Delete “${esc(q.name)}”?</span>${btn('delete-yes', q.id, 'Delete', 'dup late')}${btn('delete-keep', q.id, 'Keep')}`
      : `${btn('edit', q.id, 'Edit')}${btn('delete-card', q.id, 'Delete', 'dup late')}`
  }</span></div>`);
  root.innerHTML = `<div class="head"><div class="ttl"><span class="name">Appearance</span></div></div>
  <div class="aset">
    <div><h4>Mode</h4><p class="hint">Match system follows the macOS appearance, live, as the app does today.</p>
      <span class="seg" role="group" aria-label="Mode">${MODES.map(([k, l]) => `<button type="button" name="mode" value="${k}" aria-pressed="${a.mode === k}">${l}</button>`).join('')}</span></div>
    <div role="radiogroup" aria-label="Palette">
      <div><h4>Palette</h4><p class="hint">Every palette has a light and a dark version, and keeps waiting (amber) and over an hour (red) apart from the accent.</p>
        <div class="cards">${PALETTES.map((q) => `<div class="pcw">${card(q, q.id === p.id, m, follow)}${btn('dup', q.id, 'Duplicate and edit')}</div>`).join('')}</div></div>
      <div><h4>Your palettes</h4><p class="hint">Palettes you make or import; add as many as you like. Yours can be edited and deleted; the ten built-in ones can only be duplicated.</p>
        <div class="cards">${yours.join('')}
          <div class="pcw"><button type="button" class="pcard newp" data-act="new"><b aria-hidden="true">+</b><span class="pn">New palette</span><span class="pd">Starts as a copy of ${esc(p.name)}</span></button>${btn('new-import', '', 'Import JSON…')}</div></div></div>
    </div>
    <div class="srow"><div><h4>Logo mark follows the accent</h4>
        <p class="hint">On: the patch-cable mark in the title bar, the Dock icon's badge tile and the notification panel's tile take the palette's accent. Off: they stay Switchboard teal in every palette.</p>
        <div class="markcmp"><span>${MARK(markVars(true, m))} On</span><span>${MARK(markVars(false, m))} Off</span></div></div>
      <span class="switch"><input type="checkbox" name="markFollowsAccent" role="switch" aria-label="Logo mark follows the accent" ${follow ? 'checked' : ''}></span></div>
  </div>`;
  if (!want) return;
  const controls = [...root.querySelectorAll<HTMLElement>('input, button')];
  // Gone (a deleted card) or fresh draw with focus on body: the palette in use, so focus stays in the modal.
  ((want === 'checked-radio' ? null : controls.find((el) => idOf(el) === want)) ?? root.querySelector<HTMLElement>('input[name="palette"]:checked'))?.focus();
}

registerView('appearance', (root, v) => renderAppearance(root, v as View & { kind: 'appearance' }));

const redraw = (focus?: string) => last && renderAppearance(last.root, last.v, focus);
/** Writes at once. If the write fails, the screen is redrawn from the settings as they are, not the unsaved choice. */
const save = (appearance: DeepPartial<Settings['appearance']>) =>
  void window.inbox.updateSettings({ appearance }).catch((e: unknown) => {
    console.error(e);
    drawn = '';
    if (last?.root.querySelector('.aset')) redraw();
  });

/** The write that deletes a custom palette; if it was in use, the one it was based on is chosen, or Switchboard (spec 5.9). */
export function deletePatch(a: Settings['appearance'], id: string): { customPalettes: CustomPalette[]; palette?: string } {
  const idOfEntry = (c: unknown) => (c as Partial<CustomPalette> | null)?.id;
  const patch: { customPalettes: CustomPalette[]; palette?: string } = { customPalettes: a.customPalettes.filter((c) => idOfEntry(c) !== id) };
  if (resolvePalette(a).id === id) {
    const basedOn = (a.customPalettes.find((c) => idOfEntry(c) === id) as Partial<CustomPalette>).basedOn;
    patch.palette = PALETTES.some((q) => q.id === basedOn) ? basedOn! : SB.id;
  }
  return patch;
}

function remove(id: string): void {
  confirming = null;
  save(deletePatch(appearanceOf(snapshot().settings), id));
}

document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>('.aset button');
  if (!b) return;
  if (b.name === 'mode') return save({ mode: b.value as Settings['appearance']['mode'] });
  const from = b.dataset.from ?? '';
  switch (b.dataset.act) {
    case 'dup':
      return navigate({ kind: 'appearance', edit: 'new', from });
    case 'new':
      return navigate({ kind: 'appearance', edit: 'new', from: resolvePalette(appearanceOf(snapshot().settings)).id });
    case 'edit':
      return navigate({ kind: 'appearance', edit: from });
    case 'new-import':
      return navigate({ kind: 'appearance', edit: 'import' });
    case 'delete-card':
      confirming = from;
      return void redraw(`a delete-keep ${from}`);
    case 'delete-keep':
      confirming = null;
      return void redraw(`a delete-card ${from}`);
    case 'delete-yes':
      return remove(from);
  }
});

document.addEventListener('change', (e) => {
  const el = (e.target as Element).closest<HTMLInputElement>('.aset input');
  if (el?.name === 'palette') save({ palette: el.value });
  else if (el?.name === 'markFollowsAccent') save({ markFollowsAccent: el.checked });
});

// Match system: the minis follow macOS's appearance as the app does.
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (last?.root.querySelector('.aset')) redraw();
});
