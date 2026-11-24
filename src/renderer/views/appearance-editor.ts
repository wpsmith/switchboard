// The palette editor (colour palettes spec 5.9), ported from the mockup's editorHTML, subRow, baseRow, inputs,
// summary, ccChip, previewWin, updEditor and editorAct. The draft lives here while the editor is open and is dropped
// on Back or close. The inputs are drawn once: an edit, and every Snapshot redraw, only refresh what follows the
// colours (upd: swatches, values, chips, checks, preview), so typing, focus and an open colour picker survive.
import { PALETTES, TOKENS, appearanceOf, customId, customPalettes, customToPalette, isColour, normColour, type Tokens } from '../../shared/appearance';
import type { CustomPalette, Settings } from '../../shared/types';
import { DERIVE, closeColours, contrast, failingPairs, setToken, TEXT_PAIRS } from '../colour';
import { esc } from '../format';
import { IMPORT_MAX, exportJson, importJson, importMessage, tooLarge } from '../palette-json';
import { navigate, snapshot } from '../router';
import { MARK, deletePatch, markVars } from './appearance';

type Mode = 'light' | 'dark';

export const GROUPS: { name: string; hint: string; base: string[]; derived: string[] }[] = [
  { name: 'Background & surfaces', hint: 'The page, window, sidebar, cards and fields. Fills and tints follow them.', base: ['page', 'win', 'side', 'card', 'field'], derived: ['bar-2', 'fill', 'fill-2', 'fill-3', 'rv-page', 'col', 'conn', 'todo-bg', 'field-off', 'mark-jack', 'panel'] },
  { name: 'Text', hint: 'Three strengths of text. Code blocks and idle dots follow.', base: ['ink', 'ink-2', 'ink-3'], derived: ['on-ink', 'code-bg', 'code-ink', 'idle', 'off-ring', 'send-off'] },
  { name: 'Accent', hint: 'Buttons, links, the selection, running dots.', base: ['teal', 'on-teal'], derived: ['teal-soft', 'col-now', 'brand'] },
  { name: 'Waiting', hint: 'Waiting on you: amber-ish, and clearly apart from the accent.', base: ['wait'], derived: ['wait-soft', 'wait-line', 'mark-wait'] },
  { name: 'Over an hour', hint: 'An ask waiting more than an hour, and failures: red-ish, apart from waiting.', base: ['late'], derived: ['late-soft', 'late-line', 'failed-bg'] },
  { name: 'Focus & lines', hint: 'Dividers, field borders and the keyboard focus ring.', base: ['line'], derived: ['divider', 'field-line', 'dash', 'focus'] }
];
export const LABELS: Record<string, string> = { page: 'Page', win: 'Window', side: 'Sidebar & title bar', card: 'Cards', field: 'Fields & chips', ink: 'Text', 'ink-2': 'Secondary text', 'ink-3': 'Quiet text', teal: 'Accent', 'on-teal': 'Text on accent', wait: 'Waiting', late: 'Over an hour', line: 'Lines' };
/** The contrast checks shown next to each base colour: [text, background]. */
export const ROWPAIRS: Record<string, [string, string][]> = {
  page: [['ink', 'page']], win: [['ink', 'win'], ['ink-3', 'win']], side: [['ink-2', 'side'], ['ink-3', 'side']], card: [['ink-3', 'card']], field: [['ink', 'field']],
  ink: [['ink', 'win'], ['ink', 'page']], 'ink-2': [['ink-2', 'win'], ['ink-2', 'side']], 'ink-3': [['ink-3', 'win'], ['ink-3', 'side'], ['ink-3', 'fill']],
  teal: [['teal', 'win'], ['teal', 'teal-soft']], 'on-teal': [['on-teal', 'teal'], ['on-teal', 'wait'], ['on-teal', 'late']],
  wait: [['wait', 'wait-soft'], ['on-teal', 'wait']], late: [['late', 'late-soft'], ['on-teal', 'late']]
};
const NAMES: Record<string, string> = { teal: 'the accent', wait: 'waiting', late: 'over an hour' };
const KINDS: Record<string, string> = { typical: 'typical vision', protanopia: 'protanopia', deuteranopia: 'deuteranopia', tritanopia: 'tritanopia' };

