// The sidebar (prototype markers 3, 4, 5, 7), ported from the prototype's renderSide.
import type { Ask, Cloud, ConfigProblem, Machine, MachineId, Session, Snapshot } from '../../shared/types';
import { ago, agoShort, clock, esc, minsSince, plural } from '../format';
import { stripMarkdown } from '../markdown';
import { currentView, navigate, online, refresh, snapshot, STATE_WORD } from '../router';
import { flashAsk } from './pins';
import { savedAnswers } from './saved';
import { flashAt } from './thread';
import { todoGroup } from './todos';
import { drawSetupCard } from './ask-detection';
import { agentOrder, archived, removed, swipeRow, trashRows, undoNote } from './trash';
import { execute } from '../commands';
import { cliNoteHtml } from './all-settings';
import { sideResults } from '../search/sidebar-field';
import { askedMark, askIcon } from './status';
import { redrawChanged } from '../home/tip';

let setupDismissed: string | null = null; // the same for Claude Code's automatic update note (setup spec 3.8)
let cliDismissed: string | null = null; // the install note's text the user dismissed: hidden until a new note comes

/** Open asks, oldest first. */
export const openAsks = (s: Snapshot): Ask[] => s.asks.filter((a) => a.state === 'open').sort((x, y) => x.since - y.since);

export const dotClass = (s: Session): string => (!online(s) ? 'off' : s.status === 'busy' ? 'busy' : 'idle');

// Unread agent messages: agent items after the session's seenAt, which Core raises while its thread is open.
const unread = new Map<string, { key: string; n: number }>();

function unreadCount(s: Session, viewing: boolean): number {
  const since = s.seenAt ?? s.lastActivity;
  if (viewing || s.lastActivity <= since) return 0;
  const key = `${since}:${s.lastActivity}`, u = unread.get(s.id);
  if (u?.key !== key) {
    unread.set(s.id, { key, n: u?.n ?? 0 });
    void window.inbox.getThread(s.id).then((items) => {
      if (unread.get(s.id)?.key !== key) return; // newer activity or a newer seenAt meanwhile
      unread.set(s.id, { key, n: items.filter((i) => i.kind === 'agent' && i.ts > since).length });
      refresh();
    }).catch(console.error); // keeps the last count until the next activity
  }
  return u?.n ?? 0;
}

/** A count pill whose hover and screen-reader text say what it counts, e.g. "86 unread messages". */
const pill = (cls: string, n: number, what: string): string => {
  const t = plural(n, what);
  return `<span class="${cls}" title="${t}" aria-label="${t}">${n}</span>`;
};

// What "I've signed in" or "Try again" last found, shown until the machine connects (spec 6.8).
const checked = new Map<MachineId, string>();

async function checkMachine(id: MachineId): Promise<void> {
  checked.set(id, 'Checking…');
  refresh();
  const state = await window.inbox.checkMachine(id).catch(() => 'unreachable' as const);
  if (state === 'connected') checked.delete(id);
  else checked.set(id, `Still ${STATE_WORD[state]}`);
  refresh();
}

/** A waiting row's end: the clock, or "failed" for a failed turn (the home mockup's sidebar). */
const askEnd = (a: Ask): string => (a.kind === 'failure' ? '<span class="tag fail">failed</span>' : clock(a.since));
const still = (id: MachineId): string => (checked.has(id) ? `<span class="still" role="status">${esc(checked.get(id))}</span>` : '');
const signInButtons = (id: MachineId): string =>
  `<span class="macts"><button class="chip" data-signin="${esc(id)}">Sign in to AWS</button><button class="chip ghost" data-check="${esc(id)}">I've signed in</button></span>`;

/** Prototype marker 8: what's wrong with a machine, under its heading. */
function machineNotice(M: Machine): string {
  const since = ago(minsSince(M.since));
  if (M.state === 'connecting') return `<div class="mprob conn">Connecting through AWS SSM…</div>`;
  if (M.state === 'unreachable')
    return `<div class="mprob">No answer for ${since}. The instance may be stopped. What its sessions write meanwhile shows up when it's back.${still(M.id)}<button class="chip" data-check="${esc(M.id)}">Try again</button></div>`;
  if (M.state === 'signed-out') {
    const profile = M.awsProfile ? ` for profile ${esc(M.awsProfile)}` : '';
    return `<div class="mprob">AWS sign-in${profile} expired ${since} ago.${still(M.id)}${signInButtons(M.id)}</div>`;
  }
  if (M.problem) return `<div class="mprob">Can't list its sessions: ${esc(M.problem)}</div>`;
  return '';
}

