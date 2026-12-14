import { EventEmitter } from 'node:events';
import { THREAD_PAGE, type CoreApi } from '../shared/ipc';
import type { Mention } from '../shared/mentions';
import type { RunCommand } from '../shared/commands';
import { argsOf, CommandRegistry } from './commands/registry';
import { registerClaudeCommands } from './commands/claude';
import { registerHomeCommands } from './commands/home';
import { DEFAULT_KEYBINDINGS } from './config/keybindings';
import { isDeepStrictEqual } from 'node:util';
import { parseJsonc } from './config/jsonc';
import { BUILTIN_SETTINGS, configTextError, fromFlat, keybindingsJsonSchema, settingsJsonSchema, toFlat } from './config/schema';
import type { AwsPlan, CommandRunner, FeedEntry, Resend, RunResult, HfModel, Keybinding, MachineId, MachineState, ModelSetup, SavedAnswer, SendResult, Session, SetupId, SetupRow, SetupState, Snapshot, ThreadItem, Todo } from '../shared/types';
import type { NotifyRequest, Retitle } from './core';
import type { HookSetup } from './hooks/install-flow';
import { launchPreview } from './launch/command';
import { settingsFileNames } from './launch/settings-files';
import { appState, deepMerge, FEED_MAX, Repo } from './store/repo';
import { openDb } from './store/db';
import { Search } from './search';
import { TranscriptSearch } from './search/transcripts';
import { INSTALLED } from './cli/install';
import { DEFAULT_SETTINGS, setupUpdates } from '../shared/defaults';
import { ImageStore } from './transcript/images';
import { Summaries } from './summary';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { blockedWhy, freshNoteFor, paneName, promptToSend, queuedAsk, shownResult, statusChoice, statusReceipt, wokeUp, type AskStatusResult } from '../shared/status';
import { BADGES, last7Days, levelFor, levelStart, localDay, XP_PER_RESPONSE, yourBadgesDue, type BadgeId, type PointsSummary } from '../shared/points';

/** One machine's transcript lines in a fixture: what its grep stream prints, `delayMs` after it starts; then it exits `exit` (0) with `stderr`. */
export interface TranscriptLines {
  delayMs?: number;
  lines: { file: string; line: number; json: string }[];
  exit?: number;
  stderr?: string;
}

/**
 * MOCK: a machine's runner whose stream prints SEARCH_SH's output for these lines: `@@total` at once, then after
 * `delayMs` every line as `file:line:json` and `@@done`, then exits as the fixture says. It doesn't pre-filter as grep
 * would; the worker checks every line.
 */
function fakeRunner(machine: MachineId, t: TranscriptLines): CommandRunner {
  return {
    machine,
    run: async () => ({ code: 1, stdout: '', stderr: 'FakeCore runs no commands' }),
    stream: (_argv, onData) => {
      const files = new Set(t.lines.map((l) => l.file)).size;
      let timer: NodeJS.Timeout | undefined, stopped = false, resolve!: (r: RunResult) => void;
      const done = new Promise<RunResult>((r) => (resolve = r));
      const end = (code = 0, stderr = ''): void => resolve({ code, stdout: '', stderr });
      setImmediate(() => {
        if (stopped) return;
        onData(`@@total ${files}\n`);
        timer = setTimeout(() => {
          onData(t.lines.map((l) => `${l.file}:${l.line}:${l.json}\n`).join('') + `@@done ${files}\n`);
          end(t.exit, t.stderr);
        }, t.delayMs ?? 0);
      });
      return { done, stop: () => { stopped = true; clearTimeout(timer); end(); } };
    }
  };
}

/** What the composer's typeaheads offer under FakeCore, whatever the session. */
export const FAKE_MENTIONS: Mention[] = [
  { kind: 'agent', name: 'agile-coach', source: 'user', description: 'Runs a retro and plans the sprint' },
  { kind: 'agent', name: 'api-designer', source: 'project', description: 'Designs REST APIs and reviews OpenAPI specs' },
  { kind: 'agent', name: 'toolkit:code-reviewer', source: 'plugin', plugin: 'toolkit', description: 'Reviews a diff for bugs' },
  { kind: 'skill', name: 'skill-writer', source: 'user', description: 'Writes and checks a new skill' },
  { kind: 'skill', name: 'toolkit:sketch', source: 'plugin', plugin: 'toolkit', description: 'Sketches a design before building' },
  { kind: 'command', name: 'deploy', source: 'project', description: 'Ships the current branch' }
];

/** A Setup state in a fixture; a row's `failWith` is the reason setupAct fails it with. */
export type FakeSetup = Omit<SetupState, 'rows' | 'updates'> & { rows: (SetupRow & { failWith?: string })[] };

export interface FakeCall {
  method: keyof CoreApi;
  args: unknown[];
}

/** The FakeCore fixture to run, from SWITCHBOARD_FAKE: never in a packaged app, so its test-only IPC channels can't open there. */
export const fakeFixture = (env: NodeJS.ProcessEnv, packaged: boolean): string | undefined => (packaged ? undefined : env.SWITCHBOARD_FAKE || undefined);

