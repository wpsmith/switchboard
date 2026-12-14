// Domain types for Switchboard

import type { StatusFacts } from './status';
import type { PointsSummary } from './points';

export type MachineId = string; // 'local' or an ssh Host alias
export type MachineState = 'connected' | 'connecting' | 'signed-out' | 'unreachable';

export interface CustomPalette {
  id: string;
  name: string;
  basedOn: string;
  light: Record<string, string>;
  dark: Record<string, string>;
  overrides: { light: string[]; dark: string[] };
}

export interface Machine {
  id: MachineId;
  label: string;
  state: MachineState;
  since: number;
  enabled: boolean;
  /** Why its sessions can't be listed, e.g. `claude` missing from its PATH: the error text, shown in its row. */
  problem?: string;
  /** AWS profile for this machine, parsed from its SSH ProxyCommand. */
  awsProfile?: string;
  /** AWS region for this machine, parsed from its SSH ProxyCommand. */
  awsRegion?: string;
  /** The cloud provider its SSH goes through, from the CLI its ProxyCommand runs; shown as a glyph by its name. */
  cloud?: Cloud;
}

/** A cloud provider a machine's SSH can go through. More can join as their ProxyCommands become recognisable. */
export type Cloud = 'aws' | 'gcp' | 'azure';

export type ReplyTarget =
  | { kind: 'tmux'; machine: MachineId; pane: string; label: string } // pane = '%12', label = 'myproject:1'
  | { kind: 'herdr'; machine: MachineId; pane: string; label: string }
  | { kind: 'none' };

export type SessionStatus = 'busy' | 'idle' | 'ended';

export interface Session {
  id: string;
  machine: MachineId;
  name: string;
  cwd: string;
  transcriptPath: string;
  pid: number | null;
  status: SessionStatus;
  target: ReplyTarget;
  muted: boolean;
  lastActivity: number;
  /** When it was removed from Switchboard (spec 6.11); null or missing while it shows. Its ~/.claude files stay. */
  trashedAt?: number | null;
  /** When it was archived (spec 6.11): hidden until anything happens (shared/status wokeUp) or an ask; null or missing while it shows. */
  archivedAt?: number | null;
  /** Seen up to here: when the user last had its thread open, or Mark read's time. The store always fills it in. */
  seenAt?: number;
  /**
   * The poll says it's paused mid-turn on the user (`claude agents --json` status "waiting"): what for, such as
   * "permission prompt". Its status is idle then; the ask comes from the screen. Never stored.
   */
  waitingFor?: string;
  /** Its latest agent message or tool-run summary, raw. In the Snapshot only, never stored. */
  activity?: { text: string; ts: number };
  /** When its transcript was deleted (5.4). Set by the retention pass (checked at launch and daily). Snapshot-only, never stored. */
  historyGone?: number;
  /** Parent session id from Claude Code agent teams (spec 5.14). Snapshot-only, never stored. */
  parentId?: string;
}

export type ThreadItemKind = 'agent' | 'user' | 'tools' | 'receipt' | 'review' | 'gap';

export interface ThreadItem {
  id: string;
  sessionId: string;
  kind: ThreadItemKind;
  ts: number;
  text: string;
  source?: 'app' | 'terminal';
  askId?: string;
  reviewId?: string;
  /** `update`: it answers a status request; `turn-end`: the last agent line of a finished turn; `status`: a status request (user items). */
  mark?: 'update' | 'turn-end' | 'status';
  /** The images in a user message, as references: their bytes stay in the transcript (or the image cache). */
  images?: ThreadImage[];
}

/**
 * An image in a user message: where to read it, never its data. `n` is its "[Image #N]" label. `at` is the byte offset
 * of its transcript line and `block` its index among the line's image blocks; `path` is a "[Image: source: <path>]"
 * file. `problem`: why it can't be shown, known when read (not a PNG, JPEG, GIF or WebP).
 */
export interface ThreadImage {
  n: number;
  sha?: string;
  mime?: string;
  bytes?: number;
  at?: number;
  block?: number;
  path?: string;
  problem?: string;
}

/** An image for the preview, as a data: URL; or why it can't show, `tooLarge` past the preview cap. */
export type ImageResult = { ok: true; url: string; mime: string } | { ok: false; why: string; tooLarge?: boolean };

/** A home feed row (spec 5.8); `asked` is the status request an `update` answers. */
export interface FeedEntry {
  item: ThreadItem;
  asked?: ThreadItem;
}

export type AskKind = 'question-prompt' | 'text' | 'permission' | 'trust' | 'review' | 'machine' | 'failure';
export type AskState = 'open' | 'answered' | 'answered-in-terminal' | 'handled';

