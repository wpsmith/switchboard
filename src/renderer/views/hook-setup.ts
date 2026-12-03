// Settings → Claude Code hook (spec 6.9, Ruling 30): installs Switchboard as a Claude Code hook (the planned change to
// Claude's settings.json, made once the user confirms; main keeps a backup), and lists the other hooks in Claude's
// settings files that look like notification scripts, each with Replace with Switchboard, Remove or Keep. Remove the
// hook (after a confirm) takes Switchboard's own entries out again. Nothing
// changes without a click, and every change says where its backup went. Opens on first run (main loads #hook-setup)
// in the main pane; at any start also when Switchboard's hook there runs another copy of the app (final review I9).
import type { NotifyHook } from '../../shared/types';
import { esc } from '../format';
import { closeSettings, mainView, navigate, refresh, registerView, snapshot } from '../router';
import { openAsks } from './sidebar';

type Plan = Awaited<ReturnType<Window['inbox']['hookPlan']>>;
type Receipt = { path: string; backupPath: string; what: string };
let state: { plan?: Plan; found?: NotifyHook[]; backupPath?: string; removed?: string; confirmRemove?: boolean; error?: string; busy?: boolean; receipts: Receipt[]; kept: Set<string> } = { receipts: [], kept: new Set() };

// At launch it's the main pane's, not the Settings modal's: an offer, not something that holds up the window.
if (location.hash === '#hook-setup') navigate({ kind: 'hook' }, true);

/** Reads the plan and the other hooks again: the files may have changed since last time. */
function load(): void {
  void window.inbox.hookPlan().then((plan) => update({ plan }), fail);
  void window.inbox.hookScan().then((found) => update({ found }), fail);
}

registerView('hook', (root) => {
  if (!root.querySelector('.hooks')) {
    state = { receipts: [], kept: new Set() };
    load();
  }
  // Per pane: the launch offer (main pane) and Settings → Claude Code hook (the modal) can both be up. A redraw of
  // the same state is skipped, as it would drop keyboard focus from the buttons.
  const key = JSON.stringify({ ...state, kept: [...state.kept] });
  if (key === root.dataset.drawn && root.querySelector('.hooks')) return;
  root.dataset.drawn = key;
  root.innerHTML = `<div class="head"><div class="ttl"><span class="name">Claude Code hook</span><span class="path">Install Switchboard as a Claude Code hook: Claude Code then tells it when a session stops or needs you, for its panels, sounds and badges.</span></div></div>
    <div class="nset hooks">${state.error ? `<div class="line" role="alert">Couldn't change it: ${esc(state.error)}</div>` : ''}${install()}${others()}</div>`;
});

function install(): string {
  const { plan, backupPath, removed, confirmRemove, busy } = state;
  // '' : there was no settings.json to back up, so it was created
  if (backupPath !== undefined) return `<div><h4>Switchboard's hook</h4><div class="line" role="status">Installed.${backupPath ? ` Your old settings are saved at <span class="mono">${esc(backupPath)}</span>.` : ''}</div></div>`;
  const head = `<h4>Switchboard's hook</h4>${removed ? `<div class="line" role="status">Removed. Your old settings are saved at <span class="mono">${esc(removed)}</span>.</div>` : ''}`;
  if (!plan) return `<div>${head}<div class="line">Reading settings.json…</div></div>`;
  const file = `<span class="mono">${esc(plan.settingsPath)}</span>`;
  const off = busy ? 'disabled' : '';
  if (confirmRemove)
    return `<div>${head}<div class="line">Remove Switchboard's hook from ${file}? This takes out the entries below, which run switchboard-hook.js. Your other hooks stay as they are. A backup of the file is kept. Claude Code then stops telling Switchboard when a session stops or needs you.</div>
    <pre>${esc(plan.removeDiff ?? '')}</pre>
    <div class="line"><button class="chip pri" data-hook="remove-yes" ${off}>Yes, remove it</button><button class="chip ghost" data-hook="remove-no" ${off}>Cancel</button></div></div>`;
  const later = `<button class="chip ghost" data-hook="later" ${off}>Not now</button>`;
  const remove = plan.installed ? `<button class="chip" data-hook="remove" ${off}>Remove the hook</button>` : '';
  if (!plan.needed) return `<div>${head}<div class="line" role="status">Switchboard's hook is in ${file}. Nothing to change.</div><div class="line">${remove}</div></div>`;
  if (plan.update)
    return `<div>${head}<div class="line">Switchboard's hook in ${file} runs a copy of the app from another place, so it may not reach this one. This change points it at this copy. A backup of the file is kept.</div>
    <pre>${esc(plan.diff)}</pre>
    <div class="line"><button class="chip pri" data-hook="apply" ${off}>Update the hook</button>${remove}${later}</div></div>`;
  return `<div>${head}<div class="line">This change to ${file} adds Switchboard's hook for the Stop and Notification events. Your other hooks stay as they are. A backup of the file is kept.</div>
    <pre>${esc(plan.diff)}</pre>
    <div class="line"><button class="chip pri" data-hook="apply" ${off}>Install the hook</button>${remove}${later}</div></div>`;
}

