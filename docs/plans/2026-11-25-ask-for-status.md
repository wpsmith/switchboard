# Ask for Status Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One click (or ⇧⌘U) asks an agent for a status update. Switchboard types the configured prompt, marks the reply "Update you asked for", and, when you ask again within `status.reuseWithinMin` minutes or when it is certain nothing has happened since, shows the previous update with the reason instead of typing. The same icon, with an informative tooltip, is on the agent header, sidebar rows, Running now and home cards; Overview can ask all running agents; the terminal has `switchboard status`.

**Architecture:**
- **One pure rule,** `src/shared/status.ts`: `statusChoice` and `blockedWhy`, plus every sentence the feature shows. Main decides with it; the renderer draws icon states and tooltips with it.
- **Facts in main,** `src/main/status/facts.ts`: `StatusWatch` keeps per-session facts (pending ask, last update, items since, gaps, idle/busy after the update), fed by Core events. In memory; loaded from the store at start with an app-start gap.
- **Core** carries a `status` flag through `send` → `appSent` → the echo, marks the echo `status` and the first agent item after it `update`, serves `askStatus`, and puts `statusFacts` in the Snapshot.
- **The renderer** has one module, `src/renderer/views/status.ts`: the icon, the pinned card, the dialog, the toast, the Ask all dialogs, and the handler `execute` calls with `agent.askStatus`'s result.

**Tech Stack:** Electron, TypeScript, Vitest, Playwright (e2e on FakeCore, acceptance on the real app), Testcontainers (the existing `tests/integration/harness` sshd image). No new dependencies.

**Spec:** `docs/specs/2026-11-25-ask-for-status-design.md` ("the spec"). Mockup: `docs/designs/ask-for-status.html` (markup, classes, copy, the `ASKI` icon). Where they differ, the spec wins.

## Global Constraints

- **TDD:** every task writes its failing test first, runs it red, implements, runs it green.
- **No new dependencies.** No personal names, hosts, AWS profiles or real paths in code or fixtures. Never read the real `~/.claude`, credentials or `.env`; fixtures only. No `env`/`printenv`/`set`.
- **Agents in new fixtures:** `claymore-b8`, `stretch-3f`, `eval-runner-12`, `docs-91`, `infra-tf-5e`, `legacy-81`, `ingest-4c`, `cutlass`. Machines: `This Mac`, `cutlass`, `build-box`. Paths `/Users/me/Projects/demo/...`.
- **Never type into a real user session.** Integration and acceptance tests use a throwaway tmux server (`tmux -L sb-test-…`) and a fake `claude`; never the user's tmux socket.
- **Never kill** Switchboard, Electron or Ollama processes. No `rm -rf`, `chmod`, `chown`, `sudo`.
- **Commits** are plain conventional commits, no Co-Authored-By or AI attribution.
- **Styles** go in `styles.css`, palette variables only (`contrast.test.ts`), each task in its own block at the end of the file. Flash off under `prefers-reduced-motion`.
- **Gates:** `npm run typecheck && npm test` per task. `npm run test:impact` runs bare (it locks its own steps); a single suite is wrapped in `sh /tmp/sb-gate-lock.sh <cmd>`. Run long gates in the foreground or poll their log; completion notices for background jobs go to the lead's session, not yours.
- **Values:**

  | Name | Value | Where |
  |---|---|---|
  | `DEFAULT_STATUS_PROMPT` | "Quick status update: what have you done, what are you doing now, and is anything blocking you?" | `src/shared/status.ts` |
  | `status.reuseWithinMin` | default 5, 0 to 120, 0 off | settings |
  | Long prompt warning | over 400 characters | All settings preview |
  | `--timeout` | default 300 s | CLI `--wait` |
  | Toast | 6 s, `role="status"` | renderer |
  | Key | `cmd+shift+u` → `agent.askStatus`, `when: agentOpen` | `keybindings.ts` |

## Review Focus

