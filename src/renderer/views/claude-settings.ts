// The Claude settings screen ({ kind: 'claude' }, in the Settings modal; spec 5.1 to 5.5, plan Task 8): the file list
// on the left, then the file's toolbar, problems bar, banners and Monaco. Saves go through main's writeSettingsFile;
// a syntax error turns Save off, schema problems turn it into "Save anyway…", and unsaved changes ask before leaving.
// Tasks 9 and 12 add the right column and more banners through `panels`.
import { currentView, guardLeave, leaveSettings, mainView, navigate, registerView, snapshot, type View } from '../router';
import type { JsonEditor, Marker } from '../claude/monaco';
import { groupFiles, pickProjectFile } from '../claude/list';
import { problemState, type ProblemState } from '../claude/problems';
import { lineOfString } from '../../main/config/jsonc';
import type { SettingsFileRef, WriteResult } from '../../shared/claude-settings';
import type { OpenedFile } from '../../shared/ipc';
import { esc, hhmm, home } from '../format';
import { versionsBanner, versionsPanel } from '../claude/versions';
import { diskBanner, onDiskChange } from '../claude/disk';
import { insightsPanel } from '../claude/insights-panel';

export interface OpenFile {
  ref: SettingsFileRef;
  opened: OpenedFile;
  /** The hash the buffer was loaded from, or the last save's; null for a file that doesn't exist yet. */
  baseHash: string | null;
  /** The text on disk as last read or written; null for a new file. */
  diskText: string | null;
  /** The backup's time while the buffer holds a restored backup, until it's saved or undone (Task 9). */
  restoredFrom?: number;
  /** The last save: shown until another file opens or it's dismissed. `anyway`: the schema problems it was saved with. */
  receipt?: { at: number; result: Extract<WriteResult, { ok: true }>; anyway: number };
  /** 'changed': the file changed on disk under a changed buffer (Task 9's bar). */
  banner?: 'changed';
}
/** The file in the editor, or null (the list, or a project with no files). */
export let current: OpenFile | null = null;
/**
 * Where later tasks hook in, one line each. `right`: the first that returns non-null draws the right column
 * (Previous versions, insights). `banners`: each adds its HTML under the save receipt.
 */
export const panels: { right: ((root: HTMLElement, f: OpenFile) => string | null)[]; banners: ((f: OpenFile) => string)[] } = { right: [], banners: [] };
panels.right.push(versionsPanel);
panels.right.push(insightsPanel);
panels.banners.push(diskBanner, versionsBanner);
window.inbox.onClaudeEvent(onDiskChange);

const IDS = new Set(['claude.editUserSettings', 'claude.editProjectSettings', 'claude.openSettingsFiles', 'jsonEditor.save']);

const ic = (d: string, w = 13) => `<svg viewBox="0 0 16 16" width="${w}" height="${w}" aria-hidden="true">${d}</svg>`;
export const I = {
  lock: ic('<rect x="3" y="7" width="10" height="6.5" rx="1.3" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5.3 7V5a2.7 2.7 0 0 1 5.4 0v2" fill="none" stroke="currentColor" stroke-width="1.4"/>'),
  check: ic('<path d="M3.5 8.4l3 3 6-6.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>'),
  err: ic('<circle cx="8" cy="8" r="5.8" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>'),
  warn: ic('<path d="M8 2.5l6 10.5H2z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M8 6.5v3M8 11.3v.3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>'),
  hist: ic('<path d="M2.8 8a5.2 5.2 0 1 0 1.5-3.7" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M2.5 2.8v2.6h2.6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/><path d="M8 5v3.2l2 1.3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>'),
  shield: ic('<path d="M8 2l5 2v4c0 3-2.2 5-5 6-2.8-1-5-3-5-6V4z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>'),
  info: ic('<circle cx="8" cy="8" r="5.8" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 7.2v4M8 4.9v.3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>')
};
export const GEAR = ic('<circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M8 1.8v1.8M8 12.4v1.8M1.8 8h1.8M12.4 8h1.8M3.6 3.6l1.3 1.3M11.1 11.1l1.3 1.3M3.6 12.4l1.3-1.3M11.1 4.9l1.3-1.3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>', 16);

