import { EventEmitter } from 'node:events';
import type { BrowserWindow, Menu, MenuItemConstructorOptions } from 'electron';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import type {
  Ask,
  AwsPlan,
  AwsSignIn,
  AskKind,
  CommandRunner,
  HookMessage,
  ImageUpload,
  Machine,
  MachineId,
  MachineState,
  NotifyEvent,
  SendResult,
  Session,
  Settings,
  Snapshot,
  ThreadItem
} from '../shared/types';
import { THREAD_PAGE, type CoreApi } from '../shared/ipc';
import type { RunCommand } from '../shared/commands';
import { agentMenu, notifyMenu } from './menu';
import { rulesTitle, type TitleInput, type TitleResult } from './notify/titles';
import { argsOf, CommandRegistry } from './commands/registry';
import { registerClaudeCommands } from './commands/claude';
import { registerHomeCommands } from './commands/home';
import { ensureInstalled, INSTALLED, ShellSlow, uninstall } from './cli/install';
import { deepMerge, type Repo } from './store/repo';
import { pointsStore, type PointsStore } from './store/points';
import { checkRegularBadge, last7Days, levelFor, levelStart, localDay, XP_PER_RESPONSE, yourBadgesDue, type BadgeId, type PointsSummary } from '../shared/points';
import { ITEMS_MAX, Summaries, type SummaryDeps } from './summary';
import type { SettingsStore } from './config/settings-store';
import { addBinding, DEFAULT_KEYBINDINGS, loadKeybindings } from './config/keybindings';
import { configTextError, keybindingsJsonSchema, settingsJsonSchema } from './config/schema';
import { hashText, writeSettingsFile } from './claude-settings/write';
import type { Sender } from './send/sender';
import { Resends } from './send/resend';
import { splitQuestion, type AskDetector, type DetectorEvent } from './asks/detector';
import { outcomeText } from '../shared/outcome';
import { answerFromApp, closeFailures, closeOnToolResult, closeOnUserMessage, fromHistory, markHandled, reopen, STALE_MS } from './asks/lifecycle';
import { isStatusRequest } from './asks/rules';
import { nextItems, parseLine, extractAgentName, type TranscriptEntry } from './transcript/parse';
import { importAll } from './transcript/import';
import { pruneRetention } from './store/retention';
import { canType, classifyScreen, inputDraft, type ScreenState } from './send/screen';
import { dueReminders } from './notify/reminders';
import { focusCommands } from './notify/focus';
import { appInstalled, herdrAttachArgv, openWindowCommand, pickApp, tmuxAttachArgv } from './notify/terminal';
import { launchPreview } from './launch/command';
import { listFolders } from './launch/folders';
import { MentionCache } from './mentions/scan';
import { settingsFileNames } from './launch/settings-files';
import { Launcher } from './launch/launcher';
import { Registry, type CatchUp, type LiveSession } from './sessions/registry';
import { checkHistory, historyGoneNow } from './sessions/history';
import { finalSlug } from './exec/quote';
import type { HookSetup } from './hooks/install-flow';
import { MachineMonitor, signInCommand } from './machines/machine';
import { checkProfile, profiles as awsProfiles, ssoLogin, ssoSession } from './aws/cli';
import { SshRunner } from './exec/ssh';
import type { SshHost } from './machines/sshconfig';
import { pageTitle, Reviews } from './lavish/reviews';
import { openTunnel } from './machines/tunnel';
import { composeMessage, copyToRemote, saveAttachments } from './send/attachments';
import type { LocalModels } from './models/setup';
import type { Setup } from './setup/checklist';
import type { Secrets } from './config/secrets';
import { withProvider, type AutoPick } from './asks/auto-provider';
import { Search } from './search';
import { TranscriptSearch } from './search/transcripts';
import { EXT, ImageStore, joinSourceLine, READ_MAX, type ImageMime, type ImageSource } from './transcript/images';
import { StatusWatch } from './status/facts';
import { blockedWhy, freshNoteFor, paneName, promptToSend, queuedAsk, shownResult, statusChoice, statusReceipt, wokeUp, type AskStatusResult, type StatusFacts, type StatusUpdateRef } from '../shared/status';
import { readTeams, parentIds, agentNameIn, type Team } from './teams';

export interface NotifyRequest {
  event: NotifyEvent;
  sessionId: string | null;
  askId: string | null;
  /** The session's name (or the machine's label): what Reply and Open go by. */
  title: string;
  /** The panel's title (notification rules spec 2): the model's, or the rules'. Unset, the panel builds one from the event. */
  heading?: string;
  subtitle?: string;
  /** Set when the model's title may still come, as a `retitle` under this ref. */
  ref?: string;
  body: string;
  options: string[];
}

/** A late title for a panel already up (notification rules spec 2). */
export interface Retitle {
  ref: string;
  heading: string;
  subtitle?: string;
}

/** How long a notification waits for the model's title before it shows the rules' one. */
export const TITLE_WAIT_MS = 1000;
/** A turn that ends with the same words as the session's last Finished within this long gets no new one (a looping agent). */
export const FINISHED_REPEAT_MS = 5 * 60_000;
/** The most of a message a panel's body carries (it shows three lines). */
const BODY_MAX = 600;
/** Mid-turn: busy, or paused on the user (the poll's "waiting", which reads as idle). */
const inTurn = (s: Session): boolean => s.status === 'busy' || s.waitingFor !== undefined;

export interface CoreDeps {
  repo: Repo;
  /** Preferences, from settings.json (spec 5.4); the repo keeps only app state. */
  settings: SettingsStore;
  runners: Map<MachineId, CommandRunner>;
  sender: Sender;
  detector: AskDetector;
  /** `warm`: loads a local model in the background (asks/classifier.ts); once per setup, so it's called freely. */
  /** `generate`: free text from the same model (a thread's summary); left out, Summarize says there's no model client. */
  classifier: { status(): Snapshot['classifierStatus']; model?(): string | null; auth?(): Snapshot['bedrockAuth']; warm?(): void; reset?(): void; generate?: SummaryDeps['generate'] };
  /** API keys (spec 6.4.1), kept with safeStorage; main passes them, tests may leave them out (none can be saved). */
  secrets?: Pick<Secrets, 'set' | 'clear' | 'list'>;
  /** The provider in force while settings.json names none (spec 6.4.1), and why; tests may leave it out. */
  classifierAuto?: () => AutoPick | undefined;
  /** Notification titles from the model (notification rules spec 2); left out, the rules' titles. */
  titles?: (i: TitleInput) => Promise<TitleResult | null>;
  pollMs: number;
  /** How often each session's screen is read (default 5 s); tests shorten it. */
  screenMs?: number;
  now(): number;
  projectsDir: string;
  /** Installing Switchboard's hook in Claude's settings.json, and the other notification hooks; main passes it, tests may leave it out. */
  hookSetup?: HookSetup;
  /** Retry delays for an offline remote machine (spec 6.8); tests shorten them. */
  backoffMs?: number[];
  /** Where images sent with replies are saved (spec 6.5); tests that send none may leave it out. */
  attachmentsDir?: string;
  /** A review page's <title>, locally or through its tunnel (default: fetched); tests pass a fake so no real Lavish server is read. */
  pageTitle?: (url: string) => Promise<string | null>;
  /** Every remote host from ~/.ssh/config and whether it's on when Settings don't say (spec 6.8); `connect` makes its runner. */
  hosts?: SshHost[];
  connect?: (host: MachineId) => CommandRunner;
  /** Puts text on the clipboard: signIn(machine, 'copy'). */
  copy?: (text: string) => void;
  /** `aws sso login` (aws spec 2); tests pass a fake, so the real CLI never runs. */
  ssoLogin?: typeof ssoLogin;
  /** Opens a URL in the browser (the sign-in page again); left out, nothing opens. */
  openUrl?: (url: string) => void;
  /** The app's version for the title bar; tests may leave it out. */
  version?: string;
  /** The packaged app's updater (spec 6.12); absent in dev runs and tests, which never check. */
  updates?: Updates;
  /** The local model's setup (spec 6.4.1); main passes it, tests may leave it out (no setup card). */
  models?: LocalModels;
  /** The Setup checklist (setup spec 3.8); left out, the snapshot has none and its calls do nothing. */
  setup?: Pick<Setup, 'onChange' | 'view' | 'check' | 'act' | 'cancel'>;
  /** keybindings.json (spec 5.4); left out, only the defaults apply and none can be added. */
  keybindingsFile?: string;
  /** Where All settings' JSON saves back the files up (<backups>/switchboard/); left out, beside the files. */
  backupsDir?: string;
  /** ~/.claude, whose settings*.json names the New session form offers (spec 6.10); left out, it offers none. */
  claudeDir?: string;
  /** Installing the `switchboard` command (spec 5.5): the running bundle (null outside one), bin folders and shell. */
  /** whatIs: tests pass a lookup in place of the login shell. */
  cli?: { bundle: string | null; binDirs: string[]; shell: string; whatIs?: (name: string) => Promise<string | null> };
  /** How long after a login shell too slow to answer the command is checked again, the last repeating; tests pass short ones. */
  cliRetryMs?: number[];
  /** Whether iTerm or Ghostty is installed, for terminal.app auto; tests pass their own. */
  appInstalled?: (app: 'iterm' | 'ghostty') => boolean;
  /** The agent menu's native side (ask-for-status spec 5.5): the window it pops in, and Menu.buildFromTemplate; left out, none pops. */
  menu?: { window(): BrowserWindow | null; build(template: MenuItemConstructorOptions[]): Pick<Menu, 'popup'> };
  /** The image cache (thread images), <data>/images; left out, a folder in the system temp folder. */
  imagesDir?: string;
  /** The image preview's native side: the clipboard, the save panel and Finder; left out, those say they can't. */
  imageIo?: {
    copy(buf: Buffer): Promise<boolean>;
    /** False when cancelled. */
    save(name: string, buf: Buffer): Promise<boolean>;
    reveal(file: string): void;
  };
}

/** What Core needs of the Updater (src/main/update/updater.ts). */
export interface Updates {
  state(): Pick<Snapshot, 'update' | 'updateProblem'>;
  onChange(cb: () => void): void;
  check(): Promise<void>;
  install(when: 'now' | 'quit' | 'later'): void;
}

const SCREEN_MS = 5_000;
/** The title of Bedrock's expired AWS sign-in notification (aws spec 3.4); its Open goes to Model settings. */
export const BEDROCK_SIGNIN_TITLE = 'Ask detection';
const MODELS_MS = 30_000; // Ollama quitting shows within this; the setup card also checks every 5 s while it shows
const CHECK_MS = 5_000;
// A login shell too slow to answer the command check is asked again after these, the last repeating.
const CLI_RETRY_MS = [60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000];
const CLI_SLOW = 'Your shell was too slow to answer, so Switchboard will check the switchboard command again soon.';
const SENT_MAX = 20;
const QUIET_MS = 5 * 60_000; // a catch-up item older than this is shown but not announced (Ruling 21)
const DAY_MS = 86_400_000;
const RECHECK_MAX = 200; // imported messages sent to the model after the first launch (Ruling 33)
const RECHECK_AT_ONCE = 2;
const BACKOFF_MS = [5_000, 15_000, 60_000, 300_000];
const MAX_IMAGES = 5;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MACHINE_PROBLEM: Partial<Record<Machine['state'], (m: Machine) => string>> = {
  unreachable: () => 'No answer. The instance may be stopped.',
  'signed-out': (m) => `AWS sign-in${m.awsProfile ? ` for profile ${m.awsProfile}` : ''} expired.`
};
const SIGNED_OUT_ASK = 'AWS sign-in expired. Sign in so the app can read and reply to sessions there again.'; // prototype marker 3
const SIGNIN_MS = 300_000; // the browser sign-in waits on the user
const KEY_KINDS: AskKind[] = ['question-prompt', 'permission', 'trust']; // answered with key presses
const QUICK_MS = 60_000; // a response within this of the ask's `since` is "quick" (spec 5.16)
/** Each local day that [since, until] touches, with the ms of the span that fell in it: so a wait is charged to the days it spanned (spec 5.16). */
function daysSpanned(since: number, until: number): [string, number][] {
  if (until <= since) return [];
  const out: [string, number][] = [];
  const d = new Date(since);
  d.setHours(0, 0, 0, 0);
  for (let start = d.getTime(); start < until; ) {
    const n = new Date(start);
    n.setDate(n.getDate() + 1); // local midnight of the next day (DST-safe)
    n.setHours(0, 0, 0, 0);
    const next = n.getTime();
    out.push([localDay(start), Math.min(until, next) - Math.max(since, start)]);
    start = next;
  }
  return out;
}
const held = (detail: string): SendResult => ({ ok: false, held: 'error', detail });
/** A message typed from the app, matched to its transcript echo; `status`: Ask for status's prompt. */
type Sent = { text: string; askId?: string; status?: boolean };
const BEHIND: SendResult = { ok: false, held: 'not-ready', detail: 'An earlier message is still waiting to be sent' };

/**
 * `asks` with no options for any question of a multi-question AskUserQuestion (one ask per question,
 * same item, among `all`): the terminal shows them one at a time, so a quick answer could pick in the
 * wrong one. The user opens the session instead (final review C2).
 */
function noQuickAnswers(asks: Ask[], all: Ask[]): Ask[] {
  const seen = new Map<string, string>(), multi = new Set<string>(); // itemId -> an ask id
  for (const a of all) {
    if (a.kind !== 'question-prompt' || a.itemId === null) continue;
    if ((seen.get(a.itemId) ?? a.id) !== a.id) multi.add(a.itemId);
    seen.set(a.itemId, a.id);
  }
  return asks.map((a) => (a.kind === 'question-prompt' && a.itemId !== null && multi.has(a.itemId) ? { ...a, options: [] } : a));
}
const notYet = (what: string) => async (): Promise<never> => {
  throw new Error(`${what} is not built yet`);
};