1. **Certainty is never claimed wrongly.** `unchanged` only with all four conditions of spec 5.3 (b). Every gap row of the table sets `gap`. A new update clears everything. A busy session is never `unchanged`. (T1, T2, T3.)
2. **The right reply is marked.** The mark waits for the echo: agent text read before the echo is not the update, even when it arrives after the send. A status echo that never comes leaves the request pending, and Ask anyway still works. (T3.)
3. **Nothing typed when shown.** `askStatus` returning pending/recent/unchanged never calls the sender and writes no receipt. (T3.)
4. **One rule, two places.** The renderer and main call the same `statusChoice` with the same facts; no copy of the rule in the renderer. (T4, T5, T6.)
5. **Accessibility.** `aria-disabled`, not `disabled`; focus reaches disabled icons; the tooltip shows on keyboard focus; dialog focus trap and Esc; the toast is `role="status"`. (T4, T5, T6, T7.)

---

### Task A1: Acceptance test (written first, red until W2 ends)

**Files:**
- Create: `tests/acceptance/ask-status.accept.spec.ts`

- [ ] **Step 1: Write the tests** with the existing harness (`tests/acceptance/harness.ts`, a fake agent in a throwaway tmux server):
  - `the header icon asks, the reply is marked`: add `infra-tf-5e` (idle), open its thread, click `.head .aski`; the thread gets a receipt starting "Asked for status at" and a `.m.me` with the "Status request" tag; make the fake agent reply; the reply shows "Update you asked for", and Home shows it as an update card.
  - `asking again within 5 minutes shows the update`: click `.head .aski` again; `.pins .reuse` shows "Recent status" and "which you got"; the thread has no second receipt. Click "Ask anyway": a receipt containing "(Ask anyway)".
  - `⇧⌘U does the same as the icon`: with another idle agent open, `Meta+Shift+U` writes the receipt.
- [ ] **Step 2: Run** `npx playwright test --project=accept tests/acceptance/ask-status.accept.spec.ts`. Expected: FAIL (no `.aski`).
- [ ] **Step 3: Commit** `test: ask for status acceptance tests (red)`.

### Task 1: The shared rule and its sentences

**Files:**
- Create: `src/shared/status.ts`
- Test: `tests/unit/shared/status.test.ts`

**Interfaces (produced):**
```ts
export const DEFAULT_STATUS_PROMPT: string;
export interface StatusUpdateRef { itemId: string; ts: number; text: string; asked?: { itemId: string; ts: number; text: string } }
export interface StatusFacts { pending?: { ts: number }; last?: StatusUpdateRef; since: number; gap?: { reason: string; at: number }; idleAt?: number; busyAfter?: number }
export type StatusChoice =
  | { kind: 'ask' }
  | { kind: 'pending'; askedAt: number }
  | { kind: 'recent'; update: StatusUpdateRef; since: number }
  | { kind: 'unchanged'; update: StatusUpdateRef };
export type AskStatusResult =
  | { asked: true; receipt: string; reply?: StatusUpdateRef | null }  // reply: with waitMs; null = no reply in time
  | { asked: false; shown: 'pending' | 'recent' | 'unchanged'; reason: string; more: string; update?: StatusUpdateRef; askedAt?: number }
  | { asked: false; held: HeldReason | 'blocked'; detail: string };
export const promptToSend: (setting: string | undefined) => string;           // empty/whitespace → default
export function blockedWhy(s: Session, m: Machine | undefined, asks: Ask[]): string | null;          // spec 5.6, in order
export function statusChoice(f: StatusFacts | undefined, s: Session, m: Machine | undefined, now: number, reuseWithinMin: number): StatusChoice; // spec 5.3
export function askTip(s: Session, m: Machine | undefined, asks: Ask[], f: StatusFacts | undefined, now: number, reuseWithinMin: number): [string, string]; // spec 5.1
export function whyLine(name: string, c: StatusChoice, now: number): string;   // spec 5.4 "Why"
export function moreLine(name: string, c: StatusChoice, now: number, reuseWithinMin: number, busy: boolean): string; // spec 5.4 "More"
export function freshNote(name: string, f: StatusFacts | undefined): string;   // '' or " Asked fresh: <gap>, so Switchboard can't be sure <name> did nothing since 13:40."
export function statusReceipt(o: { at: number; target: string; remote: boolean; busy: boolean; fresh: boolean; note: string }): string; // spec 5.2 step 4
export function menuSub(s: Session, m: Machine | undefined, asks: Ask[], f: StatusFacts | undefined, now: number, reuseWithinMin: number): string; // spec 5.5 sublabel
export const hhmm: (ts: number) => string;  // local 24-hour HH:MM, like renderer/format.ts's
```