/**
 * Stands in for Core in e2e tests (SWITCHBOARD_FAKE=<fixture.json>): serves the fixture's Snapshot,
 * plus its optional `threads` keyed by session id, and records every call for the tests to check.
 * An optional `sendResult` is what every send-like call returns (default: sent); a held one with a `resend` id is listed in
 * Snapshot.resends, as Core does. cancelResend takes it off (with its text), and sendAgain takes it off as sent. Optional
 * `folders` (folder path -> subfolder names) is what listFolders serves.
 * Tests push notify requests in with `emitNotify`, the way Core emits them.
 * `hooks` serves hookPlan/hookApply/hookRemove; by default nothing needs replacing.
 * To-dos and saved answers are kept in memory, so the to-do icon, the sidebar list and the Saved answers view work.
 * Optional `checks` (machine -> state) is what checkMachine finds; connected closes the machine's ask, as Core does.
 * A `hosts` settings change turns machines on or off, as Core does.
 * trashSession flags the session and closes its open asks as handled, as Core does; restoreSession clears the flag.
 * archiveSession flags it only; a patch that wakes it up (wokeUp: newer lastActivity, a new pid, busy) clears it, as Core does.
 * Local models (Task G1): each checkModels call moves Snapshot.modelSetup to the next of the optional `setups`;
 * searchModels serves `hfModels`, modelQuants serves `quants` (model id -> quantizations), and pullModel shows
 * half its progress, then finishes: the model is set, and the state is ready.
 * listMentions serves FAKE_MENTIONS for every session: user, project and plugin agents, skills and commands.
 * Optional `claudeFiles` stand in for the names in ~/.claude; listClaudeSettingsFiles serves the settings ones under /fake/.claude.
 * The home feed (Task 5): getFeed serves the optional `feed`; markSeen and setViewing raise seenAt, as Core does.
 * With `closeOnAnswer`, send (with an ask) and answerOption mark the ask answered, and markHandled marks it handled.
 * An optional `now` starts FakeCore's clock (closedAt, seenAt, trashedAt, ...) there, to match a test's pinned window clock.
 * Tests push Snapshot changes in with `patch`.
 * The terminal command (Task 8): app.installCommand notes the install with Undo, app.uninstallCommand clears the note;
 * a cli.shortName found in the optional `cliConflicts` (name -> what it is) notes the conflict, as Core's shell check does.
 * Summarize: the real Summaries over `threads`, with a fake model that answers after 300 ms with how many messages it read.
 * Thread images: image reads each one from its session's transcript with the real ImageStore; imageAction does nothing.
 * The browser demo (npm run demo:web): optional `saved` answers to start with; `summaries` (session id -> text) are what
 * the fake model answers for those sessions; with `echo`, a send or an answer lands in the thread as the user's item
 * (an ask closes with it as its answer), the agent turns busy, and `echo` is its reply 1.5 s later.
 * Search (search spec 5.9) is the real Search and MessageSearch over an in-memory Repo, seeded with the Snapshot's
 * sessions and the `threads` items; removed sessions and offline machines come from the live Snapshot.
 * The fixture's optional `search.transcripts` (machine -> transcript lines) is served by the real TranscriptSearch,
 * through its worker, deduplication and session mapping: each machine's runner streams its lines as SEARCH_SH would,
 * after `delayMs`.
 * readConfigFile serves settings.json as the settings that differ from the defaults (or, until a form edit, the text
 * writeConfigFile last saved, comments and all), and keybindings.json as the bindings added after the defaults.
 * Ask for status: the fixture's optional `statusFacts` are the Snapshot's; askStatus applies Core's rule (blockedWhy,
 * statusChoice) to them, and a send (`sendResult` ok) adds a `status` user item and the receipt to the thread and sets
 * pending; a status prompt in Snapshot.resends (`status`) shows pending, even to Ask anyway. With `waitMs` it returns at
 * once with no reply (reply: null): no agent answers here. The fixture's optional `askHeld` (session id -> SendResult)
 * holds those sessions' asks instead of `sendResult`, and `askDelayMs` makes each ask take that long.
 * Setup (setup spec 3.9): the fixture's optional `setup` is a list of FakeSetups; each setupCheck shows the next one
 * (Snapshot.setup is absent until the first), and after the last keeps what's shown. `updates` is counted, as Setup
 * does. setupAct(id) takes the row through busy (progress 0, 50, 100 of 100, 200 ms apart), then done (`latest`
 * becomes its version), or failed with its `failWith`, which the call rejects with; setupCancel puts it back.
 * AWS (aws spec 3): awsPlan serves the fixture's `awsPlans` (machine id, or 'bedrock'), else the CLI and profile there. A sign-in ('run') shows running
 * with `awsCode` and a page for `awsSignInMs` (default 800), then every signed-out machine is checked (`checks`, else
 * connected), Bedrock's `expired` goes, and it's done; signInPage('cancel') fails it with "Cancelled.".
 */