const SB = PALETTES[0];
const BASE = new Set(GROUPS.flatMap((g) => g.base));
const hexTok = (t: string) => SB.light[t].startsWith('#'); // the rgba overlays take rgb()/rgba() too, in a wide field

interface Draft {
  id: string | null;
  name: string;
  basedOn: string;
  sets: { light: Tokens; dark: Tokens };
  pinned: { light: Set<string>; dark: Set<string> };
  mode: Mode;
  view: 'home' | 'thread';
  start: string;
  saved: string | null;
  io: 'export' | 'import' | null;
  msg: string;
  err: boolean;
  confirm: boolean;
  busy: boolean; // a Save or Delete write is in flight
}
let D: Draft | null = null;
let root: HTMLElement | null = null;

const settingsA = () => appearanceOf(snapshot().settings);
const idOfEntry = (c: unknown) => (c as Partial<CustomPalette> | null)?.id;
const nameOf = (id: string) => [...PALETTES, ...customPalettes(settingsA())].find((p) => p.id === id)?.name ?? id;

/** The draft as stored, but with the id it has so far (null until saved): what Revert and "unsaved" compare. */
const body = (d: Draft) => ({
  id: d.id, name: d.name.trim(), basedOn: d.basedOn, light: { ...d.sets.light }, dark: { ...d.sets.dark },
  overrides: { light: [...d.pinned.light], dark: [...d.pinned.dark] }
});
const snap = (d: Draft) => JSON.stringify(body(d));
/** The entry Save writes and Export shows: a new palette gets `custom:` plus its name's slug (spec 5.10). */
const entry = (d: Draft): CustomPalette => ({ ...body(d), id: d.id ?? customId(d.name, settingsA().customPalettes.map(idOfEntry).filter((x): x is string => typeof x === 'string')) });
const slug = (d: Draft) => customId(d.name, []).slice('custom:'.length);

function load(d: Draft, o: ReturnType<typeof body>): void {
  Object.assign(d, { id: o.id, name: o.name, basedOn: o.basedOn, sets: { light: { ...o.light }, dark: { ...o.dark } } });
  d.pinned = { light: new Set(o.overrides.light), dark: new Set(o.overrides.dark) };
}

/** A new draft for the view: a copy of `from` ("new"), a copy of Switchboard with the Import box ("import"), or a saved palette. */
function open(v: { edit: string; from?: string }): Draft | null {
  const a = settingsA();
  const copy = v.edit === 'new' || v.edit === 'import';
  const src = v.edit === 'import' ? SB.id : copy ? v.from : v.edit;
  const p = PALETTES.find((q) => q.id === src) ?? customPalettes(a).find((q) => q.id === src) ?? (copy ? SB : null);
  if (!p) return null;
  const raw = a.customPalettes.find((c) => idOfEntry(c) === p.id) as Partial<CustomPalette> | undefined;
  const pins = (m: Mode) => new Set((Array.isArray(raw?.overrides?.[m]) ? raw.overrides[m] : []).filter((t) => typeof t === 'string' && Object.hasOwn(DERIVE, t)));
  const dark = a.mode === 'system' ? matchMedia('(prefers-color-scheme: dark)').matches : a.mode === 'dark';
  const d: Draft = {
    id: copy ? null : p.id,
    name: v.edit === 'import' ? 'Imported palette' : copy ? `${p.name} copy`.slice(0, 40) : p.name,
    basedOn: raw ? (PALETTES.some((q) => q.id === raw.basedOn) ? raw.basedOn! : SB.id) : p.id, // a custom palette's: a built-in, else Switchboard (spec 5.10)
    sets: { light: { ...p.light }, dark: { ...p.dark } },
    pinned: { light: pins('light'), dark: pins('dark') },
    mode: dark ? 'dark' : 'light', view: 'home', start: '', saved: null,
    io: v.edit === 'import' ? 'import' : null, msg: '', err: false, confirm: false, busy: false
  };
  d.start = snap(d);
  d.saved = copy ? null : d.start;
  return d;
}

/* ---- markup ---- */

const inputs = (t: string, v: string) =>
  hexTok(t)
    ? `<input type="color" data-tok="${t}" value="${esc(v.toLowerCase())}" aria-label="--${t}"><input class="hexin" data-tok="${t}" value="${esc(v)}" spellcheck="false" aria-label="--${t} hex">`
    : `<input class="hexin wide" data-tok="${t}" value="${esc(v)}" spellcheck="false" aria-label="--${t}">`;

