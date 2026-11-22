// The New session form (spec 6.10, prototype marker 20), ported from the prototype's renderNew. The form is
// built once per visit, so a Snapshot redraw never wipes what you've typed; its values live in `form`.
import type { LaunchForm } from '../../shared/types';
import { finalSlug, slug } from '../../main/exec/quote';
import { chosenSettings } from '../../main/launch/settings-files';
import { esc, home } from '../format';
import { currentView, navigate, registerView, snapshot, STATE_WORD } from '../router';
import { execute } from '../commands';

const FOLDER_SVG = '<svg viewBox="0 0 20 16" width="17" height="14" aria-hidden="true"><path d="M1 3a2 2 0 0 1 2-2h4.2l2 2H17a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2z" fill="currentColor"/></svg>';
const DEFAULT_DIR = '~/Projects/personal/assistant'; // the prototype's default
const base = (p: string): string => p.replace(/\/+$/, '').split('/').pop() ?? '';

let form = { machine: 'local', dir: DEFAULT_DIR, name: slug(base(DEFAULT_DIR)), nameEdited: false, prompt: '', where: 'tmux' as LaunchForm['where'], settingsFile: '' };
const nav = { open: false, path: [] as string[] }; // path: folders below ~
const seq = { preview: 0, nav: 0 }; // only the latest answer is drawn
let machinesDrawn = ''; // the Machine options last drawn

/** What the core gets: the name as its final slug, the first message trimmed. */
const value = (): LaunchForm => ({
  machine: form.machine, dir: form.dir, name: finalSlug(form.name), prompt: form.prompt.trim(), where: form.where,
  ...(form.machine === 'local' && form.settingsFile ? { settingsFile: form.settingsFile } : {}) // the file is on this Mac
});

/** The Settings field is for This Mac only; a remote machine's files aren't listed (yet). */
const showSettings = (f: HTMLFormElement): void => void (f.querySelector<HTMLElement>('#nssfld')!.hidden = form.machine !== 'local');

/** Prototype marker 20: This Mac and the hosts that are on; one that isn't connected is greyed out, with its state. */
const machineOptions = (): string =>
  snapshot()
    .machines.filter((m) => m.enabled)
    .map((m) => {
      const up = m.state === 'connected';
      return `<option value="${esc(m.id)}" ${m.id === form.machine ? 'selected' : ''} ${up ? '' : 'disabled'}>${esc(m.label)}${up ? '' : ` (${STATE_WORD[m.state]})`}</option>`;
    })
    .join('');

/**
 * agent.newSession without a folder (spec 5.2), or agents.openFolder with no agent there (spec 5.6): the form,
 * with whatever the command was given filled in.
 */
export function openNewSession(a: Record<string, unknown>): void {
  const s = (k: string): string | undefined => (typeof a[k] === 'string' && a[k] !== '' ? (a[k] as string) : undefined);
  const dir = s('folder');
  form = {
    ...form,
    ...(dir ? { dir: home(dir), name: slug(base(dir)), nameEdited: false } : {}),
    ...(s('name') ? { name: slug(s('name')!), nameEdited: true } : {}),
    ...(s('prompt') ? { prompt: s('prompt')! } : {}),
    ...(s('machine') ? { machine: s('machine')! } : {}),
    ...(a.where === 'tmux' || a.where === 'herdr' ? { where: a.where } : {})
  };
  if (currentView()?.kind === 'new') document.querySelector('#nsf')?.remove(); // drawn again from `form`
  navigate({ kind: 'new' });
}