- [ ] **Step 1: Write the failing tests:** every `blockedWhy` row and its order (ended beats offline beats read-only beats prompt; a `text` ask doesn't block); `statusChoice`: pending beats recent beats unchanged; recent at 4:59 and not at 5:00; `reuseWithinMin: 0` never recent; unchanged needs `gap` unset, `since === 0`, idle with `idleAt` set and `busyAfter` unset, machine connected — one failing test per condition; busy with an old update is `ask`; every sentence in spec 5.1, 5.2 and 5.4 word for word ("1 minute", "3 minutes", "less than a minute"); `promptToSend('  ')` is the default.
- [ ] **Step 2: Run** `npx vitest run tests/unit/shared/status.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** (port the mockup's `reuseOf`, `reuseWhy`, `reuseMore`, `askTip`, `askSub`, `blockedWhy`, with real `Session`/`Machine`/`Ask` fields).
- [ ] **Step 4: Run** `npm run typecheck && npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(status): shared ask-for-status rule and copy`.

### Task 2: StatusWatch, the facts per session

**Files:**
- Create: `src/main/status/facts.ts`
- Test: `tests/unit/status/facts.test.ts`

**Interfaces:** consumes `StatusFacts`, `StatusUpdateRef`, `hhmm` (T1; until T1 merges, copy the type literally into the test and import once T1 is on main — W1 tasks merge T1 first). Produces:
```ts
export class StatusWatch {
  /** App start: each session's newest update and its items since, each with the gap "Switchboard started at HH:MM, after that update". */
  load(lasts: Map<string, StatusUpdateRef>, since: Map<string, number>, startedAt: number): void;
  asked(sessionId: string, ts: number): void;                // pending
  updated(sessionId: string, ref: StatusUpdateRef): void;    // new last; clears pending, since, gap, idleAt, busyAfter
  items(sessionId: string, n: number): void;                 // agent/user/tools items after last
  status(sessionId: string, status: SessionStatus, at: number): void; // idle → idleAt (once, after last); busy after idleAt → busyAfter; ended → restart gap, clears pending
  restarted(sessionId: string, at: number): void;            // pid changed or rediscovered → "the session restarted at HH:MM"
  machine(label: string, sessionIds: string[], state: MachineState, at: number): void; // not connected → "label was unreachable since HH:MM"; connected again → "from HH:MM to HH:MM"
  followerStopped(sessionId: string, at: number): void;      // "its transcript wasn't followed from HH:MM"
  facts(sessionId: string): StatusFacts | undefined;
  all(): Record<string, StatusFacts>;
}
```
- [ ] **Step 1: Write the failing tests:** each method; the first gap wins; a gap before any `last` is ignored; `updated` resets everything; busy before `idleAt` doesn't set `busyAfter` (the reply arrives mid-turn, spec 8.3); the machine gap's text before and after reconnecting.
- [ ] **Step 2: Run** `npx vitest run tests/unit/status/facts.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Pure: no I/O, no timers.
- [ ] **Step 4: Run** `npm run typecheck && npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(status): per-session status facts`.

### Task 3: Core, FakeCore, settings, the command and the key (main side)

**Files:**
- Modify: `src/shared/types.ts` (`mark` gains `'status'`; `Settings.status`; `Snapshot.statusFacts`), `src/shared/defaults.ts`, `src/shared/ipc.ts` (`askStatus`), `src/preload/*`, `src/main/ipc-handlers.ts`, `src/main/core.ts`, `src/main/fake-core.ts`, `src/main/store/repo.ts` (`lastUpdates()`, `itemsSince` counts — one query each), `src/main/config/schema.ts` (Status category), `src/main/commands/builtins.ts`, `src/main/commands/registry.ts` (`Command.timeoutMs?: (args) => number`), `src/main/config/keybindings.ts`
- Test: `tests/unit/core.status.test.ts`, `tests/unit/store/*`, `tests/unit/commands/*`, `tests/unit/config/*`

**Interfaces:** consumes T1, T2. Produces `CoreApi.askStatus(sessionId: string, opts?: { fresh?: boolean; waitMs?: number }): Promise<AskStatusResult>`; `Snapshot.statusFacts: Record<string, StatusFacts>`; `Settings.status: { prompt: string; reuseWithinMin: number }`; command `agent.askStatus` (spec 5.9; `run` returns the `AskStatusResult` and throws `detail` on `held`); FakeCore's `askStatus` records the call, applies `statusChoice` to fixture facts, and on send appends a `status` user item and the receipt to the fixture thread.

- [ ] **Step 1: Write the failing tests** with Core's existing fakes (`tests/unit/core.test.ts` style, fake sender, in-memory repo):
  - the status flag: after `askStatus`, the echo read from the transcript gets `mark: 'status'`; an agent line read **before** the echo is not marked; the first agent line after it is `update`, and `statusFacts[id].last` is it, with `asked` filled;
  - composer text matching `isStatusRequest` also marks at the echo; terminal-typed ones mark their user item `status`;
  - `askStatus` while pending, recent, or unchanged: returns `asked: false` with spec 5.4's reason and more, the sender is never called, no receipt item;
  - `fresh: true` always sends; its receipt has "(Ask anyway)";
  - blocked (ended, offline, read-only, open permission ask): `held: 'blocked'` with the spec 5.6 reason; a sender hold passes through;
  - the receipt text, busy and remote variants, and the "Asked fresh: …" sentence after a machine outage;
  - Core feeds StatusWatch: busy/idle from `setStatus` and the Stop hook, machine state changes, pid change, follower stop, items in `ingest`; at start, `load` from `repo.lastUpdates()`;
  - `waitMs`: resolves with the reply when it's marked, `reply: null` after the time;
  - settings: `status.prompt` and `status.reuseWithinMin` in the schema (types, range 0–120, Status category, defaults from `DEFAULT_SETTINGS`);
  - registry: a command's `timeoutMs(args)` replaces the 30 s limit; `agent.askStatus` from the CLI is denied with `SEND_OFF` unless `cli.allowSend`;
  - the default keybinding `cmd+shift+u`.
- [ ] **Step 2: Run** the new tests. Expected: FAIL.
- [ ] **Step 3: Implement.** `send(sessionId, text, askId?, images?, opts?: { status?: boolean; receipt?: (r: string) => string })`: the flag rides on the `appSent` entry; `itemsFor` copies it to the item as `mark: 'status'` and `ingest` adds `wantUpdate` there instead of at send time. `askStatus` uses `statusChoice`, `promptToSend(settings.status.prompt)`, `statusReceipt` and `freshNote`. Keep `wantUpdate`'s ponytail note.
- [ ] **Step 4: Run** `npm run typecheck && npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(status): ask for status in core, command and key`.

### Task 4: The header icon, tooltip, card, dialog and toast (renderer)

**Files:**
- Create: `src/renderer/views/status.ts`
- Modify: `src/renderer/views/thread.ts` (header icon before the bell; "Status request" tag; update label with Show my question; the pinned card in `.pins`), `src/renderer/home/tip.ts` (works anywhere in the window, two lines via `data-tip2`), `src/renderer/commands.ts` (`agent.askStatus` in `ON_AGENT`; `execute` hands its value to `onAskStatusResult`), `src/renderer/views/all-settings.ts` (the `status.prompt` preview row and the unchanged-rule note), `src/renderer/styles.css`, `tests/fixtures/*` (FakeCore facts for the mockup's agents)
- Test: `tests/e2e/ask-status.spec.ts`, `tests/unit/renderer/status.test.ts`

**Interfaces:** consumes T1 and T3. Produces, in `status.ts`: `askIcon(s: Session, where: 'head' | 'row' | 'mini'): string` (spec 5.1; `data-ask="<id>"`, `aria-label`, `data-tip`, `data-tip2`, `data-tipid`, state classes `st-pending`/`st-reuse`); `reuseCard(s, choice, inDialog: boolean): string`; `askStatus(id: string, fresh?: boolean): Promise<void>` (the one click handler every icon uses: blocked → toast; otherwise `execute('agent.askStatus', { id, fresh })`); `onAskStatusResult(id, r: AskStatusResult)` (thread on screen → pin the card; else the dialog; sent and not viewing → toast); `toast(text: string): void`. One delegated click listener for `[data-ask]` and `[data-ask-anyway]`.

- [ ] **Step 1: Write the failing e2e tests** on FakeCore: the header icon is before the bell; hover and keyboard focus show the two-line tooltip in each state (ready, busy, pending, recent, unchanged, disabled); a disabled icon is focusable, `aria-disabled`, and its click toasts the reason; clicking recent/unchanged pins the card with spec 5.4's lines and makes no `askStatus` send call; × closes it; Ask anyway calls `askStatus` with `fresh: true`; ⇧⌘U and the palette's "Agent: Ask for Status" do the same as the click; a status item shows "Status request", an update shows "Update you asked for · you asked at" and Show my question flashes the question; All settings → Status shows both settings and the live preview with its warnings; light and dark screenshots of the icon states.
- [ ] **Step 2: Run** `npx playwright test --project=e2e tests/e2e/ask-status.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, porting the mockup's `askIcon`, `reuseCard`, `.aski`/`.reuse` styles and `ASKI` SVG.
- [ ] **Step 4: Run** `npm run typecheck && npm test` and the e2e file; A1 now passes.
- [ ] **Step 5: Commit** `feat(status): ask for status in the agent header`.

### Task 5: Sidebar hover icon, pending icon and right-click menu

**Files:**
- Modify: `src/renderer/views/sidebar.ts`, `src/renderer/views/trash.ts` (the swipe wrapper holds the icon; hidden while slid open), `src/shared/ipc.ts` + preload + `ipc-handlers.ts` (`showAgentMenu(sessionId)`), `src/main/menu.ts` (builds the native menu with `menuSub` sublabels; items run commands via the registry as caller `ui`), `src/main/core.ts` and `src/main/fake-core.ts` only to pass `showAgentMenu` through, `src/renderer/styles.css`
- Test: `tests/e2e/ask-status-sidebar.spec.ts`, `tests/unit/menu.test.ts`

**Interfaces:** consumes `askIcon` (T4), `menuSub` (T1). Produces `CoreApi.showAgentMenu(sessionId): Promise<void>`.
- [ ] **Step 1: Write the failing tests:** hovering or focusing a row shows the icon in place of its time, with the same tooltip; no icon on Waiting on you rows; a pending agent's row shows the teal icon without hover; the icon hides while a row is swiped open; no nested buttons (`button button` count 0); `contextmenu` on a row calls `showAgentMenu`; the menu template (unit, Electron's `Menu` mocked — MOCK comment) has the five items, disabled reasons as `sublabel`, "Shows the status from …" when reuse applies.
- [ ] **Step 2–4:** red, implement, `npm run typecheck && npm test` + the e2e file green.
- [ ] **Step 5: Commit** `feat(status): ask for status from the sidebar`.

### Task 6: Running now and the home feed

**Files:**
- Modify: `src/renderer/home/overview.ts` (Running now tile becomes a `<div>`, a "Show all" filter button in its title, `askIcon(s, 'mini')` per row, the foot link "Ask all running for status…" calling `execute('agents.askStatusAll')`), `src/renderer/home/cards.ts` (icon on update and finished-turn cards; age chip; "Ask for status shows …" and Ask anyway when it would show that card; the pending rows under Now), `src/renderer/styles.css`
- Test: `tests/e2e/ask-status-home.spec.ts`; update `tests/e2e/home-overview.spec.ts` for the tile's new markup

**Interfaces:** consumes `askIcon`, `askStatus` (T4), `statusChoice` (T1).
- [ ] **Step 1: Write the failing tests:** each Running now row has the icon and tooltip; clicking the tile's title button still filters, clicking the icon doesn't; an update card shows its age, and when it is the one that would be shown, the "Ask for status shows" line and Ask anyway instead of the icon; pending agents get the dashed row until the reply; keyboard focus order through the tile.
- [ ] **Step 2–4:** red, implement, green.
- [ ] **Step 5: Commit** `feat(status): ask for status from Running now and the feed`.

### Task 7: Ask all running

**Files:**
- Modify: `src/main/commands/builtins.ts` (`agents.askStatusAll`, runsIn renderer), `src/renderer/commands.ts` (its case), `src/renderer/views/status.ts` (append: `openAskAll()`, the confirmation and result dialogs, spec 5.7), `src/renderer/styles.css`
- Test: `tests/e2e/ask-status-all.spec.ts`

**Interfaces:** consumes T1, T4, and T6's foot link.
- [ ] **Step 1: Write the failing tests:** the groups (will be asked ticked; pending listed unticked with "asked at …, no reply yet"; recent unticked under "Will show their recent update"; skipped with reasons); the button label for each count combination; ticking a recent agent asks it fresh; the result dialog's asked/shown/skipped lists, Show expands the update in place, Ask anyway sends; one `askStatus` call per asked agent; Esc and focus trap; from the palette it opens the same dialog.
- [ ] **Step 2–4:** red, implement, green.
- [ ] **Step 5: Commit** `feat(status): ask all running agents for status`.

### Task 8: `switchboard status`

**Files:**
- Modify: `src/main/commands/builtins.ts` (`agent.askStatus` gets `cli: 'status'`, the `agent` positional, `fresh`, `wait`, `timeout` args, name resolution, `timeoutMs`), `src/cli/format.ts` (per-command stdout and stderr), `src/main/cli/server.ts` (stderr from the formatter; exit 3 for a timed-out wait; exit 2 for no or several matching agents), `src/cli/switchboard.ts` (`REPLY_MS` is `timeout + 10` s when argv has `--wait`)
- Test: `tests/unit/cli/*`, `tests/integration/cli.int.test.ts` (extend)

- [ ] **Step 1: Write the failing tests:** name resolution (exact name, id, unique prefix; none or several → exit 2 listing names); sent → receipt, exit 0; shown → why on stderr, Markdown on stdout, exit 0, and `--wait` returns at once; `--fresh` sends; `--wait` prints the reply, exit 3 after `--timeout`; `--json` prints the result; blocked → exit 1; `cli.allowSend` off → `SEND_OFF`, exit 1; `--help` lists `status`.
- [ ] **Step 2–4:** red, implement, green.
- [ ] **Step 5: Commit** `feat(status): switchboard status in the terminal`.

### Task 9: Integration tests, local tmux and remote

**Files:**
- Create: `tests/integration/ask-status.int.test.ts`
- Test-only; uses `tests/integration/harness` (Testcontainers sshd image) and a throwaway local tmux server, as `send-local.int.test.ts` and `remote.int.test.ts` do.

- [ ] **Step 1: Write the tests:** local: `askStatus` types the default prompt into the fake agent's pane, the echo is marked `status`, the fake reply `update`, and a second ask within 5 minutes returns `recent` without typing (pane content unchanged); with `reuseWithinMin: 0` and the agent idle, `unchanged`. Remote: the same round trip over ssh; then pause the container until the machine isn't connected, resume, and a second ask (reuse off) goes out fresh with "Asked fresh: build-box was unreachable from".
- [ ] **Step 2: Run** `sh /tmp/sb-gate-lock.sh npx vitest run --config vitest.int.config.ts tests/integration/ask-status.int.test.ts`. Expected: PASS (behaviour landed in T3). If Docker isn't available, say so and stop; don't swap in mocks.
- [ ] **Step 3: Commit** `test(status): ask for status over tmux and ssh`.

---

## Execution waves

One implementer and one reviewer per task. Only Critical and Important review findings block; Minor ones collect into one follow-up task at the end. At most one implementer at a time while the load average is above ~40. Each wave is handed to integrator-queue, which merges to `main` and ships (minor bump and `npm run ship`); nobody else merges or ships.

| Wave | Tasks | Each task's files | Shared points | Ships |
|---|---|---|---|---|
| W1 | A1, T1, T2 (parallel; merge T1 before T2) | A1: `tests/acceptance/ask-status.accept.spec.ts`. T1: `src/shared/status.ts`, its test. T2: `src/main/status/facts.ts`, its test | none | yes: nothing visible (pure modules, a red acceptance test kept out of the default gates as the earlier A tasks were) |
| W2 | T3 then T4 (sequential) | per the tasks | `styles.css` (T4) | **only after T4**: T3 alone would expose ⇧⌘U and the settings without the UI that shows a reused update. T3 merges on a branch T4 builds on; both hand over together |
| W3 | T5 ∥ T6, then T7; T9 any time in W3 | per the tasks | `styles.css` (own blocks), `status.ts` (T7 appends only), `commands.ts` (T7 adds a case) | yes, per task: each is complete alone |
| W4 | T8 | per the task | none | yes |
| W5 | Minor-findings follow-up | as found | | yes |

- **Done:** A1 green at the end of W2; every task's tests green; `npm run test:impact` green before each hand-over.