const plural = (n: number, w: string, ws = w + 's') => `${n} ${n === 1 ? w : ws}`;
const base = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (ts: number) => { const d = new Date(ts); return `${d.getDate()} ${MON[d.getMonth()]} ${d.getFullYear()}`; };
const mode = (m: number) => '0' + (m & 0o777).toString(8).padStart(3, '0');
const inDotClaude = (k: SettingsFileRef['kind']) => k === 'claude-project' || k === 'claude-local';
const DESKTOP = new Set<SettingsFileRef['kind']>(['claude-desktop', 'desktop-mcp']);
const MCP = new Set<SettingsFileRef['kind']>(['project-mcp', 'desktop-mcp']);

// The screen's state while it's drawn: `root` is the modal's pane, and the editor lives as long as the screen.
let root: HTMLElement | null = null;
let editor: JsonEditor | null = null;
let ready: Promise<JsonEditor> | null = null;
let refs: SettingsFileRef[] = [];
let listed = new Set<string>(); // the session ids the list was last built from
let project: string | null = null; // a project folder shown with its Create buttons
let problemsOpen = false;
/** The toolbar's Previous versions is pressed (Task 9 draws the panel while it is). */
export let versionsOpen = false;
let message: string | null = null; // why the last save wrote nothing
let saving = false;
let saveSeq = 0; // which save owns `saving`: a teardown's reset mustn't let an older save clear a newer one's
let bypass = false; // Don't save: the next navigation goes through
let seq = 0; // each open: its model URI, and which open is the latest

/** The screen's editor while it's drawn (Task 9: View, Restore, Reload). */
export const jsonEditor = (): JsonEditor | null => editor;

const dirty = (): boolean => !!current && !current.ref.readOnly && !!editor && (current.diskText === null || editor.text() !== current.diskText);
const state = (markers = editor?.markers() ?? [], text = editor?.text() ?? ''): ProblemState =>
  problemState({ strict: current!.ref.format === 'json', jsonc: current!.ref.format === 'jsonc', text, markers });
const shown = (): boolean => !!root?.isConnected && currentView()?.kind === 'claude';

/** Sets HTML only when it changed, so a redraw on each keystroke doesn't take hover or focus. */
function put(sel: string, html: string): void {
  const el = root?.querySelector<HTMLElement>(sel);
  if (el && el.dataset.html !== html) {
    el.dataset.html = html;
    el.innerHTML = html;
  }
}

// ---------- the file list ----------

async function loadList(): Promise<void> {
  listed = new Set(snapshot().sessions.map((s) => s.id));
  refs = await window.inbox.listSettingsFiles();
  if (current) current.ref = refs.find((r) => r.path === current!.ref.path) ?? current.ref;
}

function drawList(): void {
  const q = root?.querySelector<HTMLInputElement>('.cs-q')?.value ?? '';
  const groups = groupFiles(refs, q);
  const sel = current?.ref.path;
  const row = (f: SettingsFileRef, inner: boolean) => {
    const missing = !f.exists, isSel = f.path === sel;
    const end = missing
      ? isSel ? '<span class="tag t">New</span>' : `<button class="chip sm" data-act="open" data-path="${esc(f.path)}" aria-label="Create ${esc(f.path)}">Create</button>`
      : isSel && dirty() ? '<span class="udot" title="Unsaved changes" aria-label="Unsaved changes"></span>'
      : f.applied ? '<span class="tag t">Applied</span>' : '';
    return `<div class="frow ${inner ? 'in' : ''} ${isSel ? 'sel' : ''} ${missing ? 'missing' : ''}"><button class="fbtn" data-act="open" data-path="${esc(f.path)}" title="${esc(f.path)}${missing ? ' (missing)' : ''}"${isSel ? ' aria-current="true"' : ''}><span class="fn">${f.readOnly ? I.lock : ''}${esc(f.label)}</span><span class="fs">${esc(missing ? `Missing · ${f.subtitle}` : f.subtitle)}</span></button>${end}</div>`;
  };
  let h = '', last = '';
  for (const g of groups) {
    if (g.heading !== last) h += `<div class="fgh">${esc(g.heading)}</div>`;
    last = g.heading;
    if (g.project) {
      const p = g.project;
      h += `<button class="phd ${project === p.cwd ? 'sel' : ''}" data-act="project" data-cwd="${esc(p.cwd)}" title="${esc(p.cwd)}"><b>${esc(p.name)}${p.ended ? '<span class="tag">ended</span>' : ''}</b><span class="pp">${esc(home(p.cwd))}</span></button>`;
    }
    h += g.files.map((f) => row(f, !!g.project)).join('');
  }
  if (!groups.length) h = `<div class="none">No files match “${esc(q)}”.</div>`;
  put('.fl', h);
}

