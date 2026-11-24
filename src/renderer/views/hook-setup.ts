// Replacing notify.sh (spec 6.9, Ruling 30): shows the planned change to Claude's settings.json, makes it
// once the user confirms (main keeps a backup), or "Not now". Opens on first run (main loads #hook-setup)
// and from the "Replace notify.sh…" button in Notification settings. At any start it also opens when
// Switchboard's hook there runs another copy of the app (final review I9), to update it.
import { esc } from '../format';
import { mainView, navigate, refresh, registerView, snapshot } from '../router';
import { openAsks } from './sidebar';

type Plan = Awaited<ReturnType<Window['inbox']['hookPlan']>>;
let state: { plan?: Plan; backupPath?: string; error?: string; busy?: boolean } = {};
let drawn = ''; // a redraw would drop keyboard focus from the buttons

// At launch it's the main pane's, not the Settings modal's: an offer, not something that holds up the window.
if (location.hash === '#hook-setup') navigate({ kind: 'hook' }, true);

registerView('hook', (root) => {
  if (!root.querySelector('.hooks')) {
    // Freshly opened: read the file again, it may have changed since last time.
    state = {};
    void window.inbox.hookPlan().then((plan) => update({ plan }), fail);
  }
  const key = JSON.stringify(state);
  if (key === drawn && root.querySelector('.hooks')) return;
  drawn = key;
  const head = state.plan?.update
    ? `<span class="name">Update Switchboard's hook</span><span class="path">The hook in Claude's settings runs another copy of the app.</span>`
    : `<span class="name">Replace notify.sh</span><span class="path">Switchboard's own panels take over from your notify.sh hook.</span>`;
  root.innerHTML = `<div class="head"><div class="ttl">${head}</div></div>
    <div class="nset hooks">${body()}</div>`;
});

function body(): string {
  const { plan, backupPath, error, busy } = state;
  if (error) return `<div class="line" role="alert">Couldn't change settings.json: ${esc(error)}</div>`;
  if (backupPath)
    return `<div class="line" role="status">Done. Your old settings are saved at <span class="mono">${esc(backupPath)}</span>.${plan?.update ? '' : ' notify.sh is still on disk, unused.'}</div>`;
  if (!plan) return `<div class="line">Reading settings.json…</div>`;
  const file = `<span class="mono">${esc(plan.settingsPath)}</span>`;
  if (!plan.needed) return `<div class="line" role="status">Switchboard's hook is already in ${file}. Nothing to change.</div>`;
  if (plan.update)
    return `<div class="line">Switchboard's hook in ${file} runs a copy of the app from another place, so it may not reach this one. This change points it at this copy. A backup of the file is kept.</div>
    <pre>${esc(plan.diff)}</pre>
    <div class="line"><button class="chip pri" data-hook="apply" ${busy ? 'disabled' : ''}>Update the hook</button><button class="chip ghost" data-hook="later" ${busy ? 'disabled' : ''}>Not now</button></div>`;
  return `<div class="line">This change to ${file} removes the notify.sh Stop and Notification hooks and adds Switchboard's own hook for both. A backup of the file is kept, and notify.sh stays on disk, unused.</div>
    <pre>${esc(plan.diff)}</pre>
    <div class="line"><button class="chip pri" data-hook="apply" ${busy ? 'disabled' : ''}>Replace notify.sh</button><button class="chip ghost" data-hook="later" ${busy ? 'disabled' : ''}>Not now</button></div>`;
}

function update(patch: typeof state): void {
  state = { ...state, ...patch };
  refresh();
}

function fail(e: unknown): void {
  update({ error: e instanceof Error ? e.message : String(e), busy: false });
}

const offered = () => window.inbox.updateSettings({ hooksOffered: true });

document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>('.hooks [data-hook]');
  if (!b || state.busy) return;
  if (b.dataset.hook === 'apply') {
    update({ busy: true });
    void window.inbox
      .hookApply()
      .then(async ({ backupPath }) => {
        update({ backupPath, busy: false });
        await offered();
      })
      .catch(fail);
  } else {
    void offered().catch(console.error);
    // From the launch offer, on to the inbox; from Notifications (in the modal), back there.
    if (mainView()?.kind !== 'hook') return navigate({ kind: 'notif' });
    const s = snapshot(), id = openAsks(s).find((a) => a.sessionId)?.sessionId ?? s.sessions[0]?.id;
    navigate(id ? { kind: 'session', id, tab: 'thread' } : { kind: 'home' });
  }
});
