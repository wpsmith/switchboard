import { describe, expect, it, vi } from 'vitest';
import { CommandRegistry } from '../../../src/main/commands/registry';
import { registerBuiltins } from '../../../src/main/commands/builtins';
import { DEFAULT_SETTINGS } from '../../../src/shared/defaults';
import type { CoreApi } from '../../../src/shared/ipc';
import type { Ask, Session, Snapshot } from '../../../src/shared/types';
import type { AskStatusResult } from '../../../src/shared/status';
import { SEND_OFF } from '../../../src/main/commands/registry';

// MOCK: a CoreApi stub holding a Snapshot; the builtins only call through CoreApi, so no real Core is needed.
const IDS = [
  'agent.newSession', 'agent.open', 'agent.archive', 'agent.remove', 'agent.restore', 'agent.undoRemove', 'agent.toggleMute', 'agent.showInTerminal', 'agent.send', 'agent.askStatus', 'agent.summarize',
  'asks.listWaiting', 'asks.answerOption', 'asks.markHandled', 'asks.reopen', 'asks.next', 'asks.previous',
  'agents.openFolder', 'agents.askStatusAll',
  'app.focus', 'app.showCommands', 'app.quickOpen', 'app.checkForUpdates', 'app.installUpdate', 'app.toggleSounds',
  'settings.open', 'settings.openAll', 'settings.openModels', 'keybindings.open',
  'notify.snooze', 'notify.resume'
];

const session = (id: string, cwd: string, extra: Partial<Session> = {}): Session => ({
  id, machine: 'local', name: id, cwd, transcriptPath: '', pid: null, status: 'idle', target: { kind: 'tmux', label: '%1' }, muted: false, lastActivity: 0, ...extra
} as Session);
const ask = (id: string, since: number, extra: Partial<Ask> = {}): Ask => ({
  id, sessionId: 's1', machine: 'local', kind: 'question-prompt', itemId: null, question: `q ${id}`, context: '', options: ['Yes', 'No'], blocked: false, since, state: 'open', answerItemId: null, closedAt: null, ...extra
});

function setup(snap: Partial<Snapshot>) {
  const full = { sessions: [], asks: [], machines: [{ id: 'local', label: 'This Mac' }, { id: 'box', label: 'Box' }], settings: DEFAULT_SETTINGS, ...snap } as unknown as Snapshot;
  const api = {
    getSnapshot: vi.fn(async () => full),
    launch: vi.fn(async () => ({ ok: true as const, receipt: 'Started' })),
    send: vi.fn(async () => ({ ok: true as const, receipt: 'Typed' })),
    answerOption: vi.fn(async () => ({ ok: true as const, receipt: 'Pressed' })),
    setMuted: vi.fn(async () => {}),
    updateSettings: vi.fn(async () => {}),
    askStatus: vi.fn(async (): Promise<AskStatusResult> => ({ asked: true, receipt: 'Asked for status at 14:05. Typed into tmux pane %1.' }))
  };
  const toWindow = vi.fn(), focusWindow = vi.fn();
  const reg = new CommandRegistry(() => {});
  registerBuiltins(reg, api as unknown as CoreApi, { focusWindow, toWindow });
  const run = (id: string, args: Record<string, unknown> = {}) => reg.execute(id, args, { kind: 'ui' }, DEFAULT_SETTINGS);
  return { reg, api, toWindow, focusWindow, run };
}

