# Switchboard v1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. This plan is meant to run as a **dynamic workflow** (see "Execution" below): tasks in the same wave run in parallel, each in its own git worktree, and each passes a spec review and a code review before it merges.

**Goal:** A locally installed macOS Electron app that gathers every Claude Code session's asks and updates, on this Mac and on EC2 hosts over SSH, into one "Waiting on you" queue and per-session threads. The user can reply into tmux or herdr panes, keep to-dos and saved answers, and handle Lavish reviews. Its own floating panels replace `notify.sh`.

**Architecture:** The main process does all the work. It discovers sessions, follows transcripts, detects asks, sends text, runs SSH, Lavish and hooks, stores data in SQLite, and owns the panels and the tray. It is built from small, pure modules behind a `CommandRunner` interface, so the same code drives local and remote machines. The renderer is the prototype's UI, ported, and talks to the main process over one typed IPC contract (`InboxApi`) that is frozen in Task 2.

**Tech Stack:** Electron and TypeScript (electron-vite), Vitest for unit tests, Testcontainers for Node (sshd with tmux in Docker) for integration tests, Playwright for Electron UI tests, `node:sqlite` for the store, `@anthropic-ai/bedrock-sdk` and `@anthropic-ai/sdk` for the ask classifier, and electron-builder to build an unsigned app folder.

**Spec:** `docs/superpowers/specs/2026-11-19-agent-inbox-design.md`. The clickable prototype is `.lavish/app-designs.html`; its "How the prototype works" annotations are part of the spec. Executors read both. Where they disagree, the spec wins.

## Global Constraints