export class FakeCore {
  readonly api: CoreApi;
  readonly calls: FakeCall[] = [];
  /** The Claude settings and home commands, plus any a test registers; 'runCommand' fires for the window's ones. */
  readonly commands: CommandRegistry = new CommandRegistry((c) => this.emitter.emit('runCommand', c));
  private emitter = new EventEmitter();
  private saved: SavedAnswer[] = [];
  /** The defaults; addKeybinding appends in memory, as keybindings.json would. */
  private keybindings: Keybinding[] = DEFAULT_KEYBINDINGS;
  /** settings.json as writeConfigFile last saved it; null once updateSettings changes a setting. */
  private settingsText: string | null = null;
  /** A simple Café points tally (spec 5.16): real responses and regulars' badges, enough for the demo. */
  private pointsResponses = 0;
  private pointsBadges: { id: BadgeId; scope: string; earnedAt: number }[] = [];

  constructor(
    private snap: Snapshot,
    threads: Record<string, ThreadItem[]> = {},
    sendResult: SendResult = { ok: true, receipt: 'Typed by FakeCore' },
    folders: Record<string, string[]> = {},
    hooks: HookSetup = { hookPlan: async () => ({ needed: false, diff: '', settingsPath: '' }), hookApply: async () => ({ backupPath: '' }), hookRemove: async () => ({ backupPath: '' }), hookScan: async () => [], hookFix: async () => ({ receipts: [] }) },
    checks: Record<MachineId, MachineState> = {},
    models: { setups?: ModelSetup[]; hfModels?: HfModel[]; quants?: Record<string, string[]> } = {},
    claudeFiles: string[] = [],
    home: { feed?: FeedEntry[]; closeOnAnswer?: boolean; now?: number; askHeld?: Record<string, SendResult>; askDelayMs?: number } = {},
    cliConflicts: Record<string, string> = {},
    transcripts?: Record<MachineId, TranscriptLines>,
    setupFixture: FakeSetup[] = [],
    aws: { plans?: Record<string, AwsPlan>; code?: string; ms?: number } = {},
    demo: { saved?: SavedAnswer[]; summaries?: Record<string, string>; echo?: string } = {}
  ) {
    this.saved = demo.saved ?? [];
    this.snap = { ...snap, statusFacts: snap.statusFacts ?? {} };
    const started = Date.now();
    const now = (): number => (home.now ?? started) + Date.now() - started;
    registerClaudeCommands(this.commands);
    registerHomeCommands(this.commands);
    const setCli = (installed: boolean, cliNote: Snapshot['cliNote']): void =>
      this.patch({ settings: deepMerge(this.snap.settings, { cli: { installed } }), cliNote });
    this.commands.register({ id: 'app.installCommand', title: 'App: Install the switchboard Command', category: 'App', runsIn: 'main', run: async () => setCli(true, { text: INSTALLED, undo: true }) });
    this.commands.register({ id: 'app.uninstallCommand', title: 'App: Uninstall the switchboard Command', category: 'App', runsIn: 'main', run: async () => setCli(false, undefined) });
    const setups = [...(models.setups ?? [])];
    const setupStates = [...setupFixture], cancelled = new Set<SetupId>();
    let setupNow: FakeSetup | undefined;
    const showSetup = (s: FakeSetup): void => {
      setupNow = s;
      const rows = s.rows.map(({ failWith: _, ...r }) => r);
      this.patch({ setup: { ...s, rows, updates: setupUpdates(rows) } });
    };
    const putRow = (row: FakeSetup['rows'][number]): void => {
      if (setupNow) showSetup({ ...setupNow, rows: setupNow.rows.map((r) => (r.id === row.id ? row : r)) });
    };
    const authBefore = snap.bedrockAuth; // what clearing the Bedrock key goes back to
    const sent = async (): Promise<SendResult> => sendResult;
    const nothing = async (): Promise<void> => {};
    /** What checkMachine finds, as Core does: connected closes the machine's ask. */
    const setMachine = (id: MachineId, state: MachineState): MachineState => {
      const machines = this.snap.machines.map((m) => (m.id === id ? { ...m, state } : m));
      const closed = (a: Snapshot['asks'][number]) => state === 'connected' && a.kind === 'machine' && a.machine === id && a.state === 'open';
      const asks = this.snap.asks.map((a) => (closed(a) ? { ...a, state: 'handled' as const, closedAt: now() } : a));
      this.snap = { ...this.snap, machines, asks };
      this.emitter.emit('snapshot', this.snap);
      return state;
    };
    let cancelSignIn: (() => void) | undefined;
    const awsSignIn = async (profile: string): Promise<void> => {
      this.patch({ awsSignIn: { profile, state: 'running', ...(aws.code && { code: aws.code }), page: true } });
      const ok = await new Promise<boolean>((res) => {
        const t = setTimeout(() => res(true), aws.ms ?? 800);
        cancelSignIn = () => (clearTimeout(t), res(false));
      });
      cancelSignIn = undefined;
      if (!ok) {
        this.patch({ awsSignIn: { profile, state: 'failed', error: 'Cancelled.' } });
        throw new Error('Cancelled.');
      }
      const out = this.snap.machines.filter((m) => m.state === 'signed-out');
      const states = out.map((m) => setMachine(m.id, checks[m.id] ?? 'connected'));
      const a = this.snap.bedrockAuth, classifier = a?.using === 'profile' && !!a.expired;
      this.patch({
        ...(classifier && { bedrockAuth: { using: 'profile' as const, profile: a.profile, fromClaude: a.fromClaude } }),
        awsSignIn: { profile, state: 'done', reconnected: out.filter((_, i) => states[i] === 'connected').map((m) => m.label), classifier }
      });
    };
    const close = (askId: string | undefined, state: 'answered' | 'handled', answerItemId?: string): void => {
      if (!askId || !home.closeOnAnswer) return;
      this.patch({ asks: this.snap.asks.map((a) => (a.id === askId && a.state === 'open' ? { ...a, state, closedAt: now(), ...(answerItemId && { answerItemId }) } : a)) });
    };
    const setSession = (id: string, p: Partial<Session>): void => this.patch({ sessions: this.snap.sessions.map((s) => (s.id === id ? { ...s, ...p } : s)) });
    /** `echo`: the sent text joins the thread as the user's, and the agent replies `echo` 1.5 s later. */
    const echoed = (id: string | null | undefined, text: string): string | undefined => {
      if (demo.echo === undefined || !id) return undefined;
      const t = now(), item: ThreadItem = { id: `sent-${t}`, sessionId: id, kind: 'user', ts: t, text, source: 'app' };
      (threads[id] ??= []).push(item);
      setSession(id, { lastActivity: t, status: 'busy', activity: { text: 'Thinking', ts: t } });
      setTimeout(() => {
        const r = now();
        threads[id]!.push({ id: `reply-${r}`, sessionId: id, kind: 'agent', ts: r, text: demo.echo! });
        setSession(id, { lastActivity: r, seenAt: r, status: 'idle', activity: undefined });
      }, 1500).unref();
      return item.id;
    };
    const raiseSeen = (id: string, ts: number): void =>
      this.patch({ sessions: this.snap.sessions.map((s) => (s.id === id ? { ...s, seenAt: Math.max(s.seenAt ?? s.lastActivity, ts) } : s)) });
    const repo = new Repo(openDb(':memory:'));
    for (const s of snap.sessions) repo.upsertSession(s);
    repo.addItems(Object.values(threads).flat());
    const sessions = () => this.snap.sessions;
    const runners = new Map(Object.entries(transcripts ?? {}).map(([m, t]) => [m, fakeRunner(m, t)]));
    const search = new Search({
      db: repo.db, repo, sessions, machines: () => this.snap.machines, runners, projectsDir: '',
      ...(transcripts && { transcripts: new TranscriptSearch({ repo, runners, projectsDir: '', sessions }) })
    });
    // Thread images: the real ImageStore reads each image from its session's transcript (a remote one has no runner).
    const images = new ImageStore(join(process.env.SWITCHBOARD_DATA_DIR || tmpdir(), 'images'));
    const imageAt = (itemId: string, index: number) => {
      const item = Object.values(threads).flat().find((i) => i.id === itemId), ref = item?.images?.[index];
      const s = this.snap.sessions.find((x) => x.id === item?.sessionId);
      return ref && s ? { ref, src: { machine: s.machine, transcriptPath: s.transcriptPath } } : null;
    };
    // MOCK: the real Summaries (prompt, trimming, cache) over the fixture's threads, with a fake model: it never calls one.
    let summarizing = '';
    const summaries = new Summaries({
      thread: (id) => (summarizing = id, { items: threads[id] ?? [], total: (threads[id] ?? []).filter((i) => i.kind === 'user' || i.kind === 'agent').length }),
      cfg: () => this.snap.settings.classifier,
      model: () => this.snap.settings.summary?.model,
      generate: async (_system, prompt) => {
        const canned = demo.summaries?.[summarizing]; // read before the wait: another summary may start during it
        await new Promise((r) => setTimeout(r, 300)); // long enough to see Summarizing…
        if (canned) return canned;
        const n = (prompt.match(/^(User|Agent): /gm) ?? []).length;
        return `**Doing**\n- FakeCore read ${n} messages\n\n**Done**\n- Nothing\n\n**Blocked or waiting on you**\n- Nothing\n\n**Next steps**\n- Nothing`;
      },
      now
    });
    const impl: CoreApi = {
      getSnapshot: async () => this.snap,
      summarize: (id, refresh) => summaries.summarize(id, refresh === true),
      image: async (itemId, index) => {
        const at = imageAt(itemId, index);
        return at ? images.preview(at.ref, at.src) : { ok: false, why: 'This image is no longer here' };
      },
      imageAction: async () => null,
      getThread: async (id, beforeId) => {
        const t = threads[id] ?? [], end = beforeId === undefined ? t.length : t.findIndex((i) => i.id === beforeId);
        return end < 0 ? [] : t.slice(Math.max(0, end - THREAD_PAGE), end);
      },
      getFeed: async (since) => {
        const gone = new Set(this.snap.sessions.filter((s) => s.trashedAt != null).map((s) => s.id));
        return (home.feed ?? []).filter((e) => e.item.ts >= since && !gone.has(e.item.sessionId)).sort((a, b) => b.item.ts - a.item.ts).slice(0, FEED_MAX);
      },
      markSeen: async (id, ts) => raiseSeen(id, ts),
      send: async (id, text, askId) => {
        if (sendResult.ok) close(askId, 'answered', echoed(id, text));
        if (sendResult.ok && askId) this.bumpPoints(); // a reply to an ask counts (spec 5.16)
        // A held result with a resend id waits in Snapshot.resends, as Core keeps it; tests patch it on from there.
        if (!sendResult.ok && sendResult.resend) {
          const p: Resend = { id: sendResult.resend, sessionId: id, text, ...(askId && { askId }), tries: 0, of: this.snap.settings.send?.autoResend ?? 1, state: 'waiting', detail: sendResult.detail };
          this.patch({ resends: [...(this.snap.resends ?? []).filter((x) => x.id !== p.id), p] });
        }
        return sendResult;
      },
      cancelResend: async (id) => {
        const p = this.snap.resends?.find((x) => x.id === id);
        this.patch({ resends: (this.snap.resends ?? []).filter((x) => x !== p) });
        return p?.text ?? null;
      },
      sendAgain: async (id) => {
        this.patch({ resends: (this.snap.resends ?? []).filter((x) => x.id !== id) });
        return { ok: true, receipt: 'Typed by FakeCore' };
      },
      answerOption: async (askId, i) => {
        const a = this.snap.asks.find((x) => x.id === askId);
        if (sendResult.ok) close(askId, 'answered', a && echoed(a.sessionId, a.options[i] ?? ''));
        if (sendResult.ok) this.bumpPoints(); // an option pressed counts (spec 5.16)
        return sendResult;
      },
      askStatus: async (id, opts = {}): Promise<AskStatusResult> => {
        const s = this.snap.sessions.find((x) => x.id === id);
        if (!s) return { asked: false, held: 'blocked', detail: `There's no agent ${id}.` };
        const m = this.snap.machines.find((x) => x.id === s.machine);
        const why = blockedWhy(s, m, this.snap.asks);
        if (why) return { asked: false, held: 'blocked', detail: why };
        const { prompt, reuseWithinMin } = this.snap.settings.status ?? DEFAULT_SETTINGS.status; // older fixtures have none
        if (home.askDelayMs) await new Promise((r) => setTimeout(r, home.askDelayMs));
        const t = now(), f = this.snap.statusFacts[id], fresh = opts.fresh === true, busy = s.status === 'busy';
        const queued = queuedAsk(this.snap.resends, id);
        if (!fresh || queued) {
          const c = statusChoice(f, s, m, t, reuseWithinMin, queued);
          if (c.kind !== 'ask') return shownResult(s.name, c, t, reuseWithinMin, busy);
        }
        const sr = home.askHeld?.[id] ?? sendResult;
        if (!sr.ok) return { asked: false, held: sr.held, detail: sr.detail };
        const receipt = statusReceipt({ at: t, target: paneName(s), remote: s.machine !== 'local', busy, fresh, note: freshNoteFor(s.name, f, s, m, fresh) });
        (threads[id] ??= []).push(
          { id: `status-${t}`, sessionId: id, kind: 'user', ts: t, text: promptToSend(prompt), source: 'app', mark: 'status' },
          { id: `receipt-${t}`, sessionId: id, kind: 'receipt', ts: t, text: receipt }
        );
        this.patch({ statusFacts: { ...this.snap.statusFacts, [id]: { ...(f ?? { since: 0 }), pending: { ts: t } } } });
        return { asked: true, receipt, ...(opts.waitMs && { reply: null }) };
      },
      showAgentMenu: async () => {}, // recorded, like every call; no native menu pops in a test
      launch: sent,
      relayNotes: sent,
      relaunchForReview: sent,
      markHandled: async (id) => close(id, 'handled'),
      reopen: nothing,
      toggleTodo: async (itemId) => {
        const t = this.snap.todos.find((x) => x.itemId === itemId);
        const item = Object.values(threads).flat().find((i) => i.id === itemId);
        if (t?.done) this.setTodos(this.snap.todos.map((x) => (x === t ? { ...x, done: false } : x)));
        else if (t) this.setTodos(this.snap.todos.filter((x) => x !== t));
        else if (item) this.setTodos([...this.snap.todos, { itemId, sessionId: item.sessionId, done: false, createdAt: now(), text: item.text }]);
      },
      setTodoDone: async (itemId, done) => this.setTodos(this.snap.todos.map((x) => (x.itemId === itemId ? { ...x, done } : x))),
      saveAnswer: async (askId) => {
        const a = this.snap.asks.find((x) => x.id === askId);
        const answer = Object.values(threads).flat().find((i) => i.id === a?.answerItemId);
        if (!a || !answer) throw new Error('not answered');
        const sessionName = this.snap.sessions.find((x) => x.id === a.sessionId)?.name ?? a.machine;
        this.saved = [...this.saved.filter((x) => x.id !== askId), { id: askId, askId, question: a.question, answer: answer.text, sessionName, savedAt: now() }];
        this.emitter.emit('snapshot', this.snap);
      },
      recordBadge: async (id, scope) => {
        if (BADGES[id]?.for !== 'regular') throw new Error(`Not a regular's badge: ${id}`);
        if (!/^regular:[a-z0-9-]+:[a-z0-9-]+$/.test(scope)) throw new Error(`Bad scope: ${scope}`);
        if (!this.pointsBadges.some((b) => b.id === id && b.scope === scope)) this.pointsBadges.push({ id, scope, earnedAt: now() });
        this.pushPoints();
      },
      resetPoints: async () => {
        this.pointsResponses = 0;
        this.pointsBadges = [];
        this.pushPoints();
      },
      setMuted: async (id, muted) => {
        const sessions = this.snap.sessions.map((s) => (s.id === id ? { ...s, muted } : s));
        this.snap = { ...this.snap, sessions };
        this.emitter.emit('snapshot', this.snap);
      },
      trashSession: async (id) => {
        const asks = this.snap.asks.map((a) => (a.sessionId === id && a.state === 'open' ? { ...a, state: 'handled' as const, closedAt: now() } : a));
        this.patch({ asks, sessions: this.snap.sessions.map((s) => (s.id === id ? { ...s, trashedAt: now() } : s)) });
      },
      archiveSession: async (id) => this.patch({ sessions: this.snap.sessions.map((s) => (s.id === id ? { ...s, archivedAt: now() } : s)) }),
      restoreSession: async (id) => this.patch({ sessions: this.snap.sessions.map((s) => (s.id === id ? { ...s, trashedAt: null, archivedAt: null } : s)) }),
      setViewing: async (id) => {
        if (id) raiseSeen(id, now());
      },
      checkForUpdates: nothing,
      installUpdate: nothing,
      ...hooks,
      endReview: nothing,
      signIn: async (id, mode) => {
        if (mode === 'run') await awsSignIn(this.snap.machines.find((m) => m.id === id)?.awsProfile ?? 'default');
      },
      bedrockSignIn: async (mode) => {
        const a = this.snap.bedrockAuth;
        if (mode === 'run' && a?.using === 'profile') await awsSignIn(a.profile);
      },
      signInPage: async (what) => {
        if (what === 'cancel') cancelSignIn?.();
      },
      awsPlan: async (target) => {
        const own = 'machine' in target ? (this.snap.machines.find((m) => m.id === target.machine)?.awsProfile ?? 'default') : null;
        const b = this.snap.bedrockAuth, profile = own ?? (b?.using === 'profile' ? b.profile : null);
        return aws.plans?.['machine' in target ? target.machine : 'bedrock'] ?? { profile, cli: true, exists: true, session: null, covers: [] }; // all set up, unless the fixture says
      },
      checkMachine: async (id) => setMachine(id, checks[id] ?? this.snap.machines.find((m) => m.id === id)?.state ?? 'unreachable'),
      focusTerminal: nothing,
      checkModels: async () => {
        const next = setups.shift();
        if (next) this.patch({ modelSetup: next });
      },
      openOllama: nothing,
      searchModels: async (q) => (models.hfModels ?? []).filter((m) => m.id.toLowerCase().includes(q.toLowerCase())),
      modelQuants: async (id) => models.quants?.[id] ?? [],
      pullModel: async (model) => {
        const setup = this.snap.modelSetup ?? { state: 'no-model' as const, models: [] };
        this.patch({ modelSetup: { ...setup, pull: { model, done: 1_200_000_000, total: 2_400_000_000 } } });
        await new Promise((r) => setTimeout(r, 300));
        const settings = deepMerge(this.snap.settings, { classifier: { model } });
        this.patch({ settings, classifierStatus: 'model', modelSetup: { state: 'ready', models: [...setup.models, model] } });
      },
      cancelPull: nothing,
      setupCheck: async () => {
        const next = setupStates.shift();
        if (next) showSetup(next);
      },
      setupAct: async (id) => {
        const row = setupNow?.rows.find((r) => r.id === id);
        if (!row?.action || row.state === 'busy') return;
        cancelled.delete(id);
        for (const done of [0, 50, 100]) {
          if (cancelled.has(id)) return putRow(row);
          putRow({ ...row, state: 'busy', progress: { done, total: 100, step: done < 100 ? 'download' : 'install' } });
          await new Promise((r) => setTimeout(r, 200));
        }
        if (cancelled.has(id)) return putRow(row);
        if (row.failWith) {
          putRow({ ...row, state: 'failed', error: row.failWith });
          throw new Error(row.failWith);
        }
        const { progress: _, error: __, latest, action: ___, note: ____, code: _____, ...rest } = row;
        const version = latest ?? row.version;
        putRow({ ...rest, state: 'done', ...(version && { version }) });
      },
      setupCancel: async (id) => void cancelled.add(id),
      // Like Core's: the Snapshot says which keys are saved, never the keys. A saved Bedrock key is what it signs in with.
      setSecret: async (name, value) => {
        if (!value.trim()) throw new Error('Paste the key first.');
        const secrets = { bedrock: false, gateway: false, ...this.snap.secrets, [name]: true };
        this.patch({ secrets, ...(name === 'bedrock' && { bedrockAuth: { using: 'key' as const } }) });
      },
      clearSecret: async (name) => {
        const secrets = { bedrock: false, gateway: false, ...this.snap.secrets, [name]: false };
        this.patch({ secrets, ...(name === 'bedrock' && { bedrockAuth: authBefore?.using === 'key' ? { using: 'none' as const } : authBefore }) });
      },
      listCommands: async () => this.commands.list(),
      executeCommand: (id, args) => this.commands.execute(id, argsOf(args), { kind: 'ui' }, this.snap.settings),
      getKeybindings: async () => this.keybindings,
      readConfigFile: async (which) => {
        if (which === 'keybindings') return { text: JSON.stringify(this.keybindings.slice(DEFAULT_KEYBINDINGS.length), null, 2) + '\n', hash: null, schema: keybindingsJsonSchema(this.commands.list()) };
        const changed = Object.fromEntries(Object.entries(toFlat(this.snap.settings)).filter(([id, v]) => !isDeepStrictEqual(v, BUILTIN_SETTINGS.find((s) => s.id === id)?.default)));
        return { text: this.settingsText ?? JSON.stringify(changed, null, 2) + '\n', hash: null, schema: settingsJsonSchema(BUILTIN_SETTINGS) }; // never a conflict here
      },
      writeConfigFile: async (which, text) => {
        const err = configTextError(which, text);
        if (err) throw new Error(err);
        const value = parseJsonc(text).value ?? (which === 'keybindings' ? [] : {});
        if (which === 'keybindings') this.keybindings = [...DEFAULT_KEYBINDINGS, ...(value as Keybinding[])];
        else {
          this.settingsText = text;
          this.snap = { ...this.snap, settings: deepMerge(fromFlat(value as Record<string, unknown>, BUILTIN_SETTINGS).settings, appState(this.snap.settings)) };
        }
        this.emitter.emit('snapshot', this.snap);
        return 'fake';
      },
      addKeybinding: async (b) => {
        this.keybindings = [...this.keybindings, b];
        this.emitter.emit('snapshot', this.snap);
      },
      searchSaved: async (q) =>
        this.saved.filter((x) => `${x.question} ${x.answer} ${x.sessionName}`.toLowerCase().includes(q.toLowerCase())),
      listFolders: async (_machine, path) => folders[path] ?? [],
      listClaudeSettingsFiles: async () => settingsFileNames(claudeFiles).map((n) => `/fake/.claude/${n}`),
      listMentions: async () => FAKE_MENTIONS,
      reviewUrl: async (id) => this.snap.reviews.find((r) => r.id === id)?.url ?? '',
      previewLaunch: async (form) => launchPreview(form),
      updateSettings: async (patch) => {
        this.settingsText = null;
        const settings = deepMerge(this.snap.settings, patch);
        const machines = this.snap.machines.map((m) => (m.id === 'local' ? m : { ...m, enabled: settings.hosts[m.id] ?? m.enabled }));
        const n = patch.cli?.shortName, what = typeof n === 'string' ? cliConflicts[n] : undefined;
        const cli = patch.cli && 'shortName' in patch.cli ? { cliNote: what ? { text: `\`${n}\` is already ${what}`, undo: false } : undefined } : {};
        this.snap = { ...this.snap, settings, machines, ...cli, ...(patch.classifier?.provider && { classifierAuto: undefined }) }; // a choice, as Core: no longer automatic
        if (patch.beta && 'cafePoints' in patch.beta) this.pushPoints(); // as Core: points leave the Snapshot while off (5.16)
        else this.emitter.emit('snapshot', this.snap);
      },
      onSnapshot: (cb) => {
        this.emitter.on('snapshot', cb);
        return () => this.emitter.off('snapshot', cb);
      },
      search: async (id, q, f) => search.run(id, q, f),
      cancelSearch: async (id) => search.cancel(id),
      getAround: async (sid, itemId) => search.around(sid, itemId),
      onSearchEvent: (cb) => search.on('event', cb)
    };
    const recorded = { ...impl };
    for (const k of Object.keys(impl) as (keyof CoreApi)[]) {
      if (k === 'onSnapshot' || k === 'onSearchEvent') continue;
      const f = impl[k] as (...a: unknown[]) => unknown;
      (recorded as Record<string, unknown>)[k] = (...args: unknown[]) => {
        this.calls.push({ method: k, args });
        return f(...args);
      };
    }
    this.api = recorded;
    // Core's points while beta.cafePoints is on (T4.8), unless the fixture brings its own
    if (!this.snap.points) this.pushPoints();
  }