/** A derived row: its swatch, value and "auto", or (overridden, or not derived at all) its inputs. */
function subRow(d: Draft, t: string): string {
  if (DERIVE[t] && !d.pinned[d.mode].has(t)) {
    return `<div class="srw" data-row="${t}"><i class="sw" data-sw="${t}"></i><code>--${t} <span class="hexv" data-hexv="${t}"></span></code><span class="autob" title="Worked out from ${DERIVE[t].from.join(' and ')}">auto</span><button type="button" class="mini-act" data-act="override" data-t="${t}" aria-label="Override --${t}">Override</button></div>`;
  }
  const back = DERIVE[t] ? `<button type="button" class="mini-act" data-act="auto" data-t="${t}" aria-label="Back to auto: --${t}">Back to auto</button>` : '<span></span>';
  return `<div class="ovr" data-row="${t}">${inputs(t, d.sets[d.mode][t])}<code>--${t}</code>${back}</div>`;
}

const baseRow = (d: Draft, t: string) =>
  `<div class="trow">${inputs(t, d.sets[d.mode][t])}<span class="tn"><b>${LABELS[t]}</b><code>--${t}</code></span><span class="ccs" data-cc="${t}"></span></div>`;

const ccChip = (v: Tokens, a: string, b: string) => {
  const r = contrast(v[a], v[b]), ok = r >= 4.5;
  return `<span class="cc ${ok ? 'ok' : 'no'}" title="--${a} on --${b}">${a} on ${b} <b>${r.toFixed(2)} ${ok ? '✓ AA' : '✗ below AA'}</b></span>`;
};

/** The checks above the groups: warn, never block (spec 5.9). */
function summary(d: Draft): string {
  const out: string[] = [];
  const v = d.sets[d.mode], other: Mode = d.mode === 'light' ? 'dark' : 'light';
  const fm = failingPairs(v), fo = failingPairs(d.sets[other]);
  out.push(fm.length
    ? `<div class="warn bad"><b>${fm.length} text pair${fm.length > 1 ? 's' : ''} below AA</b><span>${fm.map((p) => `${p.fg} on ${p.bg} (${p.ratio.toFixed(2)})`).join(', ')}. You can still save.</span></div>`
    : `<div class="ok">✓ All ${TEXT_PAIRS.length} text pairs pass AA (4.5:1) in ${d.mode}.</div>`);
  if (fo.length) out.push(`<div class="warn bad"><b>${other === 'dark' ? 'Dark' : 'Light'} has ${fo.length} below AA</b><span>Switch to it to see where.</span></div>`);
  for (const { a, b, kinds } of closeColours(v)) {
    const A = NAMES[a][0].toUpperCase() + NAMES[a].slice(1);
    out.push(`<div class="warn"><b>Too close</b><span>${A} and ${NAMES[b]} may look alike with ${kinds.map((k) => KINDS[k]).join(', ')}. Waiting and late still differ by label and clock, and you can still save.</span></div>`);
  }
  return out.join('');
}