// ---------- the editor column ----------

function groupLabel(r: SettingsFileRef): string {
  switch (r.scope) {
    case 'managed': return 'Organisation';
    case 'user': return 'User';
    case 'project': return `Project · ${r.project?.name ?? ''} · ${r.subtitle}`;
    case 'desktop': return `Claude Desktop configuration · ${r.label}${r.applied ? ' (applied)' : ''}`;
    case 'desktop-mcp': return 'MCP servers (Claude Desktop)';
    default: return 'Switchboard';
  }
}

function drawEmpty(): void {
  const p = project ? refs.find((r) => r.project?.cwd === project)?.project : undefined;
  if (p) {
    const file = (rel: string) => esc(`${p.cwd}/${rel}`);
    put('.cs-empty', `<h3>${esc(p.name)} has no Claude settings files yet</h3><span>Neither <span class="mono">.claude/settings.local.json</span> nor <span class="mono">.claude/settings.json</span> exists in <span class="mono">${esc(home(p.cwd))}</span>. Create one; nothing is written until you save.</span><span class="btns"><button class="chip pri" data-act="open" data-path="${file('.claude/settings.local.json')}">Create settings.local.json</button><button class="chip" data-act="open" data-path="${file('.claude/settings.json')}">Create settings.json</button></span>`);
  } else {
    put('.cs-empty', `<h3>Pick a file on the left</h3><span>Every Claude settings file Switchboard can find on this Mac is listed there: your organisation's, yours, each project's, Claude Desktop's configurations and its MCP servers.</span>`);
  }
}

function problemsHtml(f: OpenFile, a: ProblemState): string {
  const probs: (Marker & { kind: 'syn' | 'err' | 'warn' })[] = [
    ...(a.syntax ? [{ ...a.syntax, kind: 'syn' as const }] : []),
    ...a.errors.map((m) => ({ ...m, kind: 'err' as const })),
    ...a.warnings.map((m) => ({ ...m, kind: 'warn' as const }))
  ].sort((x, y) => x.line - y.line || x.column - y.column);
  let cnt: string, cls: string, icon: string;
  if (a.syntax) [cnt, cls, icon] = ["1 syntax error. Save is off until it's fixed.", 'e', I.err];
  else if (a.errors.length) [cnt, cls, icon] = [`${plural(a.errors.length, 'schema problem')}${a.warnings.length ? ' · ' + plural(a.warnings.length, 'warning') : ''}. You can save anyway.`, 'e', I.err];
  else if (a.warnings.length) [cnt, cls, icon] = [`${plural(a.warnings.length, 'warning')}. Warnings never block saving.`, 'w', I.warn];
  else [cnt, cls, icon] = ['No problems', 'ok', I.check];
  const o = f.opened;
  const schemaLn = o.schemaDate ? `Schema from ${day(o.schemaDate)}` : o.schema ? '' : 'No schema for this file: JSON syntax checks only';
  const open = problemsOpen && probs.length > 0;
  const list = open
    ? `<div class="plist">${probs.map((p) => `<button class="prow" data-act="jump" data-line="${p.line}" data-col="${p.column}"><span class="${p.kind === 'warn' ? 'iw' : 'ie'}">${p.kind === 'warn' ? I.warn : I.err}</span><span class="pl">Line ${p.line}, col ${p.column}</span><span class="pm" title="${esc(p.message)}">${p.kind === 'syn' ? 'Syntax: ' : p.kind === 'err' ? 'Schema: ' : ''}${esc(p.message)}</span></button>`).join('')}</div>`
    : '';
  const msg = message ? `<div class="pmsg" role="alert">${I.err}<span>${esc(message)}</span></div>` : '';
  return `<div class="pbr"><button class="pcount ${cls}" data-act="problems" aria-expanded="${open}" ${probs.length ? '' : 'disabled'}>${icon}${cnt}${probs.length ? (open ? ' ▴' : ' ▾') : ''}</button><span class="sp"></span><span class="schemaln">${schemaLn}</span></div>${msg}${list}`;
}

