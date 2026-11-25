// Previous versions (spec 5.5, plan Task 9): the right column while the toolbar's Previous versions is pressed,
// listing the open file's backups newest first. View shows one read only, Compare with current diffs it against the
// file on disk, and Restore puts it in the buffer as one undoable edit; saving it is a normal save.
// Also the bar over the editor while a backup is viewed or compared, and the "Restored from …" banner.
import { current, I, jsonEditor, redraw, versionsOpen, type OpenFile } from '../views/claude-settings';
import type { BackupInfo } from '../../shared/claude-settings';
import { esc, hhmm, home } from '../format';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const base = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const dir = (p: string) => p.slice(0, p.lastIndexOf('/') + 1);
const size = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`);
/** "Today 14:03", "Yesterday 14:03" or "21 Nov 14:03" (the mockup's `when`). */
function stamp(ts: number): string {
  const day = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  const dd = Math.round((day(Date.now()) - day(ts)) / 864e5), d = new Date(ts);
  return dd === 0 ? `Today ${hhmm(ts)}` : dd === 1 ? `Yesterday ${hhmm(ts)}` : `${d.getDate()} ${MON[d.getMonth()]} ${hhmm(ts)}`;
}

/** The open file's backups, fetched when the panel opens and again after each save (a new baseHash). */
let list: { f: OpenFile; hash: string | null; rows: BackupInfo[] | null } | null = null;
/**
 * What hides the editor: a backup viewed or compared (this panel), or the disk text compared with the buffer
 * (the changed-on-disk bar). Only for `f`; another open closes Monaco's view itself.
 */
export let alt: { f: OpenFile; kind: 'view' | 'compare'; b: BackupInfo; same: boolean } | { f: OpenFile; kind: 'disk' } | null = null;
let pre: { f: OpenFile; text: string } | null = null; // the buffer before Restore, for Undo restore

const altOf = (f: OpenFile) => (alt?.f === f ? alt : null);

export function closeAlt(): void {
  if (alt) jsonEditor()?.closeDiff();
  alt = null;
}

/** The changed-on-disk bar's Compare: the disk text against the buffer. */
export function compareDisk(f: OpenFile, disk: string): void {
  const ed = jsonEditor();
  if (!ed || current !== f) return;
  ed.showDiff({ text: disk, label: 'The file on disk' }, { text: ed.text(), label: 'Your changes' });
  alt = { f, kind: 'disk' };
}

export function versionsPanel(_root: HTMLElement, f: OpenFile): string | null {
  if (!versionsOpen || f.ref.readOnly) {
    list = null;
    return null;
  }
  if (list?.f !== f || list.hash !== f.baseHash) {
    const l = (list = { f, hash: f.baseHash, rows: null as BackupInfo[] | null });
    window.inbox.listBackups(f.ref.path).then(
      (rows) => { l.rows = rows; redraw(); },
      (e) => { console.error(e); l.rows = []; redraw(); }
    );
  }
  const rows = list.rows, a = altOf(f);
  const inData = rows?.find((b) => !b.older);
  const folder = inData ? dir(inData.file) : `backups/${f.ref.kind}/`;
  const btn = (act: string, b: BackupInfo, label: string) => `<button class="chip" data-act="${act}" data-file="${esc(b.file)}">${label}</button>`;
  const body = rows === null ? ''
    : rows.length
      ? rows.map((b) => `<div class="vrow ${a && a.kind !== 'disk' && a.b.file === b.file ? 'on' : ''}"><div class="vr1"><b>${esc(stamp(b.at))}</b><span class="sz">${size(b.size)}</span>${b.older ? '<span class="tag w">Older backup, next to the file</span>' : ''}</div><div class="vn" title="${esc(b.file)}">${esc(base(b.file))}</div><div class="acts">${btn('vview', b, 'View')}${btn('vcmp', b, 'Compare with current')}${btn('vrestore', b, 'Restore')}</div></div>`).join('')
      : '<div class="vnone">No backups yet. Switchboard makes one each time it saves over this file.</div>';
  return `<div class="vh"><div class="vt"><b>Previous versions</b><span class="mono" title="${esc(f.ref.path)}">${esc(base(f.ref.path))}</span></div><span class="sp"></span><button class="lnk" data-act="versions" aria-label="Close previous versions">Close</button></div>${body}
    <div class="vfoot">Newest first. Backups are kept in Switchboard's data folder, never next to the file or inside a project:<br><span class="mono">${esc(home(folder))}</span><br>Folder 0700, files 0600, with <span class="mono">path.txt</span> naming the original. Switchboard keeps the last 50, plus everything from the last 30 days.${rows?.some((b) => b.older) ? ' Older backups next to the file are shown and never pruned.' : ''}</div>`;
}

