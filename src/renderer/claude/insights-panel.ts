// Permission insights (spec 5.6–5.9, plan Task 12): the right column for user, project and local files. Each
// suggestion is applied to the buffer as one undoable edit and nothing is written until Save; the panel recomputes
// against the buffer 300 ms after the last edit and after each save. "Remove from N projects" is the one action
// that writes other files, after a dialog that lists each. Everything from main, model text included, goes into
// the DOM through esc() only.
import { current, dialog, I, jsonEditor, openClaude, redraw, type OpenFile } from '../views/claude-settings';
import { navigate, snapshot } from '../router';
import { editStringList } from '../../main/config/jsonc';
import { problemState } from './problems';
import type { Insights, Risk, Suggestion, WriteResult } from '../../shared/claude-settings';
import { esc, home } from '../format';

const KINDS = new Set(['claude-user', 'claude-project', 'claude-local']);
const RECOMPUTE_MS = 300;
const RISKS: Risk[] = ['low', 'medium', 'high'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SPARK = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M8 2v3M8 11v3M2 8h3M11 8h3M4 4l2 2M10 10l2 2M12 4l-2 2M6 10l-2 2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';

type Op = { add?: string[]; remove?: string[] };
interface Applied { section: Suggestion['section']; list: Suggestion['list']; label: string; rule: string; note?: string; fwd: Op; inverse: Op; hash: string | null }
interface State {
  f: OpenFile;
  /** The buffer and base the last request was for; null asks again at once. */
  key: string | null;
  data: Insights | null;
  seq: number;
  timer?: ReturnType<typeof setTimeout>;
  applied: Map<string, Applied>;
  /** Open example lists by suggestion key; null while they're read. */
  ex: Map<string, string[] | null>;
}
let st: State | null = null;

const plural = (n: number | undefined, w: string, ws = w + 's') => `${n ?? 0} ${n === 1 ? w : ws}`;
const base = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const day = (ts: number) => { const d = new Date(ts); return `${d.getDate()} ${MON[d.getMonth()]} ${d.getFullYear()}`; };
const rule = (r: string) => `<code class="rule">${esc(r)}</code>`;
const riskTag = (r: Risk | undefined) => { const k = RISKS.includes(r!) ? r! : 'high'; return `<span class="risk ${k}" title="Risk">${k}</span>`; };
const nameOf = (cwd: string) => snapshot().sessions.find((s) => s.cwd === cwd)?.name ?? base(cwd);
const fileOf = (p: string) => `<b>${esc(nameOf(p.slice(0, p.lastIndexOf('/.claude/'))))}</b> · ${esc(base(p))}`;
const syntaxOf = (f: OpenFile, text: string) => !!problemState({ strict: f.ref.format === 'json', jsonc: f.ref.format === 'jsonc', text, markers: [] }).syntax;
/** "commands" for Bash, "files" for path rules (spec); the spec names no word for the rest, so WebFetch says "domains" and MCP "tools". */
const wideNote = (r: string) => {
  const what = /^(Bash|PowerShell)\(/.test(r) ? 'commands' : /^(Read|Edit|Write|MultiEdit|NotebookEdit|Glob|Grep|LS)\(/.test(r) ? 'files' : r.startsWith('WebFetch(') ? 'domains' : r.startsWith('mcp__') ? 'tools' : 'uses';
  return `Also allows ${what} that never ran here.`;
};

function stateFor(f: OpenFile): State {
  if (st?.f === f) return st;
  clearTimeout(st?.timer);
  return (st = { f, key: null, data: null, seq: 0, applied: new Map(), ex: new Map() });
}

function recompute(s: State): void {
  const ed = jsonEditor();
  if (st !== s || current !== s.f || !ed) return;
  const my = ++s.seq;
  window.inbox.getInsights(s.f.ref.path, ed.text()).then(
    (d) => {
      if (st !== s || my !== s.seq) return;
      if (d) s.data = d; // null: the buffer doesn't parse, so the last answer stays with its actions off
      redraw();
    },
    (e) => console.error('claude-settings: insights', e)
  );
}

/** Whether `a`'s edit is still in the buffer: applying it again changes nothing. */
function inEffect(text: string, a: Applied): boolean {
  try {
    return editStringList(text, ['permissions', a.list], a.fwd) === text;
  } catch {
    return true;
  }
}

export function insightsPanel(_root: HTMLElement, f: OpenFile): string | null {
  const ed = jsonEditor();
  if (!KINDS.has(f.ref.kind) || !ed) return null;
  const s = stateFor(f), text = ed.text(), key = `${f.baseHash}\0${text}`;
  if (key !== s.key) {
    const first = s.key === null;
    s.key = key;
    clearTimeout(s.timer);
    s.timer = setTimeout(() => recompute(s), first ? 0 : RECOMPUTE_MS);
  }
  const syntax = syntaxOf(f, text);
  // An applied card lasts until it's saved, undone (here or with ⌘Z), or reverted.
  if (!syntax) for (const [k, a] of s.applied) if (a.hash !== f.baseHash || !inEffect(text, a)) s.applied.delete(k);
  const d = s.data, user = f.ref.kind === 'claude-user';
  const title = `Permission insights${user ? ' · user' : ''}`;
  const idis = syntax ? '<div class="idis">Fix the JSON errors to apply suggestions.</div>' : '';
  if (!d) return `<div class="ih"><div class="ihk">${title}</div><div class="ihs">Working out suggestions…</div></div>${idis}`;
  if (d.banner) return `<div class="ih"><div class="ihk">${title}</div><div class="ihs">${esc(d.banner)}</div></div>`;
  return (d.scope === 'user' ? userHtml(s, d, syntax) : projectHtml(s, d, syntax)).replace('<!--idis-->', idis);
}

/** A section: the applied cards from it first, then its suggestions not applied. */
function section(s: State, d: Insights, sec: Suggestion['section'], title: string, sub: string, none: string, card: (x: Suggestion) => string, dis: string): string {
  const done = [...s.applied].filter(([, a]) => a.section === sec).map(([k, a]) => doneCard(k, a, dis));
  const cards = d.suggestions.filter((x) => x.section === sec && !s.applied.has(x.key)).map(card);
  return `<section aria-label="${esc(title)}"><div class="isec">${esc(title)}<span class="cnt">${cards.length}</span></div>${sub ? `<div class="isub">${esc(sub)}</div>` : ''}${done.join('') + cards.join('') || `<div class="inone">${esc(none)}</div>`}</section>`;
}

const doneCard = (k: string, a: Applied, dis: string) =>
  `<div class="ic done">${I.check}<span class="dn"><b>${esc(a.label)}</b> ${rule(a.rule)}<br>Unsaved: in the editor only, until you save.${a.note ? ' ' + esc(a.note) : ''}</span><button class="lnk t" data-act="iundo" data-key="${esc(k)}"${dis}>Undo</button></div>`;

function examples(s: State, x: Suggestion, label: string): { btn: string; list: string } {
  const open = s.ex.has(x.key), xs = s.ex.get(x.key);
  return {
    btn: `<button class="lnk" data-act="iex" data-key="${esc(x.key)}" aria-expanded="${open}">${open ? 'Hide' : 'Show'} ${label}</button>`,
    list: open && xs ? `<ul class="ex">${xs.map((v) => `<li>${esc(v)}</li>`).join('')}<li class="src">Read just now from this folder's transcripts.</li></ul>` : ''
  };
}

const op = (x: Suggestion, label: string, dis: string, cls = 'chip') => `<button class="${cls}" data-act="iop" data-key="${esc(x.key)}"${dis}>${label}</button>`;

function projectHtml(s: State, d: Insights, syntax: boolean): string {
  const dis = syntax ? ' disabled' : '', g = d.grouping, cwd = s.f.ref.project?.cwd ?? '';
  const model = g.by === 'prefix'
    ? '<div class="model off">Grouped without a local model. <button class="lnk t" data-act="isetup">Set up a local model for smarter grouping</button></div>'
    : g.refining
      ? `<div class="model">${SPARK}<span>Refining with ${esc(g.model)}…</span></div>`
      : `<div class="model">${SPARK}<span>Using local model <b>${esc(g.model)}</b>, on this Mac. It grouped the commands into rules and wrote the risk lines. Nothing it says is shown without being checked.</span></div>`;
  const c = d.coverage;
  const cov = c && c.rules ? `<div class="cov">${c.rules === 1 ? 'This 1 rule covers' : `These ${c.rules} rules cover`} <b>${c.pct}%</b> of what ran here.</div>` : '';
  const cov2 = c ? `<div class="cov2">Your current rules cover ${c.current}%. Suggestions are ranked by prompts saved.</div>` : '';
  const sum = d.summary && g.by === 'model' ? `<div class="msum">${esc(d.summary)}<span>Summary by ${esc(g.model)}</span></div>` : '';
  let h = `<div class="ih"><div class="ihk">Permission insights</div><div class="ihs">From ${plural(d.sessions, 'session')} in <span class="mono">${esc(home(cwd))}</span>${d.since ? ` since ${day(d.since)}` : ''}.</div>${model}${cov}${cov2}${sum}</div><!--idis-->`;
  h += section(s, d, 'allow', 'Suggested allow rules', 'Uses that ran and that no rule in effect covers. A rule is never called safe; each has a risk.', 'Nothing to suggest: your rules cover what ran here.', (x) => {
    const ex = examples(s, x, 'uses');
    return `<div class="ic"><div class="ir">${rule(x.rule)}${riskTag(x.risk)}</div><div class="im">${plural(x.uses, 'use')} in ${plural(x.sessions, 'session')} · <b>${plural(x.promptsSaved, 'prompt')} saved</b></div>${x.what ? `<div class="iw">${esc(x.what)}</div>` : ''}${x.wide ? `<div class="iwide">${wideNote(x.rule)}</div>` : ''}<div class="acts">${op(x, 'Add to allow', dis, 'chip pri')}${ex.btn}</div>${ex.list}</div>`;
  }, dis);
  h += section(s, d, 'deny', 'Suggested deny rules', 'From uses you rejected, kept narrow.', 'No rejected uses here.', (x) => {
    const ex = examples(s, x, 'rejected uses');
    return `<div class="ic"><div class="ir">${rule(x.rule)}</div><div class="im">You rejected it ${plural(x.rejected, 'time')} in ${plural(x.sessions, 'session')} · <b>would have blocked ${plural(x.blocksApproved, 'approved use')}</b></div>${x.reason ? `<div class="iwide">${esc(x.reason)}</div>` : ''}<div class="acts">${op(x, 'Add to deny', dis)}${ex.btn}</div>${ex.list}</div>`;
  }, dis);
  h += section(s, d, 'cleanup', 'Clean-up', 'Rules in this file that are stale, repeated, dead or wider than what ran.', 'Nothing to clean up in this file.', (x) =>
    `<div class="ic"><span class="kind">${esc(x.label ?? '')}</span><div class="ir">${rule(x.rule)}${x.list === 'allow' ? '' : `<span class="tag">${esc(x.list)}</span>`}</div><div class="im">${esc(x.reason ?? '')}</div><div class="acts">${op(x, x.action === 'replace' ? `Replace with ${(x.with ?? []).map(esc).join(' and ')}` : 'Remove', dis)}</div></div>`, dis);
  return h;
}

function userHtml(s: State, d: Insights, syntax: boolean): string {
  const dis = syntax ? ' disabled' : '';
  let h = `<div class="ih"><div class="ihk">Permission insights · user</div><div class="ihs">From the <span class="mono">permissions</span> lists of your projects' settings files. Nothing else in them is read, <span class="mono">env</span> included, and no transcripts.</div></div><!--idis-->`;
  h += section(s, d, 'promote', 'Promote to your user settings', 'Rules found in 3 or more projects. "npm test *" and "npm test:*" count as the same rule.', "No rule is in 3 or more projects that isn't here already.", (x) =>
    `<div class="ic"><div class="ir">${rule(x.rule)}${x.list === 'allow' ? riskTag(x.risk) : '<span class="tag">deny</span>'}</div><div class="im">${x.list === 'allow' ? 'Allowed' : 'Denied'} in <b>${plural(x.projects?.length, 'project')}</b>: ${(x.projects ?? []).map((p) => esc(nameOf(p))).join(', ')}</div>${x.what ? `<div class="iw">${esc(x.what)}</div>` : ''}<div class="acts">${op(x, `Add to ${esc(x.list)}`, dis, 'chip pri')}</div></div>`, dis);
  h += section(s, d, 'covered', 'Covered by your user rules', 'Project rules a saved user rule already covers. Removing them asks first and lists each file.', 'No project rule is covered by yours.', (x) =>
    `<div class="ic"><div class="ir">${rule(x.rule)}<span class="tag">${esc(x.list)}</span></div><div class="im">Your rule already covers these project copies:</div><ul class="ifl">${(x.targets ?? []).map((t) => `<li>${fileOf(t.path)} · line ${t.line} ${rule(t.rule)}</li>`).join('')}</ul><div class="acts"><button class="chip" data-act="irm" data-key="${esc(x.key)}"${dis}>Remove from ${plural(x.projects?.length, 'project')}</button></div></div>`, dis);
  h += section(s, d, 'conflicts', 'Conflicts', 'A rule allowed in one place and denied in another.', 'No conflicts.', (x) =>
    `<div class="ic"><div class="ir">${rule(x.rule)}<span class="tag">conflict</span></div>${x.targets?.length
      ? x.targets.map((t) => `<div class="im">Allowed here, denied in ${fileOf(t.path)} as ${rule(t.rule)}. Deny wins there; in every other project this allow applies.</div>`).join('')
        + `<div class="acts">${x.targets.map((t) => `<button class="chip" data-act="iopen" data-path="${esc(t.path)}">Open ${esc(nameOf(t.path.slice(0, t.path.lastIndexOf('/.claude/'))))}'s ${esc(base(t.path))}</button>`).join('')}</div>`
      : `<div class="im">${esc(x.reason ?? '')}</div>`}</div>`, dis);
  h += section(s, d, 'overridden', 'Organisation overrides', 'Promotions a managed deny would block are dropped before they show.', 'None of your rules are overridden.', (x) =>
    `<div class="ic"><div class="ir">${rule(x.rule)}<span class="tag w">overridden</span></div><div class="im">${esc(x.reason ?? '')}</div><div class="acts">${op(x, 'Remove', dis)}</div></div>`, dis);
  return h;
}

/** Applies `x` to the open buffer as one undoable edit, and shows it as applied, with Undo. */
export function applySuggestion(f: OpenFile, x: Suggestion): void {
  const ed = jsonEditor();
  if (!ed || current !== f || !['add', 'remove', 'replace'].includes(x.action)) return;
  const text = ed.text();
  if (syntaxOf(f, text)) return;
  let had: unknown;
  try {
    had = (JSON.parse(text) as { permissions?: Record<string, unknown> } | null)?.permissions?.[x.list];
  } catch {
    return;
  }
  const before = new Set(Array.isArray(had) ? had : []);
  const fwd: Op = x.action === 'add' ? { add: [x.rule] } : { remove: [x.rule], add: x.with ?? [] };
  // Undo takes out only what this added, and puts the rule back at the end of its list.
  // ponytail: a removed duplicate comes back once, not twice; ⌘Z restores it exactly.
  const inverse: Op = x.action === 'add' ? { remove: [x.rule] } : { remove: (x.with ?? []).filter((r) => r !== x.rule && !before.has(r)), add: [x.rule] };
  const next = editStringList(text, ['permissions', x.list], fwd);
  const label = x.action === 'add' ? `Added to ${x.list}` : x.action === 'replace' ? 'Replaced' : 'Removed';
  const note = x.section === 'promote' ? `After you save, it shows under Covered, where you can remove the ${plural(x.projects?.length, 'project copy', 'project copies')}.` : undefined;
  stateFor(f).applied.set(x.key, { section: x.section, list: x.list, label, rule: x.rule, note, fwd, inverse, hash: f.baseHash });
  ed.applyText(next);
}

function removeDialog(f: OpenFile, x: Suggestion): void {
  const targets = x.targets ?? [], what = x.list === 'deny' ? 'deny' : x.list === 'ask' ? 'ask for' : 'allow';
  const files = new Set(targets.map((t) => t.path)).size; // a file can hold several of the lines; it's written once
  let results: { path: string; result: WriteResult }[] | null = null, busy = false;
  const html = () => results
    ? `<h3 id="cs-dlg-ttl">Removed ${esc(x.rule)} from ${plural(results.filter((r) => r.result.ok).length, 'file')}</h3>
      <ul class="dl files">${results.map((r) => `<li><span>${fileOf(r.path)}: ${r.result.ok ? 'removed. The version that was there was backed up first:' : `not written. ${esc(r.result.message)}.`}</span><span class="mono">${esc(home(r.result.ok && r.result.backup ? r.result.backup : r.path))}</span></li>`).join('')}</ul>
      <div class="btns"><span class="sp"></span><button class="chip pri" data-act="cancel" autofocus>Close</button></div>`
    : `<h3 id="cs-dlg-ttl">Remove ${esc(x.rule)} from ${plural(x.projects?.length, 'project')}?</h3><p>Your user settings already ${what} it. These lines would go:</p>
      <ul class="dl files">${targets.map((t) => `<li><span>${fileOf(t.path)} · line ${t.line}: <code class="rule">"${esc(t.rule)}",</code></span><span class="mono">${esc(home(t.path))}</span></li>`).join('')}</ul>
      <p class="note">Each file is backed up into Switchboard's data folder first, then written. The file open in the editor isn't touched.</p>
      <div class="btns"><span class="sp"></span><button class="chip" data-act="cancel">Cancel</button><button class="chip pri" data-act="rmconfirm" ${busy ? 'disabled' : 'autofocus'}>Remove from ${plural(files, 'file')}</button></div>`;
  const again = () => {
    if (st?.f === f) st.key = null; // the project files changed: ask again
    redraw();
  };
  dialog(html(), (a, dlg) => {
    if (a === 'cancel') return dlg.close();
    if (a !== 'rmconfirm' || busy) return;
    busy = true;
    dlg.innerHTML = html();
    window.inbox.removeRuleFromProjects(x.rule, x.list, targets.map((t) => ({ path: t.path, hash: t.hash, rule: t.rule }))).then(
      (r) => { results = r; },
      (e) => { results = [...new Set(targets.map((t) => t.path))].map((p) => ({ path: p, result: { ok: false, reason: 'write', message: String(e) } })); }
    ).then(() => {
      busy = false;
      if (dlg.open) dlg.innerHTML = html();
      again();
    });
  }, again);
}

async function act(name: string, b: HTMLButtonElement): Promise<void> {
  const f = current, s = st, ed = jsonEditor();
  if (!f || !s || s.f !== f || !ed) return;
  const x = s.data?.suggestions.find((y) => y.key === b.dataset.key);
  if (name === 'isetup') return navigate({ kind: 'asks' });
  if (name === 'iopen') return openClaude({ path: b.dataset.path });
  if (name === 'iundo') {
    const a = s.applied.get(b.dataset.key!);
    if (!a || syntaxOf(f, ed.text())) return; // disabled then, as the other actions are
    s.applied.delete(b.dataset.key!);
    return ed.applyText(editStringList(ed.text(), ['permissions', a.list], a.inverse));
  }
  if (!x) return;
  if (name === 'iop') return applySuggestion(f, x);
  if (name === 'irm') return removeDialog(f, x);
  if (name === 'iex') {
    if (s.ex.has(x.key)) {
      s.ex.delete(x.key);
      return redraw();
    }
    s.ex.set(x.key, null);
    redraw();
    const xs = await window.inbox.insightExamples(f.ref.path, x.rule, x.section === 'deny' ? 'rejected' : 'ran');
    if (st === s && s.ex.has(x.key)) s.ex.set(x.key, xs);
    redraw();
  }
}

const ACTS = new Set(['iop', 'iundo', 'iex', 'isetup', 'iopen', 'irm']);
document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest?.<HTMLButtonElement>('.cs .right button[data-act]');
  if (b && !b.disabled && ACTS.has(b.dataset.act!)) void act(b.dataset.act!, b).catch(console.error);
});
window.inbox.onClaudeEvent((e) => {
  if (e.kind === 'refined' && st && current === st.f && e.path === st.f.ref.path) recompute(st);
});
