// IPC contract for Switchboard

import type {
  AwsPlan,
  Snapshot,
  ThreadItem,
  SendResult,
  ImageUpload,
  SavedAnswer,
  Settings,
  LaunchForm,
  MachineId,
  MachineState,
  NotifyEvent,
  DeepPartial,
  HfModel,
  FeedEntry,
  Keybinding,
  SecretName,
  NotifyHook,
  SetupId,
  ImageResult
} from './types';
import type { CommandInfo, CommandResult, RunCommand } from './commands';
import type { BackupInfo, Insights, SettingsFileRef, WriteResult } from './claude-settings';
import type { SearchEvent, SearchFilters, SearchResults } from './search';
import type { AskStatusResult } from './status';
import type { SummaryResult } from './summary';
import type { Mention } from './mentions';
import type { BadgeId } from './points';

export type ImageAction = 'copy' | 'save' | 'reveal';

/** Thread items per getThread page; a shorter page means the session's first item is in it. */
export const THREAD_PAGE = 500;

export interface InboxApi {
  getSnapshot(): Promise<Snapshot>;
  /** The newest THREAD_PAGE items, oldest first; with beforeId, the page just older than that item. */
  getThread(sessionId: string, beforeId?: string): Promise<ThreadItem[]>;
  /** The home feed (spec 5.8): marked items, receipts and gaps since `since`, newest first, at most 500. */
  getFeed(since: number): Promise<FeedEntry[]>;
  /** A user item's image `index` (thread images), for its chip and the preview: a PNG, JPEG, GIF or WebP data: URL, or why not. */
  image(itemId: string, index: number): Promise<ImageResult>;
  /** The preview's Copy image, Save as… and Open in Finder (local sessions): null once done or cancelled, else why not. */
  imageAction(itemId: string, index: number, action: ImageAction): Promise<string | null>;
  /** Raises the session's seenAt to `ts` (never lowers it). */
  markSeen(sessionId: string, ts: number): Promise<void>;
  /** images (spec 6.5, Task 31): pasted, dropped or picked in the composer; saved as PNGs and listed after the text. */
  send(sessionId: string, text: string, askId?: string, images?: ImageUpload[]): Promise<SendResult>;
  answerOption(askId: string, optionIndex: number): Promise<SendResult>;
  /**
   * Ask for status (ask-for-status spec 5.2): blocked, pending or reusable, it says why and types nothing; otherwise it
   * types `status.prompt` and writes its receipt. `fresh` (Ask anyway) always types; `waitMs` waits that long for the reply.
   */
  askStatus(sessionId: string, opts?: { fresh?: boolean; waitMs?: number }): Promise<AskStatusResult>;
  /**
   * Summarize (main spec, "Summarize"): the session's last summary, kept in memory, or with `refresh` (or none yet) a
   * new one from the model in force. A call while one runs gets that one. Never throws: a failure is its one-line reason.
   */
  summarize(sessionId: string, refresh?: boolean): Promise<SummaryResult>;
  /** Takes a held message off Snapshot.resends (Edit, Delete): its text, or null if it's gone or being typed right now. */
  cancelResend(id: string): Promise<string | null>;
  /** Send again: a given-up held message, sent now as a new send. */
  sendAgain(id: string): Promise<SendResult>;
  /**
   * Shows the agent context menu at the cursor (ask-for-status spec 5.5): Open, Ask for status, Show in terminal,
   * Mute, Remove. Items run commands through the registry.
   */
  /** The agent menu at the cursor; `part` 'notify': its Notifications items alone (the thread header's bell). */
  showAgentMenu(sessionId: string, part?: 'notify'): Promise<void>;
  markHandled(askId: string): Promise<void>;
  reopen(askId: string): Promise<void>;
  toggleTodo(itemId: string): Promise<void>;
  setTodoDone(itemId: string, done: boolean): Promise<void>;
  saveAnswer(askId: string): Promise<void>;
  /**
   * Records a regular's badge (spec 5.16): the window finds it from the cast map and asks main to store it, so it
   * survives the session going. Main rejects an `id` that isn't a regular badge, or a `scope` not of the form
   * `regular:<themeId>:<regularId>`. A no-op while `beta.cafePoints` is off.
   */
  recordBadge(id: BadgeId, scope: string): Promise<void>;
  /** Reset progress (spec 3.2): empties the points tables (the tally, experience and badges). */
  resetPoints(): Promise<void>;
  searchSaved(q: string): Promise<SavedAnswer[]>;
  setMuted(sessionId: string, muted: boolean): Promise<void>;
  /** Removes the agent from Switchboard (spec 6.11): a database flag only; its open asks close as handled. */
  trashSession(sessionId: string): Promise<void>;
  /** Hides the agent until anything happens (spec 6.11): its asks and panels are untouched. */
  archiveSession(sessionId: string): Promise<void>;
  /** Brings a removed or archived agent back. */
  restoreSession(sessionId: string): Promise<void>;
  updateSettings(patch: DeepPartial<Settings>): Promise<void>;
  previewLaunch(form: LaunchForm): Promise<string>;
  launch(form: LaunchForm): Promise<SendResult>;
  listFolders(machine: MachineId, path: string): Promise<string[]>;
  /** This Mac's ~/.claude settings files besides settings.json, as absolute paths, sorted (spec 6.10). Names only; never read. */
  listClaudeSettingsFiles(): Promise<string[]>;
  /**
   * The composer's typeaheads (spec: composer typeahead): the agents, skills and commands in the session's ~/.claude, its
   * project's .claude and its enabled plugins, on its machine. Frontmatter name and description only; cached per machine
   * and folder. [] when its machine can't be reached.
   */
  listMentions(sessionId: string): Promise<Mention[]>;
  relayNotes(reviewId: string): Promise<SendResult>;
  relaunchForReview(reviewId: string): Promise<SendResult>;
  endReview(reviewId: string): Promise<void>;
  reviewUrl(reviewId: string): Promise<string>;
  /** aws spec 3.2: 'run' signs in with the machine's AWS profile, 'copy' copies the command, 'setup' opens aws configure sso. */
  signIn(machine: MachineId, mode: 'run' | 'copy' | 'setup'): Promise<void>;
  /** The same for Bedrock's AWS profile. */
  bedrockSignIn(mode: 'run' | 'setup'): Promise<void>;
  /** Opens the running sign-in's page again, or cancels it. */
  signInPage(what: 'open' | 'cancel'): Promise<void>;
  /** The CLI, the profile, its SSO session and what else a sign-in covers; names only (aws spec 3.2). */
  awsPlan(target: { machine: MachineId } | { bedrock: true }): Promise<AwsPlan>;
  /** Probes the machine now ("I've signed in", "Try again"); connected closes its machine ask (spec 6.8). */
  checkMachine(machine: MachineId): Promise<MachineState>;
  focusTerminal(sessionId: string): Promise<void>;
  /** The session whose thread is on screen, or null when none is or the window is hidden or unfocused (Ruling 26). */
  setViewing(sessionId: string | null): Promise<void>;
  /**
   * What installing Switchboard's hook would change in Claude's settings.json (spec 6.9, Ruling 30). `update`: a
   * Switchboard hook is there but runs another command (the app moved), so the change repoints it.
   */
  hookPlan(): Promise<{ needed: boolean; update?: boolean; diff: string; settingsPath: string; installed?: boolean; removeDiff?: string }>;
  /** Makes that change, after backing the file up. */
  hookApply(): Promise<{ backupPath: string }>;
  /** Takes every Switchboard hook entry (`installed`, `removeDiff`) out of that file, after backing it up; other hooks stay. */
  hookRemove(): Promise<{ backupPath: string }>;
  /** Other hooks in Claude's settings files (user, projects' shared and local) that look like notification scripts. Reads only. */
  hookScan(): Promise<NotifyHook[]>;
  /** Removes one (`remove`), or swaps it for Switchboard's hook (`replace`); each file changed is backed up first. */
  hookFix(id: string, action: 'replace' | 'remove'): Promise<{ receipts: { path: string; backupPath: string; what: string }[] }>;
  /** Checks GitHub for a newer release now (spec 6.12); problems land in Snapshot.updateProblem. */
  checkForUpdates(): Promise<void>;
  /** The update offer's choice: Restart now, Install when I quit, or Later. */
  installUpdate(when: 'now' | 'quit' | 'later'): Promise<void>;
  // Local models (spec 6.4.1, Task G1); progress and state land in Snapshot.modelSetup.
  /** Checks Ollama now: installed, running, the model there. The setup card calls it every 5 s while it shows. */
  checkModels(): Promise<void>;
  /** "Open Ollama" (`open -a Ollama`) or "Install Ollama" (ollama.com/download in the browser), only on a click. */
  openOllama(what: 'app' | 'download'): Promise<void>;
  /** Hugging Face GGUF models matching `q`, most downloaded first. */
  searchModels(q: string): Promise<HfModel[]>;
  /** A Hugging Face model's quantizations, from its .gguf file names. */
  modelQuants(id: string): Promise<string[]>;
  /** Pulls `model` through Ollama (`hf.co/<id>:<quant>`, or an Ollama library name); when done it becomes classifier.model. */
  pullModel(model: string): Promise<void>;
  /** Stops the pull in progress. */
  cancelPull(): Promise<void>;
  // Setup (setup spec 3.8); rows land in Snapshot.setup.
  /** Checks every row on this Mac; with `latest`, also looks up the newest versions (Check again). */
  setupCheck(latest?: boolean): Promise<void>;
  /** The row's one action (Install, Update, Sign in, ...). Rejects with the reason the row then shows. */
  setupAct(id: SetupId): Promise<void>;
  /** Stops a row's download, gh's sign-in or the model pull; the row goes back to what it was. */
  setupCancel(id: SetupId): Promise<void>;
  /** Saves an API key (spec 6.4.1) with safeStorage; the window never gets it back, only Snapshot.secrets. */
  setSecret(name: SecretName, value: string): Promise<void>;
  clearSecret(name: SecretName): Promise<void>;
  /** Every registered command (spec 5.1), without handlers. */
  listCommands(): Promise<CommandInfo[]>;
  /** Runs a command as the app's own UI (caller `ui`). Never rejects: a failure is `{ ok: false }`. */
  executeCommand(id: string, args?: unknown): Promise<CommandResult>;
  /** The default keybindings followed by keybindings.json's entries (spec 5.4); keys.ts resolves them. */
  getKeybindings(): Promise<Keybinding[]>;
  /** Appends a binding to keybindings.json, keeping its comments. Rejects when the file doesn't parse. */
  addKeybinding(b: Keybinding): Promise<void>;
  /** Sets the Dock icon to a PNG data URL (colour palettes spec 5.7). */
  setDockIcon(pngDataUrl: string): Promise<void>;
  /**
   * settings.json's or keybindings.json's text (`{}` or `[]` when there's none), its hash (null when there's none),
   * and the JSON Schema it's edited with.
   */
  readConfigFile(which: ConfigFile): Promise<{ text: string; hash: string | null; schema: object }>;
  /**
   * Writes the whole file, after a backup (writeSettingsFile, kind 'switchboard'), and returns its new hash. Rejects,
   * writing nothing, when it isn't JSONC holding an object (settings) or a list (keybindings), or when the file's hash
   * isn't `baseHash` any more ("changed on disk").
   */
  writeConfigFile(which: ConfigFile, text: string, baseHash: string | null): Promise<string>;
  /**
   * Search across sessions (search spec 5.9): the stored-message results at once; transcript hits follow as
   * onSearchEvent events. It cancels any earlier id; events for an older id are dropped on both sides.
   */
  search(id: number, query: string, filters: SearchFilters): Promise<SearchResults>;
  cancelSearch(id: number): Promise<void>;
  /** The item, with the one before and the one after it. */
  getAround(sessionId: string, itemId: string): Promise<ThreadItem[]>;
  onSnapshot(cb: (s: Snapshot) => void): () => void;
  onSearchEvent(cb: (e: SearchEvent) => void): () => void;
  /** Main runs a `runsIn: 'renderer'` command in the window. */
  onRunCommand(cb: (c: RunCommand) => void): () => void;
  /** Main asks the window to open a session, for example from the menu bar or a panel (Ruling 24). */
  onNavigate(cb: (v: NavigateTo) => void): () => void;
}