// The preview's sample content, from the mockup's side(), home() and thread().
const MAC = '<span class="where" title="This Mac"><svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><rect x="2" y="3" width="12" height="8" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5.5 13.5h5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg></span>';
const REMOTE = '<span class="where remote" title="build-box"><svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M2 4.5h4l1.3 1.5H14v6.5H2z" fill="currentColor"/></svg></span>';
function side(view: Draft['view']): string {
  const it = (name: string, end: string, snip: string, sel: boolean, where = MAC, compact = false) =>
    `<div class="item ${compact ? 'compact' : ''} ${sel ? 'sel' : ''}"><div class="top">${where}<span class="name">${name}</span><span class="end">${end}</span></div>${snip ? `<div class="snip">${snip}</div>` : ''}</div>`;
  const grp = (name: string, n: number) => `<div class="grp"><span>${name} <span class="cnt">${n}</span></span></div>`;
  return grp('Waiting on you', 2)
    + it('docs-91', '<span class="clock l" style="--p:100">1h 12m</span>', 'Publish the migration guide to the public site, or keep it internal?', false)
    + it('api-7a', '<span class="clock w" style="--p:28">4m</span>', 'Run the database migration on staging now?', view === 'thread')
    + grp('To-dos', 1) + it('build-box', '<span class="tag todo">To-do</span>', 'Check the flaky signing step', false, REMOTE, true)
    + grp('This Mac', 3) + it('api-7a', '<span class="dot busy"></span>', '', false, MAC, true) + it('docs-91', '<span class="when">12m</span>', '', false, MAC, true)
    + it('<span class="name dim">scratch</span>', '<span class="dot idle"></span><span class="when">2h</span>', '', false, MAC, true)
    + grp('build-box', 1) + it('build-box', '<span class="dot busy"></span><span class="unread">2</span>', '', false, REMOTE, true);
}
const HOME = `<div class="hpane"><div class="head hhead"><div class="ttl"><span class="name">Home</span><span class="sum"><b>2 waiting</b> · <span class="lt">1 over an hour</span> · 2 running</span></div></div>
  <div class="feed">
    <div class="fgrp">Waiting on you <span class="cnt hot">2</span></div>
    <article class="fc l"><div class="who"><b>docs-91</b><span class="path">~/code/docs</span><span class="end"><span class="clock l" style="--p:100">1h 12m</span></span></div>
      <div class="kind">Over an hour <span class="why">asked at 9:02</span></div>
      <div class="q">Publish the migration guide to the public site, or keep it internal for now?</div>
      <div class="ctx">It mentions the staging hostnames in two examples.</div>
      <div class="acts"><span class="chip pri">Keep internal</span><span class="chip">Publish</span><span class="chip ghost">Open thread</span></div></article>
    <article class="fc w"><div class="who"><b>api-7a</b><span class="path">~/code/api</span><span class="end"><span class="clock w" style="--p:28">4m</span></span></div>
      <div class="kind">Waiting on you <span class="why">needs a yes or no</span></div>
      <div class="q">Run the database migration on staging now?</div>
      <div class="ctx md"><p>It adds <code>orders.region</code> and backfills 41,200 rows; about 40 seconds.</p></div>
      <div class="reply"><textarea rows="1" placeholder="Reply to api-7a…"></textarea><span class="send">Send</span></div></article>
    <div class="fgrp">Since you looked</div>
    <article class="fc t"><div class="who"><b>build-box</b><span class="path">~/ci/release</span><span class="end"><span class="tm">8m</span></span></div>
      <div class="kind">Finished <span class="why">release notes drafted</span></div>
      <div class="ctx">Drafted notes for 0.22.0 from 14 commits. <span class="tag done">Done</span></div></article>
    <article class="fc"><div class="who"><b>build-box</b><span class="path">~/ci/sign</span><span class="end"><span class="tm">20m</span></span></div>
      <div class="kind" style="color:var(--late)">Failed</div><div class="err">codesign: no identity found (exit 1)</div></article>
    <div class="fgrp">Running now <span class="cnt">2</span></div>
    <article class="fc mini"><div class="who"><b>api-7a</b><span class="end"><span class="tm">now</span></span></div><div class="line"><span class="dot busy"></span><span class="txt">Writing the migration test</span><span class="lnk">Open</span></div></article>
  </div></div>`;
const THREAD = `<div class="head"><span class="dot busy"></span><div class="ttl"><span class="name">api-7a</span><span class="path mono">~/code/api</span></div><span class="via">via Claude Code</span></div>
  <div class="ask"><div class="lbl"><span class="clock w" style="--p:28">4m</span> Waiting on you</div>
    <div class="q">Run the database migration on staging now?</div>
    <div class="ctx">It adds <code>orders.region</code> and backfills 41,200 rows.</div>
    <div class="acts"><span class="chip pri">Yes, run it</span><span class="chip">Not yet</span><span class="chip ghost">Answer in the composer</span></div></div>
  <div class="msgs">
    <div class="m me"><div class="meta">You · 9:41</div><div class="txt">Add a region column to orders and backfill it from the shipping address.</div></div>
    <div class="tools">Read 3 files · Edited <span class="mono">db/migrations/0042_region.sql</span> · Ran 12 tests</div>
    <div class="m"><div class="meta">api-7a · 9:44 <span class="tag done">Done</span></div><div class="txt md"><p>The migration is written and the tests pass locally. It does this:</p><div class="code"><pre><code>ALTER TABLE orders ADD COLUMN region text;
UPDATE orders SET region = ship_region(address_id);</code></pre></div><p>See <u>the plan</u> for the rollback.</p></div></div>
    <div class="m asked"><div class="meta">api-7a · 9:45</div><div class="txt">Run the database migration on staging now?</div></div>
    <div class="receipt">Seen 9:46</div>
  </div>
  <div class="compose"><div class="crow"><textarea rows="1" placeholder="Message api-7a…"></textarea><span class="send">Send</span></div><div class="chint">Enter sends · Shift+Enter for a new line</div></div>`;

