// The All settings screen (spec 5.4): every setting in the schema, grouped by category, with search, an editor
// per type, and Reset for one that differs from its default. Maps (hosts, cli.aliases) are shown, not edited:
// their own screens or settings.json edit them. Then Keyboard shortcuts: every command and its key, recorded
// as on the Keyboard shortcuts screen. { kind: 'all', json } shows settings.json or keybindings.json in the JSON
// editor instead (Open Settings (JSON)), with completions, hovers and checks from Switchboard's own schema.
import type { DeepPartial, Settings, Snapshot } from '../../shared/types';
import type { ConfigFile } from '../../shared/ipc';
import { BUILTIN_SETTINGS, configTextError, SCHEMA_URL, valueAt, type SettingSpec } from '../../main/config/schema';
import { esc } from '../format';
import { navigate, refresh, registerView, snapshot } from '../router';
import { execute } from '../commands';
import { keepFocus, loadCommands, shortcutNote, shortcutRows, wireRecorder } from './keybindings';
import type { JsonEditor, Marker } from '../claude/monaco';
import { promptToSend, promptWarn, UNCHANGED_NOTE } from '../../shared/status';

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

/** Under the Status settings (spec 5.8): what status.prompt types, as your bubble, and that the unchanged rule has no setting. */
function statusNote(id: string, v: unknown): string {
  if (id === 'status.reuseWithinMin') return `<span class="pv"><span class="pvl">${esc(UNCHANGED_NOTE)}</span></span>`;
  if (id !== 'status.prompt') return '';
  const t = String(v ?? '');
  return `<span class="pv"><span class="pvl">Preview: typed into the agent as one message, then Enter</span><span class="m me"><span class="txt">${esc(promptToSend(t))}</span></span><span class="warn" aria-live="polite">${esc(promptWarn(t))}</span></span>`;
}