/** Switchboard's own files, which All settings edits as JSON. */
export type ConfigFile = 'settings' | 'keybindings';

/** A session (on `askId`, or a tab), or with `signin` the Sign in to AWS dialog for that machine. */
export interface NavigateTo {
  sessionId?: string;
  askId?: string;
  tab?: string;
  signin?: MachineId;
  /** A screen by its view kind: 'asks' is Model settings (a Bedrock sign-in notification). */
  view?: 'asks';
}

/** What Core serves; main sends onNavigate, onRunCommand and setDockIcon itself (see ipc-handlers and appearance.ts). */
export type CoreApi = Omit<InboxApi, 'onNavigate' | 'onRunCommand' | 'setDockIcon'>;

/** main -> renderer, carrying a NavigateTo. */
export const NAVIGATE_CHANNEL = 'inbox:navigate';
/** main -> renderer, carrying a RunCommand. */
export const RUN_COMMAND_CHANNEL = 'inbox:runCommand';

export const CHANNELS: { [K in keyof CoreApi]: K extends 'onSearchEvent' ? 'inbox:searchEvent' : `inbox:${K}` } = {
  getSnapshot: 'inbox:getSnapshot',
  getThread: 'inbox:getThread',
  getFeed: 'inbox:getFeed',
  image: 'inbox:image',
  imageAction: 'inbox:imageAction',
  markSeen: 'inbox:markSeen',
  send: 'inbox:send',
  answerOption: 'inbox:answerOption',
  askStatus: 'inbox:askStatus',
  summarize: 'inbox:summarize',
  cancelResend: 'inbox:cancelResend',
  sendAgain: 'inbox:sendAgain',
  showAgentMenu: 'inbox:showAgentMenu',
  markHandled: 'inbox:markHandled',
  reopen: 'inbox:reopen',
  toggleTodo: 'inbox:toggleTodo',
  setTodoDone: 'inbox:setTodoDone',
  saveAnswer: 'inbox:saveAnswer',
  recordBadge: 'inbox:recordBadge',
  resetPoints: 'inbox:resetPoints',
  searchSaved: 'inbox:searchSaved',
  setMuted: 'inbox:setMuted',
  trashSession: 'inbox:trashSession',
  archiveSession: 'inbox:archiveSession',
  restoreSession: 'inbox:restoreSession',
  updateSettings: 'inbox:updateSettings',
  previewLaunch: 'inbox:previewLaunch',
  launch: 'inbox:launch',
  listFolders: 'inbox:listFolders',
  listClaudeSettingsFiles: 'inbox:listClaudeSettingsFiles',
  listMentions: 'inbox:listMentions',
  relayNotes: 'inbox:relayNotes',
  relaunchForReview: 'inbox:relaunchForReview',
  endReview: 'inbox:endReview',
  reviewUrl: 'inbox:reviewUrl',
  signIn: 'inbox:signIn',
  bedrockSignIn: 'inbox:bedrockSignIn',
  signInPage: 'inbox:signInPage',
  awsPlan: 'inbox:awsPlan',
  checkMachine: 'inbox:checkMachine',
  focusTerminal: 'inbox:focusTerminal',
  setViewing: 'inbox:setViewing',
  hookPlan: 'inbox:hookPlan',
  hookApply: 'inbox:hookApply',
  hookRemove: 'inbox:hookRemove',
  hookScan: 'inbox:hookScan',
  hookFix: 'inbox:hookFix',
  checkForUpdates: 'inbox:checkForUpdates',
  installUpdate: 'inbox:installUpdate',
  checkModels: 'inbox:checkModels',
  openOllama: 'inbox:openOllama',
  searchModels: 'inbox:searchModels',
  modelQuants: 'inbox:modelQuants',
  pullModel: 'inbox:pullModel',
  cancelPull: 'inbox:cancelPull',
  setupCheck: 'inbox:setupCheck',
  setupAct: 'inbox:setupAct',
  setupCancel: 'inbox:setupCancel',
  setSecret: 'inbox:setSecret',
  clearSecret: 'inbox:clearSecret',
  listCommands: 'inbox:listCommands',
  executeCommand: 'inbox:executeCommand',
  getKeybindings: 'inbox:getKeybindings',
  addKeybinding: 'inbox:addKeybinding',
  readConfigFile: 'inbox:readConfigFile',
  writeConfigFile: 'inbox:writeConfigFile',
  search: 'inbox:search',
  cancelSearch: 'inbox:cancelSearch',
  getAround: 'inbox:getAround',
  onSnapshot: 'inbox:onSnapshot',
  onSearchEvent: 'inbox:searchEvent'
};