const ICON = (d: string) => `<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>`;
/** A title bar like the app's (the mockup's), drawn here so nothing in it follows the live window. */
const bar = (view: Draft['view']) =>
  `<div class="bar"><div class="lights"><i></i><i></i><i></i></div><span class="brand">${MARK('')}<span class="title">Switchboard</span></span><div class="views">${[
    'M2.5 7.3L8 2.8l5.5 4.5V13a.7.7 0 0 1-.7.7H9.6V10H6.4v3.7H3.2a.7.7 0 0 1-.7-.7z',
    'M2.3 2.3h4.9v4.9H2.3zM8.8 2.3h4.9v4.9H8.8zM2.3 8.8h4.9v4.9H2.3zM8.8 8.8h4.9v4.9H8.8z',
    'M2.5 5.5v-2a1 1 0 0 1 1-1h2M10.5 2.5h2a1 1 0 0 1 1 1v2M13.5 10.5v2a1 1 0 0 1-1 1h-2M5.5 13.5h-2a1 1 0 0 1-1-1v-2'
  ].map((d, i) => `<button type="button" aria-pressed="${view === 'home' && i === 0}">${ICON(d)}</button>`).join('')}</div></div>`;

/** A scaled window in the draft's colours; inert, so nothing in it can be focused or clicked. */
const previewWin = (d: Draft) =>
  `<div class="win pwin" inert>${bar(d.view)}<div class="body"><div class="side">${side(d.view)}</div><div class="main">${d.view === 'home' ? HOME : THREAD}</div></div></div>`;

function foot(d: Draft): string {
  const io = d.io === 'export'
    ? `<div class="io"><p class="hint">The palette as JSON, with the same token names as the built-in palettes. Paste it into settings.json under <code>"appearance.customPalettes": [ … ]</code>, or share it. <a class="dl" href="#"></a></p><textarea readonly spellcheck="false" aria-label="Exported JSON"></textarea></div>`
    : d.io === 'import'
      ? `<div class="io"><p class="hint">Paste a palette's JSON (one exported here, or an entry from <code>appearance.customPalettes</code>), or choose a file. Tokens it leaves out come from the palette it is based on; unknown ones are ignored.</p><textarea class="imtext" spellcheck="false" aria-label="JSON to import" placeholder='{ "name": "…", "light": { "teal": "#…" }, "dark": { … } }'></textarea><div class="r"><input type="file" accept=".json,application/json" aria-label="JSON file"><button type="button" class="btn pri" data-act="import-do">Import</button><button type="button" class="btn" data-act="io-close">Cancel</button></div></div>`
      : '';
  const del = !d.id ? ''
    : d.confirm
      ? `<span class="msg">Delete “${esc(nameOf(d.id))}”?</span><button type="button" class="btn danger solid" data-act="delete-yes">Delete</button><button type="button" class="btn" data-act="delete-no">Keep</button>`
      : '<button type="button" class="btn danger" data-act="delete">Delete</button>';
  return `${io}<div class="r"><button type="button" class="btn pri" data-act="save">${d.saved ? 'Save' : 'Save and use'}</button><button type="button" class="btn" data-act="revert">Revert</button>${del}<span class="msg ${d.err ? 'err' : ''}" data-msg role="status">${esc(d.msg)}</span><span class="sp"></span><button type="button" class="btn" data-act="export" aria-expanded="${d.io === 'export'}">Export JSON</button><button type="button" class="btn" data-act="import" aria-expanded="${d.io === 'import'}">Import JSON</button></div>`;
}

