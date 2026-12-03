// Setup (setup spec 4): what Switchboard needs on this Mac, one row each, with at most one action per row. The rows
// come from main (Snapshot.setup); this file draws them and sends clicks back. It opens at first run in the main pane
// (main loads #setup), with Not now, and as the first screen of Settings. It checks again when it opens, on window
// focus, and every 5 s while a row is busy or waits on the user.
import type { SetupId, SetupRow, Snapshot } from '../../shared/types';
import { SETUP_EXTRAS } from '../../shared/defaults';
import { esc, home } from '../format';
import { navigate, refresh, registerView, snapshot } from '../router';
import { put } from './ask-detection';
import { openAsks } from './sidebar';

const CHECK_MS = 5_000;

const NAME: Record<SetupId, string> = {
  path: 'Command folder',
  claude: 'Claude Code',
  hook: 'Switchboard hook',
  tmux: 'tmux',
  herdr: 'herdr',
  gh: 'GitHub CLI (gh)',
  ghAuth: 'GitHub sign-in',
  ollama: 'Ollama',
  model: 'Ollama model',
  aws: 'AWS CLI',
  awsAuth: 'AWS sign-in',
  cli: '`switchboard` command'
};
const WHY: Record<SetupId, string> = {
  path: 'No folder on your PATH can take new commands yet. Needed by gh, herdr and tmux.',
  claude: 'Switchboard watches your Claude Code sessions.',
  hook: 'Claude Code tells Switchboard when a session stops or needs you.',
  tmux: 'tmux lets you reply to sessions from Switchboard.',
  herdr: 'herdr lets you reply to sessions from Switchboard, with agent status built in.',
  gh: 'The GitHub CLI, if you use it. Switchboard doesn\'t need it.',
  ghAuth: 'Signs gh in to GitHub, if you use gh.',
  ollama: 'Runs a local model that spots when an agent asks you something. Nothing leaves this Mac.',
  model: 'Reads agent messages for the asks the rules miss.',
  aws: 'Remote machines connect through AWS SSM, and Bedrock signs in with an AWS profile.',
  awsAuth: 'The AWS profiles your machines and Bedrock use.',
  cli: 'Open and control Switchboard from Terminal.'
};
/** What Install does, said before the click (spec 1): where it downloads from, how it's checked, where it goes. */
const PLAN: Partial<Record<SetupId, string>> = {
  tmux: "Downloads tmux from the tmux project's own builds on GitHub. Checks its SHA-256 against the one built into Switchboard. Puts tmux in your command folder.",
  herdr: 'Downloads herdr from herdr.dev. Checks its SHA-256 against herdr.dev and GitHub. Puts herdr in your command folder.',
  gh: "Downloads gh from github.com/cli/cli. Checks its SHA-256 and GitHub's signature. Puts gh in your command folder.",
  ollama: "Downloads Ollama from GitHub. Checks its SHA-256, Ollama's signature and Apple's notarization. Puts Ollama.app in Applications."
};
const GROUPS: [string, string, SetupId[]][] = [
  ['Required', '', ['claude', 'hook']],
  ['Reply from Switchboard', 'one is enough', ['tmux', 'herdr']],
  ['Asking questions', 'optional', ['ollama', 'model']],
  ['AWS', 'for remote machines and Bedrock, optional', ['aws', 'awsAuth']],
  ['Terminal', 'optional', ['cli']],
  ['GitHub', 'optional', [...SETUP_EXTRAS]]
];
const ROWS = GROUPS.flatMap(([, , ids]) => ids);
const REQUIRED: SetupId[] = ['claude', 'hook'];
/** The state's mark (s-*: global .upd, .done and the like stay out) and its name, so the state is in text too. */
const MARK: Record<SetupRow['state'], [string, string, string]> = {
  checking: ['s-chk', '', 'Checking'],
  missing: ['s-miss', '', 'Missing'],
  busy: ['s-busy', '', 'Working'],
  failed: ['s-fail', '!', 'Failed'],
  you: ['s-you', '•', 'Needs you'],
  blocked: ['s-wait', '–', 'Blocked'],
  update: ['s-up', '↑', 'Update available'],
  done: ['s-done', '✓', 'Ready']
};
const STEPS: [NonNullable<SetupRow['progress']>['step'], string, string][] = [
  ['download', 'Download', 'Downloading'],
  ['verify', 'Check SHA-256', 'Checking'],
  ['install', 'Install', 'Installing']
];
const CANCELS = new Set<SetupId>(['tmux', 'herdr', 'gh', 'ollama', 'model', 'ghAuth', 'aws']);