describe('registerBuiltins', () => {
  it('registers every built-in once, with unique ids and short names', () => {
    const list = setup({}).reg.list().filter((c) => c.category !== 'Search'); // search's own titles have no prefix: tested below
    expect(list.map((c) => c.id).sort()).toEqual([...IDS].sort());
    const cli = list.flatMap((c) => (c.cli ? [c.cli] : []));
    expect(new Set(cli).size).toBe(cli.length);
    expect(cli.sort()).toEqual(['new', 'status', 'waiting']);
    for (const c of list) expect(c.title.startsWith(`${c.category}: `), c.id).toBe(true);
    expect(list.find((c) => c.id === 'agent.send')?.capability).toBe('agents.send');
    expect(list.find((c) => c.id === 'asks.answerOption')?.capability).toBe('asks.answer');
  });

  it('registers the search commands to run in the window, the two opens with an optional query (search spec 5.10)', () => {
    const list = setup({}).reg.list();
    const of = (id: string) => list.find((c) => c.id === id);
    expect(list.filter((c) => c.category === 'Search').map((c) => [c.id, c.title, c.runsIn])).toEqual([
      ['search.open', 'Search All Sessions', 'renderer'],
      ['search.openView', 'Open Search View', 'renderer'],
      ['search.nextMatch', 'Next Match', 'renderer'],
      ['search.previousMatch', 'Previous Match', 'renderer']
    ]);
    for (const id of ['search.open', 'search.openView']) expect(of(id)?.args).toEqual([expect.objectContaining({ name: 'query', type: 'string' })]);
    expect(of('search.open')?.args?.[0].required).toBeFalsy();
  });

  it('lists open asks oldest first, each with its agent and machine', async () => {
    const { run } = setup({
      sessions: [session('s1', '/x', { name: 'alpha', machine: 'box' })],
      asks: [ask('late', 30, { machine: 'box' }), ask('done', 10, { state: 'handled' }), ask('early', 20, { machine: 'box' })]
    });
    const r = await run('asks.listWaiting');
    expect(r.ok && (r.value as (Ask & { sessionName: string; machineLabel: string })[]).map((a) => [a.id, a.sessionName, a.machineLabel])).toEqual([
      ['early', 'alpha', 'Box'],
      ['late', 'alpha', 'Box']
    ]);
  });

  it('opens a parent folder on the agents in its subfolders (spec 5.6)', async () => {
    const sessions = [session('a', '/p/one'), session('b', '/p/two/deep'), session('c', '/pp'), session('d', '/p/gone', { trashedAt: 1 }), session('e', '/p/r', { machine: 'box' })];
    const one = setup({ sessions });
    await one.run('agents.openFolder', { folder: '/p/two/' });
    expect(one.toWindow).toHaveBeenCalledWith({ id: 'agent.open', args: { id: 'b' } });
    const several = setup({ sessions });
    await several.run('agents.openFolder', { folder: '/p' });
    expect(several.toWindow).toHaveBeenCalledWith({ id: 'app.quickOpen', args: { ids: ['a', 'b'] } });
    const none = setup({ sessions });
    await none.run('agents.openFolder', { folder: '/q' });
    expect(none.toWindow).toHaveBeenCalledWith({ id: 'agent.newSession', args: { folder: '/q' } });
  });

  it('opens the New session form without a folder, and starts one with it', async () => {
    const { run, api, toWindow } = setup({});
    expect(await run('agent.newSession')).toEqual({ ok: true });
    expect(toWindow).toHaveBeenCalledWith({ id: 'agent.newSession', args: {} });
    expect(await run('agent.newSession', { folder: '/w/My App', prompt: 'hi', settingsFile: '/s.json' })).toEqual({ ok: true, value: { name: 'my-app', where: 'tmux', receipt: 'Started' } });
    expect(api.launch).toHaveBeenCalledWith({ machine: 'local', dir: '/w/My App', name: 'my-app', prompt: 'hi', where: 'tmux', settingsFile: '/s.json' });
  });

  it('answers a text ask by typing the option and a menu by its index; a held send is an error', async () => {
    const { run, api } = setup({ asks: [ask('t', 1, { kind: 'text' }), ask('m', 2)] });
    await run('asks.answerOption', { askId: 't', index: 1 });
    expect(api.send).toHaveBeenCalledWith('s1', 'No', 't');
    await run('asks.answerOption', { askId: 'm', index: 0 });
    expect(api.answerOption).toHaveBeenCalledWith('m', 0);
    api.answerOption.mockResolvedValueOnce({ ok: false, held: 'pane-gone', detail: 'Box is offline' } as never);
    expect(await run('asks.answerOption', { askId: 'm', index: 0 })).toEqual({ ok: false, error: 'Box is offline' });
  });

  it('toggles mute and sounds from what the snapshot says', async () => {
    const { run, api } = setup({ sessions: [session('s1', '/x', { muted: true })] });
    await run('agent.toggleMute', { id: 's1' });
    expect(api.setMuted).toHaveBeenCalledWith('s1', false);
    await run('app.toggleSounds');
    expect(api.updateSettings).toHaveBeenCalledWith({ notify: { soundsOn: !DEFAULT_SETTINGS.notify.soundsOn } });
  });

  // Notification rules spec 6.
  it('notify.snooze adds a snooze for a session, an agent (its name) or a type; notify.resume drops it', async () => {
    const s1 = session('S1', '/x', { name: 'api-refactor' });
    const soon = new Date(Date.now() + 3_600_000).toISOString();
    const settings = { ...DEFAULT_SETTINGS, notify: { ...DEFAULT_SETTINGS.notify, snoozes: [{ until: soon, agent: 'api-refactor' }, { until: '2020-01-01T00:00:00Z' }] } };
    const { api, run } = setup({ sessions: [s1], settings });
    const wrote = () => (api.updateSettings.mock.lastCall as unknown as [{ notify: { snoozes: object[] } }])[0].notify.snoozes;
    await run('notify.snooze', { id: 'S1', scope: 'session', for: '1h' });
    expect(wrote()).toEqual([{ until: soon, agent: 'api-refactor' }, { session: 'S1', until: expect.any(String) }]);
    expect(Date.parse((wrote()[1] as { until: string }).until) - Date.now()).toBeGreaterThan(3_500_000);
    await run('notify.snooze', { type: 'info', for: 'off' });
    expect(wrote()).toEqual([{ until: soon, agent: 'api-refactor' }, { types: ['info'], until: '9999-12-31T00:00:00Z' }]);
    await run('notify.resume', { id: 'S1', scope: 'agent' });
    expect(wrote()).toEqual([]);
    expect(await run('notify.snooze', { for: 'soon' })).toEqual({ ok: false, error: 'Say 1h, tomorrow or off.' });
    expect(await run('notify.snooze', { id: 'nobody', scope: 'agent', for: '1h' })).toMatchObject({ ok: false, error: expect.stringMatching(/no agent nobody/) });
  });

  it('agent.askStatus asks through Core and returns its result; a held ask is an error (ask-for-status spec 5.9)', async () => {
    const { reg, api, run } = setup({});
    const c = reg.list().find((x) => x.id === 'agent.askStatus');
    expect(c).toMatchObject({ title: 'Agent: Ask for Status', category: 'Agent', when: 'agentOpen', capability: 'agents.send', runsIn: 'main' });
    expect(c?.cli).toBe('status');
    expect(c?.args?.map((a) => [a.name, a.type, a.positional === true])).toEqual([
      ['agent', 'string', true], ['id', 'string', false], ['fresh', 'boolean', false], ['wait', 'boolean', false], ['timeout', 'string', false]
    ]);

    expect(await run('agent.askStatus', { id: 's1' })).toEqual({ ok: true, value: { asked: true, receipt: 'Asked for status at 14:05. Typed into tmux pane %1.' } });
    expect(api.askStatus).toHaveBeenLastCalledWith('s1', { fresh: false });
    await run('agent.askStatus', { id: 's1', fresh: true, wait: true, timeout: '20' });
    expect(api.askStatus).toHaveBeenLastCalledWith('s1', { fresh: true, waitMs: 20_000 });
    await run('agent.askStatus', { id: 's1', wait: true });
    expect(api.askStatus).toHaveBeenLastCalledWith('s1', { fresh: false, waitMs: 300_000 });
    await run('agent.askStatus', { id: 's1', wait: true, timeout: 'soon' });
    expect(api.askStatus).toHaveBeenLastCalledWith('s1', { fresh: false, waitMs: 300_000 });
    await run('agent.askStatus', { id: 's1', wait: true, timeout: '99999999' }); // capped: setTimeout overflows past ~24 days
    expect(api.askStatus).toHaveBeenLastCalledWith('s1', { fresh: false, waitMs: 3_600_000 });

    const shown: AskStatusResult = { asked: false, shown: 'recent', reason: 'Showing the status from 14:02, which you got 3 minutes ago.', more: '' };
    api.askStatus.mockResolvedValueOnce(shown);
    expect(await run('agent.askStatus', { id: 's1' })).toEqual({ ok: true, value: shown });
    api.askStatus.mockResolvedValueOnce({ asked: false, held: 'blocked', detail: 'The session has ended. Resume it to ask for status.' });
    expect(await run('agent.askStatus', { id: 's1' })).toEqual({ ok: false, error: 'The session has ended. Resume it to ask for status.' });
    expect((await run('agent.askStatus', {})).ok).toBe(false);
  });

  it('agent.askStatus finds `agent` by exact name, then id, then a unique name prefix; none or several is a usage error (spec 5.9)', async () => {
    const sessions = [
      session('s1', '/a', { name: 'stretch-3f' }), session('s2', '/b', { name: 'stretch-81' }), session('s3', '/c', { name: 'cutlass' }),
      session('s4', '/d', { name: 'cutlass-2' }), session('docs-91', '/e', { name: 'claymore-b8' }), session('s6', '/f', { name: 'docs-91' }),
      session('s7', '/g', { name: 'eval-runner-12', trashedAt: 1 })
    ];
    const { api, run } = setup({ sessions });
    const asked = async (agent: string) => (await run('agent.askStatus', { agent }), api.askStatus.mock.lastCall?.[0]);
    expect(await asked('cutlass')).toBe('s3');         // exact name, though cutlass-2 starts with it too
    expect(await asked('docs-91')).toBe('s6');         // a name beats an id
    expect(await asked('s1')).toBe('s1');              // an id
    expect(await asked('clay')).toBe('docs-91');       // a unique prefix
    expect(await asked('stretch-8')).toBe('s2');
    api.askStatus.mockClear();
    expect(await run('agent.askStatus', { agent: 'stretch' })).toEqual({ ok: false, usage: true, error: 'Several agents match stretch: stretch-3f, stretch-81.' });
    expect(await run('agent.askStatus', { agent: 'eval' })).toEqual({
      ok: false, usage: true, error: "There's no agent eval. Agents: claymore-b8, cutlass, cutlass-2, docs-91, stretch-3f, stretch-81."
    });                                                // trashed agents aren't asked
    expect(await run('agent.askStatus', {})).toEqual({ ok: false, usage: true, error: 'Name an agent: switchboard status <agent>.' });
    expect(api.askStatus).not.toHaveBeenCalled();
    expect(await setup({}).run('agent.askStatus', { agent: 'x' })).toEqual({ ok: false, usage: true, error: "There's no agent x." });
  });

  it('agent.askStatus: an ended session counts by exact name or id, not by prefix (spec 5.9)', async () => {
    const sessions = [session('s3', '/c', { name: 'cutlass' }), session('s4', '/d', { name: 'cutlass-2', status: 'ended' })];
    const { api, run } = setup({ sessions });
    const asked = async (agent: string) => (await run('agent.askStatus', { agent }), api.askStatus.mock.lastCall?.[0]);
    expect(await asked('cut')).toBe('s3');       // not "Several agents match": the ended cutlass-2 is left out
    expect(await asked('cutlass-2')).toBe('s4'); // named exactly: Core says why it can't ask
    expect(await asked('s4')).toBe('s4');
  });

  it('agent.askStatus waits its own timeout plus 10 s with wait on, and the terminal needs cli.allowSend', async () => {
    vi.useFakeTimers();
    try {
      const { reg, api } = setup({});
      api.askStatus.mockImplementation(() => new Promise(() => {}));
      const p = reg.execute('agent.askStatus', { id: 's1', wait: true, timeout: '60' }, { kind: 'ui' }, DEFAULT_SETTINGS);
      let settled = false;
      void p.then(() => (settled = true));
      await vi.advanceTimersByTimeAsync(69_999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await p).toMatchObject({ ok: false, error: expect.stringContaining('70 s') });
      const quick = reg.execute('agent.askStatus', { id: 's1' }, { kind: 'ui' }, DEFAULT_SETTINGS);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await quick).toMatchObject({ ok: false, error: expect.stringContaining('30 s') });
      expect(await reg.execute('agent.askStatus', { id: 's1' }, { kind: 'cli' }, DEFAULT_SETTINGS)).toEqual({ ok: false, error: SEND_OFF });
    } finally {
      vi.useRealTimers();
    }
  });

  it('app.focus brings the window forward', async () => {
    const { run, focusWindow } = setup({});
    await run('app.focus');
    expect(focusWindow).toHaveBeenCalled();
  });
});