function html(d: Draft): string {
  const seg = (act: string, attr: string, items: [string, string][], label: string) =>
    `<span class="seg" role="group" aria-label="${label}">${items.map(([k, l]) => `<button type="button" data-act="${act}" data-${attr}="${k}">${l}</button>`).join('')}</span>`;
  return `<div class="head pedh"><button type="button" class="back" data-act="back">‹ Appearance</button><span class="crumb" aria-hidden="true">/</span><span class="name"></span></div>
  <div class="ped">
    <div class="ecol">
      <div class="etop">
        <div class="r"><label for="ped-name">Name</label><input type="text" id="ped-name" value="${esc(d.name)}" maxlength="40" spellcheck="false"><span class="hint" data-based></span></div>
        <div class="r"><span class="lbl">Editing</span>${seg('emode', 'm', [['light', 'Light'], ['dark', 'Dark']], 'Edit which mode')}<span class="hint">Light and dark are separate sets; edit each.</span></div>
      </div>
      <div class="esum"></div>
      ${GROUPS.map((g) => `<section class="eg"><h4>${g.name}</h4><p class="hint">${g.hint}</p>${g.base.map((t) => baseRow(d, t)).join('')}
        <div class="subs"><span class="lab">Worked out from these (auto unless you override)</span>${g.derived.map((t) => subRow(d, t)).join('')}</div></section>`).join('')}
      <details class="adv"><summary>Advanced: every token (${TOKENS.length})</summary><p class="hint">Everything the app declares, including the shared overlays and shadows. Rows marked auto follow their base colour.</p>
        <div class="list">${TOKENS.map((t) => (BASE.has(t) ? `<div class="ovr">${inputs(t, d.sets[d.mode][t])}<code>--${t}</code><span></span></div>` : subRow(d, t))).join('')}</div></details>
    </div>
    <div class="eprev">
      <div class="r"><b data-prev></b>${seg('eview', 'ev', [['home', 'Home feed'], ['thread', 'Open thread']], 'Preview screen')}</div>
      <div class="pwrap">${previewWin(d)}</div>
    </div>
    <div class="efoot">${foot(d)}</div>
  </div>`;
}

/* ---- updating in place ---- */

const $ = <T extends HTMLElement>(sel: string) => root!.querySelector<T>(sel);
const $$ = <T extends HTMLElement>(sel: string) => [...root!.querySelectorAll<T>(sel)];

/** Everything that follows the draft, without rebuilding an input (the mockup's updEditor). */
function upd(): void {
  const d = D!, v = d.sets[d.mode];
  for (const el of $$<HTMLInputElement>('[data-tok]')) {
    const want = v[el.dataset.tok!];
    if (el !== document.activeElement && el.value.toUpperCase() !== want.toUpperCase()) {
      el.value = el.type === 'color' ? want.toLowerCase() : want;
      el.removeAttribute('aria-invalid');
    }
  }
  for (const el of $$('[data-sw]')) el.style.background = v[el.dataset.sw!];
  for (const el of $$('[data-hexv]')) el.textContent = v[el.dataset.hexv!];
  for (const el of $$('[data-cc]')) el.innerHTML = (ROWPAIRS[el.dataset.cc!] ?? []).map(([a, b]) => ccChip(v, a, b)).join('');
  $('.esum')!.innerHTML = summary(d);
  // Values here passed isColour (or came from palette data or DERIVE), so none can leave its declaration.
  $('.pwin')?.setAttribute('style', Object.entries(v).map(([k, x]) => `--${k}:${x}`).join(';') + ';' + markVars(settingsA().markFollowsAccent, d.mode));
  fit();
  $('.pedh .name')!.textContent = d.id ? 'Edit palette' : 'New palette';
  $('[data-based]')!.textContent = `Based on ${nameOf(d.basedOn)}`;
  $('[data-prev]')!.textContent = `Live preview, ${d.mode}`;
  for (const b of $$('[data-act="emode"]')) b.setAttribute('aria-pressed', String(b.dataset.m === d.mode));
  for (const b of $$('[data-act="eview"]')) b.setAttribute('aria-pressed', String(b.dataset.ev === d.view));
  $<HTMLButtonElement>('[data-act="save"]')!.disabled = !d.name.trim() || d.busy;
  const yes = $<HTMLButtonElement>('[data-act="delete-yes"]');
  if (yes) yes.disabled = d.busy;
  $<HTMLButtonElement>('[data-act="revert"]')!.disabled = snap(d) === (d.saved ?? d.start);
  const out = $<HTMLTextAreaElement>('.io textarea[readonly]');
  if (out) {
    const json = exportJson(entry(d)), a = $<HTMLAnchorElement>('a.dl')!;
    out.value = json;
    a.download = `${slug(d)}.json`;
    a.textContent = `Download ${slug(d)}.json`;
    a.href = 'data:application/json;charset=utf-8,' + encodeURIComponent(json);
  }
}