/** Under the receipt: "Restored from …", and the bar over a backup being viewed or compared. */
export function versionsBanner(f: OpenFile): string {
  let h = '';
  if (f.restoredFrom !== undefined) h += `<div class="bnr warn" role="status">${I.hist}<div class="bt"><b>Restored from ${esc(stamp(f.restoredFrom))}. Save to apply.</b><span>Saving backs up the current file first, then writes this version.</span></div><button class="lnk" data-act="unrestore">Undo restore</button></div>`;
  let a = altOf(f);
  if (a && a.kind !== 'disk' && !versionsOpen) a = (closeAlt(), null); // a view or compare closes with the panel
  if (a?.kind === 'view') h += `<div class="bnr info">${I.hist}<div class="bt"><b>Viewing the backup from ${esc(stamp(a.b.at))} · read only</b><span class="bpath">${esc(home(a.b.file))}</span></div><button class="chip" data-act="vrestore" data-file="${esc(a.b.file)}">Restore</button><button class="chip" data-act="vcmp" data-file="${esc(a.b.file)}">Compare with current</button><button class="lnk" data-act="altclose">Close</button></div>`;
  if (a?.kind === 'compare') h += `<div class="bnr info">${I.hist}<div class="bt"><b>Comparing the backup from ${esc(stamp(a.b.at))} with the current file</b>${a.same ? '<span>No differences: the backup is the same as the current file.</span>' : ''}</div><button class="chip" data-act="vrestore" data-file="${esc(a.b.file)}">Restore the backup</button><button class="lnk" data-act="altclose">Close</button></div>`;
  return h;
}

async function act(name: string, file: string | undefined): Promise<void> {
  const f = current, ed = jsonEditor();
  if (!f || !ed) return;
  if (name === 'altclose') return closeAlt(), redraw();
  if (name === 'unrestore') {
    if (pre?.f === f) ed.applyText(pre.text);
    f.restoredFrom = undefined;
    pre = null;
    return redraw();
  }
  const b = list?.f === f ? list.rows?.find((x) => x.file === file) : undefined; // a view or compare closes with the panel
  if (!b) return;
  const text = await window.inbox.readBackup(f.ref.path, b.file); // never logged
  if (current !== f || jsonEditor() !== ed) return;
  if (name === 'vview') {
    ed.showText({ text, label: `The backup from ${stamp(b.at)}, read only` });
    alt = { f, kind: 'view', b, same: false };
  } else if (name === 'vcmp') {
    ed.showDiff({ text, label: `The backup from ${stamp(b.at)}` }, { text: f.diskText ?? '', label: 'the current file' });
    alt = { f, kind: 'compare', b, same: text === f.diskText };
  } else if (name === 'vrestore') {
    closeAlt();
    if (f.restoredFrom === undefined) pre = { f, text: ed.text() };
    ed.applyText(text);
    f.restoredFrom = b.at;
    f.receipt = undefined;
  }
  redraw();
}

document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest?.<HTMLButtonElement>('.cs button[data-act]');
  if (b && !b.disabled && ['altclose', 'unrestore', 'vview', 'vcmp', 'vrestore'].includes(b.dataset.act!)) void act(b.dataset.act!, b.dataset.file).catch(console.error);
});