/**
 * Wires discovery, transcripts, asks, sending and notifications together (spec 6.2-6.5, 6.9).
 * Thread items are stored as soon as a line is read; detector events then run in order per session,
 * and a model call never holds up the thread or later events (Ruling 16).
 */
export class Core {
  readonly api: CoreApi;
  /** Every command; Core emits 'runCommand' for the ones that run in the window. */
  readonly commands: CommandRegistry = new CommandRegistry((c) => this.emitter.emit('runCommand', c));
  /** One per remote machine; main passes them to installWakeHandler (Ruling 5). */
  readonly monitors: MachineMonitor[] = [];
  private readonly search: Search;
  private sessions = new Map<string, Session>();
  private machines = new Map<MachineId, Machine>();
  private registries = new Map<MachineId, Registry>();
  private reviews = new Map<MachineId, Reviews>();
  private reviewPoll: Promise<void> = Promise.resolve();
  private queues = new Map<string, Promise<void>>();
  private toolRuns = new Map<string, TranscriptEntry[]>();
  private prompts = new Map<string, string>(); // AskUserQuestion tool use id -> the entry its asks came from
  private caughtUp = new Map<string, number>(); // ask id -> when a catch-up read stored it without notifying
  private appSent = new Map<string, Sent[]>();
  private wantUpdate = new Set<string>();
  /** Each session's status facts (ask-for-status spec 5.3), in memory. */
  private readonly statusWatch = new StatusWatch();
  private readonly images: ImageStore;
  /** The status request whose reply wantUpdate waits for, per session: the update's `asked`. */
  private asking = new Map<string, NonNullable<StatusUpdateRef['asked']>>();
  /**
   * Status prompts held in the resend queue, by resend id, kept while they are on its list. `pending` from their ask
   * (`at`) until typed; given up, cancelled or dropped, the pending record goes back to `before`. `receipt` is written
   * when the queue (or Send again) types it; `typing` while the queue types it.
   */
  private queuedAsks = new Map<string, { sessionId: string; at: number; before: StatusFacts['pending']; receipt: (r: string) => string; pending: boolean; typing?: boolean }>();
  /** askStatus calls waiting for the session's next update (`waitMs`). */
  private replies = new Map<string, Set<(r: StatusUpdateRef | null) => void>>();
  /** When the Stop hook said the turn ended, until a newer transcript item is read: a busy poll till then is stale (setStatus). */
  private stoppedAt = new Map<string, number>();
  /** Sessions whose update was read while they already looked idle: idleAt waits for the hook, a busy-to-idle, or an idle poll. */
  private idleAfterReply = new Set<string>();
  /** Sessions whose turn ended, with the item marked turn-end (null: none); a late agent line takes the mark (Review Focus 2). */
  private turnEnd = new Map<string, string | null>();
  /** Each session's last Finished: its words, the last agent item read then, and when. */
  private finished = new Map<string, { text: string; item: string | null; at: number }>();
  /** Each session's latest agent or tools item, for the Snapshot. */
  private activity = new Map<string, { text: string; ts: number }>();
  /** Each session whose transcript was deleted: when that happened (5.4). */
  private historyGone = new Map<string, number>();
  private reminded = new Map<string, number[]>();
  private hooks = new Map<string, HookMessage>(); // the last hook message per session: where its terminal is
  private screening = new Set<string>();
  /** When each session was last seen not busy, for closing hook-made asks (F5 item 3). */
  private notBusyAt = new Map<string, number>();
  private recheck = new Set<string>();
  /** Imported messages still to send to the model, newest first (Ruling 33); they wait while there is no model. */
  private imported: ThreadItem[] = [];
  private checking = false;
  private timers = new Map<string, NodeJS.Timeout>();
  private emitter = new EventEmitter();
  private viewing: string | null = null;
  private running = false;
  /** The Café's points store (spec 5.16): daily tallies, session activity, badges. */
  private readonly points: PointsStore;
  /** The local day the open asks' waits were last charged for (the midnight pass runs once per day roll). */
  private pointsDay = '';
  private dirty = false;
  private sent = ''; // the last Snapshot pushed, as JSON: an unchanged one isn't pushed again
  private importing: Snapshot['importing'];
  private modelCheck: Promise<void> = Promise.resolve();
  /** The AWS sign-in running (aws spec 3.3), its page (never in a Snapshot), and the last one's state. */
  private aws: { profile: string; run: Promise<void>; ac: AbortController } | null = null;
  private awsPage: string | undefined;
  private awsState: AwsSignIn | undefined;
  private launched = new Map<string, { machine: MachineId; name: string; until: number }>(); // recently launched sessions for auto-open
  private told = new Map<MachineId, Set<MachineState>>(); // the problems notified in each machine's current outage
  private kicks = new Map<MachineId, () => Promise<void>>(); // runs a remote machine's loop now
  private gaps = new Map<string, { n: number; ts: number }>(); // session -> messages read so far in a catch-up after an outage
  private keys: ReturnType<typeof loadKeybindings> = { bindings: DEFAULT_KEYBINDINGS, problems: [] };
  private cliNote: Snapshot['cliNote'];
  private cliSlow = 0; // checks in a row the login shell was too slow for
  private cliShort: string | undefined; // the short name the last install check saw
  private cliInstalled: boolean | undefined; // cli.installed as the last install check (or removal) saw it
  private applied: Settings; // the settings settingsChanged last applied
  private cliRun: Promise<unknown> = Promise.resolve(); // one install check at a time
  /** Claude Code agent teams cache (spec 5.14): read on mtime change. */
  private teamsCache = new Map<string, { mtimeMs: number; team: Team | null }>();
  /** First agent name seen per session (spec 5.14), for matching team members. */
  private agentNames = new Map<string, string>();
  /** Sessions whose transcript head learnAgentNames has read this run. */
  private namesTried = new Set<string>();
  /** Child session id -> parent session id from teams (spec 5.14). */
  private parentIdsMap = new Map<string, string>();
  /** Last time teams were scanned (spec 5.14): throttled to at most every 10s. */
  private teamsLastScan = 0;
  /** Teams scan in progress (spec 5.14): deduplicated, never blocks the poll. */
  private teamsScan: Promise<void> | null = null;
  /** Held messages from the window, resent once their session's screen shows Claude's input box (send.autoResend). */
  private readonly resends = new Resends({
    attempt: async (p) => {
      const s = this.sessions.get(p.sessionId);
      // A reply to an ask answered meanwhile (in the terminal, or another way) is no longer wanted.
      if (!s || (p.askId && this.deps.repo.ask(p.askId)?.state !== 'open')) return null;
      const q = this.queuedAsks.get(p.id);
      if (q) q.typing = true; // its own echo and reply can be read before typeIn returns
      const r = await this.typeIn(s, p.text, p.askId, p.status === true, q?.receipt).finally(() => q && (q.typing = false));
      if (r.ok) this.queuedAsks.delete(p.id); // typed: pending until its reply
      return r;
    },
    gaveUp: (p) => {
      this.unqueueAsk(p.id, true); // kept for Send again's receipt
      const name = this.sessions.get(p.sessionId)?.name ?? 'the session';
      this.notify({ event: 'not-sent', sessionId: p.sessionId, askId: null, title: name, body: `Your message to ${name} wasn't sent: ${p.detail}. Send it again from the thread.`, options: [] });
    },
    changed: () => this.changed(),
    now: () => this.deps.now()
  });

