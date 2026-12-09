// The window's side of commands (spec 5.1, 5.3): the context keys `when` is checked against, the
// commands that run here (`runsIn: 'renderer'`), and `execute`, which every button calls.
import type { CommandResult } from '../shared/commands';
import { currentView, navigate, snapshot, type View } from './router';
import { SCREEN_ARG } from './views/settings-modal';
import { openAsks, toggleSidebar } from './views/sidebar';
import { flashAsk } from './views/pins';
import { archiveAgent, confirmRemove, removed, removeAgent, restoreAgent, undoAvailable, undoRemove } from './views/trash';
import { openNewSession } from './views/new-session';
import { jsonEditorFocus, runClaudeCommand } from './views/claude-settings';
import { allJsonFocus, saveAllJson } from './views/all-settings';
import { runHomeCommand } from './views/home';
import { openPalette } from './views/palette';
import { openSearchView } from './search/view';
import { openSearchOverlay } from './search/overlay';
import { closeFind, findState, step } from './search/find';
import { askStatus, onAskStatusError, onAskStatusResult, openAskAll } from './views/status';
import { summarize } from './views/summary';
import { agentsNamed, type AskStatusResult } from '../shared/status';

/** The agent on screen, if any. */
export function openAgent(): string | undefined {
  const v = currentView();
  if (v?.kind !== 'session') return undefined;
  const s = snapshot().sessions.find((x) => x.id === v.id);
  return s && !removed(s) ? s.id : undefined;
}

/** A field has focus. Monaco types through an EditContext on a plain div with role=textbox, so that counts too (Review Focus 3). */
export const typing = (el: Element | null): boolean =>
  el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el instanceof HTMLElement && (el.isContentEditable || el.getAttribute('role') === 'textbox'));

// The ask asks.next/previous last went to; askSelected while it's still open and on screen.
let selected: string | null = null;

export function context(): Record<string, boolean> {
  const snap = snapshot(), id = openAgent(), open = snap.sessions.find((s) => s.id === id);
  const ask = selected ? snap.asks.find((a) => a.id === selected && a.state === 'open') : undefined;
  return {
    agentOpen: !!open,
    agentRemote: !!open && open.machine !== 'local',
    askSelected: !!ask && ask.sessionId === id,
    textInputFocus: typing(document.activeElement),
    paletteOpen: !!document.querySelector('[role=dialog][aria-label="Command palette"]'),
    dialogOpen: !!document.querySelector('dialog[open]'),
    undoRemoveAvailable: undoAvailable(),
    trashNotEmpty: snap.sessions.some(removed),
    jsonEditorFocus: jsonEditorFocus() || allJsonFocus(),
    searchMarks: !!findState(),
    betaCafe: snap.settings.beta?.cafe === true
  };
}

/** The commands whose `id` arg is the open agent by default. */
const ON_AGENT = new Set(['agent.archive', 'agent.remove', 'agent.restore', 'agent.toggleMute', 'agent.showInTerminal', 'agent.send', 'agent.askStatus', 'agent.summarize']);

/**
 * Runs a command as the window's UI; ON_AGENT commands act on the open agent unless `args` name one.
 * A failure is logged; callers that show it (quick answers, New session) read the result.
 */