let problems = new Map<SetupId, string>(); // a click that failed without the row saying why
const opened = new Set<SetupId>(); // Details left open: a redraw rewrites them
let copied: string | null = null;

// At launch it's the main pane's, as the hook offer was: the window stays usable.
if (location.hash === '#setup') navigate({ kind: 'setup' }, true);

/** Text with `code` spans, escaped. */
const md = (s: string): string => esc(s).replace(/`([^`]+)`/g, '<span class="mono">$1</span>');
const plain = (s: string): string => s.replace(/`/g, '');
const size = (n: number): string => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} KB` : `${n} B`);
const strip = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function label(r: SetupRow): string {
  switch (r.action) {
    case 'install':
      return r.id === 'hook' ? 'Install the hook' : r.id === 'path' ? 'Add ~/.local/bin' : r.id === 'model' ? 'Download' : 'Install';
    case 'terminal':
      return r.id === 'awsAuth' ? 'Set up' : 'Update';
    case 'update':
      return 'Update';
    case 'repair':
      return 'Repair';
    case 'open':
      return 'Open Ollama';
    case 'recheck':
      return 'Re-check';
    case 'login':
      return 'Sign in';
    default:
      return '';
  }
}

/** The row's right end: its version (or from → to), or why it waits, and its one button. */
function end(r: SetupRow): string {
  const ver = (t: string) => `<span class="ver">${esc(t)}</span>`;
  let h = '';
  if (r.state === 'checking') h = 'Checking…';
  else if (r.state === 'blocked') h = esc(r.note ?? '');
  else if (r.state === 'update' && r.version && r.latest) h = ver(`${r.version} → ${r.latest}`);
  else if (r.state === 'done') h = r.id === 'hook' ? ver('Installed') : r.id === 'cli' && r.path ? ver(home(r.path)) : r.version ? ver(r.managed ? `${r.version}, from Switchboard` : r.version) : '';
  const btn = (text: string, pri: boolean) =>
    `<button class="chip${pri ? ' pri' : ''}" name="act-${r.id}" data-act="${r.id}" aria-label="${esc(`${text}, ${plain(NAME[r.id])}`)}">${esc(text)}</button>`;
  if (r.state === 'busy' || (r.state === 'you' && r.code)) {
    if (CANCELS.has(r.id)) h += `<button class="chip ghost" name="cancel-${r.id}" data-cancel="${r.id}" aria-label="Cancel, ${plain(NAME[r.id])}">Cancel</button>`;
  } else if (r.action) h += r.state === 'failed' ? btn('Try again', false) : btn(label(r), r.action !== 'recheck' && !(r.action === 'open' && r.state === 'update'));
  return h;
}

/** The line under the name: what it'll do, why it can't, or how to update a copy Setup didn't install. */
function plan(r: SetupRow): string {
  // A done row is quiet, except Claude Code's after updating itself: what `claude update` did.
  if (r.state === 'blocked' || r.state === 'checking' || (r.state === 'done' && !(r.id === 'claude' && r.note)) || (r.state === 'you' && r.code)) return '';
  const settings = r.details?.find(([k]) => k === 'Settings')?.[1];
  let t = r.note ?? '';
  if (r.id === 'hook' && r.action === 'install') t = `Adds Switchboard to the Stop and Notification hooks in \`${home(settings ?? '~/.claude/settings.json')}\`. Your other hooks stay. A backup is kept.`;
  else if (r.id === 'hook' && r.action === 'repair') t = "Switchboard's hook runs a copy of the app from another place, so it may not reach this one. Repair points it at this copy. A backup is kept.";
  else if (r.state === 'missing' && !t) t = PLAN[r.id] ?? '';
  // Main's note already says what an Update downloads (its plan); the static one is only for a row without one.
  if (r.state === 'update') t = `Update available.${r.managed && r.action === 'update' ? ` Installed by Switchboard.${t ? '' : ` ${PLAN[r.id] ?? ''}`}` : ''} ${t}`.trim();
  let h = md(t);
  const page = r.id === 'claude' ? r.details?.find(([k]) => k === 'Install page')?.[1] : undefined; // Claude Code is never installed here: its page is
  if (page) h = h.replace('Install it from Anthropic', `<a href="${esc(page)}" target="_blank" rel="noreferrer">Install it from Anthropic</a>`);
  return h ? `<span class="plan">${h}</span>` : '';
}