  constructor(private readonly deps: CoreDeps) {
    this.applied = this.settings();
    this.images = new ImageStore(deps.imagesDir ?? join(tmpdir(), 'switchboard-images'));
    this.cliInstalled = this.applied.cli.installed;
    registerClaudeCommands(this.commands);
    this.loadKeys();
    const { repo } = deps;
    // The Café's points (spec 5.16): counted at the one ask write path (R26), gated by the flag and whether Core is running.
    this.points = pointsStore(repo.db);
    repo.onAskWrite = (next, prev) => {
      try { this.countAsk(next, prev); } catch (e) { report(e); } // a points error mustn't fail the ask write it rides on
    };
    // In memory only (main spec, "Summarize"): to the model in force for ask detection, and nowhere else.
    const summaries = new Summaries({
      thread: (id) => ({ items: repo.thread(id, ITEMS_MAX), total: repo.messageCount(id) }),
      cfg: () => this.settings().classifier,
      model: () => this.settings().summary?.model,
      generate: (...a) => deps.classifier.generate?.(...a) ?? Promise.reject(new Error("There's no model client here")),
      now: () => this.deps.now()
    });
    registerHomeCommands(this.commands);
    this.commands.register({
      id: 'app.installCommand', title: 'App: Install the switchboard Command', category: 'App', runsIn: 'main',
      run: async () => {
        if (!deps.cli?.bundle?.startsWith('/Applications/')) throw new Error('Move Switchboard to Applications first: the command installs from there.');
        deps.settings.update({ cli: { installed: true } });
        return (await this.ensureCli()) ?? 'The switchboard command is installed.';
      }
    });
    this.commands.register({
      id: 'app.uninstallCommand', title: 'App: Uninstall the switchboard Command', category: 'App', runsIn: 'main',
      run: async () => {
        deps.settings.update({ cli: { installed: false } }); // first: if settings.json can't take it, nothing is removed
        const gone = this.removeCli();
        return gone.length ? `Removed ${gone.join(', ')}.` : 'There was no switchboard link to remove.';
      }
    });
    const launcher = new Launcher(deps.runners, deps.now);
    for (const { host } of deps.hosts ?? []) if (this.hostOn(host) && !deps.runners.has(host) && deps.connect) deps.runners.set(host, deps.connect(host));
    for (const [id, runner] of deps.runners) if (id !== 'local') this.addMonitor(id, runner);
    const sessions = () => [...this.sessions.values()];
    const search = (this.search = new Search({
      db: repo.db, repo, sessions, machines: () => [...this.machines.values()], runners: deps.runners, projectsDir: deps.projectsDir,
      transcripts: new TranscriptSearch({ repo, runners: deps.runners, projectsDir: deps.projectsDir, sessions })
    }));
    const mentions = new MentionCache({ runner: (m) => deps.runners.get(m), claudeDir: deps.claudeDir, now: deps.now });
    this.api = {
      getSnapshot: async () => this.snapshot(),
      getThread: async (id, beforeId) => repo.thread(id, THREAD_PAGE, beforeId),
      getFeed: async (since) => repo.feed(since),
      image: async (itemId, index) => {
        const at = this.imageAt(itemId, index);
        return 'why' in at ? { ok: false, why: at.why } : this.images.preview(at.ref, at.src);
      },
      imageAction: async (itemId, index, action) => this.imageAction(itemId, index, action),
      markSeen: async (id, ts) => {
        const s = this.sessions.get(id);
        if (s) this.store({ ...s, seenAt: Math.max(s.seenAt ?? s.lastActivity, ts) });
      },
      send: (id, text, askId, images) => this.send(id, text, askId, images, true),
      cancelResend: async (id) => {
        const p = this.resends.cancel(id);
        if (p) this.unqueueAsk(p.id);
        return p?.text ?? null;
      },
      sendAgain: async (id) => {
        const q = this.queuedAsks.get(id);
        const p = this.resends.cancel(id);
        if (!p) return held('That message was already sent or removed');
        this.unqueueAsk(id);
        // Ask for status's prompt is asked again, with its receipt; anything else is a new send.
        return q ? this.sendStatus(p.sessionId, p.text, q.receipt, this.deps.now()) : this.send(p.sessionId, p.text, p.askId, [], true, { status: p.status });
      },
      answerOption: (askId, i) => this.answerOption(askId, i),
      askStatus: (id, opts) => this.askStatus(id, opts ?? {}),
      summarize: (id, refresh) => summaries.summarize(String(id), refresh === true),
      showAgentMenu: async (id, part) => this.showAgentMenu(id, part),
      markHandled: async (id) => this.updateAsk(id, markHandled),
      reopen: async (id) => this.updateAsk(id, reopen),
      setMuted: async (id, muted) => {
        const s = this.sessions.get(id);
        if (s) this.store({ ...s, muted });
      },
      trashSession: async (id) => this.trash(id),
      archiveSession: async (id) => this.archive(id),
      restoreSession: async (id) => this.untrash(id),
      updateSettings: async (patch) => {
        repo.updateSettings(patch); // its app state
        try {
          deps.settings.update(patch); // its preferences
        } catch {
          // settings.json doesn't parse: it's left alone, and the snapshot's configProblems says why
        }
        this.settingsChanged();
      },
      setSecret: async (name, value) => {
        if (!deps.secrets) throw new Error("Keys can't be saved here.");
        deps.secrets.set(name, value);
        this.changed();
      },
      clearSecret: async (name) => {
        deps.secrets?.clear(name);
        this.changed();
      },
      previewLaunch: async (form) => launchPreview(form),
      onSnapshot: (cb) => {
        this.emitter.on('snapshot', cb);
        return () => this.emitter.off('snapshot', cb);
      },
      search: async (id, q, f) => search.run(id, q, f),
      cancelSearch: async (id) => search.cancel(id),
      getAround: async (sid, itemId) => search.around(sid, itemId),
      onSearchEvent: (cb) => search.on('event', cb),
      toggleTodo: async (itemId) => this.toggleTodo(itemId),
      setTodoDone: async (itemId, done) => {
        repo.setTodoDone(itemId, done);
        this.changed();
      },
      saveAnswer: (askId) => this.saveAnswer(askId),
      recordBadge: async (id, scope) => this.recordBadge(id, scope),
      resetPoints: async () => {
        this.points.reset();
        this.changed();
      },
      searchSaved: async (q) => repo.searchSaved(q).sort((x, y) => y.savedAt - x.savedAt),
      launch: async (form) => {
        const r = await launcher.launch(form);
        if (r.ok) this.rememberLaunch(form.machine, finalSlug(form.name));
        return r;
      },
      listFolders: async (machine, path) => {
        const r = deps.runners.get(machine);
        if (!r) throw new Error(`No connection to ${machine}`);
        return listFolders(r, path);
      },
      listClaudeSettingsFiles: async () => {
        const dir = deps.claudeDir;
        if (!dir) return [];
        const names = await readdir(dir).catch(() => []);
        return settingsFileNames(names).map((n) => join(dir, n));
      },
      listMentions: async (id) => {
        const s = this.sessions.get(id);
        return s ? mentions.list(s.machine, s.cwd) : [];
      },
      relayNotes: (id) => this.onReview(id, (r) => r.relayNotes(id), held('Unknown review')),
      relaunchForReview: (id) => this.onReview(id, (r) => r.relaunch(id), held('Unknown review')),
      endReview: (id) => this.onReview(id, (r) => r.end(id), undefined),
      reviewUrl: async (id) => {
        const url = await this.onReview(id, (r) => r.urlFor(id), null);
        if (url === null) throw new Error('Unknown review');
        return url;
      },
      signIn: (machine, mode) => this.signIn(machine, mode),
      bedrockSignIn: async (mode) => {
        const p = this.bedrockProfile();
        if (!p) throw new Error("Bedrock doesn't sign in with an AWS profile.");
        if (mode === 'setup') return this.awsSetup(p);
        if (mode !== 'run') throw new Error(`Unknown sign-in mode ${String(mode)}`);
        return this.awsSignIn(p);
      },
      signInPage: async (what) => {
        if (what === 'cancel') this.aws?.ac.abort();
        else if (what === 'open' && this.awsPage) this.deps.openUrl?.(this.awsPage);
      },
      awsPlan: (target) => this.awsPlan(target),
      checkForUpdates: async () => deps.updates?.check(),
      installUpdate: async (when) => {
        if (when === 'now' || when === 'quit' || when === 'later') deps.updates?.install(when);
      },
      checkMachine: (machine) => this.checkMachine(machine),
      checkModels: async () => deps.models?.check(),
      openOllama: async (what) => deps.models?.open(what),
      searchModels: async (q) => deps.models?.search(q) ?? [],
      modelQuants: async (id) => deps.models?.quants(id) ?? [],
      pullModel: async (model) => deps.models?.pull(model),
      cancelPull: async () => deps.models?.cancel(),
      setupCheck: async (latest) => deps.setup?.check({ latest: latest === true }),
      setupAct: async (id) => deps.setup?.act(id),
      setupCancel: async (id) => deps.setup?.cancel(id),
      focusTerminal: (id) => this.focusTerminal(id),
      setViewing: async (id) => this.setViewing(id),
      listCommands: async () => this.commands.list(),
      executeCommand: (id, args) => this.commands.execute(id, argsOf(args), { kind: 'ui' }, this.settings()),
      getKeybindings: async () => this.keys.bindings,
      addKeybinding: async (b) => {
        const { key, command } = argsOf(b);
        if (!deps.keybindingsFile || typeof key !== 'string' || typeof command !== 'string' || !key.trim() || !command) throw new Error('A keybinding needs a key and a command.');
        addBinding(deps.keybindingsFile, { key, command }); // IPC args are untrusted: only these two are written
        this.keybindingsChanged();
      },
      readConfigFile: async (which) => {
        const keys = which === 'keybindings', file = keys ? deps.keybindingsFile : deps.settings.file;
        const raw = file ? await readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e))) : null;
        const schema = keys ? keybindingsJsonSchema(this.commands.list()) : settingsJsonSchema(deps.settings.specs);
        return { text: raw ?? (keys ? '[\n]\n' : '{\n}\n'), hash: raw === null ? null : hashText(raw), schema };
      },
      writeConfigFile: async (which, text, baseHash) => {
        // IPC args are untrusted: only the two files, and text.
        const file = which === 'keybindings' ? deps.keybindingsFile : which === 'settings' ? deps.settings.file : undefined;
        if (!file || typeof text !== 'string') throw new Error("That file can't be saved here.");
        const err = configTextError(which, text);
        if (err) throw new Error(err);
        // Schema problems save (the window asked first); syntax and shape were checked just above.
        const r = await writeSettingsFile({ path: file, kind: 'switchboard', readOnly: false, format: 'jsonc' }, text, typeof baseHash === 'string' ? baseHash : null,
          { saveAnyway: true, backupsDir: deps.backupsDir ?? join(dirname(file), 'backups'), rulePattern: null });
        if (!r.ok) throw new Error(r.reason === 'conflict' ? `${which}.json changed on disk since it was opened.` : r.message);
        if (which === 'keybindings') this.keybindingsChanged();
        else {
          deps.settings.load();
          this.settingsChanged();
        }
        return r.hash;
      },
      ...(deps.hookSetup ?? { hookPlan: notYet('hookPlan'), hookApply: notYet('hookApply'), hookRemove: notYet('hookRemove'), hookScan: async () => [], hookFix: notYet('hookFix') })
    };
    deps.updates?.onChange(() => this.changed());
    deps.models?.onChange(() => {
      this.deps.classifier.warm?.(); // Ollama may be the provider in force only now that it has been found
      this.changed();
    });
    deps.setup?.onChange(() => {
      // First run stops opening Setup once the Required rows are done (setup spec 3.10); Not now sets it from the window.
      const done = (id: string) => deps.setup?.view()?.rows.find((r) => r.id === id)?.state === 'done';
      if (done('claude') && done('hook') && !repo.settings().setupOffered) repo.updateSettings({ setupOffered: true });
      this.changed();
    });
  }

  async start(): Promise<void> {
    const { repo, now } = this.deps;
    // First launch: the history on disk, before any follower starts, so followers carry on from each file's end (spec 6.2).
    // Until it has finished once, every start carries it on; offsets make a re-run safe (final review Important 10).
    const models = this.deps.models;
    void models?.check().catch(report); // the setup card needn't wait for the first-launch import
    this.deps.classifier.warm?.();
    const firstLaunch = !repo.settings().imported;
    if (firstLaunch) {
      await importAll(this.deps.projectsDir, repo, this.deps.detector, now(), (done, total) => {
        this.importing = { done, total };
        this.changed();
      }, this.agentNames);
      repo.updateSettings({ imported: true });
      this.importing = undefined;
      this.changed();
    }
    const pruneStore = (): void => {
      pruneRetention(repo, this.settings().retentionDays, now());
      this.images.prune(repo.imageShas()); // cached images go with the last item referring to them
    };
    // Check for deleted transcripts (5.4). Needs this.sessions loaded and the machines added, so the launch pass runs after both.
    const checkGone = async (): Promise<void> => {
      const result = await checkHistory([...this.sessions.values()], {
        live: (s) => s.status === 'busy',
        machineOnline: (m) => this.machines.get(m)?.state === 'connected',
        runner: (m) => this.deps.runners.get(m),
        stat: async (p: string) => (await import('node:fs/promises')).stat(p),
        now: now(),
        known: this.historyGone
      });
      // Compare with current map: only call changed() if something changed (added, removed, or value changed)
      let changed = this.historyGone.size !== result.size;
      if (!changed) {
        for (const [id, ts] of result) {
          if (this.historyGone.get(id) !== ts) {
            changed = true;
            break;
          }
        }
      }
      this.historyGone = result;
      if (changed) this.changed();
    };
    pruneStore();
    this.running = true;
    if (firstLaunch && this.deps.detector.modelMinChars !== null)
      this.imported = repo.unaskedAgentItems(now() - STALE_MS, this.deps.detector.modelMinChars, RECHECK_MAX);
    this.checkImported();
    for (const s of repo.listSessions()) {
      const a = repo.latestActivity(s.id);
      // Its turn ended with nothing read since (stored idle, or its newest line marked turn-end): held idle as after a Stop.
      const ended = s.status === 'idle' || (s.status === 'busy' && a?.mark === 'turn-end' && a.ts >= s.lastActivity);
      if (ended) this.stoppedAt.set(s.id, s.lastActivity);
      this.sessions.set(s.id, ended ? { ...s, status: 'idle' } : s);
      if (a) this.activity.set(s.id, { text: a.text, ts: a.ts });
    }
    // Each session's last update, unwatched since it came: only the 5-minute rule can reuse it (spec 5.3, 8.1).
    const lasts = repo.lastUpdates();
    this.statusWatch.load(new Map(lasts.map((l) => [l.sessionId, l.update])), new Map(lasts.map((l) => [l.sessionId, l.since])), now());
    // Seed reminder clocks for existing open asks so they don't burst at first poll (Ruling 25)
    for (const a of repo.openAsks()) this.caughtUp.set(a.id, now());
    this.rereadTextAsks();
    this.addMachines(this.deps.runners);
    for (const { host } of this.deps.hosts ?? []) if (!this.deps.runners.has(host)) this.hostOff(host);
    void checkGone().catch(report); // not awaited: a slow remote's test -e mustn't hold up the first poll
    await this.tick();
    this.every('poll', this.deps.pollMs, () => this.tick());
    for (const m of this.monitors) this.watch(m); // not awaited: a slow machine doesn't hold up the rest
    this.every('reviews', this.deps.pollMs, () => (this.reviewPoll = this.pollReviews()));
    this.every('screens', this.deps.screenMs ?? SCREEN_MS, () => this.checkScreens());
    this.every('retention', DAY_MS, async () => { pruneStore(); await checkGone(); }); // spec 6.6
    if (models) this.every('models', MODELS_MS, () => models.check());
    void this.checkScreens();
  }

  /** Machines that are on: each one's entry, session registry and reviews. */
  private addMachines(runners: Iterable<[MachineId, CommandRunner]>): void {
    const { repo, now } = this.deps;
    for (const [id, runner] of runners) {
      const mon = this.monitor(id);
      this.setMachine({
        id,
        label: id === 'local' ? 'This Mac' : id,
        state: mon?.state ?? 'connected',
        since: mon?.since ?? now(),
        enabled: true,
        ...this.hostCloud(id)
      });
      this.registries.set(
        id,
        new Registry({
          runner,
          projectsDir: this.deps.projectsDir,
          offset: (p) => repo.offset(p, id),
          onLines: (sid, lines, off, catchUp) => this.ingest(sid, lines, off, catchUp),
          onStopped: (sid) => {
            this.statusWatch.followerStopped(sid, now());
            // Fast path for historyGone (5.4): check if the transcript was deleted
            const s = this.sessions.get(sid);
            if (s?.transcriptPath) {
              void historyGoneNow(s.transcriptPath, async (p: string) => (await import('node:fs/promises')).stat(p)).then((gone) => {
                if (gone && !this.historyGone.has(sid)) {
                  this.historyGone.set(sid, now());
                  this.changed();
                }
              });
            }
            this.changed();
          }
        })
      );
      this.reviews.set(
        id,
        new Reviews({
          repo,
          runner,
          projectsDir: this.deps.projectsDir,
          sessions: () => [...this.sessions.values()].filter((s) => s.machine === id && s.status !== 'ended'),
          send: (sid, text) => this.send(sid, text),
          now,
          title: this.deps.pageTitle ?? pageTitle,
          ...(runner instanceof SshRunner ? { tunnel: (port: number) => openTunnel(runner, port) } : {}),
          onAsk: (a) => this.notifyAsk('blocked', a)
        })
      );
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    // First: quitting gives stop() a few seconds, and a call stuck on ssh must not keep a master (and its plugin) alive.
    for (const r of this.deps.runners.values()) if (r instanceof SshRunner) void r.close();
    this.search.stopAll(); // a transcript search's grep streams and worker would outlive the app
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    for (const r of this.registries.values()) r.stop();
    for (const waiting of this.replies.values()) for (const done of [...waiting]) done(null);
    await Promise.all([...this.queues.values(), this.modelCheck, this.reviewPoll.catch(() => {})]);
    await Promise.all([...this.reviews.values()].map((r) => r.close()));
  }

  /**
   * The settings changed, by an app write or on disk (main passes this to the SettingsStore): start or stop what they
   * name. Hosts connect or disconnect, the model setup is checked again, and the command is installed or removed.
   */
  settingsChanged(): void {
    const s = this.settings(), was = this.applied;
    this.applied = s;
    if (this.running && !isDeepStrictEqual(s.hosts, was.hosts)) this.applyHosts();
    if (!isDeepStrictEqual(s.classifier, was.classifier)) {
      void this.deps.models?.check().catch(report);
      this.deps.classifier.warm?.();
    }
    if (s.cli.installed === false && this.cliInstalled !== false) this.removeCli();
    else if (s.cli.installed !== this.cliInstalled || (s.cli.shortName || undefined) !== this.cliShort) void this.ensureCli();
    this.changed();
  }

  /** Removes the command's links, as Uninstall does; returns what it removed. */
  private removeCli(): string[] {
    this.cliInstalled = false;
    const gone = uninstall(this.deps.cli?.binDirs ?? [], this.deps.cli?.bundle ?? null);
    this.cliNote = undefined;
    this.changed();
    return gone;
  }

  /** keybindings.json changed (on disk, or by addKeybinding): reload it. A broken file keeps the last good list. */
  keybindingsChanged(): void {
    this.loadKeys();
    this.changed(); // the window refetches getKeybindings with each Snapshot
  }

  private loadKeys(): void {
    if (!this.deps.keybindingsFile) return;
    const next = loadKeybindings(this.deps.keybindingsFile, DEFAULT_KEYBINDINGS);
    this.keys = next.broken ? { bindings: this.keys.bindings, problems: next.problems } : next;
  }

  /**
   * Installs or repairs the `switchboard` command and its short name (spec 5.5); main runs it once the window is up,
   * and a short name change runs it again. Its note goes into the Snapshot; the returned text is the note.
   */
  ensureCli(): Promise<string | undefined> {
    const run = this.cliRun.then(async () => {
      const cli = this.deps.cli;
      if (!cli?.bundle) return undefined;
      const s = this.settings().cli, drop = this.cliShort;
      this.cliShort = s.shortName || undefined;
      this.cliInstalled = s.installed;
      clearTimeout(this.timers.get('cli'));
      try {
        // ponytail: `drop` is only the short name this run saw; one cleared while the app was closed keeps its link until Uninstall.
        const r = await ensureInstalled({ bundle: cli.bundle, binDirs: cli.binDirs, shell: cli.shell, settings: s, drop, whatIs: cli.whatIs });
        if (r.installed && s.installed === undefined) this.deps.settings.update({ cli: { installed: true } });
        this.cliNote = r.note ? { text: r.note, undo: r.note.startsWith(INSTALLED) } : undefined;
        this.cliSlow = 0;
      } catch (e) {
        // A shell too slow to answer (a loaded Mac) isn't a problem with the command: no note, and the check runs again later.
        if (e instanceof ShellSlow) {
          const waits = this.deps.cliRetryMs ?? CLI_RETRY_MS;
          if (this.running) this.timers.set('cli', setTimeout(() => void this.ensureCli(), waits[Math.min(this.cliSlow++, waits.length - 1)]));
          return CLI_SLOW;
        }
        this.cliNote = { text: `Couldn't install the switchboard command: ${e instanceof Error ? e.message : String(e)}`, undo: false };
      }
      this.changed();
      return this.cliNote?.text;
    });
    this.cliRun = run;
    return run;
  }

  /** The preferences, with the app state the database keeps. */
  private settings(): Settings {
    const { preferencesMoved: _, ...state } = this.deps.repo.settings();
    const s = deepMerge(this.deps.settings.get(), state);
    return { ...s, classifier: withProvider(s.classifier, this.deps.classifierAuto?.()) };
  }

  snapshot(): Snapshot {
    const { repo } = this.deps;
    const now = this.deps.now();
    // Ruling 31: snapshot includes open asks + asks closed in last 24h; older closed asks omitted
    const allAsks = repo.asks();
    const boundedAsks = allAsks.filter(a =>
      a.state === 'open' || (a.closedAt !== null && now - a.closedAt < DAY_MS)
    );
    const modelSetup = this.deps.models?.view();
    const setup = this.deps.setup?.view();
    const classifierModel = this.deps.classifier.model?.();
    const bedrockAuth = this.deps.classifier.auth?.();
    const auto = this.deps.settings.get().classifier.provider ? undefined : this.deps.classifierAuto?.();
    const points = this.pointsSummary();

    return {
      ...(this.importing && { importing: this.importing }),
      ...(this.deps.version && { version: this.deps.version }),
      machines: [...this.machines.values()],
      sessions: [...this.sessions.values()].map((s) => {
        const activity = this.activity.get(s.id);
        const historyGone = this.historyGone.get(s.id);
        const parentId = this.parentIdsMap.get(s.id);
        return { ...s, ...(activity && { activity }), ...(historyGone && { historyGone }), ...(parentId && { parentId }) };
      }),
      asks: noQuickAnswers(boundedAsks, allAsks),
      todos: repo.todos(),
      reviews: repo.reviews(),
      settings: this.settings(),
      configProblems: [...this.deps.settings.problems(), ...this.keys.problems],
      ...this.resendsSnapshot(),
      ...(this.cliNote && { cliNote: this.cliNote }),
      classifierStatus: this.modelReady() ? 'model' : 'rules-only',
      ...(classifierModel && { classifierModel }),
      ...(bedrockAuth && { bedrockAuth }),
      ...(this.awsState && { awsSignIn: this.awsState }),
      ...(auto && { classifierAuto: auto.why }),
      ...(this.deps.secrets && { secrets: this.deps.secrets.list() }),
      ...(modelSetup && { modelSetup }),
      ...(setup && { setup }),
      ...this.deps.updates?.state(),
      statusFacts: this.statusWatch.all(),
      ...(points && { points })
    };
  }

  on(ev: 'notify', cb: (n: NotifyRequest) => void): void;
  on(ev: 'retitle', cb: (r: Retitle) => void): void;
  on(ev: 'navigate', cb: (n: { sessionId: string }) => void): void;
  on(ev: 'runCommand', cb: (c: RunCommand) => void): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on(ev: any, cb: any): void {
    this.emitter.on(ev, cb);
  }

  /** The session whose thread the UI shows, if any; an update you're looking at needs no panel. */
  setViewing(sessionId: string | null): void {
    this.viewing = sessionId;
    const s = sessionId === null ? undefined : this.sessions.get(sessionId);
    if (s) this.store({ ...s, seenAt: Math.max(s.seenAt ?? 0, this.deps.now()) });
  }

  hookEvent(m: HookMessage): void {
    this.hooks.set(m.sessionId, m);
    const s = this.sessions.get(m.sessionId);
    if (m.event === 'notification') {
      // Not about permission, and not the idle reminder that follows a Stop: told as information (spec 3).
      const idle = m.kind === 'idle_prompt' || m.kind === 'auth_success' || (!m.kind && /waiting for your input/i.test(m.message));
      if (s && m.message && !idle && m.kind !== 'permission_prompt' && !/permission/i.test(m.message))
        this.notify({ event: 'info', sessionId: s.id, askId: null, title: s.name, body: m.message.slice(0, BODY_MAX), options: [] }, { question: m.message, text: m.message });
      // The screen gives the prompt with its options; when it can't be read, the hook's message is the ask.
      if (s)
        void this.checkScreen(s)
          .catch(() => false)
          .then((read) => {
            if (!read) this.later(s.id, () => this.detect({ type: 'notification', sessionId: s.id, machine: s.machine, message: m.message, at: this.deps.now() }));
          });
      return;
    }
    // Stop: the session went idle now, before `claude agents --json` says so.
    if (s && (s.status !== 'idle' || s.waitingFor)) this.store({ ...s, status: 'idle', waitingFor: undefined });
    if (s) {
      this.statusWatch.status(s.id, 'idle', this.deps.now()); // the turn ended, whatever the poll said
      this.stoppedAt.set(s.id, this.deps.now());
      this.idleAfterReply.delete(s.id);
    }
    this.later(m.sessionId, () => this.detect({ type: 'status', sessionId: m.sessionId, status: 'idle', at: this.deps.now() }));
    if (s && inTurn(s)) this.turnFinished(s, m.lastMessage);
  }

  lastHookEnv(sessionId: string): HookMessage['env'] | null {
    return this.hooks.get(sessionId)?.env ?? null;
  }

  /**
   * Brings the session's terminal to the front, as notify.sh's panel click did. tmux runs where the session runs.
   * A live session no terminal shows gets a new iTerm, Ghostty or Terminal window attached to it instead (spec 6.9).
   */
  private async focusTerminal(sessionId: string): Promise<void> {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    const hook = this.hooks.get(sessionId);
    const attach = s.status === 'ended' ? null : await this.attachArgv(s.target, hook?.env ?? {});
    if (attach) {
      const app = pickApp(this.settings().terminal.app, this.deps.appInstalled ?? appInstalled);
      const [cmd, ...args] = openWindowCommand(app, attach);
      const r = await this.deps.runners.get('local')?.run([cmd, ...args], { timeoutMs: CHECK_MS });
      if (r && r.code !== 0) report(new Error(`Opening ${app} failed: ${r.stderr.trim()}`));
      return;
    }
    for (const c of focusCommands(hook?.env ?? {}, hook?.tty ?? null, s.target)) {
      const runner = this.deps.runners.get(c.cmd === 'tmux' && s.target.kind !== 'none' ? s.target.machine : 'local');
      const r = await runner?.run([c.cmd, ...c.args], { timeoutMs: CHECK_MS });
      if (r && r.code !== 0) report(new Error(`${c.cmd} failed: ${r.stderr.trim()}`));
    }
  }

  /**
   * What a new terminal window runs to attach to the session, or null when a terminal already shows it (or it
   * can't be told): tmux with no client on the pane's session, or herdr with no terminal the hook saw.
   * ponytail: herdr's CLI can't list its clients, so a local herdr session counts as shown once a hook named its app.
   */
  private async attachArgv(t: Session['target'], env: HookMessage['env']): Promise<string[] | null> {
    if (t.kind === 'none') return null;
    const runner = this.deps.runners.get(t.machine);
    if (!runner) return null;
    let argv: string[];
    if (t.kind === 'herdr') {
      if (t.machine === 'local' && env.__CFBundleIdentifier) return null;
      argv = herdrAttachArgv(t.pane);
    } else {
      const r = await runner.run(['tmux', 'display-message', '-p', '-t', t.pane, '#{session_attached} #{session_name}'], { timeoutMs: CHECK_MS });
      const m = r.code === 0 ? /^(\d+) (.*)$/.exec(r.stdout.replace(/\n$/, '')) : null;
      if (!m || m[1] !== '0') return null; // a client shows it, or the pane is gone: focus as before
      argv = tmuxAttachArgv(m[2], t.pane);
    }
    return runner.terminalArgv?.(argv) ?? argv;
  }

  // --- discovery ---

  /** Polls the machines that are always there; remote machines poll in their own loops (watch). */
  /** Runs the midnight wait pass once each time the local day rolls over (spec 5.16). */
  private rollPointsDay(): void {
    const day = localDay(this.deps.now());
    if (day === this.pointsDay) return;
    this.pointsDay = day;
    this.midnightPass(this.deps.now());
  }

  private async tick(): Promise<void> {
    // A poll that throws is logged; it doesn't stop start() or the other machines (issue #1).
    await Promise.all([...this.registries.keys()].filter((m) => !this.monitor(m)).map((m) => this.pollMachine(m).catch(report)));
    if (this.running) this.remind();
    if (this.running) this.rollPointsDay(); // the Café's midnight wait pass (spec 5.16), once per local day
    this.checkImported(); // the model may have become available since
    this.updateTeams(); // agent team parent-child links (spec 5.14), throttled and non-blocking
  }

  /** Reads Claude Code agent teams and computes parentIds (spec 5.14). Throttled to at most every 10s, non-blocking. */
  private updateTeams(): void {
    if (!this.deps.claudeDir) return;
    const now = this.deps.now();
    if (now - this.teamsLastScan < 10000) return; // throttle: at most every 10s
    if (this.teamsScan) return; // scan already in progress

    this.teamsLastScan = now;
    const teamsDir = join(this.deps.claudeDir, 'teams');

    this.teamsScan = readTeams(teamsDir, this.teamsCache)
      .then(async (teams) => {
        if (teams.length) await this.learnAgentNames();
        this.parentIdsMap = parentIds(teams, [...this.sessions.values()], this.agentNames);
        this.changed();
      })
      .catch(report)
      .finally(() => {
        this.teamsScan = null;
      });
  }

  /** A model can be asked: a local one is set up, and the last call for this setup didn't fail. */
  private modelReady(): boolean {
    return !this.deps.models?.rulesOnly() && this.deps.classifier.status() === 'model';
  }

  /** False if the machine's sessions couldn't be listed. */
  private async pollMachine(machine: MachineId): Promise<boolean> {
    const reg = this.registries.get(machine);
    const live = await reg?.poll();
    const m = this.machines.get(machine);
    if (reg && m && this.running && (m.problem ?? null) !== reg.problem) {
      this.setMachine({ ...m, problem: reg.problem ?? undefined }); // e.g. claude missing from its PATH
      this.changed();
    }
    // Turned off mid-poll: following its sessions now would connect again.
    if (!reg || !live || !this.running || this.registries.get(machine) !== reg) return false;
    this.applyLive(machine, live);
    await reg.follow(live);
    return true;
  }

  // --- remote machines (spec 6.8) ---

  private monitor(id: MachineId): MachineMonitor | undefined {
    return this.monitors.find((m) => m.id === id);
  }

  private addMonitor(id: MachineId, runner: CommandRunner): MachineMonitor {
    const m = new MachineMonitor(id, runner instanceof SshRunner ? runner.prober() : runner, { now: this.deps.now, backoffMs: this.deps.backoffMs ?? BACKOFF_MS });
    m.onChange(() => this.machineChanged(m));
    this.monitors.push(m); // the same array main gave installWakeHandler
    return m;
  }

  private setMachine(m: Machine): void {
    this.machines.set(m.id, m);
    this.deps.repo.upsertMachine(m);
  }

  /** Settings win; a host they don't mention is on unless it's off by default (spec 6.8). */
  private hostOn(host: MachineId): boolean {
    return this.settings().hosts[host] ?? this.deps.hosts?.find((h) => h.host === host)?.defaultEnabled ?? true;
  }

  /** A host turned on or off in Settings starts or stops at once, without a restart. */
  private applyHosts(): void {
    const ids = new Set([...(this.deps.hosts ?? []).map((h) => h.host), ...[...this.deps.runners.keys()].filter((id) => id !== 'local')]);
    for (const id of ids) {
      const on = this.hostOn(id);
      if (!on && this.deps.runners.has(id)) this.hostOff(id);
      if (!on || this.deps.runners.has(id) || !this.deps.connect) continue;
      const runner = this.deps.connect(id);
      this.deps.runners.set(id, runner); // the map the Sender and the Launcher read
      const mon = this.addMonitor(id, runner);
      this.addMachines([[id, runner]]);
      this.watch(mon);
    }
    this.changed();
  }

  /** A host that's off: listed, with nothing running on it, no connection to it and nothing to sign in to. */
  private hostOff(id: MachineId): void {
    const runner = this.deps.runners.get(id);
    void this.reviews.get(id)?.close(); // its review tunnels
    if (runner instanceof SshRunner) void runner.close().catch(report); // its master, with its ProxyCommand
    const mon = this.monitor(id);
    if (mon) this.monitors.splice(this.monitors.indexOf(mon), 1);
    clearTimeout(this.timers.get(`machine:${id}`));
    this.timers.delete(`machine:${id}`);
    this.kicks.delete(id);
    this.told.delete(id); // turned on again, a problem is news
    this.registries.get(id)?.stop();
    this.registries.delete(id);
    this.reviews.delete(id);
    this.deps.runners.delete(id);
    this.closeMachineAsk(id);
    this.setMachine({ id, label: id, state: 'unreachable', since: this.deps.now(), enabled: false, ...this.hostCloud(id) });
    this.statusWatch.machine(id, this.sessionsOn(id), 'unreachable', this.deps.now()); // not watched while it's off
  }

  /** What ~/.ssh/config says about a host's cloud: its provider, AWS profile and region. */
  private hostCloud(id: MachineId): Pick<Machine, 'cloud' | 'awsProfile' | 'awsRegion'> {
    const h = this.deps.hosts?.find((x) => x.host === id);
    return { cloud: h?.cloud, awsProfile: h?.awsProfile, awsRegion: h?.awsRegion };
  }

  private sessionsOn(machine: MachineId): string[] {
    return [...this.sessions.values()].filter((s) => s.machine === machine).map((s) => s.id);
  }

  /** A signed-out machine is a blocked ask (spec 6.4); it closes when the machine connects again. */
  private openMachineAsk(m: Machine): void {
    const id = `machine:${m.id}`;
    if (this.deps.repo.ask(id)?.state === 'open') return;
    this.deps.repo.upsertAsk({
      id, sessionId: null, machine: m.id, kind: 'machine', itemId: null, question: SIGNED_OUT_ASK, context: '', options: [],
      blocked: true, since: m.since, state: 'open', answerItemId: null, closedAt: null
    });
  }

  private closeMachineAsk(machine: MachineId): void {
    const a = this.deps.repo.ask(`machine:${machine}`);
    if (a?.state === 'open') this.deps.repo.upsertAsk(markHandled(a, this.deps.now()));
  }

  /** "I've signed in" and "Try again": probe now. Connected, the ask has closed and the machine is polled at once. */
  private async checkMachine(id: MachineId): Promise<MachineState> {
    const mon = this.monitor(id);
    if (!mon) return this.machines.get(id)?.state ?? 'unreachable';
    await mon.wake();
    if (mon.state === 'connected') void this.kicks.get(id)?.(); // the session list now, even if it never went away
    return mon.state;
  }

  /** Only ever from the confirmation (spec 6.8). 'run' runs on this Mac, where the browser sign-in opens. */
  private async signIn(machine: MachineId, mode: 'run' | 'copy' | 'setup'): Promise<void> {
    const m = this.machines.get(machine);
    if (!m) throw new Error(`There's no machine ${String(machine)}.`);
    if (mode === 'copy') {
      if (!this.deps.copy) throw new Error('No clipboard');
      return this.deps.copy(signInCommand(m.awsProfile));
    }
    const profile = m.awsProfile ?? 'default'; // a ProxyCommand without --profile uses the default one
    if (mode === 'setup') return this.awsSetup(profile);
    if (mode !== 'run') throw new Error(`Unknown sign-in mode ${String(mode)}`);
    return this.awsSignIn(profile);
  }

  private bedrockProfile(): string | null {
    const a = this.deps.classifier.auth?.();
    return a?.using === 'profile' ? a.profile : null;
  }

  /** `aws configure sso --profile <p>` in a window of the user's terminal app: it asks its own questions (aws spec 3.2). */
  private async awsSetup(profile: string): Promise<void> {
    const app = pickApp(this.settings().terminal.app, this.deps.appInstalled ?? appInstalled);
    const r = await this.deps.runners.get('local')?.run(openWindowCommand(app, ['aws', 'configure', 'sso', '--profile', checkProfile(profile)]), { timeoutMs: CHECK_MS });
    if (r && r.code !== 0) throw new Error(r.stderr.trim() || `Opening ${app} failed.`);
  }

  /**
   * aws spec 3.3: one sign-in at a time. Afterwards every signed-out machine is checked, whatever its profile, so one
   * sign-in fixes all that share the SSO session; an expired Bedrock starts afresh.
   */
  private async awsSignIn(profile: string): Promise<void> {
    checkProfile(profile);
    if (this.aws) {
      if (this.aws.profile === profile) return this.aws.run;
      throw new Error('Another AWS sign-in is running.');
    }
    const ac = new AbortController();
    const set = (s: AwsSignIn) => {
      this.awsState = s;
      this.changed();
    };
    this.awsPage = undefined;
    set({ profile, state: 'running' });
    const run = (async () => {
      try {
        await (this.deps.ssoLogin ?? ssoLogin)(profile, {
          signal: ac.signal,
          timeoutMs: SIGNIN_MS,
          onOutput: ({ code, url }) => {
            this.awsPage = url;
            set({ profile, state: 'running', ...(code && { code }), ...(url && { page: true }) });
          }
        });
      } catch (e) {
        set({ profile, state: 'failed', error: e instanceof Error ? e.message : String(e) });
        throw e;
      }
      const out = [...this.machines.values()].filter((m) => m.state === 'signed-out');
      const states = await Promise.all(out.map((m) => this.checkMachine(m.id).catch(() => 'unreachable')));
      const auth = this.deps.classifier.auth?.(), classifier = auth?.using === 'profile' && !!auth.expired;
      if (classifier) this.deps.classifier.reset?.();
      set({ profile, state: 'done', reconnected: out.filter((_, i) => states[i] === 'connected').map((m) => m.label), classifier });
    })();
    this.aws = { profile, run, ac };
    try {
      await run;
    } finally {
      this.aws = null;
      this.awsPage = undefined;
    }
  }

  /** The classifier found Bedrock's AWS sign-in expired; it says so once per outage (aws spec 3.4). */
  bedrockSignInNeeded(profile: string): void {
    this.notify({ event: 'machine', sessionId: null, askId: null, title: BEDROCK_SIGNIN_TITLE, body: `AWS sign-in for profile ${profile} expired. Asks are found by rules only until you sign in.`, options: [] });
    this.changed();
  }

  /** aws spec 3.2: names only, from the CLI; nothing under ~/.aws is read here. */
  private async awsPlan(target: { machine: MachineId } | { bedrock: true }): Promise<AwsPlan> {
    const own = 'machine' in target ? this.machines.get(target.machine) : undefined;
    const profile = own ? (own.awsProfile ?? 'default') : this.bedrockProfile();
    const local = this.deps.runners.get('local');
    const none: AwsPlan = { profile, cli: false, exists: false, session: null, covers: [] };
    if (!profile || !local) return none;
    const list = await awsProfiles(local);
    if (!list) return none;
    if (!list.includes(profile)) return { ...none, cli: true };
    const session = await ssoSession(local, profile).catch(() => null);
    const same = async (p: string) => p === profile || (session !== null && list.includes(p) && (await ssoSession(local, p).catch(() => null)) === session);
    const covers: string[] = [];
    for (const m of this.machines.values()) if (m.id !== own?.id && m.state === 'signed-out' && (await same(m.awsProfile ?? 'default'))) covers.push(m.label);
    const auth = this.deps.classifier.auth?.();
    if (own && auth?.using === 'profile' && auth.expired && (await same(auth.profile))) covers.push('ask detection');
    return { profile, cli: true, exists: true, session, covers };
  }

  /**
   * Probe, then poll while connected; offline, retry with backoff. A failed poll may be the connection
   * going, so it's probed again at once. Coming back (a wake from sleep) runs the loop now.
   */
  private watch(mon: MachineMonitor): void {
    const name = `machine:${mon.id}`;
    let busy = false;
    const run = async (): Promise<void> => {
      if (busy || !this.running || this.monitor(mon.id) !== mon) return; // not once the host is turned off
      busy = true;
      clearTimeout(this.timers.get(name));
      try {
        if ((await mon.probe()) === 'connected' && !(await this.pollMachine(mon.id)) && this.running) await mon.probe();
      } catch (e) {
        report(e);
      }
      busy = false;
      if (this.running && this.monitor(mon.id) === mon) this.timers.set(name, setTimeout(run, mon.state === 'connected' ? this.deps.pollMs : mon.nextBackoffMs()));
    };
    this.kicks.set(mon.id, run);
    void run();
  }

  private machineChanged(mon: MachineMonitor): void {
    const old = this.machines.get(mon.id);
    if (!old || !this.running || this.monitor(mon.id) !== mon) return;
    const m: Machine = { ...old, state: mon.state, since: mon.since };
    this.setMachine(m);
    this.statusWatch.machine(m.label, this.sessionsOn(m.id), m.state, this.deps.now());
    if (m.state === 'signed-out') this.openMachineAsk(m);
    if (m.state === 'connected') this.closeMachineAsk(m.id);
    // Followers stop with the connection; when it's back they carry on from the stored offsets, as a gap.
    if (m.state !== 'connected') this.registries.get(m.id)?.stop(true);
    else void this.kicks.get(m.id)?.();
    // One notification per problem per outage: flapping between unreachable and signed-out doesn't repeat them.
    const told = this.told.get(m.id) ?? this.told.set(m.id, new Set()).get(m.id)!;
    if (m.state === 'connected') told.clear();
    const problem = MACHINE_PROBLEM[m.state]?.(m);
    if (problem && !told.has(m.state)) {
      told.add(m.state);
      this.notify({ event: 'machine', sessionId: null, askId: null, title: m.label, body: problem, options: [] });
    }
    this.changed();
  }

  private applyLive(machine: MachineId, live: LiveSession[]): void {
    const ids = new Set(live.map((s) => s.id));
    const ended = [...this.sessions.values()].filter((s) => s.machine === machine && s.status !== 'ended' && !ids.has(s.id));
    // One session that can't be stored or updated is logged and skipped; it never stops the poll (issue #1).
    for (const old of ended) {
      try {
        this.setStatus({ ...old, status: 'ended' }, old);
      } catch (e) {
        report(e);
      }
    }
    for (const l of live) {
      try {
        const old = this.sessions.get(l.id);
        if (old && (old.pid !== l.pid || old.status === 'ended')) {
          this.statusWatch.restarted(l.id, this.deps.now()); // a new process, or back after ending
          this.stoppedAt.delete(l.id); // its poll is about the new process
        }
        this.setStatus({ ...l, muted: old?.muted ?? false, lastActivity: old?.lastActivity ?? this.deps.now(), trashedAt: old?.trashedAt ?? null, archivedAt: old?.archivedAt ?? null, seenAt: old?.seenAt ?? this.deps.now() }, old);
        // No busy reported for the turn whose reply was read while idle: the first poll still saying idle counts as seen idle.
        if (this.idleAfterReply.delete(l.id) && l.status === 'idle') this.statusWatch.status(l.id, 'idle', this.deps.now());
        // Auto-open newly discovered sessions that match a recent launch (T21b)
        if (!old) this.checkLaunchedMatch(l);
      } catch (e) {
        report(e);
      }
    }
  }

  /** Remembers a launch for 30s so the session can be auto-opened when it appears (T21b). */
  private rememberLaunch(machine: MachineId, name: string): void {
    const key = `${machine}:${name}`;
    const until = this.deps.now() + 30_000;
    this.launched.set(key, { machine, name, until });
  }

  /** Checks if a session matches a recent launch and navigates to it (T21b). */
  private checkLaunchedMatch(s: LiveSession): void {
    const now = this.deps.now();
    // Clean up expired launches
    for (const [k, v] of this.launched) {
      if (v.until < now) this.launched.delete(k);
    }
    // Check if this session matches a recent launch
    const key = `${s.machine}:${s.name}`;
    const launch = this.launched.get(key);
    if (launch && launch.until >= now) {
      this.launched.delete(key);
      this.emitter.emit('navigate', { sessionId: s.id });
    }
  }

  private setStatus(s: Session, old: Session | undefined): void {
    // After a Stop, busy needs a transcript line newer than it: a new turn writes its user line first, so a busy poll
    // without one is the poll lagging, however long (`claude agents --json` has no activity time to tell by). A long
    // tool run with no Stop isn't held: only the Stop hook (or a start that loaded the turn as ended) sets stoppedAt.
    if (inTurn(s) && this.stoppedAt.has(s.id)) s = { ...s, status: 'idle', waitingFor: undefined };
    if (s.status !== 'busy') this.notBusyAt.set(s.id, this.deps.now());
    if (old && JSON.stringify(old) === JSON.stringify(s)) return;
    this.store(s);
    if (!old) return;
    // Busy, or paused on the user (waiting), to plain idle: the turn finished. Into waiting it hasn't, though idle.
    const finished = inTurn(old) && !inTurn(s) && s.status === 'idle';
    if (old.status !== s.status) this.statusChanged(s);
    if (finished) this.turnFinished(s);
  }

  private statusChanged(s: Session): void {
    this.statusWatch.status(s.id, s.status, this.deps.now());
    if (s.status === 'busy') this.idleAfterReply.delete(s.id); // a busy-to-idle will set idleAt
    if (s.status === 'busy') this.turnEnd.delete(s.id);
    // Busy again after it was seen waiting on the hook's prompt; a busy that only catches up with the turn that asked doesn't count.
    const waited = this.notBusyAt.get(s.id);
    if (s.status === 'busy' && waited !== undefined) this.later(s.id, () => this.closeHookAsks(s.id, waited));
    this.later(s.id, () => this.detect({ type: 'status', sessionId: s.id, status: s.status, at: this.deps.now() }));
  }

  // --- Lavish reviews (spec 6.7) ---

  private async pollReviews(): Promise<void> {
    await Promise.all([...this.reviews.values()].map((r) => r.poll().catch(report)));
    this.changed();
  }

  private async onReview<T>(id: string, f: (r: Reviews) => Promise<T>, unknown: T): Promise<T> {
    const machine = this.deps.repo.reviews().find((r) => r.id === id)?.machine;
    const reviews = machine === undefined ? undefined : this.reviews.get(machine);
    if (!reviews) return unknown;
    try {
      return await f(reviews);
    } finally {
      this.changed();
    }
  }

  // --- transcripts ---

  /** Runs synchronously for each batch of complete lines, so items are stored before any detector call. */
  /** Agent names this run hasn't read (5.14): each local session's, from its transcript head, tried once per run. */
  private async learnAgentNames(): Promise<void> {
    for (const s of this.sessions.values()) {
      if (s.machine !== 'local' || !s.transcriptPath || this.agentNames.has(s.id) || this.namesTried.has(s.id)) continue;
      this.namesTried.add(s.id);
      const name = await agentNameIn(s.transcriptPath).catch(() => null); // gone or unreadable: no name, as before
      if (name && !this.agentNames.has(s.id)) this.agentNames.set(s.id, name);
    }
  }

  private ingest(sessionId: string, lines: string[], newOffset: number, catchUp: CatchUp | null): void {
    const s = this.sessions.get(sessionId);
    if (!s || !this.running) return;
    const { repo, now } = this.deps;
    let last = s.lastActivity;
    let apiError = false;
    let at = newOffset - lines.reduce((n, l) => n + Buffer.byteLength(l, 'utf8') + 1, 0); // the next line's byte offset
    for (const line of lines) {
      const entry = parseLine(line, at);
      at += Buffer.byteLength(line, 'utf8') + 1;
      if (!entry) continue;
      if (entry.type === 'agent-name' && !this.agentNames.has(sessionId)) {
        const name = extractAgentName(line);
        if (name) this.agentNames.set(sessionId, name);
      }
      if (!entry.isSidechain) for (const t of entry.toolUses) if (t.name === 'AskUserQuestion') this.prompts.set(t.id, entry.uuid);
      if (entry.toolResultIds.length > 0) this.later(sessionId, () => this.onToolResults(sessionId, entry.toolResultIds));
      if (joinSourceLine(repo, entry, sessionId)) this.changed(); // its files, for the message it follows (thread images)
      const items = this.itemsFor(sessionId, entry);
      if (items.length > 0 && repo.addItems(items) === 0) continue; // already stored: read twice
      if (catchUp?.gap) this.countGap(sessionId, items);
      // ponytail: compares a transcript ts with the Stop's local clock; a remote clock ahead lets a late line of the
      // finished turn end the hold early (the old flap), one behind holds idle until the turn's next line.
      const stopped = this.stoppedAt.get(sessionId);
      if (stopped !== undefined && items.some((i) => i.ts > stopped)) this.stoppedAt.delete(sessionId);
      if (entry.isApiError && !entry.isSidechain) apiError = true;
      for (const it of items) {
        last = Math.max(last, it.ts);
        if (it.kind === 'user') {
          this.turnEnd.delete(sessionId);
          if (it.mark === 'status') this.statusAsked(sessionId, it); // a reply in this batch is marked
        }
        if ((it.kind === 'agent' || it.kind === 'tools') && it.ts >= (this.activity.get(sessionId)?.ts ?? -Infinity))
          this.activity.set(sessionId, { text: it.text, ts: it.ts });
        let update = false;
        if (it.kind === 'agent') {
          update = this.maybeUpdate(s, it, !!catchUp && now() - it.ts > QUIET_MS);
          if (this.turnEnd.has(sessionId) && this.sessions.get(sessionId)?.status !== 'busy') this.setTurnEnd(sessionId, update ? null : it);
        }
        // What it did after its last update: the unchanged rule needs none (spec 5.3).
        if (!update && (it.kind === 'agent' || it.kind === 'user' || it.kind === 'tools') && this.statusWatch.facts(sessionId)?.last) this.statusWatch.items(sessionId, 1);
      }
      const item = items.find((i) => i.id === entry.uuid && i.kind === 'agent') ?? null;
      if (entry.type === 'assistant' && !entry.isSidechain) this.later(sessionId, () => this.closeHookAsks(sessionId, entry.ts));
      this.later(sessionId, () => this.detect({ type: 'entry', sessionId, machine: s.machine, entry, item }, catchUp));
      for (const it of items) if (it.kind === 'user' && !entry.isCrossSession) this.later(sessionId, () => this.onUserItem(it));
    }
    // An API error read after the session went idle (the Stop hook or the poll came first) still raises its failure;
    // queued after the batch's entries, so a line after the error in this batch forgets it first.
    if (apiError && this.sessions.get(sessionId)?.status === 'idle')
      this.later(sessionId, () => this.detect({ type: 'status', sessionId, status: 'idle', at: now() }, catchUp));
    if (catchUp?.gap && catchUp.last) this.closeGap(sessionId);
    repo.setOffset(s.transcriptPath, s.machine, newOffset);
    if (last !== s.lastActivity) {
      const cur = this.sessions.get(sessionId)!;
      this.store({ ...cur, lastActivity: last, ...(this.viewing === sessionId && { seenAt: Math.max(cur.seenAt ?? 0, last) }) });
    }
    this.changed();
  }

  private countGap(sessionId: string, items: ThreadItem[]): void {
    const msgs = items.filter((i) => i.kind === 'agent' || i.kind === 'user');
    if (msgs.length === 0) return;
    const g = this.gaps.get(sessionId) ?? { n: 0, ts: Infinity };
    this.gaps.set(sessionId, { n: g.n + msgs.length, ts: Math.min(g.ts, ...msgs.map((i) => i.ts)) });
  }

  /** The "Caught up on N messages" line (spec 6.3), just before the first message it caught up on. */
  // ponytail: a catch-up cut off by another outage before its last batch is counted again from zero.
  private closeGap(sessionId: string): void {
    const g = this.gaps.get(sessionId);
    this.gaps.delete(sessionId);
    if (!g) return;
    const text = `Caught up on ${g.n} message${g.n === 1 ? '' : 's'}`;
    this.deps.repo.addItems([{ id: `gap-${randomUUID()}`, sessionId, kind: 'gap', ts: g.ts - 1, text }]);
  }

  /** Thread items for one entry. A run of tool calls becomes one summary item when the run ends. */
  // ponytail: an unfinished tool run lives in memory only, so a restart mid-run drops its summary line.
  private itemsFor(sessionId: string, entry: TranscriptEntry): ThreadItem[] {
    const run = this.toolRuns.get(sessionId) ?? [];
    this.toolRuns.set(sessionId, run);
    const items = nextItems(run, entry, sessionId);
    for (const it of items) {
      if (it.kind !== 'user' || entry.isCrossSession) continue;
      const sent = this.takeSent(sessionId, it.text);
      it.source = sent ? 'app' : 'terminal';
      if (sent?.askId) it.askId = sent.askId;
      // Ask for status's echo, or any message worded as a status request, wherever it was typed (spec 5.2).
      if (sent?.status || isStatusRequest(it.text)) it.mark = 'status';
    }
    return items;
  }

  private takeSent(sessionId: string, text: string): Sent | undefined {
    const list = this.appSent.get(sessionId) ?? [];
    const i = list.findIndex((x) => x.text.trim() === text.trim());
    return i < 0 ? undefined : list.splice(i, 1)[0];
  }

  /** A status request's echo was read: the next agent item is its reply, and the session waits for it. */
  private statusAsked(sessionId: string, it: ThreadItem): void {
    this.wantUpdate.add(sessionId);
    this.asking.set(sessionId, { itemId: it.id, ts: it.ts, text: it.text });
    if (!this.statusWatch.facts(sessionId)?.pending) this.statusWatch.asked(sessionId, it.ts); // typed elsewhere; askStatus set it at the send
  }

  /** Marks the agent's reply to a status request `update`; `quiet` (an old catch-up line) and a viewed thread get no panel. */
  // ponytail: wantUpdate is in memory, so a status request pending across a restart is not marked.
  private maybeUpdate(s: Session, item: ThreadItem, quiet: boolean): boolean {
    if (!this.wantUpdate.delete(s.id)) return false;
    this.deps.repo.setMark(item.id, 'update');
    const asked = this.asking.get(s.id);
    this.asking.delete(s.id);
    const ref: StatusUpdateRef = { itemId: item.id, ts: item.ts, text: item.text, ...(asked && { asked }) };
    this.statusWatch.updated(s.id, ref);
    // An earlier request's reply: a status prompt still in the resend queue keeps the session pending.
    for (const q of this.queuedAsks.values()) {
      if (q.sessionId !== s.id || !q.pending || q.typing) continue; // being typed: this may be its own reply
      this.statusWatch.asked(s.id, q.at);
      q.before = undefined;
    }
    // Read while it already looks idle: the poll may lag behind the turn, so idleAt waits (see applyLive and hookEvent).
    if (this.sessions.get(s.id)?.status === 'idle') this.idleAfterReply.add(s.id);
    else this.idleAfterReply.delete(s.id);
    for (const done of [...(this.replies.get(s.id) ?? [])]) done(ref);
    if (!quiet && this.viewing !== s.id) this.notify({ event: 'update', sessionId: s.id, askId: null, title: s.name, body: item.text.slice(0, BODY_MAX), options: [] }, { text: item.text });
    return true;
  }

  /** Moves the session's turn-end mark to `item` (null: the turn ended on an update, which keeps its mark). */
  private setTurnEnd(sessionId: string, item: ThreadItem | null): void {
    const old = this.turnEnd.get(sessionId);
    if (old) this.deps.repo.setMark(old, null);
    if (item) this.deps.repo.setMark(item.id, 'turn-end');
    // A finished turn (spec 5.16): a turn-end newly established, not one being moved along within the same turn.
    if (!old && item && this.settings().beta.cafePoints) this.points.turn(sessionId);
    this.turnEnd.set(sessionId, item?.id ?? null);
    this.changed();
  }

  private onUserItem(item: ThreadItem): void {
    const { repo } = this.deps;
    const now = this.deps.now();
    if (item.source === 'terminal') {
      for (const a of closeOnUserMessage(repo.openAsks(), item, now)) repo.upsertAsk(a);
    } else if (item.askId) {
      // The echo of an app reply; it can arrive before or after the receipt.
      const ask = repo.ask(item.askId);
      if (ask && (ask.state === 'open' || ask.state === 'answered')) repo.upsertAsk(answerFromApp(ask, item, now));
    }
    // Sending anything, such as "continue", answers a failure, with or without its askId (home feed spec 5.8).
    for (const a of closeFailures(repo.openAsks(), item, now)) repo.upsertAsk(a);
    this.changed();
  }

  // ponytail: the tool use -> prompt map lives in memory, so a prompt still open across a restart isn't
  // closed by its tool_result; storing the tool use id on the ask would fix that.
  private onToolResults(sessionId: string, toolUseIds: string[]): void {
    const { repo } = this.deps;
    const now = this.deps.now();
    for (const id of toolUseIds) {
      const itemId = this.prompts.get(id);
      if (itemId === undefined) continue;
      this.prompts.delete(id);
      for (const a of closeOnToolResult(repo.openAsks(), sessionId, itemId, now)) repo.upsertAsk(a);
    }
    this.changed();
  }

  // --- asks ---

  private later(sessionId: string, step: () => Promise<void> | void): void {
    const q = (this.queues.get(sessionId) ?? Promise.resolve()).then(step).catch(report);
    this.queues.set(sessionId, q);
  }

  private async detect(ev: DetectorEvent, catchUp: CatchUp | null = null): Promise<void> {
    if (!this.running) return;
    const done = this.deps.detector.handle(ev).then((asks) => this.mergeAsks(asks, catchUp)).catch(report);
    // Rules answer at once; the model can take seconds, and later events wait one loop turn for it, no more.
    await Promise.race([done, new Promise((r) => setImmediate(r))]);
  }

  /**
   * Open text asks stored before the question kept its code and the context its line breaks: their question and
   * context again, from their message. A model's ask (the whole message, no context) is left as it is.
   */
  private rereadTextAsks(): void {
    const { repo } = this.deps;
    for (const a of repo.openAsks()) {
      const text = a.kind === 'text' && a.itemId && a.context ? repo.item(a.itemId)?.text : undefined;
      if (!text) continue;
      const { question, context } = splitQuestion(text);
      if (context && (question !== a.question || context !== a.context)) repo.upsertAsk({ ...a, question, context });
    }
  }

  private mergeAsks(asks: Ask[], catchUp: CatchUp | null): void {
    const { repo, now } = this.deps;
    for (const a of asks) {
      if (!this.running) return;
      const old = repo.ask(a.id);
      if (!old) {
        const stored = catchUp?.fromStart ? fromHistory(a, now()) : a;
        repo.upsertAsk(stored);
        // A missed ask is what the app exists to prevent: a removed agent that asks comes back (spec 6.11).
        if (stored.state === 'open' && stored.sessionId) this.untrash(stored.sessionId);
        if (catchUp && now() - a.since > QUIET_MS) this.caughtUp.set(a.id, now());
        else this.notifyAsk(a.kind === 'failure' ? 'failed' : a.blocked ? 'blocked' : 'went-ahead', a, asks);
      } else if (old.blocked !== a.blocked) {
        // A blocked flip changes only `blocked`: an ask closed meanwhile stays closed (Ruling 16).
        repo.upsertAsk({ ...old, blocked: a.blocked });
        if (a.blocked && old.state === 'open') this.notifyAsk('blocked', old);
      }
    }
    this.changed();
  }

  /**
   * The import is rules-only; afterwards the newest recent agent messages it raised no ask for go to the
   * model in the background, so a missed ask still comes in (Ruling 33). A yes is quiet if over 5 min old.
   * With no model yet (no local model set up, or a failed call), it waits, and runs once one answers in this run;
   * a call that fails puts its message back and pauses it again.
   */
  private checkImported(): void {
    if (this.checking || !this.imported.length || !this.running || !this.modelReady()) return;
    this.checking = true;
    const { repo, detector, now } = this.deps;
    const todo = this.imported;
    const worker = async (): Promise<void> => {
      for (let it = todo.shift(); it && this.running; it = todo.shift()) {
        const ask = await detector.modelYes(it.sessionId, it);
        if (!ask && !this.modelReady()) {
          todo.unshift(it);
          return;
        }
        if (!ask || !this.running) continue;
        // Already replied to in the terminal: it comes in answered there, as it would have live.
        const reply = repo.firstTerminalReply(it.sessionId, ask.since);
        if (!reply) this.mergeAsks([ask], { fromStart: false });
        else {
          repo.upsertAsk(closeOnUserMessage([ask], reply, now())[0] ?? ask);
          this.changed();
        }
      }
    };
    this.modelCheck = Promise.all(Array.from({ length: RECHECK_AT_ONCE }, worker))
      .then(() => {}, report)
      .finally(() => (this.checking = false));
  }

  private updateAsk(id: string, f: (a: Ask, now: number) => Ask): void {
    const ask = this.deps.repo.ask(id);
    if (!ask) return;
    this.deps.repo.upsertAsk(f(ask, this.deps.now()));
    this.changed();
  }

  // --- thread images ---

  /** A user item's image and where to read it; or why it can't be. */
  private imageAt(itemId: string, index: number): { ref: NonNullable<ThreadItem['images']>[number]; src: ImageSource } | { why: string } {
    const item = this.deps.repo.item(itemId), ref = item?.images?.[index];
    const s = item && (this.sessions.get(item.sessionId) ?? this.deps.repo.listSessions().find((x) => x.id === item.sessionId));
    if (!ref || !s) return { why: 'This image is no longer here' };
    const online = s.machine !== 'local' && this.machines.get(s.machine)?.state === 'connected'; // offline: only cached ones show
    return { ref, src: { machine: s.machine, transcriptPath: s.transcriptPath, runner: online ? this.deps.runners.get(s.machine) : undefined } };
  }

  private async imageAction(itemId: string, index: number, action: 'copy' | 'save' | 'reveal'): Promise<string | null> {
    const at = this.imageAt(itemId, index), io = this.deps.imageIo;
    if ('why' in at) return at.why;
    if (!io) return "This can't be done here";
    if (action === 'reveal') {
      const r = await this.images.reveal(at.ref, at.src);
      if ('why' in r) return r.why;
      io.reveal(r.file);
      return null;
    }
    const g = await this.images.get(at.ref, at.src, action === 'save' ? READ_MAX : undefined);
    if ('why' in g) return g.why;
    if (action === 'copy') return (await io.copy(g.buf)) ? null : "Couldn't copy this image";
    await io.save(`Image ${at.ref.n}.${EXT[g.mime as ImageMime]}`, g.buf);
    return null;
  }

  // --- removing agents (spec 6.11) ---

  /** Hidden in Switchboard only: nothing under ~/.claude is touched. Its to-dos and saved answers stay. */
  private trash(id: string): void {
    const s = this.sessions.get(id);
    if (!s) return;
    const now = this.deps.now();
    for (const a of this.deps.repo.openAsks()) if (a.sessionId === id) this.deps.repo.upsertAsk(markHandled(a, now));
    this.store({ ...s, trashedAt: now });
  }

  /** Hidden until anything happens (wokeUp, in store) or an ask (untrash); unlike trash, its asks and panels go on as usual. */
  private archive(id: string): void {
    const s = this.sessions.get(id);
    if (s) this.store({ ...s, archivedAt: this.deps.now() });
  }

  /** Back from the Trash or the Archived section: an ask, or Restore. */
  private untrash(id: string): void {
    const s = this.sessions.get(id);
    if (s && (s.trashedAt != null || s.archivedAt != null)) this.store({ ...s, trashedAt: null, archivedAt: null });
  }

  // --- to-dos and saved answers (spec 6.6) ---

  /** On the list: off it. Done, or not there: (back) on the list, as the prototype's to-do icon does. */
  private toggleTodo(itemId: string): void {
    const { repo, now } = this.deps;
    const item = repo.item(itemId);
    if (!item) throw new Error(`Unknown item ${itemId}`);
    if (repo.todos().find((t) => t.itemId === itemId)?.done) repo.setTodoDone(itemId, false);
    else repo.toggleTodo(itemId, item.sessionId, now());
    this.changed();
  }

  /** Saving twice keeps one copy: the ask id is the saved answer's id. */
  private async saveAnswer(askId: string): Promise<void> {
    const { repo, now } = this.deps;
    const first = repo.ask(askId);
    // An app reply's echo can be shown before its turn in the queue makes it the answer, in place of the receipt.
    if (first?.sessionId) await this.queues.get(first.sessionId);
    const ask = repo.ask(askId);
    const answer = ask?.answerItemId ? repo.item(ask.answerItemId) : null;
    if (!ask || !answer) throw new Error('not answered');
    const sessionName = (ask.sessionId && this.sessions.get(ask.sessionId)?.name) || ask.machine;
    repo.saveAnswer({ id: ask.id, askId: ask.id, question: ask.question, answer: answer.text, sessionName, savedAt: now() });
    this.changed();
  }

  // --- screens ---

  private async checkScreens(): Promise<void> {
    await Promise.all([...this.sessions.values()].filter((s) => s.status !== 'ended').map((s) => this.checkScreen(s)));
  }

  /** False if the screen can't be read. */
  private async checkScreen(s: Session): Promise<boolean> {
    const t = s.target;
    const runner = t.kind === 'none' ? undefined : this.deps.runners.get(t.machine);
    if (t.kind === 'none' || !runner || !this.running || this.machines.get(t.machine)?.state !== 'connected') return false;
    if (this.screening.has(s.id)) {
      this.recheck.add(s.id); // a read already under way may predate the prompt
      return true;
    }
    this.screening.add(s.id);
    try {
      const argv =
        t.kind === 'tmux'
          ? ['tmux', 'capture-pane', '-p', '-t', t.pane]
          : ['herdr', 'pane', 'read', t.pane, '--source', 'visible'];
      const r = await runner.run(argv, { timeoutMs: CHECK_MS });
      if (r.code === 0) this.later(s.id, () => this.onScreen(s, classifyScreen(r.stdout), r.stdout));
      return r.code === 0;
    } finally {
      this.screening.delete(s.id);
      const cur = this.sessions.get(s.id);
      if (this.recheck.delete(s.id) && cur) void this.checkScreen(cur);
    }
  }

  private async onScreen(s: Session, state: ScreenState, text: string): Promise<void> {
    // Not awaited: a resend waits its turn in the Sender's queue, which mustn't hold up this session's events.
    if (canType(state) && inputDraft(text) === '' && this.resends.waiting(s.id)) void this.resends.ready(s.id);
    if (canType(state)) {
      // The prompt is gone, so it was answered with a key press in the terminal (Ruling 16).
      const now = this.deps.now();
      for (const a of this.deps.repo.openAsks()) {
        if (a.sessionId === s.id && (a.kind === 'permission' || a.kind === 'trust')) this.deps.repo.upsertAsk({ ...a, state: 'answered-in-terminal', closedAt: now });
      }
      this.changed();
    }
    await this.detect({ type: 'screen', sessionId: s.id, machine: s.machine, state, text, at: this.deps.now() });
  }

  /**
   * A Notification hook's permission ask (no screen to read, so no options) raised before `after` closes, answered
   * in terminal, once the session works again: it went busy, or the agent wrote something new (F5 item 3).
   */
  private closeHookAsks(sessionId: string, after: number): void {
    const now = this.deps.now();
    const done = this.deps.repo.openAsks().filter((a) => a.sessionId === sessionId && a.kind === 'permission' && a.options.length === 0 && a.since < after);
    for (const a of done) this.deps.repo.upsertAsk({ ...a, state: 'answered-in-terminal', closedAt: now });
    if (done.length) this.changed();
  }

  // --- sending ---

  /**
   * `resend`: a send from the window, which a hold that can pass leaves waiting to be resent (send/resend.ts).
   * `status`: Ask for status's prompt (or text worded as a status request), whose echo is marked `status`; `receipt`:
   * the receipt to write in place of the sender's, given it. `ask`: a status prompt's ask, tracked in queuedAsks as soon
   * as the queue holds it (before anything else can resend it).
   */
  private async send(sessionId: string, text: string, askId?: string, images: ImageUpload[] = [], resend = false, opts: { status?: boolean; receipt?: (r: string) => string; ask?: { at: number; before: StatusFacts['pending'] } } = {}): Promise<SendResult> {
    const s = this.sessions.get(sessionId);
    if (!s) return held('Unknown session');
    let message = text;
    if (images.length) {
      if (images.length > MAX_IMAGES) return held(`Send up to ${MAX_IMAGES} images at a time`);
      if (images.some((i) => Buffer.byteLength(i.dataBase64, 'base64') > MAX_IMAGE_BYTES)) return held('Images must be under 10 MB');
      if (!this.deps.attachmentsDir) return held("Images can't be saved here");
      try {
        let paths = await saveAttachments(this.deps.attachmentsDir, images, this.deps.now());
        const t = s.target;
        const runner = t.kind !== 'none' && t.machine !== 'local' ? this.deps.runners.get(t.machine) : undefined;
        if (runner) paths = await Promise.all(paths.map((p) => copyToRemote(runner, p)));
        message = composeMessage(text, paths);
      } catch (e) {
        return held(e instanceof Error ? e.message : String(e));
      }
    }
    const of = this.settings().send.autoResend;
    // Behind an earlier held message, it waits its turn: sent now, it would go first.
    const status = opts.status === true || isStatusRequest(text);
    const track = (h: SendResult): SendResult => {
      if (opts.ask && opts.receipt && !h.ok && h.resend) {
        const id = h.resend, pending = this.resends.all().some((p) => p.id === id && p.state === 'waiting');
        this.queuedAsks.set(id, { sessionId, ...opts.ask, receipt: opts.receipt, pending });
      }
      return h;
    };
    if (resend && this.resends.waiting(sessionId, askId)) return track(this.resends.hold(sessionId, message, askId, BEHIND, of, status));
    const r = await this.typeIn(s, message, askId, status, opts.receipt);
    return resend ? track(this.resends.hold(sessionId, message, askId, r, of, status)) : r;
  }

  private async typeIn(s: Session, message: string, askId: string | undefined, status: boolean, receiptFor?: (r: string) => string): Promise<SendResult> {
    // Registered before typing: the transcript echo can be read before send() returns.
    const sent: Sent = { text: message, askId, ...(status && { status: true }) };
    this.appSent.set(s.id, [...(this.appSent.get(s.id) ?? []), sent].slice(-SENT_MAX));
    const r = await this.deps.sender.send(s, message);
    if (!r.ok) {
      this.appSent.set(s.id, (this.appSent.get(s.id) ?? []).filter((x) => x !== sent));
      return r;
    }
    // A status request's reply is marked from its echo on (itemsFor), not from here: text already on its way isn't the reply.
    const receipt = receiptFor?.(r.receipt) ?? r.receipt;
    this.receipt(s, receipt, askId, true, status);
    return { ...r, receipt };
  }

  /** The agent menu at the cursor (ask-for-status spec 5.5), built from the Snapshot as it is now. */
  /** `part` 'notify': only its Notifications items, for the thread header's bell (notification rules spec 6). */
  private showAgentMenu(id: string, part?: 'notify'): void {
    const win = this.deps.menu?.window(), snap = this.snapshot(), s = snap.sessions.find((x) => x.id === id);
    if (!win || !s) return;
    const run = (command: string, args?: Record<string, unknown>) => void this.api.executeCommand(command, args ?? {});
    const toWindow = (c: RunCommand) => this.emitter.emit('runCommand', c);
    const m = snap.machines.find((x) => x.id === s.machine);
    const snoozes = snap.settings.notify.snoozes ?? [];
    const template = part === 'notify'
      ? notifyMenu(s, snoozes, new Date(this.deps.now()), run)
      : agentMenu(s, m, snap.asks, snap.statusFacts[id], snap.resends, this.deps.now(), snap.settings.status.reuseWithinMin, run, toWindow, snoozes);
    this.deps.menu!.build(template).popup({ window: win });
  }

  /**
   * Ask for status (spec 5.2): blocked, then (unless `fresh`) pending or reusable, else it types the status prompt. It
   * goes through the resend queue like any send from the window: one queued shows pending, even to Ask anyway.
   */
  private async askStatus(sessionId: string, opts: { fresh?: boolean; waitMs?: number }): Promise<AskStatusResult> {
    const s = this.sessions.get(sessionId);
    if (!s) return { asked: false, held: 'blocked', detail: `There's no agent ${sessionId}.` };
    const m = this.machines.get(s.machine);
    const why = blockedWhy(s, m, this.deps.repo.openAsks());
    if (why) return { asked: false, held: 'blocked', detail: why };
    const { prompt, reuseWithinMin } = this.settings().status;
    const at = this.deps.now(), fresh = opts.fresh === true, busy = s.status === 'busy';
    const stored = this.statusWatch.facts(sessionId);
    const shown = (): AskStatusResult | null => {
      const c = statusChoice(this.statusWatch.facts(sessionId), s, m, at, reuseWithinMin, queuedAsk(this.resends.all(), sessionId));
      return c.kind === 'ask' ? null : shownResult(s.name, c, at, reuseWithinMin, busy);
    };
    if (!fresh || queuedAsk(this.resends.all(), sessionId)) {
      const r = shown();
      if (r) return r;
    }
    const note = freshNoteFor(s.name, stored, s, m, fresh);
    // Written when it is typed, now or when the queue resends it.
    const receipt = (): string => {
      const cur = this.sessions.get(sessionId) ?? s;
      return statusReceipt({ at: this.deps.now(), target: paneName(cur), remote: cur.machine !== 'local', busy: cur.status === 'busy', fresh, note });
    };
    // Waiting starts before typing: the echo and the reply can be read before send() returns.
    const reply = opts.waitMs ? this.nextReply(sessionId, opts.waitMs) : undefined;
    let r: SendResult;
    try {
      r = await this.sendStatus(sessionId, promptToSend(prompt), receipt, at);
    } catch (e) {
      reply?.cancel();
      throw e;
    }
    if (!r.ok) {
      reply?.cancel();
      // ponytail: a queued ask returns at once, so --wait gets the pending result rather than waiting for the resend.
      if (r.resend && this.queuedAsks.get(r.resend)?.pending) return shown()!;
      return { asked: false, held: r.held, detail: r.detail };
    }
    return reply ? { asked: true, receipt: r.receipt, reply: await reply.promise } : { asked: true, receipt: r.receipt };
  }

  /**
   * Types a status prompt through the resend queue, pending from `at`, so a second ask while it types shows it, and so
   * does the window. Held and queued, it stays pending; any other hold takes it back.
   */
  private async sendStatus(sessionId: string, text: string, receipt: (r: string) => string, at: number): Promise<SendResult> {
    const before = this.statusWatch.facts(sessionId)?.pending;
    this.statusWatch.asked(sessionId, at);
    this.changed();
    let r: SendResult;
    try {
      r = await this.send(sessionId, text, undefined, [], true, { status: true, receipt, ask: { at, before } });
    } catch (e) {
      this.statusWatch.unasked(sessionId, at, before);
      throw e;
    }
    if (!r.ok && !(r.resend && this.queuedAsks.get(r.resend)?.pending)) this.statusWatch.unasked(sessionId, at, before);
    this.changed();
    return r;
  }

  /** A status prompt left the resend queue untyped (given up, cancelled, dropped): its pending record goes; `keep` keeps its receipt. */
  private unqueueAsk(resendId: string, keep = false): void {
    const q = this.queuedAsks.get(resendId);
    if (!q) return;
    if (!keep) this.queuedAsks.delete(resendId);
    if (!q.pending) return;
    q.pending = false;
    this.statusWatch.unasked(q.sessionId, q.at, q.before);
    this.changed();
  }

  /** The session's next marked update, or null after `ms`. */
  private nextReply(sessionId: string, ms: number): { promise: Promise<StatusUpdateRef | null>; cancel(): void } {
    const waiting = this.replies.get(sessionId) ?? this.replies.set(sessionId, new Set()).get(sessionId)!;
    let resolve!: (r: StatusUpdateRef | null) => void;
    const promise = new Promise<StatusUpdateRef | null>((r) => (resolve = r));
    const done = (r: StatusUpdateRef | null): void => {
      clearTimeout(timer);
      waiting.delete(done);
      resolve(r);
    };
    const timer = setTimeout(() => done(null), ms);
    waiting.add(done);
    return { promise, cancel: () => done(null) };
  }

  private resendsSnapshot(): Pick<Snapshot, 'resends'> {
    const resends = this.resends.all();
    return resends.length ? { resends } : {};
  }

  private async answerOption(askId: string, optionIndex: number): Promise<SendResult> {
    const ask = this.deps.repo.ask(askId);
    const s = ask?.sessionId ? this.sessions.get(ask.sessionId) : undefined;
    if (!ask || !s) return held('Unknown ask');
    if (!KEY_KINDS.includes(ask.kind)) {
      const text = ask.options[optionIndex];
      return text === undefined ? held('No such option') : this.send(s.id, text, askId);
    }
    if (noQuickAnswers([ask], this.deps.repo.asks())[0].options.length === 0) return held('This prompt has several questions. Answer it in the terminal');
    const r = await this.deps.sender.pickOption(s, ask, optionIndex);
    if (!r.ok) return r;
    // What the pane did next (a background agent's run never shows in this thread, so say it here).
    const o = await this.deps.sender.outcome(s, ask);
    const receipt = o ? `${outcomeText(ask, optionIndex, o)} ${r.receipt}` : r.receipt;
    this.receipt(s, receipt, askId, o !== 'open'); // still on screen: the ask stays open to try again
    return { ok: true, receipt };
  }

  /** `status`: this send was an Ask for status, which counts even with no ask (spec 5.16). */
  private receipt(s: Session, text: string, askId?: string, close = true, status = false): void {
    const { repo, now } = this.deps;
    const item: ThreadItem = { id: `receipt-${randomUUID()}`, sessionId: s.id, kind: 'receipt', ts: now(), text, askId };
    repo.addItems([item]);
    const ask = askId ? repo.ask(askId) : null;
    const wasOpen = ask?.state === 'open';
    // The echo, when it comes, takes over. A screen poll while the outcome was read may have guessed the terminal.
    if (close && (ask?.state === 'open' || ask?.state === 'answered-in-terminal')) repo.upsertAsk(answerFromApp(ask, item, now()));
    // A real response (spec 5.16): this receipt closed an open ask, or an Ask for status went out. A second receipt,
    // or a reply to an ask the terminal already answered, finds it not open and counts nothing (R24).
    if (close && ((askId && wasOpen) || (!askId && status))) this.recordResponse(s.id, ask);
    this.changed();
  }

  /** Records one response for the Café's points (spec 5.16), with its day, session and whether it was quick. Off → nothing. */
  private recordResponse(sessionId: string, ask: Ask | null): void {
    if (!this.settings().beta.cafePoints) return;
    const now = this.deps.now();
    const quick = !!ask && now - ask.since < QUICK_MS;
    try {
      this.points.response(localDay(now), sessionId, quick);
      this.checkYourBadges(now);
    } catch (e) {
      report(e); // a points error mustn't fail the response it counts
    }
  }

  /** Records any of your badges now due (spec 5.16): first-cup/century as responses come, streaks here and at midnight. */
  private checkYourBadges(now: number): void {
    const days = this.points.days();
    const total = days.reduce((n, d) => n + d.responses, 0);
    const have = new Set(this.points.badges().filter((b) => b.scope === 'you').map((b) => b.id));
    for (const id of yourBadgesDue(days, total, have, now)) this.points.badge(id, 'you', now);
  }

  /** Counts the Café's `raised` and `longest_wait_ms` on an ask's transitions (spec 5.16, R26). Gated by the flag; off → nothing. */
  private countAsk(next: Ask, prev: Ask | null): void {
    if (!this.running || !this.settings().beta.cafePoints) return;
    const now = this.deps.now();
    if (!prev && next.state === 'open') this.points.raised(localDay(now)); // a new ask was raised
    else if (prev?.state === 'open' && next.state !== 'open') // it closed: charge its wait to every day it spanned
      for (const [day, ms] of daysSpanned(next.since, next.closedAt ?? now)) this.points.wait(day, ms);
  }

  /**
   * The midnight pass (spec 5.16, Review Focus 5): charges each still-open ask's wait to every local day it has spanned,
   * and rechecks your streak badges. Idempotent — `wait` keeps the longest, `badge` is earned once — so running it twice
   * across one midnight leaves one badge row and the same per-day waits.
   */
  midnightPass(now = this.deps.now()): void {
    if (!this.settings().beta.cafePoints) return;
    for (const a of this.deps.repo.openAsks()) for (const [day, ms] of daysSpanned(a.since, now)) this.points.wait(day, ms);
    this.checkYourBadges(now);
    this.changed();
  }

  /** Records a regular's badge from the window (spec 5.16): rejects a non-regular id or a malformed scope; off → nothing. */
  private recordBadge(id: BadgeId, scope: string): void {
    checkRegularBadge(id, scope);
    if (!this.settings().beta.cafePoints) return;
    this.points.badge(id, scope, this.deps.now());
    this.changed();
  }

  /** The Snapshot's points (spec 5.16), built from the three tables; absent while the flag is off. */
  private pointsSummary(): PointsSummary | undefined {
    if (!this.settings().beta.cafePoints) return undefined;
    const days = this.points.days();
    const total = days.reduce((n, d) => n + d.responses, 0);
    const xp = total * XP_PER_RESPONSE;
    const level = levelFor(xp);
    const t = days.find((d) => d.day === localDay(this.deps.now()));

    return {
      today: { responses: t?.responses ?? 0, quick: t?.quick ?? 0 },
      xp,
      level,
      toNext: { have: xp, need: levelStart(level + 1) }, // "320 of 500 to level 5" (5.16)
      last7: last7Days(days, this.deps.now()),
      badges: this.points.badges(),
      bySession: this.points.sessions()
    };
  }

  // --- notifications ---

  private remind(): void {
    const { repo, now } = this.deps;
    // A caught-up ask's reminders count from when it was read, or the first would fire at once.
    const open = repo.openAsks().map((a) => ({ ...a, since: Math.max(a.since, this.caughtUp.get(a.id) ?? 0) }));
    for (const id of dueReminders(open, this.reminded, now(), this.settings().notify)) {
      this.reminded.set(id, [...(this.reminded.get(id) ?? []), now()]);
      this.notifyAsk('reminder', open.find((a) => a.id === id)!);
    }
  }

  /** `batch`: asks found with this one and maybe not stored yet, such as the other questions of its prompt. */
  private notifyAsk(event: NotifyEvent, a: Ask, batch: Ask[] = []): void {
    if (a.sessionId && a.state === 'open') this.untrash(a.sessionId); // any ask, a Lavish review's too, brings a removed agent back (spec 6.11)
    const s = a.sessionId ? this.sessions.get(a.sessionId) : undefined;
    const [shown] = noQuickAnswers([a], [...this.deps.repo.openAsks(), ...batch]);
    this.notify(
      { event, sessionId: a.sessionId, askId: a.id, title: s?.name ?? a.machine, body: a.question, options: shown.options },
      { kind: a.kind, question: a.question, text: [a.question, a.context].filter(Boolean).join('\n\n') }
    );
  }

  /** `said`: the turn's last message, from the Stop hook; else the last agent line read so far. */
  private turnFinished(s: Session, said?: string): void {
    this.later(s.id, () => this.markTurnEnd(s.id));
    const last = this.deps.repo.lastAgentSinceUser(s.id);
    const text = said?.trim() || last?.text.trim() || '';
    // One Finished per turn: a busy-to-idle with nothing new read (the poll catching up with a Stop, or flapping),
    // or the same words again soon (a looping agent), raises none.
    const prev = this.finished.get(s.id), now = this.deps.now();
    if (prev && ((!said && (last?.id ?? null) === prev.item) || (text === prev.text && now - prev.at < FINISHED_REPEAT_MS))) return;
    this.finished.set(s.id, { text, item: last?.id ?? null, at: now });
    // A turn that ended on an ask: its Needs you or Asked panel says so (the line keeps its turn-end mark for the
    // feed). Queued, so an ask already read from the line is stored first; one found later closes this panel instead.
    this.later(s.id, () => {
      if (last && this.deps.repo.openAsks().some((a) => a.sessionId === s.id && a.itemId === last.id)) return;
      this.notify({ event: 'turn-finished', sessionId: s.id, askId: null, title: s.name, body: text.slice(0, BODY_MAX) || 'Finished its turn', options: [] }, { text });
    });
  }

  /** The turn's last agent line so far gets turn-end, unless it is an update. */
  private markTurnEnd(sessionId: string): void {
    const it = this.deps.repo.lastAgentSinceUser(sessionId);
    this.turnEnd.delete(sessionId); // nothing to clear yet: this is the turn's first mark
    this.setTurnEnd(sessionId, it && it.mark !== 'update' ? it : null);
  }

  /**
   * Raises a notification. `about` gives a session's notification its title (notification rules spec 2): the
   * rules' at once, or the model's if it answers within TITLE_WAIT_MS; a later answer comes as a `retitle`.
   */
  private notify(n: NotifyRequest, about?: { kind?: AskKind; question?: string; text?: string }): void {
    if (n.sessionId && this.sessions.get(n.sessionId)?.trashedAt != null) return; // removed: no panels (an ask brings it back first)
    const s = n.sessionId ? this.sessions.get(n.sessionId) : undefined;
    if (!about || !s) return void this.emitter.emit('notify', n);
    const ruled: NotifyRequest = { ...n, heading: rulesTitle({ event: n.event, name: s.name, kind: about.kind, question: about.question }) };
    const text = about.text?.trim();
    if (!this.deps.titles || !text || !this.modelReady()) return void this.emitter.emit('notify', ruled);
    // A reminder is titled as its ask is, then marked as one.
    const call = this.deps.titles({ name: s.name, event: n.event === 'reminder' ? 'blocked' : n.event, text }).catch(() => null);
    const titled = (t: TitleResult): Pick<NotifyRequest, 'heading' | 'subtitle'> =>
      ({ heading: n.event === 'reminder' ? `Still waiting: ${t.title}` : t.title, ...(t.subtitle && { subtitle: t.subtitle }) });
    let shown = false;
    const late = setTimeout(() => {
      shown = true;
      const ref = randomUUID();
      this.emitter.emit('notify', { ...ruled, ref });
      // A late type changes nothing: the panel, or its absence, stays as it is. Only the title does.
      void call.then((t) => t && this.emitter.emit('retitle', { ref, ...titled(t) } as Retitle));
    }, TITLE_WAIT_MS);
    void call.then((t) => {
      if (shown) return;
      shown = true;
      clearTimeout(late);
      this.emitter.emit('notify', t ? { ...ruled, ...titled(t), ...(t.event && { event: t.event }) } : ruled);
    });
  }

  // --- plumbing ---

  private store(s: Session): void {
    const old = this.sessions.get(s.id);
    if (old?.archivedAt != null && s.archivedAt != null && wokeUp(old, s)) s = { ...s, archivedAt: null }; // spec 6.11: back once anything happens
    if (s.muted || s.trashedAt != null || s.status === 'ended') {
      this.resends.dropSession(s.id); // none of its held messages go
      for (const [id, q] of this.queuedAsks) if (q.sessionId === s.id) this.unqueueAsk(id);
    }
    this.sessions.set(s.id, s);
    this.deps.repo.upsertSession(s);
    this.changed();
  }

  private changed(): void {
    if (this.dirty) return;
    this.dirty = true;
    setImmediate(() => {
      this.dirty = false;
      if (this.emitter.listenerCount('snapshot') === 0) return;
      // The polls ask for one every round, changed or not; the window redraws for each, so only a change goes out.
      const s = this.snapshot(), json = JSON.stringify(s);
      if (json === this.sent) return;
      this.sent = json;
      this.emitter.emit('snapshot', s);
    });
  }

  private every(name: string, ms: number, f: () => Promise<void>): void {
    const run = (): void => {
      void f()
        .catch(report)
        .finally(() => {
          if (this.running) this.timers.set(name, setTimeout(run, ms));
        });
    };
    this.timers.set(name, setTimeout(run, ms));
  }
}

function report(e: unknown): void {
  console.error('switchboard core:', e);
}