/**
 * The review tab's web view (spec 6.7): a WebContentsView main lays over the page's `.rv-page` box.
 * Main loads `reviewUrl(id)` in it, so the page never picks the URL.
 */
export interface ReviewViewApi {
  showReview(reviewId: string, bounds: { x: number; y: number; width: number; height: number }): Promise<void>;
  hideReview(): Promise<void>;
  openReviewInBrowser(reviewId: string): Promise<void>;
}

export const REVIEW_CHANNELS: { [K in keyof ReviewViewApi]: `review:${K}` } = {
  showReview: 'review:showReview',
  hideReview: 'review:hideReview',
  openReviewInBrowser: 'review:openReviewInBrowser'
};

/** The Claude settings editor (plan Task 7): served by ClaudeSettingsService beside Core, on its own channels. */
export interface OpenedFile {
  ref: SettingsFileRef;
  /** null: missing (the renderer shows `{}` or `[]` as a new buffer). */
  text: string | null;
  hash: string | null;
  schema: object | null;
  /** The schema copy's fetchedAt. */
  schemaDate: number | null;
  /** Its source, for the rule completion. */
  rulePattern: string | null;
  /** Where this file's backups go in the data folder, for Previous versions. */
  backupsFolder: string;
}
export type ClaudeEvent = { kind: 'changed'; path: string; hash: string | null } | { kind: 'refined'; path: string };
export interface ClaudeFilesApi {
  listSettingsFiles(): Promise<SettingsFileRef[]>;
  /** Reads the file and watches it until the next open or close. Refreshes the schema if it's over a day old (in the background). */
  openSettingsFile(path: string): Promise<OpenedFile>;
  closeSettingsFile(): Promise<void>;
  saveSettingsFile(path: string, text: string, baseHash: string | null, saveAnyway: boolean): Promise<WriteResult>;
  listBackups(path: string): Promise<BackupInfo[]>;
  readBackup(path: string, file: string): Promise<string>;
  refreshSchema(): Promise<{ ok: boolean; schemaDate: number }>;
  /** Permission insights for `text`, the buffer (plan Task 12). null for any other kind, or text that doesn't parse. */
  getInsights(path: string, text: string): Promise<Insights | null>;
  /** Up to 10 distinct commands, paths or domains `rule` matches with that outcome, read from the transcripts just now. */
  insightExamples(path: string, rule: string, outcome: 'ran' | 'rejected'): Promise<string[]>;
  /**
   * Removes each target's own line (the project copy the saved user `rule` covers) from its file, when the file's
   * hash still matches: one edit and one writeSettingsFile per file. One result per file.
   */
  removeRuleFromProjects(rule: string, list: 'allow' | 'deny' | 'ask', targets: { path: string; hash: string; rule: string }[]): Promise<{ path: string; result: WriteResult }[]>;
  onClaudeEvent(cb: (e: ClaudeEvent) => void): () => void;
}
export const CLAUDE_CHANNELS: { [K in Exclude<keyof ClaudeFilesApi, 'onClaudeEvent'>]: `claude:${K}` } = {
  listSettingsFiles: 'claude:listSettingsFiles',
  openSettingsFile: 'claude:openSettingsFile',
  closeSettingsFile: 'claude:closeSettingsFile',
  saveSettingsFile: 'claude:saveSettingsFile',
  listBackups: 'claude:listBackups',
  readBackup: 'claude:readBackup',
  refreshSchema: 'claude:refreshSchema',
  getInsights: 'claude:getInsights',
  insightExamples: 'claude:insightExamples',
  removeRuleFromProjects: 'claude:removeRuleFromProjects'
};
/** main -> renderer, carrying a ClaudeEvent. */
export const CLAUDE_EVENT_CHANNEL = 'claude:event';