export async function execute(id: string, args: Record<string, unknown> = {}): Promise<CommandResult> {
  const agent = openAgent(), named = id === 'agent.askStatus' ? str(args.agent) : undefined; // main reads `agent` first
  const a = ON_AGENT.has(id) && args.id === undefined && !named && agent ? { ...args, id: agent } : args;
  const r = await window.inbox.executeCommand(id, a);
  if (!r.ok) console.error(`switchboard: ${id}: ${r.error}`);
  // The icon, ⇧⌘U and the palette all come here, so they show the same card, dialog or toast (spec 5.9).
  const to = named ? (askTarget(args) ?? named) : str(a.id);
  if (id === 'agent.askStatus' && to) {
    if (r.ok) onAskStatusResult(to, r.value as AskStatusResult);
    else onAskStatusError(to, r.error);
  }
  return r;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** agent.askStatus's agent as main finds it: `agent` (name, id or the start of a name), else `id`, else the open one. */
function askTarget(args: Record<string, unknown>): string | undefined {
  const q = str(args.agent);
  if (!q) return str(args.id) ?? openAgent();
  const hit = agentsNamed(snapshot().sessions, q);
  return hit.length === 1 ? hit[0]!.id : undefined;
}

/** Moves to the open ask after (or before) the selected one, oldest first, and opens its agent. */
function stepAsk(by: 1 | -1): void {
  const snap = snapshot(), gone = new Set(snap.sessions.filter(removed).map((s) => s.id));
  const asks = openAsks(snap).filter((a) => a.sessionId && !gone.has(a.sessionId));
  if (!asks.length) return;
  const at = asks.findIndex((a) => a.id === selected);
  const here = at >= 0 ? at : asks.findIndex((a) => a.sessionId === openAgent());
  const next = asks[here < 0 ? (by > 0 ? 0 : asks.length - 1) : Math.max(0, Math.min(asks.length - 1, here + by))]!;
  selected = next.id;
  flashAsk(next.id);
  navigate({ kind: 'session', id: next.sessionId!, tab: 'thread' });
}

/** A `runsIn: 'renderer'` command, sent by main (RUN_COMMAND_CHANNEL). */
export function runRendererCommand(id: string, args: Record<string, unknown>): void {
  if (id === 'jsonEditor.save' && saveAllJson()) return; // All settings' JSON view, else the Claude settings editor
  if (runClaudeCommand(id, args)) return;
  if (runHomeCommand(id)) return;
  const agent = str(args.id) ?? openAgent();
  switch (id) {
    case 'agent.open': {
      const s = snapshot().sessions.find((x) => x.id === str(args.id));
      if (s) navigate({ kind: 'session', id: s.id, tab: 'thread' });
      return;
    }
    case 'agent.newSession':
      return openNewSession(args);
    case 'agent.askStatus': { // the agent menu's (spec 5.5): the icon's handler, so the same toast, card or dialog
      const t = askTarget(args);
      if (t) void askStatus(t);
      else if (str(args.agent)) void execute(id, args); // none or several match: main says which, and execute shows it
      return;
    }
    case 'agent.summarize': // the palette's and the agent menu's: opens the thread with its summary panel
      if (agent && snapshot().sessions.some((x) => x.id === agent)) void summarize(agent, args.refresh === true);
      return;
    case 'agents.askStatusAll':
      return openAskAll();
    case 'agent.remove': {
      // ⌫ passes confirm (spec 5.4: "with confirm"); the palette and the confirm itself remove at once.
      const s = args.confirm === true ? snapshot().sessions.find((x) => x.id === agent) : undefined;
      if (s) confirmRemove(s);
      else if (agent) void removeAgent(agent).catch(console.error);
      return;
    }
    case 'agent.archive':
      if (agent) void archiveAgent(agent).catch(console.error);
      return;
    case 'agent.restore':
      if (agent) restoreAgent(agent);
      return;
    case 'agent.undoRemove':
      return undoRemove();
    case 'asks.next':
      return stepAsk(1);
    case 'asks.previous':
      return stepAsk(-1);
    case 'settings.open': // the Settings modal, on All settings unless `screen` names another
      return navigate({ kind: SCREEN_ARG[str(args.screen) ?? 'all'] ?? 'all', ...(str(args.agent) && { agent: str(args.agent) }) } as View);
    case 'settings.openAll':
      return navigate({ kind: 'all' });
    case 'settings.openJson':
      return navigate({ kind: 'all', json: 'settings' });
    case 'keybindings.openJson':
      return navigate({ kind: 'all', json: 'keybindings' });
    case 'settings.openModels':
      return navigate({ kind: 'asks' });
    case 'view.toggleSidebar':
      return toggleSidebar();
    case 'app.showCommands':
      return void openPalette('>').catch(console.error);
    case 'app.quickOpen': {
      // args.ids: only those agents (agents.openFolder, spec 5.6)
      const ids = Array.isArray(args.ids) ? args.ids.filter((x): x is string => typeof x === 'string') : undefined;
      return void openPalette('', ids).catch(console.error);
    }
    case 'keybindings.open':
      return navigate({ kind: 'keys' });
    case 'search.openView':
      return openSearchView(str(args.query));
    case 'search.open':
      return openSearchOverlay(str(args.query));
    case 'search.nextMatch':
      return step(1);
    case 'search.previousMatch':
      return step(-1);
  }
}

// Esc clears a search's marks and find bar, unless something else took it: a field, the palette, a dialog (spec 5.6).
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented || !findState()) return;
  const c = context();
  if (!c.textInputFocus && !c.paletteOpen && !c.dialogOpen) closeFind();
});
