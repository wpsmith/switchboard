// The All settings screen (spec 5.4): every setting in the schema, grouped by category, with search, an editor
// per type, and Reset for one that differs from its default. Maps (hosts, cli.aliases) are shown, not edited:
// their own screens or settings.json edit them.
import type { DeepPartial, Settings, Snapshot } from '../../shared/types';
import { BUILTIN_SETTINGS, valueAt, type SettingSpec } from '../../main/config/schema';
import { esc } from '../format';
import { refresh, registerView, snapshot } from '../router';
import { execute } from '../commands';

let query = '';
let cliError = ''; // why the last Install or Uninstall click failed
let drawn = ''; // what the list was last drawn from: a redraw would close an open dropdown

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const matches = (s: SettingSpec, q: string): boolean => `${s.id} ${s.description} ${s.category}`.toLowerCase().includes(q);

function editor(s: SettingSpec, v: unknown): string {
  const label = `aria-label="${esc(s.id)}"`;
  switch (s.type) {
    case 'boolean':
      return `<input type="checkbox" ${label} ${v === true ? 'checked' : ''}>`;
    case 'enum':
      return `<select ${label}>${(s.enum ?? []).map((e) => `<option value="${esc(String(e))}" ${same(e, v) ? 'selected' : ''}>${esc(String(e))}</option>`).join('')}</select>`;
    case 'number':
      return `<input type="number" ${label} value="${esc(String(v ?? ''))}">`;
    case 'string':
      return `<input type="text" ${label} value="${esc(String(v ?? ''))}">`;
    case 'map':
      return `<code class="amap">${esc(JSON.stringify(v ?? {}))}</code>`;
    case 'list':
      return `<code class="amap">${esc(JSON.stringify(v ?? []))}</code>`;
  }
}

function rowHtml(s: SettingSpec, settings: Settings): string {
  const v = valueAt(settings, s.id), changed = !same(v, s.default);
  const reset = changed ? `<span class="amod">Modified</span>${s.type === 'map' || s.type === 'list' ? '' : `<button class="chip ghost" data-reset="1">Reset</button>`}` : '';
  return `<div class="arow" data-id="${esc(s.id)}"><div><code>${esc(s.id)}</code><span class="hint">${esc(s.description)}</span></div>
    <div class="aed">${reset}${editor(s, v)}</div></div>`;
}

/** The terminal command's note (spec 5.5), with `code` for backticks, Undo when it offers one, and × when `dismiss`. */
export const cliNoteHtml = (n: Snapshot['cliNote'], cls = '', dismiss = false): string =>
  n
    ? `<div class="clinote ${cls}" role="status"><span>${esc(n.text).replace(/`([^`]+)`/g, '<code>$1</code>')}</span>${
        n.undo ? ` <button class="chip ghost" data-cli="app.uninstallCommand">Undo</button>` : ''
      }${dismiss ? `<button class="icon-x clix" data-clix="1" aria-label="Dismiss">×</button>` : ''}</div>`
    : '';

/** Leads the Terminal command section: Install or Uninstall, and what the last install check said. */
function installRow(s: Snapshot): string {
  const on = s.settings.cli.installed === true;
  return `<div class="arow cliinst"><div><span>The <code>switchboard</code> command</span><span class="hint">Run and script Switchboard from the terminal.</span>${cliNoteHtml(s.cliNote)}${
    cliError ? `<span class="still">${esc(cliError)}</span>` : ''
  }</div><div class="aed"><button class="chip" data-cli="${on ? 'app.uninstallCommand' : 'app.installCommand'}">${on ? 'Uninstall' : 'Install'}</button></div></div>`;
}

function drawList(list: HTMLElement): void {
  const snap = snapshot(), settings = snap.settings, q = query.trim().toLowerCase();
  const key = JSON.stringify([settings, q, snap.cliNote, cliError]);
  if (key === drawn && list.childElementCount) return;
  drawn = key;
  const groups = new Map<string, SettingSpec[]>();
  for (const s of BUILTIN_SETTINGS) if (matches(s, q)) groups.set(s.category, [...(groups.get(s.category) ?? []), s]);
  list.innerHTML = groups.size
    ? [...groups]
        .map(([cat, specs]) => `<section><h4>${esc(cat)}</h4>${cat === 'Terminal command' ? installRow(snap) : ''}${specs.map((s) => rowHtml(s, settings)).join('')}</section>`)
        .join('')
    : `<div class="line" style="color:var(--ink-3)">No settings match.</div>`;
}

registerView('all', (root) => {
  if (!root.querySelector('.aset')) {
    drawn = '';
    root.innerHTML = `<div class="head"><div class="ttl"><span class="name">All settings</span><span class="path">Everything in settings.json. Only the ones you change are written to it.</span></div></div>
      <div class="aset"><input type="search" placeholder="Search settings" aria-label="Search settings" value="${esc(query)}"><div class="alist"></div></div>`;
  }
  drawList(root.querySelector<HTMLElement>('.alist')!);
});

/** The nested patch for one dotted id. null removes the key from settings.json (SettingsStore.update). */
const patchFor = (id: string, v: unknown): DeepPartial<Settings> =>
  id.split('.').reduceRight<unknown>((acc, k) => ({ [k]: acc }), v) as DeepPartial<Settings>;
const save = (id: string, v: unknown) => void window.inbox.updateSettings(patchFor(id, v)).catch(console.error);
const specOf = (el: Element) => BUILTIN_SETTINGS.find((s) => s.id === el.closest<HTMLElement>('.arow')?.dataset.id);

document.addEventListener('input', (e) => {
  const el = e.target as Element;
  if (!el.matches('.aset input[type=search]')) return;
  query = (el as HTMLInputElement).value;
  drawList(el.closest('.aset')!.querySelector<HTMLElement>('.alist')!);
});

document.addEventListener('change', (e) => {
  const el = e.target as HTMLInputElement | HTMLSelectElement, s = specOf(el);
  if (!s || !el.closest('.aset .aed')) return;
  if (s.type === 'boolean') save(s.id, (el as HTMLInputElement).checked);
  else if (s.type === 'enum') save(s.id, s.enum?.find((x) => String(x) === el.value));
  else if (s.type === 'number' && el.value !== '' && Number.isFinite(Number(el.value))) save(s.id, Number(el.value));
  else if (s.type === 'string') save(s.id, el.value === '' && s.default === undefined ? null : el.value);
});

document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest('.aset [data-reset]'), s = b && specOf(b);
  if (s) save(s.id, s.default ?? null);
});

// Install, Uninstall and Undo, here and in the sidebar's note.
document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLElement>('[data-cli]');
  if (!b?.dataset.cli) return;
  void execute(b.dataset.cli).then((r) => {
    cliError = r.ok ? '' : r.error;
    refresh();
  });
});