function rowHtml(s: SettingSpec, settings: Settings, auto = false): string {
  // A provider chosen automatically shows the one in force, but isn't a change the user made (spec 6.4.1).
  const v = valueAt(settings, s.id), changed = !same(v, s.default) && !(auto && s.id === 'classifier.provider');
  const reset = changed ? `<span class="amod">Modified</span>${s.type === 'map' || s.type === 'list' ? '' : `<button class="chip ghost" data-reset="1">Reset</button>`}` : '';
  return `<div class="arow" data-id="${esc(s.id)}"><div><code>${esc(s.id)}</code><span class="hint">${esc(s.description)}</span>${statusNote(s.id, v)}</div>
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

/** The Keyboard shortcuts category: each command matching `q` (its label, id, key or the category's name). */
function shortcutsHtml(q: string): string {
  const rows = shortcutRows((t) => (`${t} keyboard shortcuts keybindings`.toLowerCase().includes(q) ? 0 : null));
  if (!rows) return '';
  const note = shortcutNote();
  return `<section class="akeys"><h4>Keyboard shortcuts</h4><div class="arow"><span class="hint">Click a command, then press its new keys. They're saved to keybindings.json.</span>
    <div class="aed"><button class="chip ghost" data-json="keybindings">Edit keybindings.json</button></div></div>${note ? `<div class="kb-note" role="status">${esc(note)}</div>` : ''}${rows}</section>`;
}

function drawList(list: HTMLElement): void {
  const snap = snapshot(), settings = snap.settings, q = query.trim().toLowerCase();
  const keys = shortcutsHtml(q);
  const key = JSON.stringify([settings, q, snap.cliNote, cliError, keys, snap.classifierAuto]);
  if (key === drawn && list.childElementCount) return;
  drawn = key;
  const groups = new Map<string, SettingSpec[]>();
  for (const s of BUILTIN_SETTINGS) if (matches(s, q)) groups.set(s.category, [...(groups.get(s.category) ?? []), s]);
  keepFocus(list, () => {
    list.innerHTML = groups.size || keys
      ? [...groups]
          .map(([cat, specs]) => `<section><h4>${esc(cat)}</h4>${cat === 'Terminal command' ? installRow(snap) : ''}${specs.map((s) => rowHtml(s, settings, !!snap.classifierAuto)).join('')}</section>`)
          .join('') + keys
      : `<div class="line" style="color:var(--ink-3)">No settings match.</div>`;
  });
}

registerView('all', (root, v) => {
  const file = v.kind === 'all' ? v.json : undefined;
  if (file) return drawJson(root, file);
  if (!root.querySelector('.aset')) {
    drawn = '';
    root.innerHTML = `<div class="head"><div class="ttl"><span class="name">All settings</span><span class="path">Everything in settings.json. Only the ones you change are written to it.</span></div>
      <button class="chip ghost ajtoggle" data-json="settings" title="Open Settings (JSON)">Edit settings.json</button></div>
      <div class="aset"><input type="search" placeholder="Search settings" aria-label="Search settings" value="${esc(query)}"><div class="alist"></div></div>`;
    const list = root.querySelector<HTMLElement>('.alist')!;
    wireRecorder(list, () => drawList(list));
    loadCommands(() => {
      drawn = '';
      if (list.isConnected) drawList(list);
    });
  }
  drawList(root.querySelector<HTMLElement>('.alist')!);
});

// --- the JSON view ---

let ed: JsonEditor | null = null;
let jfile: ConfigFile | null = null;
let base = ''; // the file's text as last loaded or saved: the editor is dirty when its text differs
let baseHash: string | null = null; // its hash, which a save must match (main refuses a file changed since)
let conflict = false; // the last save found the file changed on disk: "Replace it" saves over it
let status = '';
let confirming = false; // "Save anyway?" is showing
let syncing = false;
/** Unsaved text per file, kept when you switch files or go back to the form, while the file stays as it was. */
const drafts = new Map<ConfigFile, { text: string; base: string; hash: string | null }>();

const NAMES: Record<ConfigFile, string> = { settings: 'settings.json', keybindings: 'keybindings.json' };
const ipcMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/** The JSON editor on All settings has focus (jsonEditorFocus, so ⌘S saves it). */
export const allJsonFocus = (): boolean => !!ed && !!jfile && ed.focused();

/** jsonEditor.save: saves this screen's file when its editor is up; false otherwise, for the Claude settings screen. */
export function saveAllJson(): boolean {
  if (!ed || !document.querySelector('.ajson')) return false;
  void saveJson(false);
  return true;
}

function drawJson(root: HTMLElement, file: ConfigFile): void {
  if (root.querySelector(`.ajson[data-file="${file}"]`)) return void sync();
  leaveJson();
  jfile = file;
  status = '';
  confirming = conflict = false;
  const name = NAMES[file], other: ConfigFile = file === 'settings' ? 'keybindings' : 'settings';
  root.innerHTML = `<div class="head"><div class="ttl"><span class="name">All settings</span><span class="path">${name}, as JSON with comments. Completions, hovers and checks come from Switchboard's schema.</span></div>
      <div class="ajtabs" role="group" aria-label="File"><button class="chip" aria-pressed="true">${name}</button><button class="chip ghost" data-json="${other}" aria-pressed="false">${NAMES[other]}</button></div>
      <button class="chip pri" data-jsave="1">Save</button><button class="chip ghost ajtoggle" data-form="1">Show form</button></div>
    <div class="ajson" data-file="${file}"><div class="ajstatus" role="status"></div><div class="ajprobs" aria-label="Problems"></div><div class="aj-ed" aria-label="${name}"></div></div>`;
  const host = root.querySelector<HTMLElement>('.aj-ed')!;
  void Promise.all([import('../claude/monaco'), window.inbox.readConfigFile(file)]).then(async ([{ createJsonEditor }, { text, hash, schema }]) => {
    if (!host.isConnected || jfile !== file) return; // navigated away meanwhile
    const e = await createJsonEditor(host, { onSave: () => void saveJson(false) });
    const draft = drafts.get(file);
    drafts.delete(file);
    base = text;
    baseHash = hash;
    e.open({ uri: `file:///switchboard/${name}`, text: draft?.base === text ? draft.text : text, schema, schemaUri: SCHEMA_URL[file], strict: false, readOnly: false });
    if (draft && draft.base !== text) status = `${name} changed since your unsaved edit, so it shows the file as it is now.`;
    ed = e;
    e.onMarkers(paintJson);
    e.onChange(() => {
      confirming = false;
      paintJson();
    });
    paintJson();
  }).catch((e) => {
    status = ipcMessage(e);
    paintJson();
  });
}

/** Keeps unsaved text as a draft, and drops the editor. */
function leaveJson(): void {
  if (ed && jfile && ed.text() !== base) drafts.set(jfile, { text: ed.text(), base, hash: baseHash });
  ed?.dispose();
  ed = null;
  jfile = null;
}