/** Scales the 780px preview window to its column. */
function fit(): void {
  const w = root?.querySelector<HTMLElement>('.ped .pwrap');
  w?.style.setProperty('--z', (w.clientWidth / 780).toFixed(3));
}

/** Redraws the derived rows (all of them, or `t`'s): they change between auto and overridden, and per mode. */
function redrawRows(t?: string): void {
  for (const el of $$(t ? `[data-row="${t}"]` : '[data-row]')) el.outerHTML = subRow(D!, el.dataset.row!);
}

/** Redraws the footer, focusing the button for `act` if it's there. */
function refoot(act?: string): void {
  $('.efoot')!.innerHTML = foot(D!);
  if (act) $(`.efoot [data-act="${act}"]`)?.focus();
}

function setMsg(text: string, err: boolean): void {
  Object.assign(D!, { msg: text, err });
  const el = $('[data-msg]')!;
  el.textContent = text;
  el.classList.toggle('err', err);
}

/** Puts focus on the control at the same place in the `i`th copy of `t`'s row (it's in its group and in Advanced). */
const focusRow = (t: string, i: number, sel: string) => $$(`[data-row="${t}"]`)[i]?.querySelector<HTMLElement>(sel)?.focus();

/** Draws the editor, or (a Snapshot redraw, the editor already open) only refreshes what follows the colours. */
export function renderEditor(r: HTMLElement, v: { edit: string; from?: string }): void {
  if (D && root === r && r.querySelector('.ped')) return upd();
  const d = open(v);
  if (!d) return void queueMicrotask(() => navigate({ kind: 'appearance' })); // that palette is gone
  D = d;
  root = r;
  r.innerHTML = html(d);
  upd();
  new ResizeObserver(fit).observe($('.pwrap')!);
  (d.io === 'import' ? $('.imtext') : $('#ped-name'))?.focus();
}

/* ---- actions ---- */

const write = (appearance: Partial<Settings['appearance']>) => window.inbox.updateSettings({ appearance });

/** Whether `d` is still the draft on screen: a write that settles after Back or close changes nothing. */
const mounted = (d: Draft) => D === d && !!root?.querySelector('.ped');

/** Writes with Save and Delete disabled until it settles, so a second click can't write it twice. */
function busyWrite(d: Draft, appearance: Partial<Settings['appearance']>, done: () => void): void {
  d.busy = true;
  upd();
  write(appearance).then(() => {
    d.busy = false;
    if (mounted(d)) done();
  }, (e: unknown) => {
    console.error(e);
    d.busy = false;
    if (!mounted(d)) return;
    setMsg(e instanceof Error ? e.message : String(e), true);
    upd();
  });
}

function save(d: Draft): void {
  if (!d.name.trim() || d.busy) return;
  const a = settingsA(), c = entry(d), mine = { ...body(d), id: c.id };
  const list = a.customPalettes.some((x) => idOfEntry(x) === c.id) ? a.customPalettes.map((x) => (idOfEntry(x) === c.id ? c : x)) : [...a.customPalettes, c];
  busyWrite(d, { customPalettes: list, palette: c.id }, () => {
    Object.assign(d, { id: c.id, saved: JSON.stringify(mine), msg: 'Saved. It is the palette in use now.', err: false, confirm: false });
    refoot('save');
    upd();
  });
}

function importNow(d: Draft): void {
  const a = settingsA();
  const r = importJson($<HTMLTextAreaElement>('.imtext')!.value, a.customPalettes.filter((c) => customToPalette(c) !== null));
  if ('error' in r) return setMsg(r.error, true);
  const matchedSaved = r.id ? (open({ edit: r.id })?.start ?? null) : null;
  // If imported id matches a stored palette, edit that one; otherwise keep the current id
  const newId = matchedSaved !== null ? r.id : d.id;
  const newSaved = matchedSaved !== null ? matchedSaved : d.saved;
  Object.assign(d, { id: newId, basedOn: r.basedOn, name: r.name, sets: { light: r.light, dark: r.dark }, io: null, msg: importMessage(r), err: false, confirm: false });
  d.saved = newSaved;
  d.pinned = { light: new Set(r.overrides.light), dark: new Set(r.overrides.dark) };
  $<HTMLInputElement>('#ped-name')!.value = d.name;
  redrawRows();
  refoot('import');
  upd();
}