function progress(r: SetupRow): string {
  if (r.state !== 'busy') return '';
  const p = r.progress;
  if (!p) return `<div class="prog" role="status"><span>Working on ${esc(plain(NAME[r.id]))}…</span></div>`;
  const at = STEPS.findIndex(([s]) => s === p.step);
  const words = p.step === 'download' && p.total ? `${size(p.done)} of ${size(p.total)}` : '';
  const bar = p.total ? `<progress max="${p.total}" value="${p.done}"` : '<progress'; // no total: indeterminate
  const step = (i: number, k: 1 | 2) => (r.id === 'aws' && STEPS[i][0] === 'verify' ? (k === 1 ? 'Check signature' : 'Checking') : STEPS[i][k]); // a pkg: its signature, no SHA-256
  return `<div class="prog" role="status"><span>${step(at, 2)} ${esc(plain(NAME[r.id]))}${words ? `: ${words}` : '…'}</span>${bar} aria-label="${esc(plain(NAME[r.id]))} ${step(at, 1).toLowerCase()}"></progress>
    <div class="steps3">${STEPS.map((_, i) => `<span class="${i < at ? 'did' : i === at ? 'on' : ''}">${step(i, 1)}</span>`).join('')}</div></div>`;
}

function row(r: SetupRow): string {
  const [cls, tick, word] = MARK[r.state];
  const error = r.error ?? (r.state === 'done' ? undefined : problems.get(r.id)); // fixed since: the click's error is old
  const change = r.details?.find(([k]) => k === 'Change')?.[1];
  const rest = r.details?.filter(([k]) => k !== 'Change' && !(r.id === 'claude' && k === 'Install page')) ?? [];
  const value = (v: string) => (/^https:\/\//.test(v) ? `<a href="${esc(v)}" target="_blank" rel="noreferrer">${esc(v)}</a>` : `<span class="mono">${esc(v)}</span>`);
  let extra = '';
  if (r.state === 'you' && r.code)
    extra += `<div class="you-box" role="status">Enter this code on GitHub: <span class="code">${esc(r.code)}</span><button class="chip" name="copy-${r.id}" data-copy="${esc(r.code)}">${copied === r.code ? 'Copied' : 'Copy code'}</button><a class="chip pri" href="https://github.com/login/device" target="_blank" rel="noreferrer">Open GitHub</a></div>`;
  extra += progress(r);
  if (error && r.state !== 'busy') extra += `<div class="err" role="alert">${md(error)}</div>`;
  if (change && r.state !== 'done') extra += `<pre class="diff">${esc(change)}</pre>`;
  if (r.id === 'hook' && r.state !== 'blocked' && r.state !== 'checking') extra += `<span class="plan wide"><button class="lnk" name="review-hooks" data-review="1">Review your other notification hooks</button></span>`;
  if (rest.length)
    extra += `<details class="dt" data-id="${r.id}"${opened.has(r.id) ? ' open' : ''}><summary>Details</summary><dl>${rest.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${value(v)}</dd>`).join('')}</dl></details>`;
  return `<li data-id="${r.id}" class="${r.state === 'blocked' ? 'blocked' : ''}"><span class="st ${cls}" role="img" aria-label="${word}">${tick}</span>
    <div class="rb"><b>${md(NAME[r.id])}</b><span class="why">${esc(WHY[r.id])}</span>${plan(r)}</div><div class="rend">${end(r)}</div>${extra}</li>`;
}

function body(s: Snapshot): string {
  const rows = s.setup?.rows ?? ROWS.map((id): SetupRow => ({ id, state: 'checking' }));
  const by = new Map(rows.map((r) => [r.id, r]));
  const counted = rows.filter((r) => r.id !== 'path' && !SETUP_EXTRAS.includes(r.id)), ready = counted.filter((r) => r.state === 'done').length;
  const left = REQUIRED.filter((id) => by.get(id)?.state !== 'done').length, updates = s.setup?.updates ?? 0;
  let h = `<div class="sum" role="status"><span><b>${s.setup ? `${ready} of ${counted.length} ready` : 'Checking…'}</b>${updates ? ` · ${updates} update${updates === 1 ? '' : 's'}` : ''}</span>
    <progress class="meter" max="${counted.length}" value="${ready}" aria-label="Setup: ${ready} of ${counted.length} ready"></progress>${
      !s.setup ? '' : left ? `<span>Required: ${left} left</span>` : '<span class="ok">Required: done</span>'
    }</div>`;
  const path = by.get('path');
  if (path) h += `<div class="sg"><ul class="chk">${row(path)}</ul></div>`;
  for (const [title, note, ids] of GROUPS) {
    const list = ids.map((id) => by.get(id)).filter((r): r is SetupRow => !!r);
    if (list.length) h += `<div class="sg"><h4>${title}${note ? ` <span>· ${note}</span>` : ''}</h4><ul class="chk">${list.map(row).join('')}</ul></div>`;
  }
  return h + `<div class="foot">Remote machines: install Claude Code and tmux or herdr on each one yourself. Switchboard reads them over SSH.</div>`;
}

registerView('setup', (root) => {
  const first = !root.closest('.spane'); // the main pane at launch: Not now; Settings has its own close
  if (!root.querySelector('.setupv')) {
    root.innerHTML = `<div class="head"><div class="ttl"><span class="name">Setup</span><span class="path">What Switchboard needs on this Mac. Nothing installs until you click.</span></div>
      <div class="acts"><button class="chip" data-sact="check">Check again</button>${first ? '<button class="chip ghost" data-sact="later">Not now</button>' : ''}</div></div>
      <div class="nset setupv"></div>`;
    problems = new Map();
    check();
  }
  put(root.querySelector<HTMLElement>('.setupv')!, body(snapshot()));
});

const open = (): boolean => !!document.querySelector('.setupv');
const check = (latest = false): void => void window.inbox.setupCheck(latest).catch(console.error);

setInterval(() => {
  const s = snapshot() as Snapshot | null; // null until the first Snapshot
  if (open() && s?.setup?.rows.some((r) => r.state === 'busy' || r.state === 'you')) check();
}, CHECK_MS);
window.addEventListener('focus', () => open() && check()); // back from Terminal, GitHub or Ollama

document.addEventListener(
  'toggle',
  (e) => {
    const d = e.target as HTMLDetailsElement;
    const id = d.closest?.('.setupv') && (d.dataset.id as SetupId | undefined);
    if (!id) return;
    if (d.open) opened.add(id);
    else opened.delete(id);
  },
  true // toggle doesn't bubble
);

document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLElement>('.setupv [data-act], .setupv [data-cancel], .setupv [data-copy], .setupv [data-review], [data-sact]');
  if (!b) return;
  const d = b.dataset;
  if (d.act) {
    const id = d.act as SetupId;
    problems.delete(id);
    void window.inbox.setupAct(id).catch((err: unknown) => {
      // The row says why itself (state failed); this covers a call that never reached it.
      if (snapshot().setup?.rows.find((r) => r.id === id)?.state !== 'failed') problems.set(id, strip(err));
      refresh();
    });
  } else if (d.cancel) void window.inbox.setupCancel(d.cancel as SetupId).catch(console.error);
  else if (d.copy) {
    const code = d.copy;
    void navigator.clipboard.writeText(code).then(() => {
      copied = code;
      refresh();
    }, console.error);
  } else if (d.review) navigate({ kind: 'hook' });
  else if (d.sact === 'check') check(true);
  else if (d.sact === 'later') {
    // Only the launch offer has Not now: on to the inbox, as the hook offer did.
    void window.inbox.updateSettings({ setupOffered: true }).catch(console.error);
    const s = snapshot(), id = openAsks(s).find((a) => a.sessionId)?.sessionId ?? s.sessions[0]?.id;
    navigate(id ? { kind: 'session', id, tab: 'thread' } : { kind: 'home' });
  }
});