registerView('new', (root) => {
  const f0 = root.querySelector<HTMLFormElement>('#nsf');
  if (f0) {
    // A Snapshot redraw only updates the machine list, as machines connect and go away.
    const sel = f0.elements.namedItem('machine') as HTMLSelectElement, html = machineOptions();
    if (html === machinesDrawn) return;
    sel.innerHTML = machinesDrawn = html;
    if (sel.value !== form.machine) {
      form.machine = sel.value;
      showSettings(f0);
      void preview(f0);
    }
    return;
  }
  machinesDrawn = machineOptions();
  root.innerHTML = `<div class="head"><div class="ttl"><span class="name">New session</span><span class="path">Starts Claude in tmux or herdr, on this Mac or over SSH, so the app can read it and reply to it</span></div></div>
    <form class="ns" id="nsf">
      <div class="fld"><label for="nsmachine">Machine</label><select id="nsmachine" name="machine" aria-describedby="nsmhint">${machinesDrawn}</select>
        <span class="hint" id="nsmhint">This Mac, or a host from your ~/.ssh/config. Git hosts are left out.</span></div>
      <div class="fld" id="nssfld"><label for="nssettings">Settings</label><select id="nssettings" name="settingsFile" aria-describedby="nsshint nssnote"><option value="">Default (settings.json)</option></select>
        <span class="hint" id="nsshint">A settings file from ~/.claude. Claude adds its settings on top of settings.json (--settings), so settings.json still applies.</span>
        <span class="hint" id="nssnote" hidden></span></div>
      <div class="fld"><label for="nsdir">Folder</label>
        <div class="fpick"><input type="text" id="nsdir" name="dir" value="${esc(form.dir)}" required>
          <button type="button" class="ficon" id="fbtn" data-fnav="1" aria-label="Browse folders" aria-expanded="false" aria-controls="fnav">${FOLDER_SVG}</button></div>
        <div class="fnav" id="fnav" hidden></div></div>
      <div class="fld"><label for="nsname">Session name</label><input type="text" id="nsname" name="name" value="${esc(form.name)}" required><span class="hint">Filled in from the folder name. Whatever you type becomes a slug: lowercase letters, numbers, - and _. It's also the tmux session name.</span></div>
      <label>First message (optional)<textarea name="prompt" placeholder="What should it start on?">${esc(form.prompt)}</textarea></label>
      <div><b style="font-size:12.5px">Run in</b><div class="where">
        <label><input type="radio" name="where" value="tmux" ${form.where === 'tmux' ? 'checked' : ''}> tmux</label>
        <label><input type="radio" name="where" value="herdr" ${form.where === 'herdr' ? 'checked' : ''}> herdr</label></div></div>
      <div><b style="font-size:12.5px">What it runs</b><pre id="nscmd"></pre>
        <span class="hint">If Claude hasn't been run in this folder before, it asks whether to trust the folder. The app shows that question here as an ask.</span></div>
      <div><button class="send" type="submit" style="height:32px">Start session</button> <span role="status"></span></div>
    </form>`;
  const f = root.querySelector<HTMLFormElement>('#nsf')!;
  const field = (n: string) => f.elements.namedItem(n) as HTMLInputElement; // not f.dir/f.name: those are form properties
  form.machine = field('machine').value; // the machine picked last time may since have been turned off
  showSettings(f);

  const setDir = (dir: string): void => {
    form.dir = dir;
    if (!form.nameEdited) form.name = slug(base(dir));
    field('dir').value = form.dir;
    field('name').value = form.name;
    void preview(f);
  };

  f.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.name === 'name') {
      const pos = t.selectionStart ?? t.value.length, before = t.value, v = slug(before);
      if (v !== before) {
        t.value = v;
        const p2 = Math.max(0, pos - (before.length - v.length));
        t.setSelectionRange(p2, p2);
      }
      form.nameEdited = v.length > 0;
    }
    const d = new FormData(f);
    form = { ...form, machine: String(d.get('machine')), name: String(d.get('name')), prompt: String(d.get('prompt')), where: d.get('where') as LaunchForm['where'], settingsFile: String(d.get('settingsFile')) };
    if (t.name === 'settingsFile') {
      f.querySelector<HTMLElement>('#nssnote')!.hidden = true;
      void window.inbox.updateSettings({ launch: { settingsFile: form.settingsFile } }); // remembered for next time
    }
    if (t.name === 'machine') showSettings(f);
    if (t.name === 'dir') setDir(String(d.get('dir')));
    else void preview(f);
    if (t.name === 'machine') void renderNav(f); // the folders of the machine picked
  });

  f.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('button[type=button]');
    if (!b) return;
    if (b.dataset.fnav) {
      nav.open = !nav.open;
      // Opens on the folder holding the current one, when that's under ~.
      if (nav.open) nav.path = form.dir.startsWith('~/') ? form.dir.slice(2).split('/').filter(Boolean).slice(0, -1) : [];
    } else if (b.dataset.nav) nav.path = nav.path.slice(0, Number(b.dataset.nav));
    else if (b.dataset.into) nav.path = [...nav.path, b.dataset.into];
    else if (b.dataset.pick) {
      nav.open = false;
      setDir(`~/${nav.path.join('/')}`);
    }
    void renderNav(f);
  });

  f.addEventListener('submit', (e) => {
    e.preventDefault();
    void start(f);
  });

  void preview(f);
  void loadSettings(f);
  void renderNav(f);
});