// Sections toggled from how they start (open, or collapsed for these), remembered across launches.
const SHUT_KEY = 'sidebar.collapsed';
const shut = new Set<string>(JSON.parse(localStorage.getItem(SHUT_KEY) ?? '[]') as string[]);
const START_SHUT = new Set(['archived', 'trash']);

/**
 * A sidebar section: a header that collapses or expands it, then its body unless collapsed. `n` is how many items it
 * holds, shown beside the label while collapsed: by default its rows; null for a header whose label already counts.
 */
function section(key: string, head: string, body: string, n: number | null = (body.match(/class="item\b/g) ?? []).length): string {
  const open = shut.has(key) === START_SHUT.has(key);
  const cnt = !open && n !== null ? pill('cnt', n, 'item') : '';
  return `<button class="grp" data-sec="${esc(key)}" aria-expanded="${open}">${head.replace('</span>', `</span>${cnt}`)}</button>${open ? body : ''}`;
}

export const LAPTOP = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><rect x="3" y="3.5" width="10" height="7" rx="1" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M1.5 12.5h13" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
export const GLOBE = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><circle cx="8" cy="8" r="5.8" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M2.4 8h11.2M8 2.2c-2 2.2-2 9.4 0 11.6M8 2.2c2 2.2 2 9.4 0 11.6" fill="none" stroke="currentColor" stroke-width="1.1"/></svg>';
const CLOUD = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M5.5 13.5a3 3 0 0 1-.3-6 4 4 0 0 1 7.6-.9A3 3 0 0 1 13 13.5z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>';
const CLOUD_NAME: Record<Cloud, string> = { aws: 'AWS', gcp: 'Google Cloud', azure: 'Azure' };

/** A cloud by a machine's name when its SSH goes through a cloud provider, e.g. "AWS · profile dev · us-east-1". */
export function cloudMark(m: Machine | undefined): string {
  if (!m?.cloud) return '';
  const t = esc([CLOUD_NAME[m.cloud], m.awsProfile && `profile ${m.awsProfile}`, m.awsRegion].filter(Boolean).join(' · '));
  return `<span class="cloud" role="img" aria-label="${t}" title="${t}">${CLOUD}</span>`;
}

/** The icon saying whether an agent runs on this Mac or on a remote machine. */
export const where = (s: Session, machineLabel: string): string =>
  s.machine === 'local'
    ? `<span class="where" role="img" aria-label="Local agent on this Mac" title="Local agent on this Mac">${LAPTOP}</span>`
    : `<span class="where remote" role="img" aria-label="Remote agent on ${esc(machineLabel)}" title="Remote agent on ${esc(machineLabel)}">${GLOBE}</span>`;

/** Spec 6.12: a downloaded update's offer, at the top of the sidebar. */
function updateBanner(u: Snapshot['update']): string {
  if (!u) return '';
  const now = `<button class="chip pri" data-upd="now">Restart now</button>`;
  return u.state === 'ready'
    ? `<div class="upd" role="status"><span>Switchboard ${esc(u.version)} is ready</span><span class="macts">${now}<button class="chip ghost" data-upd="quit">Install when I quit</button><button class="chip ghost" data-upd="later">Later</button></span></div>`
    : `<div class="upd" role="status"><span>Switchboard ${esc(u.version)} installs when you quit</span><span class="macts">${now}</span></div>`;
}

// What the last "Open settings.json" click answered, by command, when it failed; shown in its notice.
const openFailed = new Map<string, string>();

async function openConfig(id: string): Promise<void> {
  const r = await execute(id);
  if (r.ok) openFailed.delete(id);
  else openFailed.set(id, r.error);
  refresh();
}

/** Spec 5.4: a notice per config file with problems, at the top of the sidebar, with a button that opens the file. */
function configNotices(problems: ConfigProblem[]): string {
  const byFile = new Map<string, ConfigProblem[]>();
  for (const p of problems) {
    const name = p.file.split('/').pop() ?? p.file;
    byFile.set(name, [...(byFile.get(name) ?? []), p]);
  }
  return [...byFile]
    .map(([name, ps]) => {
      const cmd = name === 'keybindings.json' ? 'keybindings.openJson' : 'settings.openJson';
      const err = openFailed.get(cmd);
      return `<div class="mprob cfgprob" role="status">${ps.map((p) => `<span class="cfgmsg">${esc(p.message)}</span>`).join('')}${
        err ? `<span class="still">${esc(err)}</span>` : ''
      }<span class="macts"><button class="chip" data-cfg="${cmd}">Open ${esc(name)}</button></span></div>`;
    })
    .join('');
}

// The whole sidebar shown or hidden (⌘B, view.toggleSidebar), remembered as sidebar.visible. `want` is a toggle not yet
// back in a Snapshot, so a redraw meanwhile doesn't undo it.
let want: boolean | null = null;
const sideShown = (snap: Snapshot): boolean => snap.settings.sidebar?.visible !== false; // old fixtures have no sidebar

/** Hidden, the sidebar is inert, and the toggle's badge counts what's waiting on you: amber, or red past an hour. */
function paintSideToggle(snap: Snapshot, asks: Ask[]): void {
  if (want === sideShown(snap)) want = null;
  const shown = want ?? sideShown(snap), n = shown ? 0 : asks.length, what = shown ? 'Hide sidebar' : 'Show sidebar';
  document.querySelector('.body')!.classList.toggle('noside', !shown);
  document.getElementById('side')!.inert = !shown;
  const b = document.querySelector<HTMLButtonElement>('.bar .sidetog')!, badge = b.querySelector<HTMLElement>('.sbadge')!;
  b.setAttribute('aria-label', what);
  b.setAttribute('aria-expanded', String(shown));
  b.title = `${what} (⌘B)${n ? `, ${n} waiting on you` : ''}`;
  badge.hidden = !n;
  badge.textContent = String(n);
  badge.classList.toggle('late', asks.some((a) => minsSince(a.since) >= 60));
}

export function toggleSidebar(): void {
  const snap = snapshot();
  want = !(want ?? sideShown(snap));
  void window.inbox.updateSettings({ sidebar: { visible: want } }).catch(console.error);
  refresh();
}

document.querySelector('.bar .sidetog')?.addEventListener('click', () => void execute('view.toggleSidebar'));
// ⌘B is keybindings.json's (HOME_KEYBINDINGS: cmd+b when !textInputFocus).

export function renderSidebar(root: HTMLElement): void {
  const snap = snapshot(), v = currentView();
  const byId = new Map(snap.sessions.filter((s) => !removed(s)).map((s) => [s.id, s]));
  const order = agentOrder(snap);
  const gone = new Set(snap.sessions.filter(removed).map((s) => s.id));
  const asks = openAsks(snap).filter((a) => !gone.has(a.sessionId ?? '')); // Core closes a removed agent's asks; this covers the gap
  const label = (id: string) => snap.machines.find((m) => m.id === id)?.label ?? id;
  for (const m of snap.machines) if (m.state === 'connected') checked.delete(m.id);
  if (sideResults(root, snap)) {
    // The sidebar field is searching: its results stand in for the sections (search spec 5.1)
    paintSideToggle(snap, asks);
    drawSetupCard(snap);
    return;
  }

  // A signed-out machine is an ask (spec 6.4); clicking it, or Sign in to AWS, opens the confirmation.
  const machineAsks = asks.filter((a) => a.kind === 'machine');
  let w = machineAsks
    .map(
      (a) => `<div class="item mrow" data-signin="${esc(a.machine)}"><span class="top"><span class="name">${esc(label(a.machine))}</span>${cloudMark(snap.machines.find((m) => m.id === a.machine))}<span class="mlabel">machine</span><span class="end">${clock(a.since)}</span></span>
      <span class="snip">${esc(stripMarkdown(a.question))}</span>${still(a.machine)}${signInButtons(a.machine)}</div>`
    )
    .join('');
  const rows = asks.filter((a) => a.sessionId && byId.has(a.sessionId));
  w += rows.length
    ? rows
        .map((a) => {
          const s = byId.get(a.sessionId!)!;
          // Clicking a review ask opens its review tab directly (prototype marker 3).
          const rv = a.kind === 'review' ? snap.reviews.find((r) => r.sessionId === s.id && r.listening) : undefined;
          return `<button class="item" data-go="${esc(s.id)}" data-ask="${esc(a.id)}"${rv ? ` data-rv="${esc(rv.id)}"` : ''}>
      <span class="top"><span class="dot ${dotClass(s)}"></span>${where(s, label(s.machine))}<span class="name">${esc(s.name)}</span>${s.machine !== 'local' ? `<span class="mlabel">${esc(label(s.machine))}</span>${cloudMark(snap.machines.find((m) => m.id === s.machine))}` : ''}<span class="end">${askEnd(a)}</span></span>
      <span class="snip">${esc(stripMarkdown(a.question))}</span>
    </button>`;
        })
        .join('')
    : machineAsks.length
      ? ''
      : `<div class="none">Nothing is waiting on you.</div>`;
  if (snap.cliNote?.text !== cliDismissed) cliDismissed = null; // a new note, or none: the next one shows
  const cli = cliDismissed === null ? cliNoteHtml(snap.cliNote, 'upd', true) : '';
  const notice = snap.setup?.notice;
  const claude = notice && notice !== setupDismissed ? cliNoteHtml({ text: notice, undo: false }, 'upd setupnote', true).replace('data-clix="1"', 'data-setupx="1"') : '';
  let h = configNotices(snap.configProblems) + updateBanner(snap.update) + cli + claude + `<button class="newbtn" data-new="1">New session</button>` + section('waiting', `<span>Waiting on you (${asks.length})</span>`, w, null);
  const todo = todoGroup(snap);
  if (todo) h += section('todo', todo[0], todo[1], null);

  for (const M of snap.machines) {
    const list = order.filter((s) => s.machine === M.id);
    if (!list.length && !M.problem) continue; // a machine whose sessions can't be listed still says why
    const bad = M.state === 'signed-out' || M.state === 'unreachable';
    const remote = M.id !== 'local' && M.enabled; // a host turned off in Settings has no state to show
    const head = `<span>${esc(M.label)}</span>${cloudMark(M)}${remote ? `<span class="mst ${bad ? 'bad' : M.state === 'connected' ? 'ok' : ''}">${STATE_WORD[M.state]}</span>` : ''}`;
    h += section(`machine:${M.id}`, head, (remote || M.problem ? machineNotice(M) : '') + list
      .map((s) => {
        const sel = v?.kind === 'session' && v.id === s.id;
        const oldest = asks.find((a) => a.sessionId === s.id);
        const n = unreadCount(s, sel && v.tab === 'thread');
        // While pending, the teal mark takes the time's place; hovered or focused, the icon does (spec 5.5)
        const end = oldest ? askEnd(oldest) : n ? pill('unread', n, 'unread message') : askedMark(s) || `<span class="when">${agoShort(minsSince(s.lastActivity))}</span>`;
        const rowBtn = `<button class="item compact ${sel ? 'sel' : ''}" data-go="${esc(s.id)}">
        <span class="top"><span class="dot ${dotClass(s)}"></span>${where(s, M.label)}<span class="name ${n || oldest ? '' : 'dim'}">${esc(s.name)}</span><span class="end">${end}</span></span>
      </button>`;
        return swipeRow(s, rowBtn + askIcon(s, 'row')); // a sibling laid over the button: no nested buttons
      })
      .join(''));
  }
  // Prototype marker 9: reviews whose session isn't running; the badge counts notes that never reached an agent.
  const orphans = snap.reviews.filter((r) => !r.sessionId).sort((x, y) => x.title.localeCompare(y.title));
  if (orphans.length) {
    h += section('orphans', `<span>Reviews with no session</span>`, orphans
      .map((r) => `<button class="item compact ${v?.kind === 'review' && v.id === r.id ? 'sel' : ''}" data-orv="${esc(r.id)}">
      <span class="top"><span class="name dim">${esc(r.title)}</span><span class="end">${r.pendingNotes ? pill('unread rvn', r.pendingNotes, 'unsent note') : ''}</span></span></button>`)
      .join(''));
  }
  const nSaved = savedAnswers().length;
  h += section('saved', `<span>Saved answers</span>`,
    `<button class="item compact ${v?.kind === 'saved' ? 'sel' : ''}" data-saved="1"><span class="top"><span class="name dim">${nSaved} saved answer${nSaved === 1 ? '' : 's'}</span></span></button>`, nSaved);
  // Settings has no links here: the gear, ⌘,, the File and app menus and the palette open it.
  if (snap.updateProblem) h += `<div class="none updprob">${esc(snap.updateProblem)}</div>`; // why the last update check failed (spec 6.12)
  // Spec 6.11: archived, then removed agents, collapsed at first; Restore brings one back.
  const nArch = snap.sessions.filter(archived).length;
  if (nArch) h += section('archived', `<span>Archived (${nArch})</span>`, trashRows(snap, where, archived), null);
  const nTrash = snap.sessions.filter(removed).length;
  if (nTrash) h += section('trash', `<span>Trash (${nTrash})</span>`, trashRows(snap, where), null);
  // Spec 6.4.1: when the model can't be reached, the rules' answers stand and the app says so.
  if (snap.classifierStatus === 'rules-only') h += `<button class="none rules" data-asks="1">Model settings: rules only</button>`;
  // Ruling 33: the window opens while the first-launch import runs.
  if (snap.importing) h += `<div class="none importing">Importing history… ${Number(snap.importing.done)} of ${Number(snap.importing.total)} files</div>`;
  redrawChanged(root, h + undoNote()); // the same HTML isn't written again; keyboard focus and the tooltip stay on the row icon across a Snapshot
  paintSideToggle(snap, asks);
  drawSetupCard(snap); // spec 6.4.1: the local model setup card, over the main pane
}

document.addEventListener('click', (e) => {
  const m = (e.target as Element).closest<HTMLElement>('.side [data-signin], .side [data-check]');
  if (m?.dataset.check) return void checkMachine(m.dataset.check);
  if (m?.dataset.signin) return navigate({ kind: 'signin', machine: m.dataset.signin });
  const b = (e.target as Element).closest<HTMLButtonElement>('.side button');
  if (!b) return;
  if (b.dataset.sec) {
    if (!shut.delete(b.dataset.sec)) shut.add(b.dataset.sec);
    localStorage.setItem(SHUT_KEY, JSON.stringify([...shut]));
    return refresh();
  }
  if (b.dataset.setupx) {
    setupDismissed = snapshot().setup?.notice ?? null;
    return refresh();
  }
  if (b.dataset.clix) {
    cliDismissed = snapshot().cliNote?.text ?? null; // hides the note only: the command stays installed
    return refresh();
  }
  if (b.dataset.upd) return void execute('app.installUpdate', { when: b.dataset.upd });
  if (b.dataset.cfg) return void openConfig(b.dataset.cfg);
  if (b.dataset.new) return void execute('agent.newSession');
  if (b.dataset.asks) return navigate({ kind: 'asks' });
  if (b.dataset.saved) return navigate({ kind: 'saved' });
  if (b.dataset.orv) return navigate({ kind: 'review', id: b.dataset.orv });
  if (b.dataset.go) {
    if (b.dataset.ask) flashAsk(b.dataset.ask);
    if (b.dataset.msg) flashAt({ sessionId: b.dataset.go, id: b.dataset.msg });
    navigate({ kind: 'session', id: b.dataset.go, tab: b.dataset.rv ?? 'thread' });
  }
});

document.addEventListener('contextmenu', (e) => {
  // Right-click on a sidebar row: show the agent menu (ask-for-status spec 5.5)
  const row = (e.target as Element).closest<HTMLElement>('.swipe[data-swipe]');
  if (!row) return;
  e.preventDefault();
  const id = row.dataset.swipe;
  if (id) void window.inbox.showAgentMenu(id);
});