  on(ev: 'notify', cb: (n: NotifyRequest) => void): void;
  on(ev: 'retitle', cb: (r: Retitle) => void): void;
  on(ev: 'navigate', cb: (n: { sessionId: string }) => void): void;
  on(ev: 'runCommand', cb: (c: RunCommand) => void): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on(ev: any, cb: any): void {
    this.emitter.on(ev, cb);
  }

  /** Replaces parts of the Snapshot and pushes it (Core's changes, and the e2e channel inbox:__patch). */
  patch(p: Partial<Snapshot>): void {
    const was = new Map(this.snap.sessions.map((s) => [s.id, s]));
    const woke = (s: Session) => { const o = was.get(s.id); return o?.archivedAt != null && s.archivedAt != null && wokeUp(o, s) ? { ...s, archivedAt: null } : s; };
    this.snap = { ...this.snap, ...p, ...(p.sessions && { sessions: p.sessions.map(woke) }) };
    this.emitter.emit('snapshot', this.snap);
  }

  /** Counts one real response, earns any "you" badge it crosses, and pushes the points (spec 5.16). */
  private bumpPoints(): void {
    if (!this.snap.settings.beta?.cafePoints) return;
    this.pointsResponses++;
    const have = new Set(this.pointsBadges.filter((b) => BADGES[b.id].for === 'you').map((b) => b.id));
    const days = this.pointsResponses ? [{ day: localDay(Date.now()), responses: this.pointsResponses, quick: 0, raised: 0, longestWaitMs: 0 }] : [];
    for (const id of yourBadgesDue(days, this.pointsResponses, have, Date.now())) this.pointsBadges.push({ id, scope: 'you', earnedAt: Date.now() });
    this.pushPoints();
  }