/** What a floating panel shows (spec 6.9): the notify request, and when it closes by itself. */
export interface PanelView {
  event: NotifyEvent;
  sessionId: string | null;
  askId: string | null;
  title: string;
  /** The title to show (notification rules spec 2); unset, one is made from the event. */
  heading?: string;
  subtitle?: string;
  body: string;
  options: string[];
  closeMs: number | null;
}

/** panel -> main: what the user did on the panel. Main knows which panel from the sender. */
export type PanelAction =
  | { kind: 'answer'; i: number }
  | { kind: 'reply' }
  | { kind: 'send'; text: string }
  | { kind: 'open' }
  | { kind: 'terminal' }
  | { kind: 'dismiss' }
  /** The snooze menu (notification rules spec 6): snooze its type or its agent, or mute its session. */
  | { kind: 'snooze' }
  /** The pause button on a panel that closes by itself: on stops its countdown until it's pressed again. */
  | { kind: 'pause'; on: boolean }
  | { kind: 'height'; px: number }
  /** Opens the deck into a column (its edges or "+N"), or shuts it (Show less). */
  | { kind: 'deck'; open: boolean };

export const PANEL_CHANNEL = 'panel:act';
/**
 * A stacked panel's part in the deck (spec 6.9): `behind` is how many cards are behind it while it's the shut
 * deck's top card (its page draws up to DECK_EDGES of their edges under its card, and a "+N"); `less`, it's the
 * open deck's newest card, with Show less above it; `hidden`, it's behind the top card, off screen.
 */
export interface DeckView {
  behind: number;
  less: boolean;
  hidden: boolean;
}
/** How many cards behind the deck's top card peek out under it. */
export const DECK_EDGES = 2;
/** main -> panel, on PANEL_STATE_CHANNEL: its countdown bar stops or restarts; its part in the deck. */
export type PanelState = 'paused' | 'resumed' | { deck: DeckView } | { heading: string; subtitle?: string };
/** main -> panel: the pointer is over the panel ('paused') or has left it ('resumed'). */
export const PANEL_STATE_CHANNEL = 'panel:state';

export interface PanelApi {
  act(a: PanelAction): Promise<SendResult | void>;
  onState(cb: (s: PanelState) => void): void;
}