export interface Ask {
  id: string;
  sessionId: string | null;
  machine: MachineId;
  kind: AskKind;
  itemId: string | null;
  question: string;
  context: string;
  options: string[];
  blocked: boolean;
  since: number;
  state: AskState;
  answerItemId: string | null;
  closedAt: number | null;
}

export interface Todo {
  itemId: string;
  sessionId: string;
  done: boolean;
  createdAt: number;
  /** The text of the item it points at, for the sidebar row. */
  text: string;
}

export interface SavedAnswer {
  id: string;
  askId: string;
  question: string;
  answer: string;
  sessionName: string;
  savedAt: number;
}

export interface Review {
  id: string;
  machine: MachineId;
  file: string;
  url: string;
  /** The served page's <title>; the file name without its extension until that is read. */
  title: string;
  status: string;
  pendingNotes: number;
  listening: boolean;
  sessionId: string | null;
  lastSessionUuid: string | null;
  /** The folder of the session that made it, where a relaunch starts (spec 6.7). */
  lastSessionCwd: string | null;
}

export type NotifyEvent =
  | 'blocked'
  | 'went-ahead'
  | 'update'
  | 'reminder'
  | 'failed'
  | 'machine'
  | 'turn-finished'
  | 'not-sent'
  /** Nothing to act on: a turn that only reports progress, or a Notification hook that isn't about permission. */
  | 'info';

export type Delivery = 'panel+sound' | 'panel' | 'badge' | 'off';

export type DayName = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

/**
 * A quiet window (notification rules spec 4): panels and sounds become badge only from `from` to `to` (HH:MM, local)
 * on each of `days` it starts on (empty: every day), except for the events in `allow`. `from` = `to` is all day.
 */
export interface Schedule {
  name?: string;
  on: boolean;
  days: DayName[];
  from: string;
  to: string;
  allow: NotifyEvent[];
}

/** Notifications badge only until `until` (ISO time): for one agent (a session name), one session, or all; for `types`, or all. */
export interface Snooze {
  until: string;
  agent?: string;
  session?: string;
  types?: NotifyEvent[];
}