  /** Rebuilds Snapshot.points from the tally and pushes it; off → nothing (spec 5.16). */
  private pushPoints(): void {
    const { points: _, ...rest } = this.snap;
    if (this.snap.settings.beta?.cafePoints) {
      const xp = this.pointsResponses * XP_PER_RESPONSE, level = levelFor(xp);
      const points: PointsSummary = {
        today: { responses: this.pointsResponses, quick: 0 },
        xp, level,
        toNext: { have: xp, need: levelStart(level + 1) }, // "320 of 500 to level 5" (5.16)
        last7: last7Days([{ day: localDay(Date.now()), responses: this.pointsResponses, quick: 0 }], Date.now()),
        badges: this.pointsBadges,
        bySession: {}
      };
      this.snap = { ...rest, points };
    } else this.snap = rest;
    this.emitter.emit('snapshot', this.snap);
  }

  private setTodos(todos: Todo[]): void {
    this.snap = { ...this.snap, todos };
    this.emitter.emit('snapshot', this.snap);
  }

  emitNotify(n: NotifyRequest): void {
    this.emitter.emit('notify', n);
  }

  emitRetitle(r: Retitle): void {
    this.emitter.emit('retitle', r);
  }

  emitNavigate(sessionId: string): void {
    this.emitter.emit('navigate', { sessionId });
  }