document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLElement>('.ped [data-act], .pedh [data-act]');
  const d = D;
  if (!b || !d || !root?.contains(b)) return;
  const t = b.dataset.t ?? '', m = d.mode;
  switch (b.dataset.act) {
    case 'back':
      D = null;
      return navigate({ kind: 'appearance' });
    case 'emode':
      d.mode = b.dataset.m as Mode;
      redrawRows();
      return upd();
    case 'eview':
      d.view = b.dataset.ev as Draft['view'];
      $('.pwrap')!.innerHTML = previewWin(d);
      return upd();
    case 'override': {
      const i = $$(`[data-row="${t}"]`).indexOf(b.closest<HTMLElement>('[data-row]')!);
      d.pinned[m].add(t);
      redrawRows(t);
      upd();
      return focusRow(t, i, '.hexin');
    }
    case 'auto': {
      const i = $$(`[data-row="${t}"]`).indexOf(b.closest<HTMLElement>('[data-row]')!);
      d.pinned[m].delete(t);
      setToken(d.sets[m], d.pinned[m], m === 'dark', t, DERIVE[t].f(d.sets[m], m === 'dark')); // and what follows it
      d.pinned[m].delete(t);
      redrawRows(t);
      upd();
      return focusRow(t, i, 'button');
    }
    case 'save':
      return save(d);
    case 'revert': {
      // When d.saved is null but the draft's id is a stored palette, rebuild through the validated path
      if (!d.saved && d.id) {
        const validated = open({ edit: d.id });
        if (validated) {
          load(d, JSON.parse(validated.start));
          d.saved = validated.start;
          Object.assign(d, { msg: 'Back to the saved version.', err: false, confirm: false });
        } else {
          // Stored palette is gone or invalid, revert to start
          load(d, JSON.parse(d.start));
          Object.assign(d, { msg: 'Back to where you started.', err: false, confirm: false });
        }
      } else {
        // Normal case: d.saved exists or no stored palette
        load(d, JSON.parse(d.saved ?? d.start));
        Object.assign(d, { msg: d.saved ? 'Back to the saved version.' : 'Back to where you started.', err: false, confirm: false });
      }
      $<HTMLInputElement>('#ped-name')!.value = d.name;
      redrawRows();
      refoot('save');
      return upd();
    }
    case 'delete':
    case 'delete-no':
      d.confirm = b.dataset.act === 'delete';
      refoot(d.confirm ? 'delete-no' : 'delete');
      return upd();
    case 'delete-yes':
      if (d.busy) return;
      return busyWrite(d, deletePatch(settingsA(), d.id!), () => {
        D = null;
        navigate({ kind: 'appearance' });
      });
    case 'export':
    case 'import':
      d.io = d.io === b.dataset.act ? null : (b.dataset.act as Draft['io']);
      refoot(b.dataset.act);
      upd();
      return void (d.io === 'import' && $('.imtext')?.focus());
    case 'io-close':
      d.io = null;
      refoot('import');
      return upd();
    case 'import-do':
      return importNow(d);
  }
});

document.addEventListener('input', (e) => {
  const el = e.target as HTMLInputElement;
  const d = D;
  if (!d || !el.closest?.('.ped') || !root?.contains(el)) return;
  if (el.id === 'ped-name') {
    d.name = el.value;
    return upd();
  }
  const t = el.dataset.tok;
  if (!t) return;
  const ok = isColour(t, el.value);
  el.setAttribute('aria-invalid', String(!ok));
  if (!ok) return; // marked, and nothing changes
  setToken(d.sets[d.mode], d.pinned[d.mode], d.mode === 'dark', t, normColour(el.value));
  upd();
});

// Choose a file: read up to IMPORT_MAX into the Import box.
document.addEventListener('change', (e) => {
  const el = e.target as HTMLInputElement;
  const file = el.type === 'file' && el.closest('.ped') ? el.files?.[0] : undefined;
  if (!file || !D) return;
  if (file.size > IMPORT_MAX) return setMsg(tooLarge(file.size), true);
  void file.text().then((x) => {
    const box = root?.querySelector<HTMLTextAreaElement>('.imtext');
    if (box) box.value = x;
  });
});