function bannersHtml(f: OpenFile): string {
  const r = f.receipt, name = esc(base(f.ref.path));
  let b = '';
  if (r) {
    const saved = `Saved ${name} at ${hhmm(r.at)}${r.anyway ? `, with ${plural(r.anyway, 'schema problem')}, as you chose` : ''}.`;
    b += r.result.created
      ? `<div class="bnr ok" role="status">${I.check}<div class="bt"><b>${saved}</b><span>Created it with mode ${mode(r.result.mode)}${r.result.createdDir ? ', and the .claude folder' : ''}. There was nothing there to back up.</span></div><button class="x" data-act="dismiss" aria-label="Dismiss">×</button></div>`
      : `<div class="bnr ok" role="status">${I.check}<div class="bt"><b>${saved}</b><span>The version that was there was backed up first (mode 0600):</span><span class="bpath">${esc(home(r.result.backup ?? ''))}</span></div><button class="lnk t" data-act="versionsopen">Previous versions</button><button class="x" data-act="dismiss" aria-label="Dismiss">×</button></div>`;
    if (DESKTOP.has(f.ref.kind)) b += `<div class="bnr warn" role="status">${I.info}<div class="bt"><b>Restart Claude Desktop for changes to apply.</b></div></div>`;
  }
  for (const fn of panels.banners) b += fn(f);
  if (f.ref.readOnly) b += `<div class="bnr info">${I.lock}<div class="bt"><b>Set by your organisation — read only.</b><span>Claude Code applies these settings over your own and your projects'. Switchboard never writes this file.</span></div></div>`;
  if (MCP.has(f.ref.kind)) b += `<div class="bnr info">${I.shield}<div class="bt"><b>MCP servers file.</b><span>It holds commands and env blocks that can carry secrets, so its contents are never logged and never sent to any model, local included. It gets JSON checks and backups, and no insights.</span></div></div>`;
  if (f.ref.kind === 'claude-desktop') b += `<div class="bnr info">${I.info}<div class="bt"><span>Claude Desktop configuration <b>${esc(f.ref.label)}</b>${f.ref.applied ? ' (applied)' : ''}. Switchboard reads <span class="mono">_meta.json</span> for the names and never writes it; applying a configuration stays in Claude Desktop.</span></div></div>`;
  if (f.diskText === null) b += `<div class="bnr info">${I.info}<div class="bt"><span><b>New file.</b> Nothing is written until you save${inDotClaude(f.ref.kind) ? ', which also creates .claude/' : ''}.</span></div></div>`;
  return b;
}

/** Redraws everything but the editor itself (exported as `redraw` for Tasks 9 and 12). */
function draw(): void {
  if (!root?.isConnected) return;
  drawList();
  const f = current, cs = root.querySelector<HTMLElement>('.cs')!;
  root.querySelector<HTMLElement>('.cs-ed')!.hidden = !f;
  root.querySelector<HTMLElement>('.cs-empty')!.hidden = !!f;
  if (!f) {
    put('.tb', '');
    put('.pb', '');
    put('.bn', '');
    put('.right', '');
    cs.classList.remove('wide');
    return drawEmpty();
  }
  const a = state(), d = dirty();
  const saveBtn = a.save === 'off'
    ? `<button class="chip pri" data-act="save" disabled title="Fix the JSON syntax error to save">Save <kbd>⌘S</kbd></button>`
    : a.save === 'anyway'
      ? `<button class="chip warnb" data-act="save" title="Claude Code's schema reports problems" ${saving ? 'disabled' : ''}>Save anyway…</button>`
      : `<button class="chip pri" data-act="save" ${d && !saving ? '' : 'disabled'}>Save <kbd>⌘S</kbd></button>`;
  const uns = d ? ` · <span class="uns">${f.diskText === null ? 'New file, not saved' : 'Unsaved changes'}</span>` : '';
  put('.tb', `<div class="tbl"><div class="tpath" title="${esc(f.ref.path)}"><bdi>${esc(home(f.ref.path))}</bdi></div><div class="tgrp">${esc(groupLabel(f.ref))}${uns}</div></div>`
    + (f.ref.readOnly
      ? `<span class="ro">${I.lock}Read only</span>`
      : `<button class="chip" data-act="versions" aria-pressed="${versionsOpen}">${I.hist}Previous versions</button><button class="chip" data-act="revert" ${d && f.diskText !== null ? '' : 'disabled'}>Revert</button>${saveBtn}`));
  put('.pb', problemsHtml(f, a));
  put('.bn', bannersHtml(f));
  let right: string | null = null;
  for (const fn of panels.right) if ((right = fn(root, f)) !== null) break;
  put('.right', right ?? '');
  cs.classList.toggle('wide', right !== null);
}