  static fromFile(json: string, hooks?: HookSetup): FakeCore {
    type Fixture = Omit<Snapshot, 'setup'> & {
      setup?: FakeSetup[];
      threads?: Record<string, ThreadItem[]>;
      sendResult?: SendResult;
      folders?: Record<string, string[]>;
      checks?: Record<MachineId, MachineState>;
      setups?: ModelSetup[];
      hfModels?: HfModel[];
      quants?: Record<string, string[]>;
      claudeFiles?: string[];
      feed?: FeedEntry[];
      closeOnAnswer?: boolean;
      now?: number;
      askHeld?: Record<string, SendResult>;
      askDelayMs?: number;
      cliConflicts?: Record<string, string>;
      search?: { transcripts?: Record<MachineId, TranscriptLines> };
      awsPlans?: Record<string, AwsPlan>;
      awsCode?: string;
      awsSignInMs?: number;
      saved?: SavedAnswer[];
      summaries?: Record<string, string>;
      echo?: string;
    };
    const { threads, sendResult, folders, checks, setups, hfModels, quants, claudeFiles, feed, closeOnAnswer, now, askHeld, askDelayMs, cliConflicts, search, setup, awsPlans, awsCode, awsSignInMs, saved, summaries, echo, ...snap } = JSON.parse(json) as Fixture;
    return new FakeCore({ ...snap, configProblems: snap.configProblems ?? [] }, threads, sendResult, folders, hooks, checks, { setups, hfModels, quants }, claudeFiles, { feed, closeOnAnswer, now, askHeld, askDelayMs }, cliConflicts, search?.transcripts, setup, { plans: awsPlans, code: awsCode, ms: awsSignInMs }, { saved, summaries, echo });
  }
}