export interface Settings {
  notify: {
    delivery: Record<NotifyEvent, Delivery>;
    reminderEveryMin: 15 | 30 | 60;
    reminderMax: 1 | 3 | 5;
    /** Quiet hours: the first schedule, named "Quiet hours". */
    quiet: Omit<Schedule, 'name'>;
    /** More schedules, after quiet hours. */
    schedules: Schedule[];
    snoozes: Snooze[];
    /** Per agent (a session name): the events whose delivery differs from `delivery`. */
    agents: Record<string, Partial<Record<NotifyEvent, Delivery>>>;
    soundsOn: boolean;
    /** Seconds a panel that stays keeps its place before it moves into the deck at the bottom-right (spec 6.9); 0 at once. */
    stackAfterSec: number;
  };
  retentionDays: number;
  classifier: {
    /**
     * 'ollama': a local model through Ollama's Anthropic-compatible API (spec 6.4.1, Task G1). 'gateway': an
     * OpenAI-compatible server (`{baseUrl}/chat/completions`). 'anthropic' is the Anthropic API, coming soon: until it
     * comes, it means rules only. Unset in settings.json, it's chosen automatically by what's available
     * (asks/auto-provider.ts); the Snapshot and the classifier always get the one in force.
     */
    provider?: 'ollama' | 'bedrock' | 'gateway' | 'anthropic' | 'off';
    region?: string;
    profile?: string;
    /** The OpenAI-compatible gateway's base URL, http or https, such as `https://gateway.example.com/v1`. */
    baseUrl?: string;
    /** The model the gateway is asked for, as the gateway names it. */
    gatewayModel?: string;
    /** The Ollama model, as Ollama names it (`qwen3`, `hf.co/<owner>/<repo>:<quant>`); unset until one is set up. */
    model?: string;
    /** How long Ollama keeps the local model loaded after a call, as Ollama writes it (`30m`, `2h`, seconds); unset is 30m. */
    keepAlive?: string;
    /** "Not now" on the local model setup card; Settings → Model settings still has the steps. */
    setupDismissed?: boolean;
  };
  /** The Claude settings editor (claude settings editor spec 5.10). */
  claude: {
    /** The local Ollama model that groups permission insights; unset picks one (`pickInsightsModel`). */
    insights: { model?: string };
  };
  /** Summarize a thread (main spec, "Summarize"). */
  summary: {
    /** The model asked in place of the ask-detection one (classifier.model, classifier.gatewayModel, or Haiku on Bedrock). */
    model?: string;
  };
  hosts: Record<MachineId, boolean>;
  launchAtLogin: boolean;
  /** The `switchboard` terminal command (spec 5.5, 5.6). */
  cli: {
    installed?: boolean;
    /** A shorter name for the command, such as `sb`. */
    shortName?: string;
    /** Short names for subcommands: alias -> subcommand. */
    aliases: Record<string, string>;
    /** Whether the terminal command may send text to agents (capability `agents.send`). */
    allowSend: boolean;
  };
  /** Set once the hook-setup view has been offered (or wasn't needed); unset means first run (spec 6.9). */
  hooksOffered?: boolean;
  /** App state: set by Setup's Not now, or once every Required row is done; unset opens Setup at launch (setup spec 3.10). */
  setupOffered?: boolean;
  /** The Setup screen (setup spec 2): whether it looks up newer versions of the tools it lists. */
  setup: {
    checkUpdates: boolean;
    /** Run Claude Code's own `claude update` by itself when a newer version is out (setup spec 3.8). */
    autoUpdateClaude: boolean;
  };
  /** Set once the first-launch import has read every transcript; unset means it hasn't finished (spec 6.2). */
  imported?: boolean;
  /** The New session form's last Settings choice (spec 6.10): a settings file's path, or '' for settings.json alone. */
  launch?: { settingsFile?: string };
  /** The home pane (home feed spec 5.7). */
  home: { view: 'home' | 'overview'; sortOrder: 'oldest' | 'newest' };
  /** The view the app opens on (home feed spec 5.2); 'last' is the remembered one, home.view. */
  view: { default: 'last' | 'home' | 'overview' | 'focus' };
  /** Whether the sidebar shows (⌘B, view.toggleSidebar). */
  sidebar: { visible: boolean };
  /** Sending (spec 6.5): how many times a held message is resent on its own, once Claude's input box is back. */
  send: { autoResend: 0 | 1 | 2 | 3 | 4 | 5 };
  /** Which app Show in terminal opens a new window in (spec 6.9); auto is iTerm when it's installed, then Ghostty, else Terminal. */
  terminal: { app: 'auto' | 'iterm' | 'ghostty' | 'terminal' };
  /** App state: when the user last chose Mark all as seen; unset means everything since yesterday is new. */
  homeSeenAt?: number;
  /** Ask for status (ask-for-status spec 5.8): what it types, and how long an update is shown instead of asking again. */
  status: { prompt: string; reuseWithinMin: number };
  /** Appearance settings (colour palettes spec 5.2). */
  appearance: {
    palette: string;
    mode: 'system' | 'light' | 'dark';
    markFollowsAccent: boolean;
    customPalettes: CustomPalette[];
  };
  /** Beta features (cafe spec 3): off until turned on in Settings → Beta. */
  beta: {
    cafe: boolean;
    cafeTheme: string;
    /** How many archived agents stand outside the window, the most recently archived first; 0 hides them (Q7). */
    cafeArchivedShown: number;
    /** The Café's sounds; off by default, the Sounds pill in the Café's own controls flips it (Q6, answered 2026-12-14). */
    cafeSounds: boolean;
    /**
     * Your character (3.4): a cast model id; colour per slot ('skin', 'hair', 'top', …) → '#rrggbb'; accessories
     * from 'glasses' | 'sunglasses' | 'hearing' (none is []); and whether you use a wheelchair. '' and {} use the theme's own player.
     */
    cafePlayer: { model: string; colours: Record<string, string>; accessories: string[]; wheelchair: boolean };
    /** Points and levels (5.16): the daily tally, badges and levels. Off hides them and pauses counting. */
    cafePoints: boolean;
  };
}

/** An API key kept with safeStorage in the data folder, never in settings.json (spec 6.4.1). */
export type SecretName = 'bedrock' | 'gateway';

/** An AWS sign-in (aws spec 3.1). Never a token: the sign-in page's URL stays in main. */
export interface AwsSignIn {
  profile: string;
  state: 'running' | 'done' | 'failed';
  /** The one-time code, when the CLI printed one. */
  code?: string;
  /** There's a sign-in page to open again. */
  page?: boolean;
  error?: string;
  /** done: the machines that connected again, by label, and whether ask detection was reset. */
  reconnected?: string[];
  classifier?: boolean;
}