/** The other notification hooks, what matched in each, and what each click did. */
function others(): string {
  const { found, busy, receipts, kept } = state;
  const done = receipts.map((r) => `<div class="line" role="status">${esc(r.what)} in <span class="mono">${esc(r.path)}</span>. Backup: <span class="mono">${esc(r.backupPath)}</span></div>`).join('');
  let list = '';
  if (!found) list = `<div class="line">Looking through Claude's settings files…</div>`;
  else {
    const shown = found.filter((h) => !kept.has(h.id));
    list = shown.length
      ? shown
          .map(
            (h) => `<div class="nhook" data-id="${esc(h.id)}"><div class="nhw"><span class="mono">${esc(h.file)}</span> · ${esc(h.event)}</div><pre>${esc(h.command)}</pre>
          <div class="line"><span class="hint">Matched: ${esc(h.matched)}</span><span class="macts"><button class="chip" data-fix="replace" ${busy ? 'disabled' : ''}>Replace with Switchboard</button><button class="chip" data-fix="remove" ${busy ? 'disabled' : ''}>Remove</button><button class="chip ghost" data-fix="keep" ${busy ? 'disabled' : ''}>Keep</button></span></div></div>`
          )
          .join('')
      : `<div class="line">${found.length ? 'Nothing else to change.' : 'No other notification hooks in your Claude settings files.'}</div>`;
  }
  return `<div><h4>Other notification hooks</h4><span class="hint">Hooks in Claude's settings files that look like they notify you, play a sound or speak. With Switchboard's hook they may tell you twice. Replace with Switchboard removes one and makes sure Switchboard's hook is installed; Keep leaves it.</span>${done}${list}</div>`;
}

function update(patch: Partial<typeof state>): void {
  state = { ...state, ...patch };
  refresh();
}

function fail(e: unknown): void {
  update({ error: (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), busy: false });
}

const offered = () => window.inbox.updateSettings({ hooksOffered: true });

document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>('.hooks [data-hook], .hooks [data-fix]');
  if (!b || state.busy) return;
  const fix = b.dataset.fix, id = b.closest<HTMLElement>('.nhook')?.dataset.id;
  if (fix === 'keep' && id) return update({ kept: new Set([...state.kept, id]) });
  if ((fix === 'replace' || fix === 'remove') && id) {
    update({ busy: true, error: undefined });
    void window.inbox
      .hookFix(id, fix)
      .then(({ receipts }) => {
        update({ busy: false, receipts: [...state.receipts, ...receipts] });
        load(); // the list and the plan, as the files are now
      })
      .catch(fail);
    return;
  }
  if (b.dataset.hook === 'remove' || b.dataset.hook === 'remove-no') return update({ confirmRemove: b.dataset.hook === 'remove', error: undefined });
  if (b.dataset.hook === 'remove-yes') {
    update({ busy: true, error: undefined });
    void window.inbox
      .hookRemove()
      .then(async ({ backupPath }) => {
        update({ removed: backupPath, confirmRemove: false, busy: false });
        load(); // now the not-installed plan, with Install
        await offered(); // a removed hook isn't offered again at launch
      })
      .catch(fail);
    return;
  }
  if (b.dataset.hook === 'apply') {
    update({ busy: true });
    void window.inbox
      .hookApply()
      .then(async ({ backupPath }) => {
        update({ backupPath, busy: false });
        await offered();
      })
      .catch(fail);
  } else if (b.dataset.hook === 'later') {
    void offered().catch(console.error);
    // From the launch offer, on to the inbox; in the Settings modal, it closes.
    if (mainView()?.kind !== 'hook') return closeSettings();
    const s = snapshot(), id = openAsks(s).find((a) => a.sessionId)?.sessionId ?? s.sessions[0]?.id;
    navigate(id ? { kind: 'session', id, tab: 'thread' } : { kind: 'home' });
  }
});