// ---------- opening ----------

/** Opens a listed file: its text, or `{}` (`[]` for keybindings.json) as a new buffer when it's missing. */
async function openPath(p: string): Promise<void> {
  const my = ++seq;
  const opened = await window.inbox.openSettingsFile(p);
  const ed = await ready!;
  if (!shown() || my !== seq) return; // gone, or another file was picked meanwhile
  const { ref } = opened;
  current = { ref, opened, baseHash: opened.hash, diskText: opened.text };
  [project, problemsOpen, versionsOpen, message] = [null, false, false, null];
  const text = opened.text ?? (ref.kind === 'switchboard' && base(ref.path) === 'keybindings.json' ? '[]\n' : '{}\n');
  ed.open({ uri: `file:///claude-settings/${my}/${encodeURIComponent(base(ref.path))}`, text, schema: opened.schema, strict: ref.format === 'json', readOnly: ref.readOnly, rulePattern: opened.rulePattern });
  draw();
}

/** Shows the list with nothing open, or a project folder's Create buttons. */
function openNothing(cwd: string | null): void {
  seq++; // an open still in flight no longer shows
  if (current) void window.inbox.closeSettingsFile().catch(console.error);
  editor?.closeDiff();
  current = null;
  project = cwd;
  message = null;
  draw();
}

const go = (t: { path?: string; project?: string }): void => {
  if (t.path) void openPath(t.path).catch((e) => { console.error(e); message = String(e); draw(); });
  else openNothing(t.project ?? null);
};

/** Another file, a project, or nothing, from inside the screen: unsaved changes ask first. */
function choose(t: { path?: string; project?: string }): void {
  if (t.path && t.path === current?.ref.path) return;
  if (t.project) {
    const pick = pickProjectFile(refs, t.project);
    if ('path' in pick && pick.path === current?.ref.path) return;
    if ('path' in pick) t = pick;
  }
  if (!dirty()) return go(t);
  unsavedDialog(() => go(t));
}

/** Opens the screen on a file, a project (its gear: the file it picks, or its Create buttons), or the list. */
export function openClaude(t: { path?: string; project?: string }): void {
  if (shown()) return choose(t);
  navigate({ kind: 'claude', ...(t.path ? { path: t.path } : {}), ...(t.project ? { project: t.project } : {}) });
}

// ---------- saving ----------

/** Save (the button, ⌘S, jsonEditor.save). Resolves true when the file was written. */
async function save(): Promise<boolean> {
  if (!shown() || !current || current.ref.readOnly || saving || !editor || root?.querySelector('dialog.dlg[open]')) return false;
  const f = current, ed = editor, text = ed.text(); // what's checked is what's written
  const mine = ++saveSeq;
  saving = true; // a second ⌘S or click while the worker checks does nothing
  draw();
  // The shown markers can be the last edit's predecessor's, and are empty just after an open or a schema change.
  const markers = await ed.check().catch(() => null);
  if (saveSeq === mine) saving = false;
  // "Save changes?" came up while the worker checked (another file, Esc, ⌘1): its answer decides, not this save.
  if (current !== f || editor !== ed || root?.querySelector('dialog.dlg[open]')) return draw(), false;
  if (!markers) {
    message = "The JSON check didn't answer, so nothing was saved. Try again.";
    return draw(), false;
  }
  draw();
  const a = state(markers, text);
  if (a.save === 'off') return false;
  if (a.save === 'anyway') return anywayDialog(a.errors.map((m) => ({ line: m.line, message: m.message })), false, text);
  if (!dirty()) return false;
  return write(false, 0, text);
}

