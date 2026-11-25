// The open file changed on disk (spec 5.3, plan Task 9, Review Focus 1): Claude Code writes settings.local.json
// itself. An unchanged buffer reloads quietly; a changed one shows "<name> changed on disk" with Reload, Compare
// (the disk text against the buffer) and Keep mine, which saves through the normal flow, so the disk version is
// backed up first. A save refused with `conflict` shows the same bar.
import { current, I, jsonEditor, redraw, runClaudeCommand, type OpenFile } from '../views/claude-settings';
import type { ClaudeEvent } from '../../shared/ipc';
import { esc } from '../format';
import { problemState } from './problems';
import { alt, closeAlt, compareDisk } from './versions';

/** The disk's hash as the watcher last reported it, for Keep mine. */
let seen: { f: OpenFile; hash: string | null } | null = null;
/** Keep mine was pressed with a syntax error in the buffer: the bar stays and says why nothing was saved. */
let blocked: OpenFile | null = null;
const syntax = (f: OpenFile, text: string) => !!problemState({ strict: f.ref.format === 'json', jsonc: f.ref.format === 'jsonc', text, markers: [] }).syntax;

const changed = (f: OpenFile, text: string) => !f.ref.readOnly && (f.diskText === null || text !== f.diskText);
const comparing = (f: OpenFile) => alt?.f === f && alt.kind === 'disk';

/** Re-opens the file and loads the disk text. `quiet`: the buffer it expects; typing meanwhile shows the bar instead. */
async function reload(f: OpenFile, quiet?: string): Promise<void> {
  const o = await window.inbox.openSettingsFile(f.ref.path);
  const ed = jsonEditor();
  if (current !== f || !ed) return;
  if (quiet !== undefined && ed.text() !== quiet) {
    seen = { f, hash: o.hash };
    f.banner = 'changed';
    return redraw();
  }
  if (alt?.f === f && alt.kind !== 'view') closeAlt(); // a disk or backup compare is against the old disk text
  Object.assign(f, { opened: o, baseHash: o.hash, diskText: o.text, banner: undefined, restoredFrom: undefined });
  if (o.text !== null) ed.load(o.text); // deleted: the buffer stays, as a new file
  redraw();
}

export function onDiskChange(e: ClaudeEvent): void {
  const f = current, ed = jsonEditor();
  if (e.kind !== 'changed' || !f || !ed || e.path !== f.ref.path) return;
  seen = { f, hash: e.hash };
  if (e.hash === f.baseHash) {
    // Back to the version the buffer came from: a save goes through again, so the bar has nothing to say.
    if (f.banner === 'changed') {
      f.banner = undefined;
      if (comparing(f)) closeAlt();
      redraw();
    }
    return;
  }
  const text = ed.text();
  if (!changed(f, text)) return void reload(f, text).catch(console.error);
  f.banner = 'changed';
  redraw();
}

export function diskBanner(f: OpenFile): string {
  if (f.banner !== 'changed') return '';
  const name = f.ref.path.slice(f.ref.path.lastIndexOf('/') + 1);
  const why = blocked === f && syntax(f, jsonEditor()?.text() ?? '') ? "<span>1 syntax error. Save is off until it's fixed.</span>" : '';
  return `<div class="bnr warn" role="alert">${I.warn}<div class="bt"><b>${esc(name)} changed on disk</b>${why}</div><button class="chip" data-act="dreload">Reload</button><button class="chip" data-act="dcompare" aria-pressed="${comparing(f)}">Compare</button><button class="chip" data-act="dkeep">Keep mine</button></div>`;
}

async function act(name: string): Promise<void> {
  const f = current;
  if (!f || f.banner !== 'changed') return;
  if (name === 'dreload') return reload(f);
  if (name === 'dcompare') {
    if (comparing(f)) return closeAlt(), redraw();
    const o = await window.inbox.openSettingsFile(f.ref.path);
    if (current !== f) return;
    seen = { f, hash: o.hash };
    compareDisk(f, o.text ?? '');
    return redraw();
  }
  // Keep mine: the disk version becomes the base, so the save backs it up first. Not with a syntax error: nothing
  // could be saved, so the bar stays.
  if (syntax(f, jsonEditor()?.text() ?? '')) {
    blocked = f;
    return redraw();
  }
  blocked = null;
  const hash = seen?.f === f ? seen.hash : (await window.inbox.openSettingsFile(f.ref.path)).hash; // after a conflict
  if (current !== f) return;
  f.baseHash = hash;
  f.banner = undefined;
  if (comparing(f)) closeAlt();
  redraw();
  runClaudeCommand('jsonEditor.save', {});
}

document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest?.<HTMLButtonElement>('.cs button[data-act]');
  if (b && !b.disabled && ['dreload', 'dcompare', 'dkeep'].includes(b.dataset.act!)) void act(b.dataset.act!).catch(console.error);
});