/** What a Sign in to AWS would do (aws spec 3.2). */
export interface AwsPlan {
  profile: string | null;
  /** The AWS CLI is on PATH. */
  cli: boolean;
  /** The profile is in `aws configure list-profiles`. */
  exists: boolean;
  /** Its SSO session (or start URL), when it has one. */
  session: string | null;
  /** The other signed-out machines (labels), and 'ask detection', on the same session or profile. */
  covers: string[];
}

/** A saved Bedrock API key wins; then the AWS profile, from Claude Code's settings.json env or Settings; else neither. */
export type BedrockAuth = { using: 'key' } | { using: 'profile'; profile: string; fromClaude: boolean; /** aws spec 3.4 */ expired?: boolean } | { using: 'none' };

export interface Snapshot {
  machines: Machine[];
  sessions: Session[];
  asks: Ask[];
  todos: Todo[];
  reviews: Review[];
  settings: Settings;
  classifierStatus: 'model' | 'rules-only';
  /** Why the provider in force was chosen automatically (no classifier.provider in settings.json), e.g. "Ollama is installed". */
  classifierAuto?: string;
  /** Which API keys are saved (spec 6.4.1). Never the keys themselves: they stay in main. */
  secrets?: Record<SecretName, boolean>;
  /** How Bedrock signs in, while it's the provider. */
  bedrockAuth?: BedrockAuth;
  /** The last AWS sign-in (aws spec 3.1), from its start until the next one. */
  awsSignIn?: AwsSignIn;
  /** The model that last answered, e.g. `anthropic.claude-haiku-4-5` after a fallback from 5.5 (spec 6.4.1); absent before any answer. */
  classifierModel?: string;
  /** First-launch import progress in transcript files; absent when no import is running. */
  importing?: { done: number; total: number };
  /** A downloaded, checked update (spec 6.12): offered, or set to install when the app quits. */
  update?: { version: string; state: 'ready' | 'on-quit' };
  /** The local model's setup (spec 6.4.1), while the provider is 'ollama': what's missing, and a download in progress. */
  modelSetup?: ModelSetup;
  /** The app's version (package.json); dev runs add "-dev". Shown after the title bar's name. */
  version?: string;
  /** Why the last update check failed (offline, GitHub's rate limit, a failed download); shown in Settings. */
  updateProblem?: string;
  /** settings.json errors and warnings (spec 5.4); empty when it reads cleanly. */
  configProblems: ConfigProblem[];
  /** Held messages waiting to be resent, or given up on, oldest first; absent when there are none. */
  resends?: Resend[];
  /** What installing the `switchboard` command last did or found in the way (spec 5.5); `undo` offers Undo. */
  cliNote?: { text: string; undo: boolean };
  /** Ask for status (ask-for-status spec 5.3): each session's status facts, by session id; in memory in main. */
  statusFacts: Record<string, StatusFacts>;
  /** The Setup screen (setup spec 2); absent until the first check finishes. */
  setup?: SetupState;
  /** The Café's points (spec 5.16): today's tally, experience, level, the last 7 days, badges and per-session activity. Absent while `beta.cafePoints` is off. */
  points?: PointsSummary;
}

/** A row of the Setup screen (setup spec 2). */
export type SetupId = 'path' | 'claude' | 'hook' | 'tmux' | 'herdr' | 'gh' | 'ghAuth' | 'ollama' | 'model' | 'aws' | 'awsAuth' | 'cli';

export interface SetupRow {
  id: SetupId;
  /** checking: first check not back yet; missing: Install; busy: installing or updating; failed: `error`;
   *  you: waiting on the user outside the app (`note` says what); blocked: needs another row first (`note`);
   *  update: a newer version (`latest`); done. */
  state: 'checking' | 'missing' | 'busy' | 'failed' | 'you' | 'blocked' | 'update' | 'done';
  version?: string;
  latest?: string;
  /** Where the copy on PATH is. */
  path?: string;
  /** Setup installed this copy, so Install/Update may replace it. */
  managed?: boolean;
  /** One line under the name: the plan, why it's blocked, how to update a copy that isn't managed, what to do. */
  note?: string;
  /** The Details disclosure: label -> value (URLs, checksums, destination). */
  details?: [string, string][];
  /** What the button does; absent: no button. */
  action?: 'install' | 'update' | 'repair' | 'open' | 'recheck' | 'login' | 'terminal';
  /** busy: bytes done of total (total 0: unknown), and the step. */
  progress?: { done: number; total: number; step: 'download' | 'verify' | 'install' };
  error?: string;
  /** ghAuth while signing in: the one-time code gh printed. */
  code?: string;
}