/** Fills the Settings select from ~/.claude and picks the remembered file; one that's gone falls back to settings.json, with a note. */
async function loadSettings(f: HTMLFormElement): Promise<void> {
  const files = await window.inbox.listClaudeSettingsFiles().catch((): string[] => []);
  const { file, note } = chosenSettings(snapshot().settings.launch?.settingsFile, files);
  const sel = f.elements.namedItem('settingsFile') as HTMLSelectElement, noteEl = f.querySelector<HTMLElement>('#nssnote')!;
  sel.innerHTML = '<option value="">Default (settings.json)</option>' + files.map((p) => `<option value="${esc(p)}">${esc(p.split('/').pop() ?? p)}</option>`).join('');
  sel.value = form.settingsFile = file;
  noteEl.textContent = note ?? '';
  noteEl.hidden = !note;
  void preview(f);
}

async function preview(f: HTMLFormElement): Promise<void> {
  const n = ++seq.preview;
  const text = await window.inbox.previewLaunch(value()).catch((err: unknown) => String(err));
  if (n === seq.preview) f.querySelector('#nscmd')!.textContent = text;
}

async function renderNav(f: HTMLFormElement): Promise<void> {
  const el = f.querySelector<HTMLElement>('#fnav')!, n = ++seq.nav;
  el.hidden = !nav.open;
  f.querySelector('#fbtn')!.setAttribute('aria-expanded', String(nav.open));
  if (!nav.open) return;
  const at = `~/${nav.path.join('/')}`;
  let list: string;
  try {
    const names = await window.inbox.listFolders(form.machine, at);
    // ponytail: no › on folders that have subfolders; that's a listing per folder shown.
    list = names.length
      ? names.map((k) => `<button type="button" class="fn-item" data-into="${esc(k)}">${FOLDER_SVG}<span>${esc(k)}</span></button>`).join('')
      : '<div class="fn-empty">No folders inside this one.</div>';
  } catch (err) {
    list = `<div class="fn-empty">${esc(String(err))}</div>`;
  }
  if (n !== seq.nav) return;
  const segs = ['~', ...nav.path];
  const crumbs = segs.map((s, i) => `<button type="button" class="crumb ${i === segs.length - 1 ? 'here' : ''}" data-nav="${i}">${esc(s)}</button>`).join('<span class="sep">/</span>');
  el.innerHTML = `<div class="fn-crumbs">${crumbs}</div>
    <div class="fn-list">${list}</div>
    <div class="fn-foot"><span class="mono">${esc(at)}</span><button type="button" class="send" data-pick="1">Use this folder</button></div>`;
}

async function start(f: HTMLFormElement): Promise<void> {
  const btn = f.querySelector<HTMLButtonElement>('button[type=submit]')!, status = f.querySelector<HTMLElement>('[role=status]')!;
  if (btn.disabled) return;
  btn.disabled = true;
  status.textContent = '';
  let ok = false, msg: string;
  try {
    const v = value();
    const r = await execute('agent.newSession', { folder: v.dir, name: v.name, prompt: v.prompt, machine: v.machine, where: v.where, settingsFile: v.settingsFile });
    ok = r.ok;
    msg = r.ok ? (r.value as { receipt: string }).receipt : r.error;
  } catch (err) {
    msg = String(err);
  }
  btn.disabled = false;
  status.className = ok ? 'receipt' : 'held';
  status.textContent = msg;
  if (!ok) return; // a failed start keeps the form as it was
  // As in the prototype: ready for the next one in the same folder.
  form = { ...form, name: slug(base(form.dir)), nameEdited: false, prompt: '' };
  (f.elements.namedItem('name') as HTMLInputElement).value = form.name;
  (f.elements.namedItem('prompt') as HTMLTextAreaElement).value = '';
  void preview(f);
}