async function write(anyway: boolean, problems: number, text = editor!.text()): Promise<boolean> {
  const f = current!, mine = ++saveSeq, had = f.banner;
  saving = true;
  draw();
  let r: WriteResult;
  try {
    r = await window.inbox.saveSettingsFile(f.ref.path, text, f.baseHash, anyway);
  } catch (e) {
    r = { ok: false, reason: 'write', message: String(e) };
  } finally {
    if (saveSeq === mine) saving = false;
  }
  if (current !== f) return r.ok;
  if (r.ok) {
    f.baseHash = r.hash;
    f.diskText = text;
    f.receipt = { at: r.at, result: r, anyway: problems };
    f.restoredFrom = undefined;
    if (had) f.banner = undefined; // a change on disk reported while this save ran keeps its bar: the disk isn't ours
    message = null;
    if (r.created) await loadList().catch(console.error); // it's in the list now, not "Missing"
  } else if (r.reason === 'rule' && !anyway) {
    draw();
    return anywayDialog((r.rules ?? []).map((rule) => ({ line: ruleLine(text, rule), message: `"${rule}" doesn't match the permission rule pattern.` })), true, text);
  } else if (r.reason === 'conflict') f.banner = 'changed';
  else message = r.message;
  draw();
  return r.ok;
}

const ruleLine = (text: string, rule: string): number =>
  Math.max(...(['allow', 'deny', 'ask'] as const).map((l) => lineOfString(text, ['permissions', l], rule)), 0);

// ---------- dialogs ----------

/** A modal <dialog> over the Settings modal; Esc and Cancel close it. `act` gets each button's data-act. */
export function dialog(html: string, act: (name: string, d: HTMLDialogElement) => void, onClose: () => void): HTMLDialogElement {
  const d = document.createElement('dialog');
  d.className = 'dlg';
  d.setAttribute('aria-labelledby', 'cs-dlg-ttl');
  d.innerHTML = html;
  d.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('button[data-act]');
    if (b && !b.disabled) act(b.dataset.act!, d);
  });
  d.addEventListener('close', () => {
    d.remove();
    onClose();
  });
  (root ?? document.body).append(d);
  d.showModal();
  return d;
}

/** "Save with schema problems?": Save anyway writes with saveAnyway; Refresh schema fetches it again and re-checks. */
function anywayDialog(errs: { line: number; message: string }[], fromRules = false, text?: string): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false, refreshed: string | null = null, refreshing = false;
    const html = () => `<h3 id="cs-dlg-ttl"><span class="iw">${I.warn}</span>Save with schema problems?</h3>
      <p>Claude Code's schema reports ${plural(errs.length, 'problem')}. Claude Code may ignore or reject these settings.</p>
      <ul class="dl">${errs.map((p) => `<li><span class="pl">Line ${p.line}</span><span>${esc(p.message)}</span></li>`).join('')}</ul>
      <p class="note">The schema can lag Claude Code: a rule for a tool newer than the schema, or a ")" inside a rule, fails it even though Claude Code accepts it. The backup is made first, as always.</p>
      ${refreshed ? `<div class="stat" role="status">${I.check} ${esc(refreshed)}</div>` : ''}
      <div class="btns"><button class="chip" data-act="refresh" ${refreshing ? 'disabled' : ''}>${refreshing ? 'Refreshing…' : 'Refresh schema'}</button><span class="sp"></span><button class="chip" data-act="cancel">Cancel</button><button class="chip warnb" data-act="anyway" autofocus>Save anyway</button></div>`;
    const d = dialog(html(), (a, d) => {
      if (a === 'cancel') d.close();
      else if (a === 'anyway') {
        done = true;
        d.close();
        void write(true, errs.length, text).then(resolve);
      } else if (a === 'refresh') {
        refreshing = true;
        d.innerHTML = html();
        void refreshSchema().catch((e) => {
          console.error(e);
          return { ok: false, date: current?.opened.schemaDate ?? 0, errs: null };
        }).then((r) => {
          refreshing = false;
          if (!d.open) return;
          // Monaco's markers re-check the schema's problems; main's rule refusal is only re-checked by saving.
          if (r.errs && !fromRules) {
            errs = r.errs;
            if (!errs.length) return d.close(); // nothing left: Save is a plain save again
          }
          const tail = r.errs || fromRules ? `It still reports ${plural(errs.length, 'problem')}.` : "The JSON check didn't answer, so this list is from before the refresh.";
          refreshed = `${r.ok ? 'Fetched the schema again just now.' : "Couldn't fetch the schema just now; this is the copy from " + day(r.date) + '.'} ${tail}`;
          d.innerHTML = html();
        });
      }
    }, () => {
      if (!done) resolve(false);
      draw();
    });
    d.querySelector<HTMLElement>('[data-act="anyway"]')?.focus();
  });
}