export interface SetupState {
  rows: SetupRow[];
  /** Rows in state 'update' whose action isn't absent, SETUP_EXTRAS aside (what the gear dot counts). */
  updates: number;
  /** When latest versions were last looked up (ms), or null. */
  checkedAt: number | null;
  /** What Claude Code's last automatic update did, for a note in the sidebar; absent before one ran. */
  notice?: string;
}

/** One entry of keybindings.json (spec 5.4). `command: "-id"` removes the earlier bindings of `id` (of `key` only, if given). */
export interface Keybinding {
  key: string;
  command: string;
  when?: string;
  args?: unknown;
}

export interface ConfigProblem {
  file: string;
  line?: number;
  message: string;
}

/** Where Ollama stands, checked in this order (spec 6.4.1). */
export type OllamaState = 'not-installed' | 'not-running' | 'no-model' | 'ready';

export interface ModelSetup {
  state: OllamaState;
  /** The models Ollama has (`GET /api/tags`). */
  models: string[];
  /** A model being pulled: bytes done of total; `error` when it failed. */
  pull?: { model: string; done: number; total: number; error?: string };
  /** The model the picker suggests first, for this Mac's memory (`recommendedModel`); never set by itself. */
  recommended?: { model: string; reason: string };
}

/** A Hugging Face search result. */
export interface HfModel {
  id: string;
  downloads: number;
}

export interface LaunchForm {
  machine: MachineId;
  dir: string;
  name: string;
  prompt: string;
  where: 'tmux' | 'herdr';
  /** A ~/.claude settings file's absolute path, passed as `--settings` (spec 6.10); unset means settings.json alone. Local only. */
  settingsFile?: string;
}

export type HeldReason =
  | 'menu-showing'
  /** Claude's input box isn't showing (the screen isn't ready, or shows something else); nothing was typed. */
  | 'not-ready'
  | 'pane-gone'
  | 'wrong-process'
  | 'machine-offline'
  | 'read-only'
  | 'error';

/** An image sent with a reply (spec 6.5): max 5 per message, each under 10 MB. */
export interface ImageUpload {
  name: string;
  mime: string;
  dataBase64: string;
}

export type SendResult =
  | { ok: true; receipt: string }
  /** `resend`: the held message waits in Snapshot.resends under this id, to go when Claude's input box is back. */
  | { ok: false; held: HeldReason; detail: string; resend?: string };

/**
 * A held message from the window, waiting to be resent (send.autoResend) or, its resends used up, for the user to
 * send it again. `tries`: resends made so far, of `of`. `detail`: why the last try was held.
 */
export interface Resend {
  id: string;
  sessionId: string;
  text: string;
  askId?: string;
  tries: number;
  of: number;
  state: 'waiting' | 'gave-up';
  detail: string;
  /** Ask for status's prompt, or text worded as a status request: its echo is marked `status` (ask-for-status 5.2). */
  status?: true;
}

// Interfaces shared across wave W2, so parallel tasks compile against the same shapes:
export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface CommandRunner {
  readonly machine: MachineId;
  /** input goes to stdin; bytes for binary data such as an image (spec 6.5). */
  run(argv: string[], opts?: { input?: string | Uint8Array; timeoutMs?: number }): Promise<RunResult>;
  stream(argv: string[], onData: (chunk: string) => void): { stop(): void; done: Promise<RunResult> };
  /** The argv a terminal window on this Mac runs to use argv interactively on this machine; argv itself if missing. */
  terminalArgv?(argv: string[]): string[];
}

export type ClassifyFn = (
  text: string
) => Promise<{ isAsk: boolean; blocked: boolean; options: string[] } | null>;

export type DeepPartial<T> = T extends object
  ? {
      [P in keyof T]?: DeepPartial<T[P]>;
    }
  : T;

export interface HookMessage {
  event: 'stop' | 'notification';
  sessionId: string;
  message: string;
  cwd: string;
  env: {
    TMUX_PANE?: string;
    ITERM_SESSION_ID?: string;
    __CFBundleIdentifier?: string;
  };
  tty: string | null;
  /** Stop: the turn's last assistant message (`last_assistant_message`), when Claude Code sends it. */
  lastMessage?: string;
  /** Notification: `notification_type`, such as permission_prompt or idle_prompt, when Claude Code sends it. */
  kind?: string;
}

/** A hook in a Claude settings file that looks like a notification script (spec 6.9, hooks/notify-hooks.ts). */
export interface NotifyHook {
  id: string;
  path: string;
  /** How the screen names the file, e.g. `~/.claude/settings.json` or `api-7a: .claude/settings.local.json`. */
  file: string;
  event: string;
  command: string;
  /** What in the command matched, in words: `terminal-notifier`, `afplay (plays a sound)`. */
  matched: string;
}

