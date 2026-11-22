// Renderer entry: the title bar logo, the Snapshot feed and navigation from main. Every view registers
// itself, so new views never edit this file (Ruling 4).
import './styles.css';
import mark from '../../build/logo-mark.svg?raw';
import type { Snapshot } from '../shared/types';
import type { RunCommand } from '../shared/commands';
import { currentView, mount, navigate, refresh, setSnapshot } from './router';
import { openAsks, renderSidebar } from './views/sidebar';
import { flashAsk } from './views/pins';
import { runRendererCommand } from './commands';

import.meta.glob('./views/*.ts', { eager: true });

const CLOCK_TICK_MS = 30_000;

document.querySelector('.brand')!.insertAdjacentHTML('afterbegin', mark);
mount(document.getElementById('side')!, document.getElementById('main')!, renderSidebar);

let started = false;
const queued: RunCommand[] = []; // commands main sent before the first Snapshot; they read it

/** Takes each Snapshot; the first one also opens the oldest ask's session, or the first session. */
function take(s: Snapshot): void {
  setSnapshot(s);
  const ver = document.querySelector<HTMLElement>('.bar .ver')!;
  ver.textContent = s.version ?? '';
  ver.title = s.version ? `Switchboard version ${s.version}` : '';
  if (started) return;
  started = true;
  const id = openAsks(s).find((a) => a.sessionId)?.sessionId ?? s.sessions.find((x) => x.trashedAt == null)?.id;
  if (id && !currentView()) navigate({ kind: 'session', id, tab: 'thread' }); // unless main already asked for a session
  for (const c of queued.splice(0)) runRendererCommand(c.id, c.args);
}

window.inbox.onSnapshot(take);
window.inbox.onNavigate(({ sessionId, askId, tab, signin }) => {
  if (askId) flashAsk(askId);
  if (signin) navigate({ kind: 'signin', machine: signin });
  else if (sessionId) navigate({ kind: 'session', id: sessionId, tab: tab ?? 'thread' });
});
window.inbox.onRunCommand((c) => (started ? runRendererCommand(c.id, c.args) : void queued.push(c)));
// A Snapshot pushed before this answer is newer, so this one only counts if it's the first.
void window.inbox.getSnapshot().then((s) => started || take(s)).catch(console.error); // onSnapshot still delivers
setInterval(refresh, CLOCK_TICK_MS); // waiting clocks tick
