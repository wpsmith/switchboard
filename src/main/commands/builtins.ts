// The built-in commands (spec 5.1, plan Task 4). Every button in the window calls one of these through
// executeCommand, so the palette, keybindings and the terminal reach exactly what a click does.
// The claude.* and settings/keybindings JSON commands are commands/claude.ts's; view.* and home.* are home.ts's.
import type { ArgSpec, RunCommand } from '../../shared/commands';
import type { CoreApi } from '../../shared/ipc';
import type { LaunchForm, NotifyEvent, SendResult, Session, Snooze } from '../../shared/types';
import { NOTIFY_LABEL } from '../../shared/notify';
import { addSnooze, resume, snoozeUntil } from '../notify/policy';
import { finalSlug } from '../exec/quote';
import { agentsNamed } from '../../shared/status';
import { TIMEOUT_MS, UsageError, type Command, type CommandRegistry } from './registry';

export interface BuiltinDeps {
  /** Opens the main window if it's closed, and brings it forward. */
  focusWindow(): void;
  /** Same, then runs `c` in the window (renderer/commands.ts). */
  toWindow(c: RunCommand): void;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const need = (v: unknown, what: string): string => str(v) ?? fail(`Name ${what}.`);
const fail = (msg: string): never => {
  throw new Error(msg);
};
/** A held send is the command's error, so the window shows it and the terminal exits 1. */
const sent = (r: SendResult): string => (r.ok ? r.receipt : fail(r.detail));

const ID: ArgSpec = { name: 'id', type: 'string', description: 'The agent; the open one by default' };
const WAIT_S = 300;
const WAIT_MAX_S = 3600; // setTimeout fires at once past ~24 days, so a huge --timeout would end the wait at once
/**
 * agent.askStatus's --timeout, seconds as text, at most an hour; anything but a positive number is the default.
 * src/cli/reply-ms.ts has the same rule: importing it here would split it into a chunk the standalone CLI can't load,
 * so reply-ms.test.ts checks the two agree.
 */
export const waitMs = (a: Record<string, unknown>): number => {
  const s = Number(a.timeout);
  return Math.min(Number.isFinite(s) && s > 0 ? s : WAIT_S, WAIT_MAX_S) * 1000;
};
/** agentsNamed's one agent; none, or several: a usage error naming the candidates. */
function agentNamed(sessions: Session[], q: string): string {
  const hit = agentsNamed(sessions, q), names = (ss: Session[]) => ss.map((s) => s.name).sort().join(', ');
  if (hit.length === 1) return hit[0]!.id;
  if (hit.length > 1) throw new UsageError(`Several agents match ${q}: ${names(hit)}.`);
  const live = sessions.filter((s) => s.trashedAt == null);
  throw new UsageError(`There's no agent ${q}.${live.length ? ` Agents: ${names(live)}.` : ''}`);
}
const ASK: ArgSpec = { name: 'askId', type: 'string', required: true, description: 'The ask' };

export function registerBuiltins(reg: CommandRegistry, api: CoreApi, deps: BuiltinDeps): void {
  const snap = () => api.getSnapshot();
  const cmd = (c: Omit<Command, 'runsIn'> & { runsIn?: Command['runsIn'] }) => reg.register({ runsIn: c.run ? 'main' : 'renderer', ...c });

  // --- Agent ---
  cmd({
    id: 'agent.newSession', title: 'Agent: New Session', category: 'Agent', cli: 'new', runsIn: 'main',
    args: [
      { name: 'folder', type: 'string', positional: true, description: 'Where it starts; without one, the New session form opens' },
      { name: 'name', type: 'string', description: 'The session name; the folder name by default' },
      { name: 'prompt', type: 'string', description: 'The first message' },
      { name: 'machine', type: 'string', description: 'A host from ~/.ssh/config; this Mac by default' },
      { name: 'where', type: 'string', description: 'tmux or herdr; tmux by default' },
      { name: 'settingsFile', type: 'string', description: 'A ~/.claude settings file, passed as --settings (this Mac only)' }
    ],
    // Spec 5.2: it needs a folder, so without one it opens its own form (filled with any other args given).
    run: async (a) => {
      const dir = str(a.folder);
      if (!dir) return void deps.toWindow({ id: 'agent.newSession', args: a });
      const machine = str(a.machine) ?? 'local', settingsFile = str(a.settingsFile);
      const form: LaunchForm = {
        machine, dir, name: finalSlug(str(a.name) ?? dir.replace(/\/+$/, '').split('/').pop() ?? ''), prompt: str(a.prompt)?.trim() ?? '',
        where: a.where === 'herdr' ? 'herdr' : 'tmux', ...(machine === 'local' && settingsFile ? { settingsFile } : {})
      };
      return { name: form.name, where: form.where, receipt: sent(await api.launch(form)) };
    }
  });
  cmd({ id: 'agent.open', title: 'Agent: Open Agent', category: 'Agent', args: [{ ...ID, required: true }] });
  cmd({ id: 'agent.archive', title: 'Agent: Archive This Agent', category: 'Agent', when: 'agentOpen', args: [ID] });
  cmd({ id: 'agent.remove', title: 'Agent: Remove This Agent', category: 'Agent', when: 'agentOpen', args: [ID] });
  cmd({ id: 'agent.restore', title: 'Agent: Restore From Trash', category: 'Agent', when: 'trashNotEmpty', args: [ID] });
  cmd({ id: 'agent.undoRemove', title: 'Agent: Undo Remove', category: 'Agent', when: 'undoRemoveAvailable' });
  cmd({
    id: 'agent.toggleMute', title: 'Agent: Toggle Mute', category: 'Agent', when: 'agentOpen', args: [ID],
    run: async (a) => {
      const id = need(a.id, 'an agent with --id'), s = (await snap()).sessions.find((x) => x.id === id) ?? fail(`There's no agent ${id}.`);
      await api.setMuted(id, !s.muted);
      return { muted: !s.muted };
    }
  });
  cmd({
    id: 'agent.showInTerminal', title: 'Agent: Show in Terminal', category: 'Agent', when: 'agentOpen', args: [ID],
    run: (a) => api.focusTerminal(need(a.id, 'an agent with --id'))
  });
  cmd({
    id: 'agent.send', title: 'Agent: Send Text', category: 'Agent', when: 'agentOpen', capability: 'agents.send',
    args: [ID, { name: 'text', type: 'string', positional: true, required: true, description: 'What to type into the agent' }],
    run: async (a) => sent(await api.send(need(a.id, 'an agent with --id'), need(a.text, 'the text to send')))
  });

  // Ask for status (ask-for-status spec 5.2, 5.9): the result says whether it typed, or what it showed instead and why.
  cmd({
    id: 'agent.askStatus', title: 'Agent: Ask for Status', category: 'Agent', when: 'agentOpen', capability: 'agents.send', cli: 'status',
    args: [
      { name: 'agent', type: 'string', positional: true, description: 'The agent by name or id, or the start of its name' },
      ID,
      { name: 'fresh', type: 'boolean', description: 'Ask even when it would show the last update instead (Ask anyway)' },
      { name: 'wait', type: 'boolean', description: 'After asking, wait for the reply' },
      { name: 'timeout', type: 'string', description: `Seconds to wait for the reply; ${WAIT_S} by default` }
    ],
    timeoutMs: (a) => (a.wait === true ? waitMs(a) + 10_000 : TIMEOUT_MS),
    run: async (a) => {
      const q = str(a.agent), id = q ? agentNamed((await snap()).sessions, q) : str(a.id);
      if (!id) throw new UsageError('Name an agent: switchboard status <agent>.');
      const r = await api.askStatus(id, { fresh: a.fresh === true, ...(a.wait === true && { waitMs: waitMs(a) }) });
      return 'held' in r ? fail(r.detail) : r;
    }
  });

  // Main spec, "Summarize": in the window, which shows the panel and asks main (window.inbox.summarize) for the summary.
  cmd({
    id: 'agent.summarize', title: 'Agent: Summarize Thread', category: 'Agent', when: 'agentOpen',
    args: [ID, { name: 'refresh', type: 'boolean', description: 'A new summary, even when there is one already' }]
  });

  // Spec 5.7: a broadcast, so it always confirms in the window first, and has no default key.
  cmd({ id: 'agents.askStatusAll', title: 'Agents: Ask All Running for Status', category: 'Agents' });

  // --- Asks ---
  cmd({
    id: 'asks.listWaiting', title: 'Asks: List Waiting', category: 'Asks', cli: 'waiting',
    run: async () => {
      const s = await snap();
      const label = (m: string) => s.machines.find((x) => x.id === m)?.label ?? m;
      return s.asks
        .filter((a) => a.state === 'open')
        .sort((x, y) => x.since - y.since)
        .map((a) => ({ ...a, sessionName: s.sessions.find((x) => x.id === a.sessionId)?.name ?? '', machineLabel: label(a.machine) }));
    }
  });
  cmd({
    id: 'asks.answerOption', title: 'Asks: Answer With Option', category: 'Asks', capability: 'asks.answer',
    args: [ASK, { name: 'index', type: 'string', required: true, description: 'The option, counting from 0' }],
    // Text asks are answered by typing the option; menus (question, permission, trust prompts) by key presses.
    run: async (a) => {
      const id = need(a.askId, 'an ask with --askId'), i = Number(a.index);
      const q = (await snap()).asks.find((x) => x.id === id) ?? fail(`There's no ask ${id}.`);
      if (!Number.isInteger(i) || !q.options[i]) fail(`${id} has no option ${String(a.index)}.`);
      return sent(q.kind === 'text' && q.sessionId ? await api.send(q.sessionId, q.options[i]!, id) : await api.answerOption(id, i));
    }
  });
  cmd({ id: 'asks.markHandled', title: 'Asks: Mark Handled', category: 'Asks', args: [ASK], run: (a) => api.markHandled(need(a.askId, 'an ask with --askId')) });
  cmd({ id: 'asks.reopen', title: 'Asks: Reopen', category: 'Asks', args: [ASK], run: (a) => api.reopen(need(a.askId, 'an ask with --askId')) });
  cmd({ id: 'asks.next', title: 'Asks: Next Waiting', category: 'Asks' });
  cmd({ id: 'asks.previous', title: 'Asks: Previous Waiting', category: 'Asks' });

  // --- Agents ---
  // Spec 5.6: the agents on this Mac in that folder or one inside it. One opens; several go to quick open;
  // none opens New session there.
  cmd({
    id: 'agents.openFolder', title: 'Agents: Open Folder', category: 'Agents',
    args: [{ name: 'folder', type: 'string', positional: true, required: true, description: 'A folder on this Mac' }],
    run: async (a) => {
      const folder = need(a.folder, 'a folder'), f = folder.replace(/\/+$/, '');
      const ids = (await snap()).sessions
        .filter((s) => s.machine === 'local' && s.trashedAt == null && (s.cwd === f || s.cwd.startsWith(`${f}/`)))
        .map((s) => s.id);
      if (ids.length === 1) deps.toWindow({ id: 'agent.open', args: { id: ids[0] } });
      else if (ids.length) deps.toWindow({ id: 'app.quickOpen', args: { ids } });
      else deps.toWindow({ id: 'agent.newSession', args: { folder } });
      return { matches: ids };
    }
  });

  // --- App ---
  cmd({ id: 'app.focus', title: 'App: Show Switchboard', category: 'App', run: async () => deps.focusWindow() });
  cmd({ id: 'app.showCommands', title: 'App: Show All Commands', category: 'App' });
  cmd({ id: 'app.quickOpen', title: 'App: Go to Agent', category: 'App' });
  cmd({ id: 'app.checkForUpdates', title: 'App: Check for Updates', category: 'App', run: () => api.checkForUpdates() });
  cmd({
    id: 'app.installUpdate', title: 'App: Install Update', category: 'App',
    args: [{ name: 'when', type: 'string', positional: true, description: 'now, quit or later; now by default' }],
    run: async (a) => {
      const when = a.when ?? 'now';
      if (when !== 'now' && when !== 'quit' && when !== 'later') fail('Say now, quit or later.');
      return api.installUpdate(when as 'now' | 'quit' | 'later');
    }
  });
  // app.installCommand and app.uninstallCommand are Core's (and FakeCore's): they change its Snapshot (cli/install.ts).
  cmd({
    id: 'app.toggleSounds', title: 'App: Toggle Sounds', category: 'App',
    run: async () => {
      const on = !(await snap()).settings.notify.soundsOn;
      await api.updateSettings({ notify: { soundsOn: on } });
      return { soundsOn: on };
    }
  });

  // --- Notifications (notification rules spec 6): snoozes, kept in notify.snoozes ---
  const SCOPE: ArgSpec[] = [
    ID,
    { name: 'scope', type: 'string', description: 'session (this one) or agent (every session of its name); all with no id' },
    { name: 'type', type: 'string', description: 'One type only, such as info or turn-finished' }
  ];
  /** The snooze `a` names: an agent's session or its name, a type, or everything. */
  const target = async (a: Record<string, unknown>): Promise<Partial<Snooze>> => {
    const t: Partial<Snooze> = {};
    const id = str(a.id);
    if (id) {
      const s = (await snap()).sessions.find((x) => x.id === id) ?? fail(`There's no agent ${id}.`);
      if (a.scope === 'agent') t.agent = s.name;
      else t.session = s.id;
    }
    const type = str(a.type);
    if (type) t.types = [(type in NOTIFY_LABEL ? type : fail(`There's no notification type ${type}.`)) as NotifyEvent];
    return t;
  };
  const snoozes = async () => (await snap()).settings.notify.snoozes ?? [];
  cmd({
    id: 'notify.snooze', title: 'Notifications: Snooze', category: 'Notifications',
    args: [...SCOPE, { name: 'for', type: 'string', required: true, description: '1h, tomorrow (08:00) or off (until resumed)' }],
    run: async (a) => {
      const f = a.for === '1h' || a.for === 'tomorrow' || a.for === 'off' ? a.for : fail('Say 1h, tomorrow or off.');
      const s: Snooze = { ...(await target(a)), until: snoozeUntil(f, new Date()) };
      await api.updateSettings({ notify: { snoozes: addSnooze(await snoozes(), s, Date.now()) } });
      return { until: s.until };
    }
  });
  cmd({
    id: 'notify.resume', title: 'Notifications: Resume', category: 'Notifications', args: SCOPE,
    run: async (a) => void (await api.updateSettings({ notify: { snoozes: resume(await snoozes(), await target(a), Date.now()) } }))
  });

  // --- Settings ---
  // The Settings window (a modal over the main pane), on All settings unless `screen` names another.
  cmd({
    id: 'settings.open', title: 'Settings: Open Settings', category: 'Settings',
    args: [
      { name: 'screen', type: 'string', description: 'setup, all, models, notifications, keys, claude, appearance or hook; all by default' },
      { name: 'agent', type: 'string', description: 'notifications: the agent whose rules it opens at' }
    ]
  });
  cmd({ id: 'settings.openAll', title: 'Settings: Open All Settings', category: 'Settings' });
  cmd({ id: 'settings.openModels', title: 'Settings: Open Model Settings', category: 'Settings' });
  cmd({ id: 'keybindings.open', title: 'Settings: Open Keyboard Shortcuts', category: 'Settings' });

  // --- Search (search spec 5.10): all in the window; the titles are the spec's, with no category prefix ---
  const QUERY: ArgSpec = { name: 'query', type: 'string', description: 'What to search for' };
  cmd({ id: 'search.open', title: 'Search All Sessions', category: 'Search', args: [QUERY] });
  cmd({ id: 'search.openView', title: 'Open Search View', category: 'Search', args: [QUERY] });
  cmd({ id: 'search.nextMatch', title: 'Next Match', category: 'Search' });
  cmd({ id: 'search.previousMatch', title: 'Previous Match', category: 'Search' });
}