/** The file changed (a form edit, a hand edit, the app): a clean editor takes it; a dirty one says so. */
async function sync(): Promise<void> {
  if (!ed || !jfile || syncing) return;
  syncing = true;
  const file = jfile;
  try {
    const { text, hash } = await window.inbox.readConfigFile(file);
    if (!ed || jfile !== file || text === base) return;
    if (ed.text() === base) {
      ed.applyText(text); // one undoable edit
      base = text;
      baseHash = hash;
    } else {
      status = `${NAMES[file]} changed outside this editor. Saving replaces it with your text.`;
      paintJson();
    }
  } catch (e) {
    console.error(e);
  } finally {
    syncing = false;
  }
}

async function saveJson(anyway: boolean): Promise<void> {
  if (!ed || !jfile) return;
  const file = jfile, text = ed.text();
  const err = configTextError(file, text);
  if (err) {
    status = err;
    confirming = false;
    return paintJson();
  }
  if (ed.markers().length && !anyway) {
    confirming = true;
    return paintJson();
  }
  confirming = conflict = false;
  try {
    const hash = await window.inbox.writeConfigFile(file, text, baseHash);
    if (jfile === file) [base, baseHash] = [text, hash];
    status = 'Saved.';
  } catch (e) {
    status = ipcMessage(e);
    conflict = /changed on disk/.test(status);
  }
  paintJson();
}

function paintJson(): void {
  const box = document.querySelector<HTMLElement>('.ajson');
  if (!box || !ed || !jfile) return;
  const markers: Marker[] = ed.markers(), dirty = ed.text() !== base;
  const head = box.closest('.spane, .main, body')?.querySelector<HTMLButtonElement>('[data-jsave]');
  if (head) {
    // Only schema problems left: they may be saved, after a warning. A syntax error never is (Save says why).
    head.textContent = markers.length && !configTextError(jfile, ed.text()) ? 'Save anyway…' : 'Save';
    head.disabled = !dirty && !confirming;
  }
  const n = markers.length;
  box.querySelector('.ajstatus')!.innerHTML = confirming
    ? `<span>Switchboard's schema reports ${n} problem${n === 1 ? '' : 's'}. Switchboard ignores settings it can't use.</span><button class="chip pri" data-janyway="1">Save anyway</button><button class="chip ghost" data-jcancel="1">Cancel</button>`
    : esc(status || (dirty ? 'Unsaved changes.' : '')) + (conflict ? ' <button class="chip" data-jreplace="1">Replace it with my text</button>' : '');
  box.querySelector('.ajprobs')!.innerHTML = markers
    .map((m, i) => `<button class="ajprob ${m.severity}" data-jline="${i}">Line ${m.line}: ${esc(m.message)}</button>`)
    .join('');
}

document.addEventListener('click', (e) => {
  const t = e.target as Element;
  const b = t.closest<HTMLElement>('[data-json], [data-form], [data-jsave], [data-janyway], [data-jcancel], [data-jreplace], [data-jline]');
  if (!b || !b.closest('.spane, .main')) return;
  if (b.dataset.json) return navigate({ kind: 'all', json: b.dataset.json as ConfigFile });
  if (b.dataset.form) {
    leaveJson();
    return navigate({ kind: 'all' });
  }
  if (b.dataset.jsave) return void saveJson(false);
  if (b.dataset.janyway) return void saveJson(true);
  if (b.dataset.jreplace && jfile) {
    const file = jfile; // the file as it is now becomes the base, so the save goes over it
    return void window.inbox.readConfigFile(file).then(({ hash }) => {
      if (jfile !== file) return;
      baseHash = hash;
      return saveJson(true);
    }).catch(console.error);
  }
  if (b.dataset.jcancel) {
    confirming = false;
    return paintJson();
  }
  const m = ed?.markers()[Number(b.dataset.jline)];
  if (m) ed?.reveal(m.line, m.column);
});

/** The nested patch for one dotted id. null removes the key from settings.json (SettingsStore.update). */
const patchFor = (id: string, v: unknown): DeepPartial<Settings> =>
  id.split('.').reduceRight<unknown>((acc, k) => ({ [k]: acc }), v) as DeepPartial<Settings>;
const save = (id: string, v: unknown) => void window.inbox.updateSettings(patchFor(id, v)).catch(console.error);
const specOf = (el: Element) => BUILTIN_SETTINGS.find((s) => s.id === el.closest<HTMLElement>('.arow')?.dataset.id);

document.addEventListener('input', (e) => {
  const el = e.target as Element;
  const pv = el.closest('.aset [data-id="status.prompt"]')?.querySelector('.pv');
  if (pv) { // the preview follows the typing; the value is saved on change
    const t = (el as HTMLInputElement).value;
    pv.querySelector('.txt')!.textContent = promptToSend(t);
    pv.querySelector('.warn')!.textContent = promptWarn(t);
  }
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