/** Fetches the schema, puts the open file's new copy in the editor, and waits for its markers. */
async function refreshSchema(): Promise<{ ok: boolean; date: number; errs: { line: number; message: string }[] | null }> {
  const f = current, r = await window.inbox.refreshSchema().catch(() => ({ ok: false, schemaDate: f?.opened.schemaDate ?? 0 }));
  if (!f || current !== f || !editor) return { ok: r.ok, date: r.schemaDate, errs: null };
  const o = await window.inbox.openSettingsFile(f.ref.path); // re-arms the watch; only the schema is taken
  if (current !== f || !editor) return { ok: r.ok, date: r.schemaDate, errs: null };
  // The new watch starts from this hash, so a change the old one was still debouncing is reported here.
  if (o.hash !== f.baseHash) onDiskChange({ kind: 'changed', path: f.ref.path, hash: o.hash });
  f.opened = { ...f.opened, schema: o.schema, schemaDate: o.schemaDate, rulePattern: o.rulePattern };
  const ed = editor;
  ed.setSchema(o.schema);
  // Not markers(): the new options clear them at once and the restarted worker reports later. null: no answer,
  // so the dialog keeps the list it has.
  const markers = await ed.check().catch(() => null);
  draw();
  return { ok: r.ok, date: r.schemaDate, errs: current === f && markers ? state(markers).errors.map((m) => ({ line: m.line, message: m.message })) : null };
}

/** "Save changes to <name>?": Save (by the usual rules) or Don't save runs `then`; Cancel stays. */
function unsavedDialog(then: () => void): void {
  const f = current!, a = state();
  const note = a.save === 'off'
    ? `<p class="note bad">It has a JSON syntax error, so it can't be saved until that's fixed.</p>`
    : a.save === 'anyway' ? `<p class="note">It has ${plural(a.errors.length, 'schema problem')}; Save asks before saving anyway.</p>` : '';
  dialog(`<h3 id="cs-dlg-ttl">Save changes to ${esc(base(f.ref.path))}?</h3><p>${f.diskText === null ? 'This new file has not been written yet.' : "Your changes are lost if you don't save them."}</p>${note}
    <div class="btns"><button class="chip" data-act="discard">Don't save</button><span class="sp"></span><button class="chip" data-act="cancel">Cancel</button><button class="chip pri" data-act="save" ${a.save === 'off' ? 'disabled' : 'autofocus'}>Save</button></div>`,
  (act, d) => {
    d.close();
    if (act === 'discard') then();
    else if (act === 'save') void save().then((ok) => ok && then());
  }, () => {});
}

/** guardLeave's check: a changed buffer asks before the screen goes (another view, Esc, × or ⌘1). */
function guard(next: View): boolean {
  if (!root?.isConnected) return teardown(), true;
  const cur = currentView();
  if (cur && JSON.stringify(cur) === JSON.stringify(next)) {
    // The modal's "Claude settings" again: picking files in the screen didn't move the view, so go to what it names.
    if (next.kind === 'claude') choose({ path: next.path, project: next.project });
    return true;
  }
  if (root.querySelector('dialog.dlg[open]')) return false; // already asking
  if (bypass || !dirty()) {
    bypass = false;
    if (next.kind !== 'claude') teardown();
    return true;
  }
  unsavedDialog(() => {
    bypass = true;
    if (next === mainView()) leaveSettings(); // Esc or ×: back to the main pane as it was
    else navigate(next);
    bypass = false;
  });
  return false;
}

/** The screen has gone: stop watching the file and drop the editor. */
function teardown(): void {
  guardLeave(null);
  if (current) void window.inbox.closeSettingsFile().catch(console.error);
  editor?.dispose();
  [editor, ready, current, root, project] = [null, null, null, null, null];
  saveSeq++;
  saving = false;
}

// ---------- commands ----------

