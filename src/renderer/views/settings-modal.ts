// The Settings modal: every settings screen in one dialog, the list on the left and the chosen screen on the right.
// It opens on All settings (the gear, File > Settings…, ⌘, and settings.open) or on the screen a link names. The
// screens are ordinary views (router.ts draws them in the modal's pane); this file only owns the dialog. A native
// modal <dialog>: the rest of the window is inert, Tab stays inside, Esc closes it, and focus goes back where it was.
import { closeSettings, currentView, leaveSettings, mainView, navigate, registerModal, snapshot, type View } from '../router';
import { execute } from '../commands';

/** The list, in order: Setup first (setup spec 4); the gear still opens on All settings. */
export const SCREENS: { kind: View['kind']; label: string }[] = [
  { kind: 'setup', label: 'Setup' },
  { kind: 'all', label: 'All settings' },
  { kind: 'asks', label: 'Model settings' },
  { kind: 'notif', label: 'Notifications' },
  { kind: 'appearance', label: 'Appearance' },
  { kind: 'beta', label: 'Beta' },
  { kind: 'keys', label: 'Keyboard shortcuts' },
  { kind: 'claude', label: 'Claude settings' },
  { kind: 'hook', label: 'Claude Code hook' }
];

/** settings.open's `screen` argument, by name. */
export const SCREEN_ARG: Record<string, View['kind']> = { setup: 'setup', all: 'all', models: 'asks', notifications: 'notif', appearance: 'appearance', beta: 'beta', keys: 'keys', claude: 'claude', hook: 'hook' };

let dlg: HTMLDialogElement | null = null;
let back: HTMLElement | null = null; // what had focus before it opened

const gear = () => document.querySelector<HTMLButtonElement>('.bar .gear');

function build(): HTMLDialogElement {
  const d = document.createElement('dialog');
  d.className = 'smodal';
  d.setAttribute('aria-labelledby', 'smodal-ttl');
  d.innerHTML = `<div class="sm-side"><h2 id="smodal-ttl">Settings</h2><nav aria-label="Settings screens">${SCREENS.map(
    (s) => `<button type="button" data-screen="${s.kind}">${s.label}</button>`
  ).join('')}</nav></div>
    <div class="sm-main"><div class="spane"></div><button type="button" class="sm-x" aria-label="Close settings" title="Close (Esc)">×</button></div>`;
  d.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('[data-screen], .sm-x');
    if (b?.dataset.screen) return navigate({ kind: b.dataset.screen } as View);
    if (b) leaveSettings();
  });
  // Esc and × ask the screen first (unsaved changes in the Claude settings editor); the router then closes it.
  // Chromium lets a page cancel Esc only after a user activation since the last time; an uncancelable one closes it,
  // and the close handler asks instead.
  d.addEventListener('cancel', (e) => {
    if (!e.cancelable) return;
    e.preventDefault();
    leaveSettings();
  });
  // Closed: by the router (Esc, ×, another view), or by Chromium on an Esc it wouldn't let the page cancel.
  d.addEventListener('close', () => {
    if (d.open) return; // closed, then reopened before this queued event ran
    if (currentView() !== mainView()) {
      // Chromium closed it; the router still has a screen open. Back up, then leave the asking way.
      d.showModal();
      return leaveSettings();
    }
    d.querySelector('.spane')!.replaceChildren(); // the screen goes: a view tells whether it's open by its own markup
    closeSettings();
    gear()?.setAttribute('aria-expanded', 'false');
    if (back?.isConnected) back.focus();
    back = null;
  });
  document.body.append(d);
  return d;
}

/** Setup's updates (setup spec 4): a dot on the gear and on Setup in the list, and the count in the gear's name. */
function paintUpdates(): void {
  const n = snapshot().setup?.updates ?? 0, g = gear(), nav = dlg?.querySelector<HTMLElement>('[data-screen="setup"]');
  for (const el of [g, nav]) el?.toggleAttribute('data-updates', n > 0);
  g?.setAttribute('aria-label', n ? `Settings, ${n} update${n === 1 ? '' : 's'} available` : 'Settings');
  if (n) nav?.setAttribute('aria-description', 'Updates available'); // its name stays Setup
  else nav?.removeAttribute('aria-description');
}

registerModal((v) => {
  if (!v) {
    if (dlg?.open) dlg.close();
    paintUpdates();
    return null;
  }
  dlg ??= build();
  for (const b of dlg.querySelectorAll<HTMLElement>('[data-screen]')) {
    if (b.dataset.screen === v.kind) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  if (!dlg.open) {
    back = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : gear();
    dlg.showModal();
    gear()?.setAttribute('aria-expanded', 'true');
    dlg.querySelector<HTMLElement>('[aria-current="page"]')?.focus();
  }
  paintUpdates();
  return dlg.querySelector<HTMLElement>('.spane');
});

gear()?.addEventListener('click', () => void execute('settings.open'));