- macOS only. Use the Homebrew `node` for tooling (`which node` must resolve to `/opt/homebrew/bin/node`; it has been unlinked twice, so run `brew link node` if it's missing). Electron bundles its own Node.
- **Package installs need the user's approval first** (his global rule). Show the exact `npm install` list and wait. Pin the versions npm resolves in `package-lock.json`.
- Commit messages must **not** contain `Co-Authored-By` or any other AI attribution. Use conventional commit prefixes. Work on branch `v1`, never on `main`.
- Never read `~/.ssh` key files or AWS credential files. Reading `~/.ssh/config` is allowed (the user said so). SSH and AWS CLI calls use the user's own config.
- Tests must never touch the user's real state:
  - tmux tests use a private server started with no user config (`tmux -L switchboard-test-<random> -f /dev/null`), because the user's `~/.tmux.conf` sets `base-index 1`;
  - file tests use temp dirs;
  - the hook installer is tested on copies.

  The real `~/.claude/settings.json` is edited only by the running app, after the user confirms (spec 6.9).
- Integration tests use Testcontainers with real tmux and sshd. The only stand-ins are `claude` and `lavish-axi` scripts inside the container (spec 7). Every mock must be named as a mock in its test file's header comment.
- Launch flags are exactly `--dangerously-skip-permissions --verbose --chrome`.
- App data folder: `~/Library/Application Support/Switchboard/` (SQLite file `inbox.db`, hook socket `hook.sock`, SSH control sockets in `/tmp/switchboard-<uid>/ssh`, see Ruling 14).
- Ask-classifier model: Claude Haiku 5.5. On Bedrock that's `anthropic.claude-haiku-5-5` through `AnthropicBedrockMantle`; on the Anthropic API or a gateway it's `claude-haiku-5-5`. Before writing code that calls the model, read the `claude-api` skill's `typescript/claude-api/README.md`.
- **Real formats win.** The fixtures in `tests/fixtures/` and `docs/superpowers/spikes/2026-11-19-findings.md`, both captured from Claude Code 2.1.329, override example values in this plan. Where a task's example value disagrees with a fixture, use the fixture.
- UI copy follows the prototype. Use sentence case, and no "→" in buttons.
- **Test-only overrides** (read in `appPaths()`, T18; ignored when unset):
  - `SWITCHBOARD_DATA_DIR`
  - `SWITCHBOARD_PROJECTS_DIR` (default `~/.claude/projects`)
  - `SWITCHBOARD_TMUX_ARGS` (for example `-L switchboard-accept-1`; put in front of every tmux call)
  - `SWITCHBOARD_SSH_CONFIG` (passed to ssh as `-F`)
  - `SWITCHBOARD_CLAUDE_SETTINGS` (the `settings.json` the hook installer edits)
  - `SWITCHBOARD_FAKE` (a FakeCore snapshot, for e2e tests)
  
  Stubs are put on the front of `PATH`.
- **Test-first at two levels.** Each stage starts with an acceptance task (A1–A4) that turns the stage's spec success criteria into end-to-end tests. Those tests stay red until the stage's last task turns them green. Inside each stage, every task starts with its own failing unit or integration tests.

## Review Focus

1. **Replies containing quotes, `$`, backticks, `;`, newlines and emoji** must arrive in the pane byte for byte, locally and over SSH. Tests: Task 13 (local tmux), Task 28 (remote).
2. **A transcript line that is still being written** (no trailing newline yet) must not be parsed or skipped. The offset only moves past complete lines. Test: Task 12.
3. **A tmux pane that now runs a different process**, because Claude exited and the pane was reused, must never receive text. Test: Task 13 (`wrong-process`).
4. **SSH that would wait for input** (a password, a host key prompt, or SSM MFA) must fail quickly as unreachable rather than hang. Test: Task 11 (`BatchMode`, `ConnectTimeout`).
5. **Huge transcripts** (tens of MB; the largest today is 51 MB) during the first-launch import must be streamed with bounded memory, storing only thread text. Test: Task 23.

---

## Execution (dynamic workflow)

**Roles per task:**
1. **Implementer:** works in an isolated worktree. Strict TDD: writes the task's failing tests first, straight from the spec values quoted in the task, then the minimum code to pass, then commits.
2. **Spec reviewer:** checks every behaviour the task's **Spec** line cites. Each one needs a test, and the values must match the spec exactly. Gaps are rejected.
3. **Code reviewer:** checks quality, the Global Constraints, and that interfaces match the **Interfaces** block exactly.
4. Up to two fix rounds. After that, the task goes back to the orchestrator.
5. **Integrator:** merges into `v1`, then runs `npm run typecheck && npm test`. It also runs `npm run test:int` when Docker is up, and `npm run test:e2e` for UI tasks.

**Acceptance tests come first.** A1–A4 are written at the start of their stage and committed red.
- The spec reviewer checks that each one fails **for the right reason**: an assertion about the missing behaviour, not a crash in the test harness.
- They run with `npm run test:accept`, which is not part of the per-wave gates.
- The stage's last task (T22, T24, T26, T29) has to turn them green.
- A stage isn't done until its acceptance suite passes.

**Contract rule:** `src/shared/types.ts` and `src/shared/ipc.ts` are frozen after Task 2. Any change is a separate contract task, merged before the tasks that depend on it.

**Waves.** Tasks in the same wave touch disjoint files.

| Wave | Tasks | Gate |
|---|---|---|
| W0 | T1 → T2 → T3, in order. Human steps in T1 and T3. | `npm test` green; fixtures committed |
| W0a | **A1** (stage 1 acceptance tests, red) | `test:accept -- stage1` fails on assertions only |
| W1 | T4, T5, T6, T7, T8, T9, T10 in parallel | unit suite green |
| W2 | T11, T12, T14, T15, T17 in parallel, then T13 | unit and integration suites green |
| W3 | T16 | core integration test green |
| W4 | T18, T19 in parallel | e2e smoke green |
| W5 | T20, T21 in parallel | e2e green |
| W6 | T22 (turns A1 green) | `test:accept -- stage1` green; the user does the manual smoke test |
| W7a | **A2** (stage 2 acceptance tests, red) | fails on assertions only |
| W7 | T23, T24 in parallel | stage 2 suite; T24 turns A2 green |
| W8a | **A3** (stage 3 acceptance tests, red) | fails on assertions only |
| W8 | T25, then T26 | stage 3 suite; T26 turns A3 green |
| W9a | **A4** (stage 4 acceptance tests, red) | fails on assertions only |
| W9 | T27, T28 in parallel, then T29 | stage 4 suite; T29 turns A4 green |
| W10 | T30 (v1 acceptance, packaging) | the user signs off |

**Human checkpoints:**
- T1: approve the package install.
- T3: queue one Lavish note in the browser, and watch a question prompt.
- T22, T26, T29: manual smoke tests.
- A1–A4: none. They run unattended on private tmux and Docker.
- T30: install the app, and confirm the first-run change to `settings.json`.

---

## Stage 0: Foundations

### Task 1: Repo, toolchain and scaffold

**Spec:** 6.1, 7, Global Constraints

**Files:**
- Create: `package.json`, `tsconfig.json`, `tsconfig.node.json`, `electron.vite.config.ts`, `vitest.config.ts`, `vitest.int.config.ts`, `playwright.config.ts`, `.gitignore`, `src/main/index.ts`, `src/preload/index.ts`, `src/renderer/index.html`, `src/renderer/main.ts`
- Test: `tests/e2e/launch.spec.ts`, `tests/unit/smoke.test.ts`

**Interfaces:**
- Produces these npm scripts: `dev`, `build`, `typecheck`, `test` (Vitest on `tests/unit`), `test:int` (Vitest on `tests/integration`, 120 s timeout), `test:e2e` (Playwright project `e2e`), `test:accept` (Playwright project `accept`, files `tests/acceptance/*.accept.spec.ts`, 180 s per test, one worker), `pack` (electron-builder `--mac dir`).

- [ ] **Step 1:** Run `git init`, then `git checkout -b v1`. Add a `.gitignore` covering `node_modules`, `out`, `dist`, `.vite`, `*.db` and `test-results`.
- [ ] **Step 2:** Show the user this install list and wait for his approval:
  - dev dependencies: `electron electron-vite vite typescript vitest @playwright/test playwright testcontainers electron-builder @types/node`
  - dependencies: `@anthropic-ai/sdk @anthropic-ai/bedrock-sdk`
- [ ] **Step 3:** Install, then write the configs. The window title is `Switchboard`, and the window is 1180×760.
- [ ] **Step 4: Write the failing tests.**

```ts
// tests/unit/smoke.test.ts
import { DatabaseSync } from 'node:sqlite';
test('node:sqlite is available to main-process code', () => {
  const db = new DatabaseSync(':memory:');
  expect(db.prepare('select 1 as x').get()).toEqual({ x: 1 });
});
// tests/e2e/launch.spec.ts
test('app opens a window titled Switchboard', async () => {
  const app = await electron.launch({ args: ['out/main/index.js'] });
  const win = await app.firstWindow();
  expect(await win.title()).toBe('Switchboard');
  await app.close();
});
```

- [ ] **Step 5:** Run `npm test && npm run build && npm run test:e2e`. The e2e test fails until `index.ts` creates the window.
- [ ] **Step 6:** Implement the minimal `src/main/index.ts` (one `BrowserWindow` loading the renderer). Add a one-line check in main that `require('node:sqlite')` loads under Electron. If it doesn't, stop and report: the fallback is `better-sqlite3` with `@electron/rebuild`, which needs another install approval.
- [ ] **Step 7:** Run all three commands again. Expected: PASS.
- [ ] **Step 8:** Commit with `chore: scaffold electron app with test toolchains`.

### Task 2: Contract (domain types, defaults and IPC)

**Spec:** 6.2, 6.4, 6.6, 6.8, 6.9, 6.10 (defaults table), 6.11

**Files:**
- Create: `src/shared/types.ts`, `src/shared/ipc.ts`, `src/shared/defaults.ts`
- Test: `tests/unit/shared/defaults.test.ts`

**Interfaces (produces; frozen after this task):**

```ts
// types.ts
export type MachineId = string;                       // 'local' or an ssh Host alias
export type MachineState = 'connected' | 'connecting' | 'signed-out' | 'unreachable';
export interface Machine { id: MachineId; label: string; state: MachineState; since: number; enabled: boolean }
export type ReplyTarget =
  | { kind: 'tmux'; machine: MachineId; pane: string; label: string }   // pane = '%12', label = 'claymore:1'
  | { kind: 'herdr'; machine: MachineId; pane: string; label: string }
  | { kind: 'none' };
export type SessionStatus = 'busy' | 'idle' | 'ended';
export interface Session { id: string; machine: MachineId; name: string; cwd: string; transcriptPath: string;
  pid: number | null; status: SessionStatus; target: ReplyTarget; muted: boolean; lastActivity: number }
export type ThreadItemKind = 'agent' | 'user' | 'tools' | 'receipt' | 'review' | 'gap';
export interface ThreadItem { id: string; sessionId: string; kind: ThreadItemKind; ts: number; text: string;
  source?: 'app' | 'terminal'; askId?: string; reviewId?: string }
export type AskKind = 'question-prompt' | 'text' | 'permission' | 'trust' | 'review' | 'machine';
export type AskState = 'open' | 'answered' | 'answered-in-terminal' | 'handled';
export interface Ask { id: string; sessionId: string | null; machine: MachineId; kind: AskKind; itemId: string | null;
  question: string; context: string; options: string[]; blocked: boolean; since: number; state: AskState;
  answerItemId: string | null }
export interface Todo { itemId: string; sessionId: string; done: boolean; createdAt: number }
export interface SavedAnswer { id: string; askId: string; question: string; answer: string; sessionName: string; savedAt: number }
export interface Review { id: string; machine: MachineId; file: string; url: string; status: string;
  pendingNotes: number; listening: boolean; sessionId: string | null; lastSessionUuid: string | null }
export type NotifyEvent = 'blocked' | 'went-ahead' | 'update' | 'reminder' | 'failed' | 'machine' | 'turn-finished';
export type Delivery = 'panel+sound' | 'panel' | 'badge' | 'off';
export interface Settings {
  notify: { delivery: Record<NotifyEvent, Delivery>; reminderEveryMin: 15 | 30 | 60; reminderMax: 1 | 3 | 5;
            quiet: { on: boolean; from: string; to: string }; soundsOn: boolean };
  retentionDays: number;
  classifier: { provider: 'bedrock' | 'gateway' | 'anthropic' | 'off'; region?: string; profile?: string; baseUrl?: string };
  hosts: Record<MachineId, boolean>; launchAtLogin: boolean }
export interface Snapshot { machines: Machine[]; sessions: Session[]; asks: Ask[]; todos: Todo[]; reviews: Review[];
  settings: Settings; classifierStatus: 'model' | 'rules-only' }
export interface LaunchForm { machine: MachineId; dir: string; name: string; prompt: string; where: 'tmux' | 'herdr' }
export type HeldReason = 'menu-showing' | 'pane-gone' | 'wrong-process' | 'machine-offline' | 'read-only' | 'error';
export type SendResult = { ok: true; receipt: string } | { ok: false; held: HeldReason; detail: string };
// Interfaces shared across wave W2, so parallel tasks compile against the same shapes:
export interface RunResult { code: number; stdout: string; stderr: string }
export interface CommandRunner { readonly machine: MachineId;
  run(argv: string[], opts?: { input?: string; timeoutMs?: number }): Promise<RunResult>;
  stream(argv: string[], onData: (chunk: string) => void): { stop(): void; done: Promise<RunResult> } }
export type ClassifyFn = (text: string) => Promise<{ isAsk: boolean; blocked: boolean; options: string[] } | null>;
// ipc.ts: one channel per method, named 'inbox:<method>'
export interface InboxApi {
  getSnapshot(): Promise<Snapshot>; getThread(sessionId: string): Promise<ThreadItem[]>;
  send(sessionId: string, text: string, askId?: string): Promise<SendResult>;
  answerOption(askId: string, optionIndex: number): Promise<SendResult>;
  markHandled(askId: string): Promise<void>; reopen(askId: string): Promise<void>;
  toggleTodo(itemId: string): Promise<void>; setTodoDone(itemId: string, done: boolean): Promise<void>;
  saveAnswer(askId: string): Promise<void>; searchSaved(q: string): Promise<SavedAnswer[]>;
  setMuted(sessionId: string, muted: boolean): Promise<void>; updateSettings(patch: DeepPartial<Settings>): Promise<void>;
  previewLaunch(form: LaunchForm): Promise<string>; launch(form: LaunchForm): Promise<SendResult>;
  listFolders(machine: MachineId, path: string): Promise<string[]>;
  relayNotes(reviewId: string): Promise<SendResult>; relaunchForReview(reviewId: string): Promise<SendResult>;
  endReview(reviewId: string): Promise<void>; reviewUrl(reviewId: string): Promise<string>;
  signIn(machine: MachineId, mode: 'run' | 'copy'): Promise<void>; focusTerminal(sessionId: string): Promise<void>;
  onSnapshot(cb: (s: Snapshot) => void): () => void }
export const CHANNELS: { [K in keyof InboxApi]: `inbox:${K}` };
```

- [ ] **Step 1: Write the failing test.** It pins `DEFAULT_SETTINGS` to the spec 6.9 table and 6.6:

```ts
test('defaults match spec 6.9 and 6.6', () => {
  expect(DEFAULT_SETTINGS.notify.delivery).toEqual({ blocked: 'panel+sound', 'went-ahead': 'panel', update: 'panel',
    reminder: 'panel', failed: 'panel+sound', machine: 'panel', 'turn-finished': 'badge' });
  expect(DEFAULT_SETTINGS.notify.reminderEveryMin).toBe(30);
  expect(DEFAULT_SETTINGS.notify.reminderMax).toBe(3);
  expect(DEFAULT_SETTINGS.notify.quiet).toEqual({ on: false, from: '19:00', to: '08:00' });
  expect(DEFAULT_SETTINGS.retentionDays).toBe(365);
  expect(DEFAULT_SETTINGS.classifier.provider).toBe('bedrock');
  expect(DEFAULT_SETTINGS.launchAtLogin).toBe(true);
  expect(Object.keys(CHANNELS).every(k => CHANNELS[k as keyof InboxApi] === `inbox:${k}`)).toBe(true);
});
```

- [ ] **Step 2:** Run `npx vitest run tests/unit/shared`. Expected: FAIL (module missing).
- [ ] **Step 3:** Write the three files exactly as above. `DeepPartial<T>` lives in `types.ts`.
- [ ] **Step 4:** Run it again. Expected: PASS. Run `npm run typecheck` as well.
- [ ] **Step 5:** Commit with `feat: freeze domain types, defaults and IPC contract`.

### Task 3: Capture fixtures and run the risk spikes

**Spec:** 4 (formats), 8 (risks 1, 2, 4), 6.5. This task produces fixtures and findings, not product code.

**Files:**
- Create:
  - `tests/fixtures/agents.json`
  - `tests/fixtures/tmux-list-panes.txt`
  - `tests/fixtures/ps.txt`
  - `tests/fixtures/herdr-agent-list.json`
  - `tests/fixtures/herdr-help.txt`
  - `tests/fixtures/transcript-basic.jsonl`
  - `tests/fixtures/transcript-askuserquestion.jsonl`
  - `tests/fixtures/transcript-lavish.jsonl`
  - `tests/fixtures/screens/{idle,busy,ask-menu,trust,permission,shell}.txt`
  - `tests/fixtures/lavish-list.txt`
  - `tests/fixtures/lavish-poll.txt`
  - `tests/fixtures/ssh_config`
  - `docs/superpowers/spikes/2026-11-19-findings.md`

**Interfaces:**
- Produces: the fixture files above. Later tasks assert on the scratch session names they contain: `pa-fx-tmux` in `/private/tmp/pa-fx`, and `pa-fx-perm` in `/private/tmp/pa-fx-perm`.
- Produces: findings, recording:
  1. the exact keystrokes that pick option N in a question prompt;
  2. the screen markers that tell the input box from a menu or a trust prompt;
  3. what `lavish-axi poll --takeover` prints for queued notes, and whether it consumes them;
  4. the exact `herdr agent prompt` and `herdr pane read` argument syntax.

- [ ] **Step 1:** Start the scratch sessions on a private tmux socket so the user's sessions stay untouched:
  - `tmux -L pa-fx new -d -s pa-fx-tmux -c /private/tmp/pa-fx 'claude --name pa-fx-tmux'`
  - the same for `pa-fx-perm`, but **without** `--dangerously-skip-permissions`, so permission prompts appear.
  
  Accept the trust prompt, after saving that screen first as `screens/trust.txt`.
- [ ] **Step 2:** Capture:
  - `claude agents --json > tests/fixtures/agents.json`
  - `tmux -L pa-fx list-panes -a -F '#{pane_id} #{pane_pid} #{session_name}:#{window_index}.#{pane_index} #{pane_current_command}'`
  - `ps -A -o pid=,ppid=,comm=` to `ps.txt`
  
  Before committing, scrub every session that isn't a scratch session from `agents.json` and `ps.txt`.
- [ ] **Step 3: Screens.** Use `tmux -L pa-fx capture-pane -p -t <pane>` for each state:
  - idle, to `idle.txt`;
  - while it works on "count to 50 slowly using Bash sleep", to `busy.txt`;
  - after "Use AskUserQuestion to ask me to pick red, green or blue", to `ask-menu.txt`;
  - in `pa-fx-perm`, after "run `touch x`", to `permission.txt`;
  - a plain zsh pane, to `shell.txt`.
- [ ] **Step 4: Risk 1, answering a question prompt.** With the menu showing, send `2` with `tmux send-keys`. If that doesn't choose option 2, try `Down` then `Enter`. Record which one gives "green" in the transcript's `tool_result`. Copy those transcript lines into `transcript-askuserquestion.jsonl`, with text scrubbed.
- [ ] **Step 5: Transcripts.** Copy about 40 lines of `pa-fx-tmux`'s transcript into `transcript-basic.jsonl`. They must include assistant text, a user message, several tool calls and a cross-session message, if one can be produced. Copy the lines around a `lavish-axi` call into `transcript-lavish.jsonl`.
- [ ] **Step 6: Risk 4, unsent Lavish notes.** Create a scratch review with `lavish-axi /private/tmp/pa-fx/review.html`. **Ask the user** to queue one note in the browser and close the tab. Then run `lavish-axi poll /private/tmp/pa-fx/review.html --takeover --timeout-ms 5000 > tests/fixtures/lavish-poll.txt`, run `lavish-axi > lavish-list.txt`, and record whether the note is gone afterwards. End the review with `lavish-axi end`.
- [ ] **Step 7: herdr.** If `herdr server` isn't running, record that and use `herdr --help`. Capture `herdr agent list`, `herdr agent prompt --help` and `herdr pane read --help` into `herdr-help.txt`.
- [ ] **Step 8:** Copy `~/.ssh/config` to `tests/fixtures/ssh_config` with every `IdentityFile` line removed.
- [ ] **Step 9:** Write `findings.md` with the four answers listed under **Interfaces**. Kill the scratch sessions with `tmux -L pa-fx kill-server`.
- [ ] **Step 10:** Commit with `test: capture real-format fixtures and spike findings`.

---

## Stage 1: Core

### Task A1: Stage 1 acceptance tests (written first, red)

**Spec:** 1 (success: no ask goes unseen, an update you asked for is always findable, answer any session without hunting for its terminal), 2 (stage 1), 3 (anti-goals: wrong pane, noise), 6.4, 6.5, 6.9, 6.10

**Files:**
- Create:
  - `tests/stubs/claude` (bash, executable)
  - `tests/acceptance/harness.ts`
  - `tests/acceptance/stage1.accept.spec.ts`

**Interfaces (produces):**
- **`tests/stubs/claude`**, the stand-in used by every later integration and acceptance test, and copied into the Docker image in T11.
  - `claude agents --json` prints `$STUB_STATE/agents.json`.
  - Any other call:
    - appends its argv to `$STUB_STATE/argv.log`;
    - prints the screen file named in `$STUB_STATE/screen` (default `idle`, taken from `tests/fixtures/screens/`), and reprints it whenever that file changes;
    - reads stdin, treating a bracketed paste and the following Enter as one message;
    - appends each message to `$STUB_STATE/received.log` (messages separated by a line containing only `--`);
    - writes a user transcript line for it to `$STUB_TRANSCRIPT`.
- **`harness.ts`:** `launchAccept(opts?: { remote?: boolean }): Promise<Accept>`. It:
  - builds a temp root;
  - starts a private tmux server with no user config (`-L switchboard-accept-<rand> -f /dev/null`);
  - sets every override listed in Global Constraints;
  - puts `tests/stubs` first on `PATH`;
  - launches the built app with Playwright's Electron support.
  
  `Accept` provides:
  - `addSession(name, { screen?, inTmux? }): Promise<StubSession>`, where `StubSession` has `say(text)` (appends an assistant transcript line), `typeInTerminal(text)` (appends a user line not sent by the app), `setStatus('busy' | 'idle')`, `setScreen(name)`, `received(): Promise<string[]>` and `id`;
  - `window`, the main window;
  - `panels()`, the open panel windows;
  - `trayTitle(): Promise<string>`;
  - `restart(): Promise<void>`;
  - `close(): Promise<void>`.

- [ ] **Step 1: Write the stub and the harness.** Self-test the harness only: `addSession` makes a tmux pane on the private server running the stub, and `received()` is empty to start with. Run `npm run test:accept -- --grep harness`. Expected: PASS. The harness has to work before the stage tests can fail for the right reason.
- [ ] **Step 2: Write the stage 1 acceptance tests.** Each one quotes the spec line it proves.

```ts
test('a went-ahead ask reaches the queue and a panel, and a panel answer types into the pane', async () => {
  const s = await acc.addSession('mailpit');
  await s.say("Mailpit is up. Which SMTP port should it use locally, 1025 or 2525? I'm going with 1025 for now and carrying on.");
  await expect(acc.window.getByText('Waiting on you (1)')).toBeVisible({ timeout: 5000 });
  const [panel] = await acc.panels();
  await panel.getByRole('button', { name: '1025' }).click();
  await expect.poll(() => s.received()).toEqual(['1025']);
  await acc.window.getByText('mailpit').first().click();
  await expect(acc.window.getByText(/^Typed into tmux pane .* at \d\d:\d\d$/)).toBeVisible();
  await expect(acc.window.getByText('Waiting on you (0)')).toBeVisible();
});
test('a blocked ask keeps its panel open', async () => { /* say("Waiting for you to confirm the schema before I continue."), setStatus('idle'); after 10 s the panel is still open and the tray title is '1' */ });
test('an update you asked for is findable after you move on', async () => {
  /* composer: send "give me an update" to session A; select session B; A.say("Pass 3 is done.");
     expect a panel titled with A's name containing "Pass 3 is done."; A's thread contains it after selecting A again */ });
test('a menu on screen holds the reply and never types it', async () => {
  /* setScreen('ask-menu'); type "hello" in A's composer, Send; expect text "menu" in the composer's held message,
     the composer still contains "hello", and received() stays [] after 3 s */ });
test('a session outside tmux is read-only', async () => { /* addSession('loose', { inTmux: false }); composer input disabled; read-only copy from the prototype visible */ });
test('typing in the terminal closes only the newest ask', async () => {
  /* two asks from A; A.typeInTerminal('use 2525'); the newer shows "Answered in terminal", the older is still in Waiting on you */ });
test('finished turns are badge only: no panel', async () => { /* say("Done."), setStatus('idle'); no panel within 3 s */ });
test('a new session starts in tmux with the three flags', async () => {
  /* New session form: dir = temp folder, name "Accept Run", prompt "hello"; argv.log ends with
     --dangerously-skip-permissions --verbose --chrome hello, and the tmux session is named accept-run */ });
```

- [ ] **Step 3:** Run `npm run build && npm run test:accept -- stage1`. Expected: **FAIL**. Every test fails on its first app assertion (for example, `Waiting on you (1)` isn't found), with no harness errors. The spec reviewer checks this.
- [ ] **Step 4:** Commit with `test: stage 1 acceptance tests (red)`.

### Task 4: Shell quoting and command builders

**Spec:** 6.5, 6.7 (relaunch), 6.10

**Files:**
- Create: `src/main/exec/quote.ts`, `src/main/launch/command.ts`, `src/main/send/commands.ts`
- Test: `tests/unit/exec/quote.test.ts`, `tests/unit/launch/command.test.ts`, `tests/unit/send/commands.test.ts`

**Interfaces (produces):**
- `shq(v: string): string`: a single-quote shell literal. A leading `~/` stays unquoted.
- `dq(v: string): string`: a double-quote wrapper that escapes `\ " $` and the backtick.
- `slug(v: string): string` and `finalSlug(v: string): string`. `finalSlug` also trims trailing `-` and falls back to `'session'`.
- `LAUNCH_FLAGS = ['--dangerously-skip-permissions', '--verbose', '--chrome'] as const`
- `launchArgv(form: LaunchForm): string[]`: tmux argv for local execution, with no shell.
- `launchCommandString(form: LaunchForm): string`: a single-line shell command. Remote forms are wrapped as `ssh <host> "<cmd>"`.
- `launchPreview(form: LaunchForm): string`: what the form shows; for local tmux, the multi-line form.
- `resumeCommandString(name: string, dir: string, uuid: string): string`
- `tmuxPasteSteps(pane: string, text: string): { argv: string[]; input?: string }[]`: three steps: `load-buffer -b switchboard -` with the text on stdin, `paste-buffer -p -d -b switchboard -t <pane>`, and `send-keys -t <pane> Enter`.
- `herdrPromptArgv(pane: string, text: string): string[]`: uses the syntax recorded in the findings (Task 3).

- [ ] **Step 1: Write the failing tests** with these exact expectations (they come from the prototype's verified outputs):

```ts
expect(shq("it's")).toBe(`'it'\\''s'`);
expect(shq('~/Projects/personal/assistant')).toBe(`~/'Projects/personal/assistant'`);
expect(dq('a "b" $c `d` \\e')).toBe('"a \\"b\\" \\$c \\`d\\` \\\\e"');
expect(slug('My Fix Session!!')).toBe('my-fix-session-');
expect(finalSlug('My Fix Session!!')).toBe('my-fix-session');
expect(finalSlug('---')).toBe('session');
const local = { machine: 'local', dir: '~/Projects/personal/assistant', name: 'assistant-build', prompt: '', where: 'tmux' } as const;
expect(launchPreview(local)).toBe("tmux new-session -d -s assistant-build -c ~/'Projects/personal/assistant' \\\n  claude --dangerously-skip-permissions --verbose --chrome");
expect(launchCommandString({ ...local, machine: 'cutlass', dir: '~/cutlass', name: 'cutlass' }))
  .toBe(`ssh cutlass "tmux new-session -d -s cutlass -c ~/'cutlass' claude --dangerously-skip-permissions --verbose --chrome"`);
expect(launchArgv({ ...local, prompt: "fix it's bug" })).toEqual(['tmux', 'new-session', '-d', '-s', 'assistant-build', '-c',
  `${os.homedir()}/Projects/personal/assistant`, 'claude', '--dangerously-skip-permissions', '--verbose', '--chrome', "fix it's bug"]);
expect(resumeCommandString('demo-agents-506', '~/Projects/agents/demo-agents', '30efa232-db81-49e5-85fe-8e0605e18b8c'))
  .toBe("tmux new-session -d -s demo-agents-506 -c ~/'Projects/agents/demo-agents' claude --dangerously-skip-permissions --verbose --chrome --resume 30efa232-db81-49e5-85fe-8e0605e18b8c");
expect(tmuxPasteSteps('%4', 'line1\nline2')).toEqual([
  { argv: ['tmux', 'load-buffer', '-b', 'switchboard', '-'], input: 'line1\nline2' },
  { argv: ['tmux', 'paste-buffer', '-p', '-d', '-b', 'switchboard', '-t', '%4'] },
  { argv: ['tmux', 'send-keys', '-t', '%4', 'Enter'] }]);
```

  Add a herdr test that asserts the argv against `herdr-help.txt`.
- [ ] **Step 2:** Run `npx vitest run tests/unit/exec tests/unit/launch tests/unit/send/commands.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement the signatures above. `launchArgv` expands `~` with `os.homedir()`, because no shell is involved.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit with `feat: shell quoting and launch, resume and paste builders`.

### Task 5: Transcript parser

**Spec:** 4 (transcripts), 6.3, 6.4 (`AskUserQuestion`), 7

**Files:**
- Create: `src/main/transcript/parse.ts`
- Test: `tests/unit/transcript/parse.test.ts`

**Interfaces (produces):**

```ts
export interface ToolUse { name: string; input: Record<string, unknown>; id: string }
export interface TranscriptEntry { uuid: string; parentUuid: string | null; type: string; ts: number; sessionId: string; cwd: string;
  entrypoint?: string; text: string; toolUses: ToolUse[]; isToolResult: boolean; isSidechain: boolean; isCrossSession: boolean }
export function parseLine(line: string): TranscriptEntry | null;           // null for blank, invalid JSON, or unknown types
export function toThreadItems(entries: TranscriptEntry[], sessionId: string): ThreadItem[];
export function summarizeTools(names: string[]): string;
export function askUserQuestions(e: TranscriptEntry): { question: string; options: string[] }[];
export function lavishFiles(e: TranscriptEntry): string[];                // files passed to `lavish-axi` in Bash tool uses, also when prefixed by env assignments such as `LAVISH_AXI_NO_OPEN=1 lavish-axi <file>`
```

- [ ] **Step 1: Write the failing tests.**
  - `summarizeTools(['Edit','Bash','Edit','Read','Bash','Edit'])` is `'Ran 6 tools: Edit ×3, Bash ×2, Read'`. It orders by count, highest first, then by first seen. A count of 1 has no `×`.
  - `parseLine('not json')` and `parseLine('{"type":"weird"}')` both return `null` and don't throw.
  - On `transcript-basic.jsonl`, `toThreadItems`:
    - turns assistant text into `kind: 'agent'`;
    - turns user text (not tool results) into `'user'`;
    - turns every run of consecutive tool uses into exactly one `'tools'` item, whose text matches `/^Ran \d+ tools?/`;
    - keeps each item's `id` equal to the transcript `uuid` of its first line;
    - drops tool results, and drops sidechain lines. The fixtures contain none, so add one synthetic `isSidechain: true` line inline in the test.
  - Cross-session wrapper messages become `'user'` items with the text prefixed `From another session: `.
  - On `transcript-askuserquestion.jsonl`, `askUserQuestions` returns the captured question with options `['Red','Green','Blue']` (labels keep the agent's casing; see the findings).
  - On `transcript-lavish.jsonl`, `lavishFiles` returns the reviewed file path.
- [ ] **Step 2:** Run `npx vitest run tests/unit/transcript/parse.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Field names come from the fixtures. `ts` is `Date.parse(timestamp)`.
- [ ] **Step 4:** Run it again. Expected: PASS.
- [ ] **Step 5:** Commit with `feat: transcript parser and thread items`.

### Task 6: Session discovery and pane resolution parsers

**Spec:** 6.2, 6.5 (process check)

**Files:**
- Create: `src/main/sessions/discover.ts`, `src/main/sessions/panes.ts`
- Test: `tests/unit/sessions/discover.test.ts`, `tests/unit/sessions/panes.test.ts`

**Interfaces (produces):**

```ts
export interface DiscoveredSession { id: string; name: string; cwd: string; pid: number | null; status: 'busy' | 'idle';
  tmuxPaneHint: string | null; entrypoint: string | null }
export function parseAgentsJson(stdout: string): DiscoveredSession[];      // claude 2.1.329's JSON has no pane or entrypoint fields, so tmuxPaneHint and entrypoint are null; headless sessions are filtered from the transcript's entrypoint by T16
export interface PaneRow { paneId: string; panePid: number; label: string; command: string }
export function parseListPanes(stdout: string): PaneRow[];
export function parsePs(stdout: string): Map<number, number>;              // pid → ppid
export function isDescendant(pid: number, ancestor: number, tree: Map<number, number>): boolean;
export function resolveTarget(s: DiscoveredSession, machine: MachineId, panes: PaneRow[], tree: Map<number, number>,
  herdrPanes: { pane: string; label: string; pid: number }[]): ReplyTarget;
```

- [ ] **Step 1: Write the failing tests.** Use `agents.json`, `tmux-list-panes.txt` and `ps.txt`.
  - `parseAgentsJson` returns a session named `pa-fx-tmux` with `cwd: '/private/tmp/pa-fx'`.
  - `resolveTarget` for that session returns `{ kind: 'tmux', pane: <its %id>, label: 'pa-fx-tmux:1.1' }`, matching the fixture, which was captured with `base-index 1`.
  - A session whose pid isn't descended from any pane returns `{ kind: 'none' }`.
  - `isDescendant` returns `false` for an unrelated pid, and returns `false` rather than looping forever on a cycle in the tree.
- [ ] **Step 2:** Run `npx vitest run tests/unit/sessions`. Expected: FAIL.
- [ ] **Step 3:** Implement. `resolveTarget` uses the process tree, matching the session's pid to a pane's pid ancestry. It never matches on `pane_current_command`, which reports Claude's version string (for example `2.1.329`), not `claude`. It uses `tmuxPaneHint` only when it isn't null.
- [ ] **Step 4:** Run it again. Expected: PASS.
- [ ] **Step 5:** Commit with `feat: parse claude agents, tmux panes and process tree`.

### Task 7: Screen classifier

**Spec:** 6.4 (permission and trust), 6.5 (check before typing), 8 risk 2

**Files:**
- Create: `src/main/send/screen.ts`
- Test: `tests/unit/send/screen.test.ts`

**Interfaces (produces):**
- `type ScreenState = 'input' | 'busy' | 'menu' | 'trust' | 'permission' | 'unknown'`
- `classifyScreen(text: string): ScreenState`
- `canType(s: ScreenState): boolean`: true only for `input` and `busy`.
- `promptOptions(text: string): string[]`: the option labels shown in a menu, trust or permission screen.

- [ ] **Step 1: Write the failing tests.** Each fixture screen maps to its state: `idle` is `'input'`, `busy` is `'busy'`, `ask-menu` is `'menu'`, `trust` is `'trust'`, `permission` is `'permission'`, `shell` is `'unknown'`.
  - `canType` is true only for `input` and `busy`.
  - `promptOptions(trust)` contains the two choices exactly as captured.
  - An empty string is `'unknown'`.
- [ ] **Step 2:** Run `npx vitest run tests/unit/send/screen.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement using the markers recorded in the findings. Match on the last 15 non-empty lines only.
- [ ] **Step 4:** Run it again. Expected: PASS.
- [ ] **Step 5:** Commit with `feat: classify claude screen states`.

### Task 8: Ask rules

**Spec:** 6.4, 6.4.1 (rules), 6.9 (status requests)

**Files:**
- Create: `src/main/asks/rules.ts`
- Test: `tests/unit/asks/rules.test.ts`

**Interfaces (produces):**
- `detectByRules(text: string): { isAsk: boolean; blockedCue: boolean; wentAheadCue: boolean; options: string[]; question: string }`
- `isStatusRequest(text: string): boolean`

- [ ] **Step 1: Write the failing tests.**

```ts
const r = detectByRules("Mailpit is up. Which SMTP port should it use locally, 1025 or 2525? I'm going with 1025 for now and carrying on.");
expect(r).toMatchObject({ isAsk: true, wentAheadCue: true, blockedCue: false, options: ['1025', '2525'],
  question: 'Which SMTP port should it use locally, 1025 or 2525?' });
expect(detectByRules('I need the staging URL; using the default for now').isAsk).toBe(true);
expect(detectByRules('Waiting for you to confirm the schema before I continue.')).toMatchObject({ isAsk: true, blockedCue: true });
expect(detectByRules("Let me know which key to use: CUT or PCD.").options).toEqual(['CUT', 'PCD']);
expect(detectByRules('Mail tests pass on 1025. Next is the upload size limit.').isAsk).toBe(false);
expect(detectByRules('Should I keep going? (Rhetorical: yes.)').isAsk).toBe(true);   // lean towards flagging
for (const t of ['give me an update', 'Status?', 'where are you on the export']) expect(isStatusRequest(t)).toBe(true);
expect(isStatusRequest('update the README')).toBe(false);
```

- [ ] **Step 2:** Run `npx vitest run tests/unit/asks/rules.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
  - **Patterns:** a sentence ending in `?` that addresses the user ("should I", "which", "do you want", "can you", "would you"), plus "I need", "let me know", "waiting for", "I'll wait", "before I continue".
  - **Went-ahead cues:** "for now", "going with", "carrying on", "until you say", "unless you".
  - **Options:** `X or Y`, or `X, Y or Z`, taken from the question sentence or the text after `:`.
  - **Status requests:** the message starts with or is mainly "update", "status" or "where are you". Imperative uses such as "update the X" don't count.
- [ ] **Step 4:** Run it again. Expected: PASS.
- [ ] **Step 5:** Commit with `feat: rule-based ask detection`.

### Task 9: Store

**Spec:** 6.6, 6.1 (data folder)

**Files:**
- Create: `src/main/store/db.ts`, `src/main/store/repo.ts`
- Test: `tests/unit/store/repo.test.ts`

**Interfaces (produces):**
- `openDb(path: string): DatabaseSync`: runs migrations idempotently and sets `user_version`.
- `class Repo` with:
  - `upsertMachine`, `upsertSession(s: Session)`, `listSessions()`
  - `addItems(items: ThreadItem[]): number`, which ignores duplicate ids and returns how many were inserted
  - `thread(sessionId, limit = 500): ThreadItem[]`
  - `upsertAsk(a: Ask)`, `openAsks(): Ask[]`, `ask(id)`
  - `setOffset(path: string, machine: MachineId, offset: number)`, `offset(path, machine): number`
  - `toggleTodo(itemId, sessionId, now)`, `setTodoDone`, `todos()`
  - `saveAnswer(sa: SavedAnswer)`, `searchSaved(q): SavedAnswer[]`
  - `upsertReview(r: Review)`, `reviews()`
  - `settings(): Settings`, which merges onto `DEFAULT_SETTINGS`, and `updateSettings(patch)`

- [ ] **Step 1: Write the failing tests.** Use a temp file for the database.
  - Adding the same item twice inserts 1.
  - `thread` comes back in `ts` order.
  - `offset` defaults to 0, and a value set with `setOffset` survives `openDb` being called again on the same file.
  - `toggleTodo` adds the to-do the first time and removes it the second time.
  - `searchSaved('port')` matches on the question, the answer and the session name, case-insensitively.
  - `settings()` with nothing stored deep-equals `DEFAULT_SETTINGS`. After `updateSettings({ notify: { reminderEveryMin: 15 } })`, the other values keep their defaults.
  - No table has a column for tool input or tool output (spec 6.6). Assert this with `PRAGMA table_info` on `items`, whose columns must be exactly `id, session_id, kind, ts, text, source, ask_id, review_id`.
- [ ] **Step 2:** Run `npx vitest run tests/unit/store`. Expected: FAIL.
- [ ] **Step 3:** Implement with `node:sqlite` and prepared statements. Settings are stored as one JSON row.
- [ ] **Step 4:** Run it again. Expected: PASS.
- [ ] **Step 5:** Commit with `feat: sqlite store`.

### Task 10: Notification policy, reminders and clock

**Spec:** 6.9 (delivery, quiet hours, mute, how long panels stay, sounds), prototype marker 5 (waiting clock)

**Files:**
- Create: `src/main/notify/policy.ts`, `src/main/notify/reminders.ts`, `src/shared/clock.ts`
- Test: `tests/unit/notify/policy.test.ts`, `tests/unit/notify/reminders.test.ts`, `tests/unit/shared/clock.test.ts`

**Interfaces (produces):**
- `decide(event: NotifyEvent, ctx: { muted: boolean; settings: Settings; now: Date }): Delivery`
- `soundFor(event: NotifyEvent): 'Sosumi' | 'Glass' | null`
- `autoCloseMs(event: NotifyEvent): number | null`: `null` means the panel stays until acted on.
- `dueReminders(asks: Ask[], sent: Map<string, number[]>, now: number, s: Settings['notify']): string[]`
- `clockStyle(minutesWaiting: number): { pct: number; tone: 'amber' | 'red' }`

- [ ] **Step 1: Write the failing tests.**
  - `decide('blocked', defaults)` is `'panel+sound'`.
  - With `muted: true`, `decide('blocked')` is `'badge'`.
  - A delivery configured as `'off'` stays `'off'` when the session is muted.
  - With quiet hours on (19:00 to 08:00), `decide('blocked')` at 23:00 and at 07:59 is `'badge'`, and at 12:00 it's `'panel+sound'`.
  - `soundFor('blocked')` and `soundFor('failed')` are `'Sosumi'`. `soundFor('update')` and `soundFor('turn-finished')` are `'Glass'`. `soundFor('went-ahead')` is `null`.
  - `autoCloseMs('blocked')` and `autoCloseMs('failed')` are `null`. `autoCloseMs('turn-finished')` is `15000`. `autoCloseMs('went-ahead')` is `9000`.
  - **Reminders:**
    - With every = 30 and max = 3, an open ask that has waited 31 minutes with none sent is due.
    - After 3 reminders, it's never due again.
    - Answered asks are never due.
  - **Clock:**
    - `clockStyle(30)` is `{ pct: 25, tone: 'amber' }`.
    - `clockStyle(60).tone` is `'red'`.
    - `clockStyle(500).pct` is `100`.
- [ ] **Step 2:** Run `npx vitest run tests/unit/notify tests/unit/shared/clock.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Quiet hours handle windows that cross midnight.
- [ ] **Step 4:** Run it again. Expected: PASS.
- [ ] **Step 5:** Commit with `feat: notification policy, reminders and waiting clock`.

### Task 11: Command runners and the integration harness

**Spec:** 6.8 (shared connection, `BatchMode`), 7 (Testcontainers)

**Files:**
- Create:
  - `src/main/exec/runner.ts`
  - `src/main/exec/ssh.ts`
  - `tests/integration/harness/Dockerfile`
  - `tests/integration/harness/fake-lavish-axi.sh`
  - `tests/integration/harness/container.ts`
- Test: `tests/unit/exec/runner.test.ts`, `tests/integration/ssh-runner.int.test.ts`

**Interfaces (produces):**

```ts
// RunResult and CommandRunner come from src/shared/types.ts (T2)
export class LocalRunner implements CommandRunner { constructor(opts?: { env?: NodeJS.ProcessEnv }) }   // execFile, no shell
export class SshRunner implements CommandRunner { constructor(opts: { host: string; controlDir: string; configFile?: string; connectTimeoutS?: number }) }
export function sshBaseArgs(o: { host: string; controlDir: string; configFile?: string; connectTimeoutS?: number }): string[];
export function classifySshError(stderr: string, code: number): 'signed-out' | 'unreachable' | 'other';
// harness/container.ts
export async function startHarness(): Promise<{ host: string; configFile: string; exec(cmd: string[]): Promise<string>; pause(): Promise<void>; unpause(): Promise<void>; stop(): Promise<void> }>;
```

- [ ] **Step 1: Write the failing unit tests.**
  - `sshBaseArgs({ host: 'cutlass', controlDir: '/d' })` contains `-o BatchMode=yes`, `-o ConnectTimeout=10`, `-o ControlMaster=auto`, `-o ControlPath=/d/%C` and `-o ControlPersist=10m`, and ends with `'cutlass'`.
  - `SshRunner.run(['echo', "it's"])` builds the remote command `echo 'it'\''s'`, quoting each argument with `shq`.
  - `classifySshError` returns:
    - `'signed-out'` for stderr containing `ExpiredToken`, or `The SSO session associated with this profile has expired`, or `Token has expired`;
    - `'unreachable'` for `TargetNotConnected`, `Connection timed out`, `Operation timed out` or `Could not resolve hostname`;
    - `'other'` otherwise.
  - `LocalRunner.run(['sh', '-c', 'sleep 5'], { timeoutMs: 200 })` resolves with a non-zero code within 1 second.
- [ ] **Step 2: Write the failing integration tests.**
  - **Harness image:** `debian:stable-slim` with `openssh-server`, `tmux` and `python3`, a user `dev`, and key auth from a key the harness generates per run. The image copies in `tests/stubs/claude` (from A1) and the screen fixtures, with `STUB_STATE=~/.fake`.
  - **Tests:**
    - `SshRunner.run(['uname'])` returns `Linux`.
    - A second run reuses the control socket: the socket file exists in `controlDir`.
    - **Review Focus 4:** a runner pointed at a host that asks for a password (harness user `pw` has a password and no key) fails with a non-zero code within 15 seconds and doesn't hang.
- [ ] **Step 3:** Run `npm test -- tests/unit/exec`, then `npm run test:int -- ssh-runner`. Expected: FAIL.
- [ ] **Step 4:** Implement the runners and the harness.
- [ ] **Step 5:** Run both again. Expected: PASS.
- [ ] **Step 6:** Commit with `feat: local and ssh command runners with docker harness`.

### Task 12: Transcript follower

**Spec:** 6.3

**Files:**
- Create: `src/main/transcript/follow.ts`
- Test: `tests/unit/transcript/follow.test.ts`

**Interfaces (produces):**
- `class LineBuffer { push(chunk: string): string[]; get pendingBytes(): number }`
- `class LocalFollower { constructor(path: string, startOffset: number, onLines: (lines: string[], newOffset: number) => void); start(): void; stop(): void }`
- `class RemoteFollower`: the same constructor shape, plus a `runner: CommandRunner` first argument. It uses `tail -c +<offset+1> -F <path>`.

- [ ] **Step 1: Write the failing tests.** Use a temp file.
  - Appending two full lines calls `onLines` with both, and `newOffset` equals the file size in bytes. Multi-byte UTF-8 such as `×` and emoji is counted in bytes.
  - **Review Focus 2:**
    - Append `{"a":1}\n{"b":` and expect one line, with the offset at the end of the first line.
    - Then append `2}\n` and expect `{"b":2}`.
  - A follower started at a non-zero offset never emits earlier lines.
  - `LineBuffer.push` split across a multi-byte character still yields correct text.
- [ ] **Step 2:** Run `npx vitest run tests/unit/transcript/follow.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Locally, `fs.watch` triggers a read from the offset with `fs.read`. Offsets advance only past `\n`.
- [ ] **Step 4:** Run it again. Expected: PASS.
- [ ] **Step 5:** Commit with `feat: follow transcripts from stored byte offsets`.

### Task 13: Sender

**Spec:** 6.5, 3 (anti-goals), Review Focus 1 and 3

**Files:**
- Create: `src/main/send/sender.ts`, `src/main/send/keys.ts`
- Test: `tests/unit/send/sender.test.ts`, `tests/integration/send-local.int.test.ts`

**Interfaces:**
- Consumes:
  - `CommandRunner` (T11);
  - `tmuxPasteSteps` and `herdrPromptArgv` (T4);
  - `classifyScreen` and `canType` (T7);
  - `parsePs` and `isDescendant` (T6).
- Produces:
  - `class Sender { constructor(deps: { runnerFor(m: MachineId): CommandRunner; machineState(m: MachineId): MachineState; tmuxPrefix?: string[]; now?: () => Date }) }`
    - `send(s: Session, text: string): Promise<SendResult>`
    - `pickOption(s: Session, optionIndex: number): Promise<SendResult>`
  - `optionKeys(index: number): string[]` in `keys.ts`. Per the findings, a question-prompt option is its digit alone with no Enter (`optionKeys(1)` is `['2']`). Trust and held-message prompts have no numbers and take `Down` then `Enter` from the default option; expose that as `menuChoiceKeys(index: number): string[]`.
  - `Sender.recent(sessionId)`, which returns the last 20 sent texts with timestamps, so the detector can mark items as `source: 'app'`.
  - Receipt text: `` `Typed into ${label} at ${HH:MM}` ``, where `label` is `tmux pane <target.label>` or `herdr pane <target.label>`.

- [ ] **Step 1: Write the failing unit tests**, using a fake runner that scripts its outputs.
  - The machine isn't connected: `{ ok: false, held: 'machine-offline' }`, and no commands are run.
  - The target is `none`: `held: 'read-only'`.
  - The pane's pid has no descendant equal to `session.pid`: `held: 'wrong-process'`, and no paste commands are run (Review Focus 3).
  - The pane no longer exists, because `display-message` fails: `held: 'pane-gone'`.
  - The screen is a menu: `held: 'menu-showing'`, and the text is never queued for later (spec 6.5).
  - With an idle or busy screen, the runner receives exactly `tmuxPasteSteps(pane, text)`, in order. The receipt is `Typed into tmux pane pa-fx-tmux:1.1 at 09:18` with `now` fixed at 09:18.
  - `pickOption` with an `ask-menu` screen sends `optionKeys(1)` and never pastes.
- [ ] **Step 2: Write the failing integration test**, against a private local tmux server. tmux is a real dependency already on the Mac; this doesn't need a container.
  - Start `tmux -L switchboard-test-<rand> -f /dev/null` running `tests/stubs/claude` (from A1).
  - **Review Focus 1:** send `` It's "quoted" $HOME `x`; rm -rf / && echo hi\nsecond line 🚀 `` and assert `received.log` contains it byte for byte, with exactly one submit.
- [ ] **Step 3:** Run `npx vitest run tests/unit/send/sender.test.ts`, then `npm run test:int -- send-local`. Expected: FAIL.
- [ ] **Step 4:** Implement.
  - **tmux check:** `display-message -p -t <pane> '#{pane_pid}'`, then `ps -A -o pid=,ppid=`, then `capture-pane -p -t <pane>`.
  - **herdr check:** the `pane read` and `agent get` syntax from the findings.
- [ ] **Step 5:** Run both again. Expected: PASS.
- [ ] **Step 6:** Commit with `feat: sender with pre-send safety checks`.

### Task 14: Ask detector and ask lifecycle

**Spec:** 6.4 (all of it, including blocked vs. went ahead, and closing rules), 6.2 (48-hour import rule is reused in T23)

**Files:**
- Create: `src/main/asks/detector.ts`, `src/main/asks/lifecycle.ts`
- Test: `tests/unit/asks/detector.test.ts`, `tests/unit/asks/lifecycle.test.ts`

**Interfaces:**
- Consumes: `TranscriptEntry`, `askUserQuestions` (T5), `detectByRules` (T8), `ScreenState` and `promptOptions` (T7), and `ClassifyFn` (T15; the type only, injected).
- Produces:

```ts
export type DetectorEvent =
  | { type: 'entry'; sessionId: string; machine: MachineId; entry: TranscriptEntry; item: ThreadItem | null }
  | { type: 'status'; sessionId: string; status: SessionStatus; at: number }      // from Stop hook or agents --json
  | { type: 'screen'; sessionId: string; machine: MachineId; state: ScreenState; text: string; at: number };
export class AskDetector { constructor(deps: { classify: ClassifyFn | null; minModelChars: number; idGen: () => string });
  handle(ev: DetectorEvent): Promise<Ask[]>;                    // new or updated asks
  modelYes(sessionId: string, item: ThreadItem): Promise<Ask | null> }
export function closeOnUserMessage(open: Ask[], item: ThreadItem): Ask[];   // returns the asks it changed
export function answerFromApp(ask: Ask, item: ThreadItem): Ask;
export function markHandled(ask: Ask): Ask; export function reopen(ask: Ask): Ask;
```

- [ ] **Step 1: Write the failing tests.**
  - An agent entry with the Mailpit text produces a `text` ask with `blocked: false` and options `['1025','2525']`.
  - A later `status idle` event with no agent entry in between flips it to `blocked: true`.
  - If another agent or tool entry arrives first, it stays `false`.
  - A blocked cue ("Waiting for you to…") is `blocked: true` at once.
  - An `AskUserQuestion` tool use gives a `question-prompt` ask with `blocked: true` and the fixture options.
  - Screen state `permission` gives a `permission` ask, and `trust` gives a `trust` ask, both `blocked: true` and both with `promptOptions`. A repeated identical screen doesn't add a second ask.
  - When the rules miss, `classify` is called only when the text is at least `minModelChars` long. A model `{ isAsk: true, blocked: true }` produces an ask. A model `null` produces nothing.
  - **Lifecycle:**
    - With asks A (older) and B (newer) open, a terminal user item closes only B, as `answered-in-terminal` with `answerItemId` set. A stays `open`.
    - `reopen(B)` makes it `open` again, with `answerItemId: null`.
    - `answerFromApp` sets `answered` and links the item.
- [ ] **Step 2:** Run `npx vitest run tests/unit/asks`. Expected: FAIL.
- [ ] **Step 3:** Implement. The detector keeps a small per-session state of the last open text ask and whether anything came after it.
- [ ] **Step 4:** Run it again. Expected: PASS.
- [ ] **Step 5:** Commit with `feat: ask detector with blocked vs went-ahead, and ask lifecycle`.

### Task 15: Model classifier

**Spec:** 6.4.1 (model, call, output, settings, privacy, fallback)

**Files:**
- Create: `src/main/asks/classifier.ts`
- Test: `tests/unit/asks/classifier.test.ts`, plus `tests/integration/classifier.live.test.ts`, which only runs when `SWITCHBOARD_LIVE_MODEL=1` is set

**Interfaces (produces):**
- `ClassifyFn` comes from `src/shared/types.ts` (T2).
- `createClassifier(cfg: Settings['classifier'], deps?: { client?: MessagesClient }): { classify: ClassifyFn; status(): 'model' | 'rules-only' }`
- `MessagesClient`: the minimal `{ messages: { create(params): Promise<...> } }` shape, built with the SDK's own types.
- `CLASSIFIER_SYSTEM`: the fixed system prompt string.

- [ ] **Step 1:** Read `typescript/claude-api/README.md` in the `claude-api` skill, plus its Bedrock Mantle notes.
- [ ] **Step 2: Write the failing tests.** These use a fake client and are mocks by necessity: Bedrock can't run in a container. Say so in the file header.
  - For `provider: 'bedrock'`, the request has `model: 'anthropic.claude-haiku-5-5'`, `max_tokens: 256`, `output_config.effort: 'low'`, and an `output_config.format` JSON schema requiring `is_ask` (boolean), `blocked` (boolean) and `options` (string array).
  - For `provider: 'anthropic'`, the model is `claude-haiku-5-5`.
  - Only the given agent text is sent. Assert the request's `messages` contains exactly one user message equal to the input.
  - A thrown API error, or a `stop_reason: 'refusal'`, returns `null` and flips `status()` to `'rules-only'`. The next successful call flips it back to `'model'`.
  - `provider: 'off'` never calls the client and reports `'rules-only'`.
- [ ] **Step 3:** Run `npx vitest run tests/unit/asks/classifier.test.ts`. Expected: FAIL.
- [ ] **Step 4:** Implement. Use `AnthropicBedrockMantle({ awsRegion })` with the profile from settings (`AWS_PROFILE` for the process). For a gateway, use `Anthropic({ baseURL })`.
- [ ] **Step 5:** Run it again. Expected: PASS. Optionally, with the user's OK, run the live test once (it costs money).
- [ ] **Step 6:** Commit with `feat: haiku ask classifier with rules-only fallback`.

### Task 16: Core service (registry and wiring)

**Spec:** 6.2, 6.3, 6.4, 6.5 (marking app-sent items), 6.9 (status-request detection)

**Files:**
- Create: `src/main/core.ts`, `src/main/sessions/registry.ts`
- Test: `tests/unit/core.test.ts`, `tests/integration/core-local.int.test.ts`

**Interfaces:**
- Consumes: T9 `Repo`, T11 runners, T12 followers, T13 `Sender`, T14 detector and lifecycle, T15 classifier, T6 parsers, and T10 policy.
- Produces:
  - `class Core { constructor(deps: CoreDeps); start(): Promise<void>; stop(): Promise<void>; snapshot(): Snapshot; api: InboxApi; on(ev: 'notify', cb: (n: NotifyRequest) => void): void }`
  - `NotifyRequest = { event: NotifyEvent; sessionId: string | null; askId: string | null; title: string; body: string; options: string[] }`
  - `CoreDeps = { repo; runners: Map<MachineId, CommandRunner>; sender; detector; classifier; pollMs: number; now(): number; projectsDir: string }`
  - `core.setViewing(sessionId: string | null): void`: what the UI currently shows, used to decide update notifications.
  - `core.hookEvent(m: HookMessage): void`: takes T17's message type. It stores the last terminal env per session, which T20's terminal focus uses.
  - `core.lastHookEnv(sessionId): HookMessage['env'] | null`
- [ ] **Step 1: Write the failing unit tests**, using fake runners, a temp `projectsDir` and an in-memory database.
  - Discovery returns `pa-fx-tmux`, its transcript file grows by an agent line with the Mailpit text, and then:
    - `snapshot().asks` has 1 open ask;
    - a `notify` event fires with `event: 'went-ahead'`;
    - `getThread` returns the item.
  - After `api.send(sessionId, 'use 1025', askId)`, the transcript echo of `use 1025` is stored with `source: 'app'`, and the ask is `answered`.
  - A terminal-typed user line closes the newest ask as `answered-in-terminal`.
  - After a status request ("give me an update") was sent from the app, the next agent item fires `notify` with `event: 'update'`, but only when that session isn't marked as viewed (`core.setViewing(sessionId | null)`).
  - Sessions whose transcript's `entrypoint` starts with `sdk` never appear. `claude agents --json` doesn't report it, so the check reads the first transcript line.
  - `Stop` hook input (`core.hookEvent({ event: 'stop', sessionId, ... })`) produces the `status idle` detector event.
  - A `notification` hook message triggers an immediate screen check for that session. A `permission` screen raises a blocked ask within 1 s.
  - **Reminders:** with fake time, an open ask that has waited 31 minutes fires `notify` with `event: 'reminder'` once, and not again until 30 more minutes have passed (`dueReminders`, T10).
  - **Classifier status:** `snapshot().classifierStatus` follows `classifier.status()`.
  - **Muting:** `api.setMuted(id, true)` persists, and `notify` requests for that session carry `muted: true`, so T20's `decide` returns `'badge'`.
- [ ] **Step 2: Write the failing integration test.** (`HookMessage` comes from T17, in the same wave. If T17 hasn't merged yet, import the type only.) Run real local tmux on a private socket with `tests/stubs/claude` (from A1), and the `Core` with a `LocalRunner` whose `tmuxPrefix` points at that socket. A full round trip, from the ask to `send` to the receipt to the ask closing, takes under 10 seconds.
- [ ] **Step 3:** Run `npx vitest run tests/unit/core.test.ts`, then `npm run test:int -- core-local`. Expected: FAIL.
- [ ] **Step 4:** Implement. The registry polls `claude agents --json` every `pollMs` (default 3000) for each connected machine, and starts and stops followers. Screens are checked with `capture-pane` only for busy or idle sessions, every 5 seconds.
- [ ] **Step 5:** Run both again. Expected: PASS.
- [ ] **Step 6:** Commit with `feat: core service wiring sessions, transcripts, asks and sending`.

### Task 17: Hook bridge and settings.json installer

**Spec:** 6.9 (replacing notify.sh), 4 (existing hooks)

**Files:**
- Create: `src/hook/switchboard-hook.ts` (bundled to `out/hook/switchboard-hook.js`), `src/main/notify/hook-server.ts`, `src/main/hooks/settings-edit.ts`
- Test: `tests/unit/hooks/settings-edit.test.ts`, `tests/unit/notify/hook-server.test.ts`, `tests/fixtures/settings-hooks.json` (a copy of the real hooks block, with Stop and Notification entries calling `notify.sh` and a SessionStart herdr entry)

**Interfaces (produces):**
- `HookMessage = { event: 'stop' | 'notification'; sessionId: string; message: string; cwd: string; env: { TMUX_PANE?: string; ITERM_SESSION_ID?: string; __CFBundleIdentifier?: string }; tty: string | null }`
- `startHookServer(sockPath: string, onMessage: (m: HookMessage) => void): Promise<{ close(): Promise<void> }>`
- `planHookEdit(settingsJson: string, hookCmd: string): { after: string; removed: number; added: number; diff: string }`
- `applyHookEdit(settingsPath: string, hookCmd: string, now: Date): { backupPath: string }`

- [ ] **Step 1: Write the failing tests.**
  - On `settings-hooks.json`, `planHookEdit`:
    - removes 2 entries, any whose command contains `hooks/notify.sh`;
    - adds 2 (`<hookCmd> stop` and `<hookCmd> notification`, each with `timeout: 5`);
    - leaves the SessionStart herdr entry deep-equal to the original;
    - produces the same result when run a second time (`removed: 0, added: 0`).
  - `applyHookEdit` writes `settings.json.switchboard-backup-20261119T091800` with the original bytes.
  - **The hook script**, run as a child process:
    - with `CLAUDE_CODE_ENTRYPOINT=sdk-cli`, it exits 0 without connecting;
    - with no socket, it exits 0 within 300 ms;
    - with the server up, the server receives one `HookMessage` with `sessionId` taken from the stdin JSON and `env.TMUX_PANE` copied.
- [ ] **Step 2:** Run `npx vitest run tests/unit/hooks tests/unit/notify/hook-server.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. The server uses a Unix socket with newline-delimited JSON. The hook reads stdin and works out the tty the same way `notify.sh` does, by walking up its parent processes.
- [ ] **Step 4:** Run it again. Expected: PASS.
- [ ] **Step 5:** Commit with `feat: hook bridge replacing notify.sh with backup-safe installer`.

### Task 18: Main wiring, IPC, preload and tray

**Spec:** 6.1 (keeps running with the window closed, starts at login), prototype marker 1, 6.9 (mute switch)

**Files:**
- Create: `src/main/ipc-handlers.ts`, `src/main/tray.ts`, `src/main/app-paths.ts`
- Modify: `src/main/index.ts`, `src/preload/index.ts`
- Test: `tests/unit/tray.test.ts`, `tests/e2e/ipc.spec.ts`

**Interfaces:**
- Produces:
  - `trayTitle(s: Snapshot): string`: the count of open asks plus signed-out machines, or `''` when that's zero.
  - Preload exposes `window.inbox: InboxApi`, using `contextBridge` and `CHANNELS`.
  - With env `SWITCHBOARD_FAKE=<fixture.json>`, main uses a `FakeCore` seeded from that snapshot, for e2e tests.
  - `appPaths()` gives `{ dataDir, dbPath, hookSock, sshDir, projectsDir, tmuxArgs, sshConfig, claudeSettings }`. It honours every test-only override in Global Constraints. Test: with each override set, `appPaths()` returns it; unset, it returns the real defaults.
- [ ] **Step 1: Write the failing tests.**
  - `trayTitle` is `'7'` for 6 open asks and 1 signed-out machine, and `''` for none.
  - E2E with `SWITCHBOARD_FAKE`: `await window.inbox.getSnapshot()` returns the fixture.
  - Closing the window leaves the app running: `app.windows()` is empty and the process is still alive.
  - The tray menu has a "Mute sounds" checkbox that changes `settings.notify.soundsOn`.
- [ ] **Step 2:** Run `npx vitest run tests/unit/tray.test.ts && npm run test:e2e -- ipc`. Expected: FAIL.
- [ ] **Step 3:** Implement:
  - single-instance lock;
  - `app.setLoginItemSettings({ openAtLogin: settings.launchAtLogin })`;
  - the tray title updates on every snapshot;
  - the tray menu holds the open asks, then Open Switchboard, Mute sounds and Quit.
- [ ] **Step 4:** Run the same commands. Expected: PASS.
- [ ] **Step 5:** Commit with `feat: main wiring, typed IPC bridge and menu bar item`.

### Task 19: Renderer (sidebar, thread, pinned asks, composer, read-only states)

**Spec:** 6.11. Prototype markers 2–5, 7, 11–16 and their annotations; copy is taken from the prototype.

**Files:**
- Create:
  - `src/renderer/styles.css`, ported from the prototype's `<style>` (minus the annotation and demo styles)
  - `src/renderer/assets/brand-logo.svg`
  - `src/renderer/router.ts`
  - `src/renderer/views/sidebar.ts`, `thread.ts`, `pins.ts`, `composer.ts`
  - `src/renderer/format.ts`
- Modify: `src/renderer/main.ts`, `src/renderer/index.html`
- Test: `tests/e2e/core-ui.spec.ts`, `tests/unit/renderer/format.test.ts`, `tests/fixtures/snapshot-core.json`

**Interfaces:**
- Consumes: `window.inbox` and `clockStyle` (T10).
- Produces:
  - `router.ts`: `type View = { kind: 'session'; id: string; tab: 'thread' | string } | { kind: 'saved' } | { kind: 'new' } | { kind: 'notif' } | { kind: 'review'; id: string }`
  - `registerView(kind: View['kind'], render: (root: HTMLElement, v: View) => void): void`
  - `navigate(v: View): void`

  T20, T21, T24 and T26 register their views through `registerView`.
- [ ] **Step 1: Write the failing tests.** The snapshot fixture holds the prototype's mock data, so the e2e assertions can use its names.
  - The sidebar heading reads `Waiting on you (N)`, where N is the count of open asks plus signed-out machines.
  - Asks are ordered oldest first.
  - Clicking the claymore-b8 ask opens its session with `#pin-<askId>` visible.
  - The quick answer `1025 is right` calls `send` with the ask's id. Assert with the FakeCore call log.
  - A held `SendResult` keeps the text in the composer and shows `detail`.
  - stretch-81 (target `none`) shows the read-only text from the prototype, and the input is disabled.
  - The session header shows the folder on a second line.
  - The title bar contains `svg[aria-label="Brand"]`.
  - With `classifierStatus: 'rules-only'` in the snapshot, the sidebar footer shows `Ask detection: rules only` (spec 6.4.1).
  - Unit tests on `format.ts`:
    - `ago(130)` is `'2h 10m'`;
    - `agoShort(130)` is `'2h'`;
    - `hhmm` is in the locale's 24-hour format.
- [ ] **Step 2:** Run `npm run test:e2e -- core-ui && npx vitest run tests/unit/renderer`. Expected: FAIL.
- [ ] **Step 3:** Port the render functions from the prototype, replacing its mock state with `getSnapshot` and `onSnapshot`. Keep the class names so the CSS ports as is. Leave out markers 21–25 (spec 6.11).
- [ ] **Step 4:** Run the same commands. Expected: PASS.
- [ ] **Step 5:** Commit with `feat: renderer core views ported from prototype`.

### Task 20: Floating panels, sounds, terminal focus and notification settings

**Spec:** 6.9 (all of it), 4 (what notify.sh does today), prototype markers 26–28, 8 risk 3

**Files:**
- Create:
  - `src/main/notify/panels.ts`
  - `src/main/notify/sounds.ts`
  - `src/main/notify/focus.ts`
  - `src/renderer/panel.html`, `src/renderer/panel.ts`
  - `src/renderer/views/notif-settings.ts`
- Test: `tests/unit/notify/panels.test.ts`, `tests/unit/notify/focus.test.ts`, `tests/e2e/panels.spec.ts`

**Interfaces:**
- Consumes: `Core.on('notify')` (T16), `decide`, `soundFor` and `autoCloseMs` (T10), `registerView` (T19), and `HookMessage.env` (T17).
- Produces:
  - `stackPositions(heights: number[], workArea: { x: number; y: number; width: number; height: number }, width = 440, margin = 16, gap = 8): { x: number; y: number }[]`. Index 0 is the newest panel, at the bottom.
  - `class PanelManager { show(n: NotifyRequest, delivery: Delivery): void; dismiss(id: string): void }`
  - `focusCommands(env: HookMessage['env'], tty: string | null, target: ReplyTarget): { cmd: string; args: string[] }[]`

  `focusCommands` ports `notify.sh focus`:
  - tmux: `select-window` and `select-pane`;
  - iTerm2: AppleScript selecting the session by `ITERM_SESSION_ID`;
  - Terminal.app: AppleScript by tty;
  - any other app: `open -b <bundle>`.
- [ ] **Step 1: Write the failing tests.**
  - `stackPositions([100, 80], { x: 0, y: 0, width: 1440, height: 900 })` returns `[{ x: 984, y: 784 }, { x: 984, y: 696 }]` in screen coordinates, measured from the top.
  - `focusCommands` with `TMUX_PANE=%4` begins with `tmux select-window -t %4`.
  - With `ITERM_SESSION_ID=w0t1p0:ABC`, it includes an `osascript` call carrying `ABC`.
  - With `__CFBundleIdentifier=com.microsoft.VSCode` only, it's `open -b com.microsoft.VSCode`.
  - **E2E** (FakeCore emits a blocked ask):
    - a panel window appears with the session name, the two quick answers, Reply, Open and Show in terminal;
    - it stays open after 10 s;
    - a `went-ahead` panel closes by itself within 10 s;
    - Reply focuses the reply input, and Enter calls `send`;
    - the notification settings view lists the 7 event types with the spec defaults, and changing one calls `updateSettings`.
  - Muted or `badge` deliveries create no window.
- [ ] **Step 2:** Run `npx vitest run tests/unit/notify && npm run test:e2e -- panels`. Expected: FAIL.
- [ ] **Step 3:** Implement the panels:
  - a `BrowserWindow` with `type: 'panel'`, `frame: false`, `transparent: true`, `focusable: false` until Reply is clicked, `alwaysOnTop` at level `'status'`, and `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })`;
  - sounds are played with `afplay /System/Library/Sounds/<name>.aiff`, skipped when `soundsOn` is false.

  Record in `findings.md` whether macOS Focus state can be read. If it can't, the settings view has no Focus option (spec 6.9).
- [ ] **Step 4:** Run the same commands. Expected: PASS.
- [ ] **Step 5:** Commit with `feat: floating notification panels replacing notify.sh`.

### Task 21: Starting a local session

**Spec:** 6.10, 6.4 (trust prompt), prototype marker 20

**Files:**
- Create: `src/main/launch/folders.ts`, `src/main/launch/launcher.ts`, `src/renderer/views/new-session.ts`
- Test: `tests/unit/launch/folders.test.ts`, `tests/integration/launch-local.int.test.ts`, `tests/e2e/new-session.spec.ts`

**Interfaces:**
- Consumes: `launchArgv` and `launchPreview` (T4), `CommandRunner` (T11), `registerView` (T19).
- Produces:
  - `listFolders(runner: CommandRunner, path: string): Promise<string[]>`: subfolder names, sorted case-insensitively, without dot-folders. It uses `find <path> -mindepth 1 -maxdepth 1 -type d`.
  - `Launcher.launch(form): Promise<SendResult>`. The receipt reads `Started with tmux new-session at HH:MM`.
- [ ] **Step 1: Write the failing tests.**
  - `listFolders` on a temp tree returns `['assistant', 'RR', 'song']` and leaves out `.git`.
  - **Integration:** with a private tmux socket, `launch` with `prompt: 'hello'` creates a tmux session named `finalSlug(name)` whose start command line ends with the three flags and `hello`. The stub claude records its argv.
  - **E2E:**
    - typing the name `My Fix Session!!` shows `my-fix-session-` in the field and `-s my-fix-session` in the preview;
    - picking a folder fills in the name, unless the name was edited by hand;
    - the preview changes as you type;
    - Start session calls `launch`.
- [ ] **Step 2:** Run `npx vitest run tests/unit/launch && npm run test:int -- launch-local && npm run test:e2e -- new-session`. Expected: FAIL.
- [ ] **Step 3:** Implement. The core treats a `trust` screen on a new pane as a blocked ask (already covered by T14).
- [ ] **Step 4:** Run the same commands. Expected: PASS.
- [ ] **Step 5:** Commit with `feat: start local sessions from the app`.

### Task 22: Turn stage 1 acceptance green, plus a manual smoke test

**Spec:** 1, 2 (stage 1), 3

**Files:**
- Modify: the files owned by T13–T21 (fixes only, in their owners' files)
- Create: `docs/superpowers/checklists/stage1-smoke.md`

- [ ] **Step 1:** Run `npm run build && npm run test:accept -- stage1`. Expected: PASS. For each failure, add a failing unit test that reproduces it in the owning task's test file, then fix it there. Don't change an acceptance assertion unless the spec reviewer agrees it misreads the spec.
- [ ] **Step 2:** Write the smoke checklist for the user's real sessions:
  - one session asks a question and keeps going;
  - one session asks and stops;
  - one session is outside tmux (read-only);
  - one reply is multi-line.
  
  **The user runs it.** Record the results in the checklist.
- [ ] **Step 3:** Commit with `test: stage 1 acceptance green`.

---

## Stage 2: Keeping things

### Task A2: Stage 2 acceptance tests (written first, red)

**Spec:** 2 (stage 2), 6.2 (first launch), 6.6, prototype markers 6, 10, 14

**Files:**
- Create: `tests/acceptance/stage2.accept.spec.ts`
- Modify: `tests/acceptance/harness.ts`. Add `seedProjects(files: { name: string; ageHours: number; lines: string[] }[])`, which writes transcripts before launch with matching timestamps and mtimes.

- [ ] **Step 1: Write the tests.**

```ts
test('threads survive a restart and Claude deleting the transcript', async () => {
  /* say two messages; restart(); delete the transcript file; the thread still shows both messages */ });
test('to-dos and saved answers persist and are searchable', async () => {
  /* click .tdbtn on a message (aria-pressed=true, sidebar "To do (1)"); answer an ask; Save answer; restart();
     the to-do is still listed; Saved answers search "port" finds it */ });
test('first launch imports history; only asks from the last 48 hours open', async () => {
  /* seedProjects: one transcript 72 h old and one 1 h old, each with an ask; launch;
     Waiting on you (1) shows the 1 h ask; the 72 h session's thread shows its ask as closed */ });
```

- [ ] **Step 2:** Run `npm run build && npm run test:accept -- stage2`. Expected: **FAIL**, on assertions only.
- [ ] **Step 3:** Commit with `test: stage 2 acceptance tests (red)`.

### Task 23: First-launch import and retention

**Spec:** 6.2 (first launch, 48-hour rule), 6.6 (retention), Review Focus 5

**Files:**
- Create: `src/main/transcript/import.ts`, `src/main/store/retention.ts`
- Test: `tests/unit/transcript/import.test.ts`, `tests/unit/store/retention.test.ts`

**Interfaces:**
- Consumes: `parseLine` and `toThreadItems` (T5), `Repo` (T9), `AskDetector` (T14).
- Produces:
  - `importAll(projectsDir: string, repo: Repo, detector: AskDetector, now: number, onProgress?: (done: number, total: number) => void): Promise<{ files: number; items: number }>`. After the import, file offsets are set to each file's size.
  - `pruneRetention(repo: Repo, retentionDays: number, now: number): number`: removes items and closed asks from sessions inactive longer than the retention period. It never removes saved answers or to-dos.
- [ ] **Step 1: Write the failing tests.**
  - On a temp `projectsDir` with two fixture transcripts dated 3 days ago and 1 hour ago, asks from the old one are stored `handled` and asks from the new one stay `open`.
  - Running `importAll` twice adds 0 items the second time.
  - **Review Focus 5:** a generated 60 MB transcript (90% tool output) imports with peak RSS growth under 200 MB, and the stored item count equals the number of text lines.
  - **Retention:** a session inactive for 400 days with `retentionDays: 365` loses its items but keeps its to-do and saved answer. A session inactive for 10 days keeps everything.
- [ ] **Step 2:** Run `npx vitest run tests/unit/transcript/import.test.ts tests/unit/store/retention.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement with `readline` over `fs.createReadStream`. The import runs once, when the store is empty, before followers start (wire it into `Core.start`). Retention runs daily.
- [ ] **Step 4:** Run it again. Expected: PASS.
- [ ] **Step 5:** Commit with `feat: first-launch history import and retention`.

### Task 24: To-dos and saved answers

**Spec:** 6.6, prototype markers 6, 10, 13 (Save answer), 14

**Files:**
- Create: `src/renderer/views/todos.ts`, `src/renderer/views/saved.ts`
- Modify: `src/main/core.ts` (the `toggleTodo`, `setTodoDone`, `saveAnswer` and `searchSaved` handlers), `src/renderer/views/thread.ts`, `src/renderer/views/pins.ts`, `src/renderer/views/sidebar.ts`
- Test: `tests/unit/core.todos.test.ts`, `tests/e2e/keeping.spec.ts`

**Interfaces:**
- Consumes: `Repo` to-do and saved-answer methods (T9), `registerView` (T19).
- Produces: the to-do icon button. It's `button.tdbtn[aria-pressed]`, with the same two SVG states as the prototype (`TODO_OFF` and `TODO_ON`).
- [ ] **Step 1: Write the failing tests.**
  - **Core:**
    - `toggleTodo` adds a to-do the first time and removes it the second time.
    - `saveAnswer(askId)` stores the ask's question, the answer item's text and the session name.
    - `saveAnswer` on an unanswered ask throws `'not answered'`.
  - **E2E:**
    - clicking `.tdbtn` on a message sets `aria-pressed="true"`, and the sidebar shows `To do (1)`;
    - ticking the sidebar checkbox strikes the row through and sets the icon back to the plus;
    - "Save answer" appears above an app reply to an ask, and afterwards the Saved answers view finds it by searching `port`.
- [ ] **Step 2:** Run `npx vitest run tests/unit/core.todos.test.ts && npm run test:e2e -- keeping`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same commands. Expected: PASS.
- [ ] **Step 5:** Run `npm run build && npm run test:accept -- stage2`. Expected: PASS. Fix any failure in its owner's files, starting with a failing unit test.
- [ ] **Step 6:** Commit with `feat: to-dos and saved answers; stage 2 acceptance green`.

---

## Stage 3: Lavish reviews

### Task A3: Stage 3 acceptance tests (written first, red)

**Spec:** 2 (stage 3), 6.4 (review asks), 6.7

**Files:**
- Create:
  - `tests/stubs/lavish-axi`: prints `$STUB_STATE/lavish-list.txt`. `poll <file> --takeover` prints `$STUB_STATE/lavish-poll.txt` once, then empties it.
  - `tests/acceptance/stage3.accept.spec.ts`
- Modify: `tests/acceptance/harness.ts`. Add `addReview({ file, sessionName | null, listening, notes, lastSessionUuid? })`, which serves a page at a local HTTP port and writes it into the listing.

- [ ] **Step 1: Write the tests.**

```ts
test('a review an agent waits on is an ask, and opens inside the app', async () => {
  /* review listening for session A; Waiting on you shows it with a clock; "Open review" opens tab "Review: <title>";
     the attached web view's URL equals the served page URL */ });
test('unsent notes can be relayed to the session, after confirming', async () => {
  /* review for A, not listening, 1 note; "Send the 1 notes to A as a message"; a confirm dialog appears; confirm;
     A.received() has one message starting 'My 1 notes on the review "' */ });
test('a review whose session has ended can relaunch it', async () => {
  /* review with no live session and lastSessionUuid U; it's listed under "Reviews with no session";
     "Relaunch the session that made it"; argv.log contains --resume U plus the three flags */ });
```

- [ ] **Step 2:** Run `npm run build && npm run test:accept -- stage3`. Expected: **FAIL**, on assertions only.
- [ ] **Step 3:** Commit with `test: stage 3 acceptance tests (red)`.

### Task 25: Lavish listing and matching reviews to sessions

**Spec:** 6.7 (listing and matching), 4 (Lavish facts)

**Files:**
- Create: `src/main/lavish/list.ts`, `src/main/lavish/match.ts`
- Test: `tests/unit/lavish/list.test.ts`, `tests/unit/lavish/match.test.ts`

**Interfaces:**
- Consumes: `lavishFiles` (T5).
- Produces:
  - `parseLavishList(stdout: string, machine: MachineId): Review[]`. The id is the last path segment of the URL; `listening` is `listener !== 'none'`; `sessionId` and `lastSessionUuid` start as `null`.
  - `matchReview(file: string, candidates: { sessionUuid: string; ts: number; files: string[]; live: boolean; sessionId: string | null }[]): { sessionId: string | null; lastSessionUuid: string | null }`. It takes the latest candidate that ran `lavish-axi` on the file.
- [ ] **Step 1: Write the failing tests.**
  - `parseLavishList` on `lavish-list.txt` returns one review per row.
  - Using the hook output saved in this conversation as a second fixture (`lavish-list-real.txt`, the 12-row listing from 2026-11-19), the review whose file ends `issue-506-a11y-wcag-aa.html` has `id: '84a1e981699ae73d'`, `pendingNotes: 8`, `listening: false` and `status: 'feedback'`.
  - `matchReview` picks the latest of two candidates.
  - A dead latest candidate gives `{ sessionId: null, lastSessionUuid: <its uuid> }`.
  - No candidates gives two `null`s.
- [ ] **Step 2:** Run `npx vitest run tests/unit/lavish`. Expected: FAIL.
- [ ] **Step 3:** Implement. The candidate index is built from the store's items and the parser's `lavishFiles`, cached by file.
- [ ] **Step 4:** Run it again. Expected: PASS.
- [ ] **Step 5:** Commit with `feat: lavish review listing and session matching`.

### Task 26: Reviews in the app

**Spec:** 6.7 (all of it), 6.4 (review asks), prototype markers 9, 17–19, 8 risk 4

**Files:**
- Create: `src/main/lavish/reviews.ts`, `src/renderer/views/review.ts`
- Modify: `src/main/core.ts`, `src/renderer/views/thread.ts` (review card), `src/renderer/views/sidebar.ts` ("Reviews with no session")
- Test: `tests/unit/lavish/reviews.test.ts`, `tests/integration/lavish.int.test.ts`, `tests/e2e/reviews.spec.ts`

**Interfaces:**
- Consumes: T25, `Sender` (T13), `resumeCommandString` (T4), `CommandRunner`.
- Produces:
  - `class Reviews { poll(): Promise<Review[]>; relayNotes(id): Promise<SendResult>; relaunch(id): Promise<SendResult>; end(id): Promise<void>; urlFor(id): Promise<string> }`
  - In the UI, the review tab uses a `WebContentsView` attached to the main window, loading `urlFor(id)`.
- [ ] **Step 1: Write the failing tests.**
  - **Unit** (fake runner):
    - a review with `listening: true` and a matched live session raises a `review` ask with `blocked: true`, which closes when the review's `listening` becomes false;
    - `relayNotes` runs `lavish-axi poll <file> --takeover`, using the exact flags from the findings, and sends the notes to the session as one message beginning `My <n> notes on the review "<file basename>":`;
    - when poll returns no notes, it returns `{ ok: false, held: 'error', detail: 'No notes to send' }`;
    - `relaunch` runs `resumeCommandString(...)` locally and returns a receipt starting with `Resumed session 30efa232`.
  - **Integration** (container with the fake lavish-axi): the poll output is parsed and the notes come out in order.
  - **E2E:**
    - a review card appears in the thread with "Open review";
    - opening it shows a tab `Review: <title>` with an attached web view whose URL is the review URL;
    - "Relaunch the session that made it" is shown only for reviews without a live session;
    - relay asks for confirmation (spec 6.7: "The app asks the user before doing it").
- [ ] **Step 2:** Run `npx vitest run tests/unit/lavish/reviews.test.ts && npm run test:int -- lavish && npm run test:e2e -- reviews`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same commands. Expected: PASS. Then do a manual check with the user on one real review that has unsent notes (for example issue 588), with his OK, because relaying consumes the notes.
- [ ] **Step 5:** Run `npm run build && npm run test:accept -- stage3`. Expected: PASS. Fix any failure in its owner's files, starting with a failing unit test.
- [ ] **Step 6:** Commit with `feat: lavish reviews in threads, tabs, relay and relaunch; stage 3 acceptance green`.

---

## Stage 4: Remote machines

### Task A4: Stage 4 acceptance tests (written first, red)

**Spec:** 2 (stage 4), 3 (nothing installed on remotes), 6.3 (catch-up), 6.8, 6.9 (machine panels), 6.10 (remote launch)

**Files:**
- Create: `tests/acceptance/stage4.accept.spec.ts`
- Modify: `tests/acceptance/harness.ts`. `launchAccept({ remote: true })` starts the T11 Docker harness and writes an ssh config for it to `SWITCHBOARD_SSH_CONFIG` (host alias `testbox`). `addSession(name, { machine: 'testbox' })` runs the stub on the container.

- [ ] **Step 1: Write the tests.**

```ts
test('a remote session appears under its machine and can be answered', async () => {
  /* sidebar group "testbox" shows "connected"; remote ask; answer from the panel; remote received() has the answer */ });
test('an unreachable machine is shown and catches up when it is back', async () => {
  /* pause the container; "testbox" shows "unreachable" within 30 s and a machine panel appears; the remote stub writes 2 lines;
     unpause; the thread shows "Caught up on 2 messages" and then both messages, with no duplicates */ });
test('a remote review opens through a tunnel', async () => { /* review on testbox; Open review; the web view loads the page served in the container */ });
test('a new session can be started on the remote', async () => { /* Machine "testbox"; the preview starts with 'ssh testbox "tmux new-session'; Start session; a tmux session exists on the container */ });
test('nothing was installed on the remote', async () => { /* after the run, the container's file list differs from the image only under ~/.fake and /tmp */ });
```

- [ ] **Step 2:** Run `npm run build && npm run test:accept -- stage4`. Expected: **FAIL**, on assertions only. The Docker harness itself must be up.
- [ ] **Step 3:** Commit with `test: stage 4 acceptance tests (red)`.

### Task 27: SSH config and the machine state machine

**Spec:** 6.8 (machine list, states, backoff, signing in again), 6.4 (machine ask)

**Files:**
- Create: `src/main/machines/sshconfig.ts`, `src/main/machines/machine.ts`, `src/renderer/views/signin-dialog.ts`
- Test: `tests/unit/machines/sshconfig.test.ts`, `tests/unit/machines/machine.test.ts`

**Interfaces:**
- Consumes: `classifySshError` (T11).
- Produces:
  - `parseSshConfig(text: string): { host: string; defaultEnabled: boolean }[]`
  - `class MachineMonitor { constructor(id, runner, opts: { now(): number; backoffMs: number[] }); state: MachineState; since: number; probe(): Promise<MachineState>; onChange(cb): void }`. The probe is `runner.run(['true'], { timeoutMs: 15000 })`.
  - `signInCommand(profile = 'qa-dev'): string`, which returns `'aws sso login --profile qa-dev'`.
- [ ] **Step 1: Write the failing tests.**
  - `parseSshConfig(fixture)` returns hosts `cutlass`, `claymore`, `stretch-dev` and `stretch-ws` with `defaultEnabled: true`, and `ftp.example.net` with `defaultEnabled: false`.
  - It leaves out `*`, `github.com`, `bitbucket.org`, `dev.azure.com`, `code.example.com`, `git.example.org`, `someone.github.com`, `work.github.com` and `personal.github.com`.
  - **MachineMonitor:**
    - an expired-token stderr goes to `signed-out`;
    - a timeout goes to `unreachable`;
    - a success goes to `connected`;
    - backoff follows `[5000, 15000, 60000, 300000]` and then stays at 300 s;
    - a wake from sleep (`monitor.wake()`) resets the backoff and probes at once, so there's no flood of probes.
  - The sign-in dialog offers "Run it" and "I'll run it myself". "Run it" calls `signIn(machine, 'run')`, and nothing ever runs without a click (spec 6.8).
- [ ] **Step 2:** Run `npx vitest run tests/unit/machines`. Expected: FAIL.
- [ ] **Step 3:** Implement. Main listens for `powerMonitor` `resume` and calls `wake()` on every monitor.
- [ ] **Step 4:** Run it again. Expected: PASS.
- [ ] **Step 5:** Commit with `feat: ssh host list and machine state monitor`.

### Task 28: Remote sessions over SSH

**Spec:** 6.8 (remote sessions), 6.3 (remote catch-up), 7 (integration list), Review Focus 1

**Files:**
- Modify: `src/main/sessions/registry.ts` (one registry per machine), `src/main/core.ts`
- Test: `tests/integration/remote.int.test.ts`

**Interfaces:**
- Consumes: `SshRunner` and the harness (T11), `RemoteFollower` (T12), `Sender` (T13), `MachineMonitor` (T27).
- Produces: `Core` accepts `runners` for remote machines. A machine `gap` item reads `Caught up on N messages` (spec 6.3).
- [ ] **Step 1: Write the failing integration tests** against the harness:
  1. Discovery over SSH lists the fake session with `machine: <host>`.
  2. A transcript line the fake writes appears as an item within 3 s.
  3. **Catch-up:**
     - `pause()` the container, so the machine becomes `unreachable` within 30 s;
     - the fake writes 2 lines while paused;
     - `unpause()`;
     - there's a `gap` item with text `Caught up on 2 messages`, followed by both items, and no duplicates.
  4. **Review Focus 1, remote:** the metacharacter and emoji text from T13 arrives byte for byte in the remote `received.log`.
  5. A remote screen in the `menu` state holds the send with `menu-showing`.
  6. Remote launch creates the tmux session on the container.
  7. A machine changing state to `unreachable` or `signed-out` fires `notify` with `event: 'machine'` once per change. A signed-out machine counts in `trayTitle`.
- [ ] **Step 2:** Run `npm run test:int -- remote`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run it again. Expected: PASS.
- [ ] **Step 5:** Commit with `feat: remote sessions over shared ssh connections`.

### Task 29: Remote Lavish, remote folders and machine UI

**Spec:** 6.7 (remote tunnel), 6.10 (remote launch and folders), prototype marker 8 and the remote parts of 7, 11 and 20

**Files:**
- Create: `src/main/machines/tunnel.ts`
- Modify: `src/renderer/views/sidebar.ts` (machine groups, machine status, problem notices), `src/renderer/views/new-session.ts` (Machine picker), `src/main/lavish/reviews.ts` (`urlFor` on remotes)
- Test: `tests/integration/tunnel.int.test.ts`, `tests/e2e/machines.spec.ts`

**Interfaces:**
- Produces: `openTunnel(runner: SshRunner, remotePort = 4387): Promise<{ localPort: number; close(): Promise<void> }>`, using `ssh -O forward -L <free>:127.0.0.1:<remotePort>` on the control master.
- [ ] **Step 1: Write the failing tests.**
  - **Integration:** with `python3 -m http.server 4387` in the container, `fetch('http://127.0.0.1:<localPort>/')` through the tunnel returns 200, and `close()` frees the port.
  - **E2E** (FakeCore):
    - the sidebar groups sessions under `This Mac`, `cutlass`, `claymore`, `stretch-dev` and `stretch-ws`, with state words `connected`, `signed out` and `unreachable`;
    - a signed-out machine appears in "Waiting on you" with "Sign in to AWS";
    - the New session Machine picker greys out unreachable hosts, and the preview for `cutlass` matches `launchCommandString` exactly;
    - remote asks carry the machine label.
- [ ] **Step 2:** Run `npm run test:int -- tunnel && npm run test:e2e -- machines`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same commands. Expected: PASS. Then **the user** runs a manual smoke test on one EC2 host: discovery, one reply, and one sign-in expiry if one happens.
- [ ] **Step 5:** Run `npm run build && npm run test:accept -- stage4`. Expected: PASS. Fix any failure in its owner's files, starting with a failing unit test.
- [ ] **Step 6:** Commit with `feat: remote lavish tunnel, remote launch and machine sidebar; stage 4 acceptance green`.

### Task 30: v1 acceptance, packaging and install

**Spec:** all of it. Traceability is below.

**Files:**
- Create: `docs/superpowers/checklists/v1-acceptance.md`, `electron-builder.yml`
- Test: the full suites

- [ ] **Step 1:** Run `npm run typecheck && npm test && npm run test:int && npm run test:e2e && npm run test:accept`. Expected: all PASS, including all four stage acceptance suites.
- [ ] **Step 2:** Fill in the traceability table in `v1-acceptance.md`, giving each spec section the test file that proves it. Every row must name at least one passing test.
- [ ] **Step 3:** Run `npm run pack`. It's unsigned, with `--mac dir` and the app name `Switchboard`. Then the user copies it to `/Applications` and opens it with right-click then Open the first time.
- [ ] **Step 4:** First run on the real machine, with the user:
  - the import runs and its progress is shown;
  - the `settings.json` change is shown and confirmed, and the backup exists;
  - his next session's Stop event comes through the app's hook, and `notify.sh` no longer shows panels.
- [ ] **Step 5:** Commit with `chore: v1 acceptance and packaging`. Then ask the user whether to tag `v1.0.0`.

---

## Spec traceability

| Spec | Tasks |
|---|---|
| 1 Success criteria | A1 (proven by T22) |
| 2 Stage 1 | A1, 4–22 |
| 2 Stage 2 | A2, 9, 23, 24 |
| 2 Stage 3 | A3, 25, 26 |
| 2 Stage 4 | A4, 11, 27, 28, 29 |
| 3 Anti-goals (missed ask, wrong pane, noise, bulk copy, nothing on remotes) | 14 and 8, 13, 10 and 20, 9 and 23, 11 and 28 |
| 6.1 Shape | 1, 18 |
| 6.2 Machines and sessions | 6, 16, 23, 27 |
| 6.3 Transcripts | 5, 12, 28 |
| 6.4 Asks | 7, 8, 14, 15, 26, 27 |
| 6.5 Sending | 4, 7, 13 |
| 6.6 Store and retention | 9, 23, 24 |
| 6.7 Lavish | 25, 26, 29 |
| 6.8 Remote | 11, 27, 28, 29 |
| 6.9 Notifications | 10, 16, 17, 20 |
| 6.10 Starting sessions | 4, 21, 29 |
| 6.11 UI | 19, 20, 24, 26, 29 |
| 7 Testing | every task; harness in 11 |
| 8 Risks | 3 (1, 2, 4), 20 (3) |