/** Runs one of this screen's commands; false for any other id. */
export function runClaudeCommand(id: string, args: Record<string, unknown>): boolean {
  if (!IDS.has(id)) return false;
  if (id === 'jsonEditor.save') {
    void save().catch(console.error);
    return true;
  }
  if (id === 'claude.openSettingsFiles') {
    openClaude({});
    return true;
  }
  void (async () => {
    const all = await window.inbox.listSettingsFiles();
    if (id === 'claude.editUserSettings') {
      const user = all.find((r) => r.kind === 'claude-user');
      return openClaude(user ? { path: user.path } : {});
    }
    // claude.editProjectSettings: args.id, else the agent open in the main pane. Remote agents come later (spec 5.11).
    const mv = mainView();
    const sid = typeof args.id === 'string' && args.id ? args.id : mv?.kind === 'session' ? mv.id : undefined;
    const s = snapshot().sessions.find((x) => x.id === sid);
    if (!s || s.machine !== 'local') return;
    openClaude(pickProjectFile(all, s.cwd));
  })().catch(console.error);
  return true;
}

export { draw as redraw };

export const jsonEditorFocus = (): boolean => (shown() && editor?.focused()) ?? false;

// ---------- the screen ----------

function build(r: HTMLElement, v: View): void {
  teardown();
  root = r;
  r.innerHTML = `<div class="head"><div class="ttl"><span class="name">Claude settings</span><span class="path">Claude Code's and Claude Desktop's settings files on this Mac. Every save is checked and backed up first.</span></div></div>
    <div class="cs">
      <nav class="flist" aria-label="Claude settings files"><label class="search"><svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><circle cx="7" cy="7" r="4.3" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.2 10.2l3.3 3.3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg><input class="cs-q" type="search" placeholder="Filter by file, project or path" aria-label="Filter files by name, project or path"></label><div class="fl"></div></nav>
      <section class="edcol" aria-label="Claude settings editor"><div class="tb"></div><div class="pb"></div><div class="bn"></div><div class="cs-ed" hidden></div><div class="cs-empty"></div></section>
      <aside class="right" aria-label="Insights and previous versions"></aside>
    </div>`;
  const host = r.querySelector<HTMLElement>('.cs-ed')!;
  const p = (ready = import('../claude/monaco').then(async ({ createJsonEditor }) => {
    const ed = await createJsonEditor(host, { onSave: () => void save() });
    if (ready !== p) {
      ed.dispose(); // the screen went while Monaco loaded
      throw new Error('gone');
    }
    editor = ed;
    ed.onChange(draw);
    ed.onMarkers(draw);
    return ed;
  }));
  p.catch(() => {});
  guardLeave(guard);
  r.querySelector('.cs-q')!.addEventListener('input', drawList);
  r.querySelector('.cs')!.addEventListener('click', onClick);
  draw();
  void loadList().then(() => {
    if (root !== r) return;
    draw();
    go(v.kind === 'claude' ? (v.path ? { path: v.path } : v.project ? pickProjectFile(refs, v.project) : {}) : {});
  }).catch(console.error);
}

function onClick(e: Event): void {
  const b = (e.target as Element).closest<HTMLButtonElement>('button[data-act]');
  if (!b || b.disabled) return;
  switch (b.dataset.act) {
    case 'open':
      return choose({ path: b.dataset.path });
    case 'project':
      return choose({ project: b.dataset.cwd });
    case 'save':
      return void save().catch(console.error);
    case 'revert':
      if (current?.diskText != null) {
        editor?.load(current.diskText);
        current.restoredFrom = undefined;
      }
      return draw();
    case 'problems':
      problemsOpen = !problemsOpen;
      return draw();
    case 'jump':
      return editor?.reveal(Number(b.dataset.line), Number(b.dataset.col));
    case 'versions':
    case 'versionsopen':
      versionsOpen = b.dataset.act === 'versions' ? !versionsOpen : true;
      return draw();
    case 'dismiss':
      if (current) current.receipt = undefined;
      return draw();
  }
}

registerView('claude', (r, v) => {
  if (r !== root || !r.querySelector('.cs')) return build(r, v);
  // A Snapshot redraw: keep the editor; a new agent may bring a new project folder.
  if (snapshot().sessions.some((s) => !listed.has(s.id))) void loadList().then(draw).catch(console.error);
});
