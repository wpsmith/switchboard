# Switchboard: Ask for status — design

Date: 2026-11-25. Approved by the first user 2026-11-25 in Lavish. Builds on the main design (`2026-11-19-agent-inbox-design.md`, "the main spec"), the commands design (`2026-11-21-commands-config-cli-plugins-design.md`) and the home feed (`2026-11-21-home-feed-design.md`).

Clickable mockup: `docs/designs/ask-for-status.html` (commit `0cb5dd1`). Its sample data is made up. Where this document and the mockup disagree, this document wins.

## 1. Why

The user's words:

- "New feature: Add a button that will ask the agent running for a status update."
- "If the user asks again within 5min or if the agent hasn't responded with additional changes (but this must be certain), show the previous status update (and state why you are showing the same status update)."
- On the mockup: "Status should be an icon with a hover state to inform user"; "agent header button" (placement A); "approved".

Today you get a status update by typing "give me an update" into the composer. The reply is marked only when the words match `isStatusRequest` (`src/main/asks/rules.ts`), and the mark goes on the next agent message after the send, which for a busy agent is often text it was already writing.

## 2. Goals, non-goals

**Goals**
- One click (or ⇧⌘U) types the configured status prompt into the agent, through the same `send()` the composer uses, with the same checks and a receipt.
- The reply is marked "Update you asked for", whatever the prompt's words, and it is the first agent text after your message, not after the send.
- Asking again shows the previous update instead of typing, when the update is under `status.reuseWithinMin` minutes old (default 5) or when Switchboard is **certain** nothing has happened since. It always says why. Ask anyway is always one click away.
- The same icon, tooltip, states and badge everywhere: the agent header, sidebar rows, the Running now tile and home feed cards.
- Ask all running agents from Overview, with a confirmation that applies the same rule to each agent.
- The palette (`agent.askStatus`, `agents.askStatusAll`) and the terminal (`switchboard status <agent>`).

**Non-goals**
- A prompt per agent, or templates such as `{task}`. Add them when someone asks.
- Asking idle agents in bulk. Ask all asks running agents only; an idle agent can be asked one at a time.
- Keeping a status request pending across an app restart (as today: `wantUpdate` is in memory).

## 3. Facts found in the code

- `Core.send()` (`src/main/core.ts`) registers the text in `appSent` before typing, calls `sender.send`, and on success writes the sender's receipt ("Typed into tmux pane x at 14:05"). `itemsFor`/`takeSent` match the transcript echo back to it (`source: 'app'`).
- `wantUpdate` (a `Set`) is set at send time when `isStatusRequest(text)`, and for terminal-typed user items in `ingest`. `maybeUpdate` marks the next agent item `update` and raises the `update` notification unless the thread is on screen or the line is an old catch-up.
- `items.mark` holds `update` or `turn-end`. `FEED_SQL` pairs an update with the newest user item before it (`asked_id`).
- Session status comes from the `claude agents --json` poll and the Stop hook (`setStatus`, `onHook`). Machine state comes from `MachineMonitor`. A local transcript is followed with `fs.watch` (`LocalFollower`), a remote one with `tail -F` over ssh (`RemoteFollower`, `ended` when the stream drops).
- The thread view doesn't show `update` marks today; the home feed does (`cards.ts`).
- The app's own tooltip (`home/tip.ts`) works only inside `.hpane`.
- There is no toast and no context menu in the renderer yet.
- ⇧⌘U is free. ⇧⌘M is mute.

## 4. Approaches considered

- **A. Icon button in the agent header (chosen).** One click, always visible, still there (disabled, with the reason) when the agent can't take text. The same icon goes on sidebar rows and Running now.
- **B. A split Send button with Ask for status in its menu (rejected).** Two clicks, found only by people who open the arrow, and gone when there's no composer. The sidebar and home feed would still need their own button.

## 5. Design

### 5.1 The icon and its states

The icon is the thread's speech bubble with the feed's "update" arrow inside it (`ASKI` in the mockup), the size and style of the bell. In the header it sits in the icon group before the bell and the trash: Ask for status, mute, remove (and the gear, after, as today).

| State | Badge | Tooltip, line 1 / line 2 |
|---|---|---|
| Ready | none | "Ask `name` for status (⇧⌘U)" / "Types your status prompt into tmux pane `label`[, over SSH].[ It's busy, so it waits in Claude's queue.]" |
| Asked, no reply yet | filled teal dot | "Asked `name` at 14:04 (1 min ago); no reply yet" / "[It's busy, so your message is still in Claude's queue. ]Click to see it, or ask anyway." |
| Waiting to ask (held in auto-resend's queue) | filled teal dot | "Waiting to ask — Claude's input box isn't showing (resend N of M)" / "Click to see it. Ask anyway adds no second copy." |
| Recent update | hollow teal ring, icon teal | "Showing the update from 14:02 (3 min ago)" / "Click to read it. Ask anyway from there." |
| Unchanged | hollow teal ring, icon teal | "Showing the update from 13:54: nothing has changed since" / same line 2 |
| Disabled | dimmed | "Can't ask `name` for status" / the reason (5.6) |

- Hover: teal tint and thin teal ring. Keyboard focus: 2 px teal outline. Disabled: dimmed, grey tint on hover. Palette variables only, so light and dark both work.
- The tooltip is the app's own (`tip.ts`, made to work anywhere in the window, not just `.hpane`), shown on hover and keyboard focus, two lines. The `aria-label` carries both lines.
- Disabled uses `aria-disabled="true"`, not `disabled`: focus still reaches it, the tooltip still shows, and a click shows the reason as a toast.
- One renderer function draws it everywhere (`askIcon(session, where)`); only "Ask all running for status…" and "Ask anyway" are text buttons.

### 5.2 What one click does

`agent.askStatus { id, fresh? }` (main). In order:

1. **Blocked?** (5.6) Not sent; the command fails with the reason (toast in the window, exit 1 in the terminal).
2. Unless `fresh`: **pending?** You asked and no reply is marked yet: shows "Waiting for its reply" (5.4). Nothing is typed.
3. Unless `fresh`: **reuse?** (5.3) Shows the previous update (5.4). Nothing is typed. No receipt: nothing happened in the pane.
4. Otherwise it **sends** `status.prompt` (whitespace-only or empty: the default) through `Core.send()` with a `status` flag, and writes the receipt:
   `Asked for status at 14:05[ (Ask anyway)]. Typed into tmux pane sw-dispatch:0[, over SSH].[ It's busy, so the message waits in Claude's queue until it finishes the current step.][ Asked fresh: <gap>, so Switchboard can't be sure <name> did nothing since 13:40.]`
   The last sentence appears only when there was a previous update and certainty failed because of a gap (5.3, the "gap" reasons), not because the agent visibly did something.

After a send in the window: a toast "Asked `name` for status.[ It's busy, so it waits in Claude's queue.] The reply shows in Home, and as a panel if you are elsewhere." when that thread isn't on screen; nothing extra when it is (the receipt is there).

**Which message counts.** The `status` flag rides on the `appSent` entry. When the echo is read (`takeSent` finds it), the user item gets `mark: 'status'` and the session goes into `wantUpdate`. The first agent item after the echo gets `mark: 'update'`. A status request typed in the terminal (`isStatusRequest`) gets `mark: 'status'` too. Composer texts that match `isStatusRequest` also mark at the echo now, not at the send.

**In the thread**, a `status` user item shows a "Status request" tag. An `update` agent item gets a teal left edge and "Update you asked for · you asked at 13:52" with **Show my question** (scrolls to and flashes the status item before it).

**The reply** arrives as an update card in Home ("New since you last looked") and as the `update` panel if that thread isn't on screen, as today (`notify.delivery.update`).

### 5.3 The reuse rule

Per session, Core keeps the **status facts** (in memory, sent in the Snapshot):

```ts
export interface StatusFacts {
  /** A status request sent (or typed) and its reply not marked yet. */
  pending?: { ts: number };
  /** The newest `update` item, and the status request it answers. */
  last?: { itemId: string; ts: number; text: string; asked?: { itemId: string; ts: number; text: string } };
  /** Agent, user and tools items after `last` (file edits are tool calls). */
  since: number;
  /** Why Switchboard can't be certain nothing happened after `last`, or undefined when it watched the whole time. */
  gap?: { reason: string; at: number };
  /** When the session was first seen idle after `last` (its turn ended); undefined while not yet. */
  idleAt?: number;
  /** The session was seen busy after idleAt. */
  busyAfter?: number;
}
```

Clicking shows the previous update instead of asking when, checked in this order after the pending check:

- **(a) Recent:** `last` exists and `now - last.ts < status.reuseWithinMin` minutes (`reuseWithinMin > 0`). It doesn't matter what happened since.
- **(b) Unchanged (certain):** all of these hold:
  1. `last` exists, and Switchboard has watched the session since it marked it in this run of the app (`gap` is undefined);
  2. `since === 0`: no messages, no tool calls, no user lines after the update;
  3. the session is idle now, was seen idle after the update (`idleAt` set), and wasn't seen busy after that (`busyAfter` undefined);
  4. its machine is connected now.

Otherwise a fresh request goes out.

**Gaps** (set once, the first one wins, cleared when the next update is marked):

| Event after `last` | `gap.reason` |
|---|---|
| The app started after the update (facts loaded from the store, never watched) | `Switchboard started at 14:01, after that update` |
| The machine left `connected` | `cutlass was unreachable from 13:48 to 13:51` (the end time filled in when it's back; "since 13:48" until then) |
| The session's pid changed, it ended, or it was discovered again | `the session restarted at 13:58` |
| The transcript follower stopped or restarted (remote stream ended, local watch error) | `its transcript wasn't followed from 13:48` |

`since`, `idleAt` and `busyAfter` are not gaps: they are things Switchboard saw. A busy session is never "unchanged", so running agents only ever get rule (a).

On start, Core loads `last` for every session in one query (the newest `update` item per session, with its paired status item) and sets `gap` to the app-start reason for each. `since` is counted from the store once at start, then kept up to date in `ingest`.

**The rule is one pure function**, `statusChoice(facts, session, machine, now, reuseWithinMin)` in `src/shared/status.ts`, returning `{ kind: 'ask' } | { kind: 'pending', … } | { kind: 'recent', … } | { kind: 'unchanged', … }`. Main uses it to decide; the renderer uses it to draw the icon state and the tooltip, so the two can't disagree. The same file holds every sentence in 5.1 to 5.4.

### 5.4 What is shown instead

In the thread, a card pinned under the header (in the `.pins` slot); from the sidebar, Home, the palette or a key while another view is on screen, a dialog with the same card plus **Open thread**.

- **Recent:** title "Recent status", chip "From 14:02 · 3 min old". Why: "Showing the status from 14:02, which you got 3 minutes ago." More: "Updates under 5 minutes old are shown instead of asking again.[ It has kept working since: 2 new transcript lines.]"
- **Unchanged:** title "Nothing has changed", same chip. Why: "Showing the status from 13:54: `name` hasn't done anything since then (no new messages or tool calls)." More: "Read its transcript up to 14:05 · no new lines since 13:54 · idle the whole time."
- Both: "You asked “…” at 13:52", the update's Markdown in full, then **Ask anyway** (primary), **Show in thread** (scrolls to the original; thread card only) and "Nothing was typed into tmux pane x."
- **Pending:** title "Waiting for its reply", chip "Asked 14:04 · 1 min ago". Why: "Asked at 14:04, 1 minute ago; `name` hasn't replied yet." More: "[It's busy, so your message is still in Claude's queue. ]Ask anyway types a second copy." Then **Ask anyway** and **Show my question**.
- **Waiting to ask** (the prompt is held in auto-resend's queue, so nothing was typed yet; it stays pending until the queue types it, gives up, or you cancel it): title "Waiting to ask for status" (dialog: "Waiting to ask `name` for status"), why "Waiting to ask — Claude's input box isn't showing (resend N of M)". No **Show my question**. Ask anyway adds no second copy. Its receipt is written when the queue types it.
- × closes the pinned card. Asking (Ask anyway) removes it.

### 5.5 Where the icon goes

- **Agent header:** always, per 5.1.
- **Sidebar rows:** on hover or keyboard focus, the icon replaces the row's time at its right end, as a sibling laid over the row button inside the swipe wrapper (no nested buttons). Hidden while a row is slid open. While pending, the row shows a teal ask icon in place of its time (no hover needed); it goes when the reply arrives. Not on "Waiting on you" rows.
- **Sidebar right-click:** a native `Menu.popup` (new IPC `showAgentMenu(id)`): Open, **Ask for status ⇧⌘U**, Show in terminal, Mute notifications ⇧⌘M, Remove from Switchboard ⌫. A disabled item carries its reason as `sublabel` (macOS 14.4+; `toolTip` before that); where clicking would show the previous update, the sublabel says "Shows the status from 13:54: nothing since" or "Shows the status from 14:02 (3 min old)"; while pending, "Asked 1 min ago; no reply yet. Shows that".
- **Running now tile (Overview):** the icon at the end of each row. The tile becomes a `<div>` (it holds buttons) with a "Show all" filter button in its title; the foot has "Ask all running for status…".
- **Home feed:** update cards and finished-turn cards get the icon. An update card shows its age ("14:02 · 3 min old"). When Ask for status would show that very card, the card says so ("Ask for status shows the status from 13:54: …") and the icon gives way to an **Ask anyway** text button (tooltip: "… Ask anyway sends a new request."). Pending agents get a heading "Asked for status · N · waiting for the reply" and one row each (dashed, teal) under Now until the reply arrives; an hour or more old reads "Nh old".

### 5.6 When it can't ask (disabled)

`blockedWhy(session, machine, asks)` in `src/shared/status.ts`, checked in this order, before clicking:

| Case | Reason |
|---|---|
| Session ended | The session has ended. Resume it to ask for status. |
| Machine not connected | `cutlass` is signed out. Sign in to AWS to reach this agent. (or "is unreachable." / "is connecting.") |
| No tmux or herdr target | It isn't in tmux or herdr, so Switchboard can read it but can't type into it. |
| An open permission, trust or question-prompt ask | It's showing a permission prompt. Answer that first: free text is never typed into a menu. |

The sender's own screen checks still run at send time; a held send fails the command with its detail, as `agent.send` does.

### 5.7 Ask all running

`agents.askStatusAll` (renderer) opens a confirmation over the running agents (status busy, machine connected, not removed):

- **Will be asked** (ticked): `statusChoice` is `ask`.
- Pending agents are listed there too, not ticked, with "asked at 14:04, no reply yet".
- **Will show their recent update** (not ticked): `recent` (running agents can't be `unchanged`).
- **Skipped**, with the reason: waiting on you (an open ask: answer it instead), read-only, at a prompt.
- The button counts: "Ask 2, show 1", "Ask 3 agents", "Show 1 update", "Done". Ticking a not-ticked agent asks it fresh.

The result dialog lists who was asked ("Busy: it waits in Claude's queue" or "Typed into …"), who showed their update (the why line, **Show** for the update in place, **Ask anyway**), and who was skipped. Each send is one `agent.askStatus` call, so each thread gets its own receipt.

### 5.8 Settings

Under a new **Status** category in All settings:

- `status.prompt` (string). Default: "Quick status update: what have you done, what are you doing now, and is anything blocking you?" What Ask for status types. Empty or whitespace sends the default. Its row has a preview of exactly what will be typed, as your bubble, updated as you type; over 400 characters it adds "Long prompts work, but a short one gets a short answer."; empty, "Empty: the default is sent."
- `status.reuseWithinMin` (number, 0 to 120, default 5). Minutes after a status update during which Ask for status shows that update instead of asking again. 0 turns it off.
- The unchanged rule has no setting: it only applies when certain, and Ask anyway is always there. The row says so.

### 5.9 Commands, keys and the terminal

| Id | Title | When | Key | Args | Capability |
|---|---|---|---|---|---|
| `agent.askStatus` | Agent: Ask for Status | `agentOpen` | ⇧⌘U (`cmd+shift+u`) | `id` (open agent by default), `fresh` (boolean), `wait` (boolean), `timeout` (string, seconds) | `agents.send` |
| `agents.askStatusAll` | Agents: Ask All Running for Status | | none (a broadcast) | | |

- `agent.askStatus` has `cli: 'status'`. It runs in main and returns `{ asked, reused?, from?, reason?, update?, receipt?, reply? }`. The renderer's `execute` hands that value to the status view (card, dialog or toast), so the header icon, the palette and the key all behave the same.
- The `agents.send` capability works as for `agent.send`: a plugin needs it granted, and the terminal needs `cli.allowSend` (`SEND_OFF` otherwise). See 8.2.
- `switchboard status <agent>`: the agent by name or id (exact name first, then id, then a unique name prefix). None, or several: exit 2 and list the candidates' names.
  - Sent: prints the receipt, exit 0.
  - Shown instead: the why line on stderr, the update's Markdown on stdout, exit 0. `--wait` returns at once in that case.
  - `--fresh`: always sends.
  - `--wait`: after sending, waits for the reply up to `--timeout` seconds (default 300) and prints its Markdown on stdout, progress on stderr. Exit 3 when no reply came in time (it was still asked).
  - Not sent (blocked or held): the reason on stderr, exit 1. Usage: exit 2.
  - `--json`: the result object.

### 5.10 Data and APIs

- `ThreadItem.mark` gains `'status'` (user items). No migration: `mark` is already `TEXT`.
- `Snapshot.statusFacts: Record<sessionId, StatusFacts>`.
- `Settings.status: { prompt: string; reuseWithinMin: number }`, in `DEFAULT_SETTINGS` and `BUILTIN_SETTINGS`.
- `CoreApi.askStatus(sessionId, opts: { fresh?: boolean; waitMs?: number }): Promise<AskStatusResult>`, on Core and FakeCore. The command wraps it.
- `CoreApi.showAgentMenu(sessionId)` for the native context menu (main builds the menu; its items run commands).
- The CLI client (`src/cli/switchboard.ts`) waits `timeout + 10` s for the reply when argv has `--wait`; the registry's 30 s limit becomes per-command (`Command.timeoutMs`), which `agent.askStatus` sets from its `timeout` arg when `wait` is on.

### 5.11 Code layout

- `src/shared/status.ts`: `DEFAULT_STATUS_PROMPT`, `StatusFacts`, `statusChoice`, `blockedWhy`, and every sentence (tooltip, card, receipt suffix, menu sublabel).
- `src/main/status/facts.ts`: `StatusWatch`, the facts per session, fed by Core's events (marked update, items ingested, status changes, machine changes, follower restarts, pid changes). Pure, no I/O.
- `src/main/core.ts`: the `status` flag through `send`/`appSent`/`itemsFor`, the echo-based marking, `askStatus`, feeding `StatusWatch`, `statusFacts` in the Snapshot.
- `src/renderer/views/status.ts`: `askIcon`, the card, the dialog, the toast, the Ask all dialogs, and the handler `execute` calls.
- Touches: `thread.ts` (header, tags, update label, pins), `sidebar.ts`, `home/overview.ts`, `home/cards.ts`, `home/tip.ts`, `all-settings.ts`, `commands.ts`, `builtins.ts`, `keybindings.ts`, `schema.ts`, `cli/*`, `styles.css`.

## 6. Testing

- **Unit (Vitest):** `statusChoice` for every row of 5.3 and 5.1, including order (pending before recent before unchanged), `reuseWithinMin: 0`, the 5-minute boundary, and a busy agent with an old update; `blockedWhy` order; `StatusWatch` for each gap, `since` counting, idle/busy after the update, and reset on a new update; Core with the existing fakes: the status flag marks the echo and the first agent text after it (not text read before the echo), `askStatus` returns pending/recent/unchanged without calling the sender, the receipt text, Ask anyway (`fresh`) always sends; the CLI parse, format and exit codes; the registry's per-command timeout.
- **Integration (Testcontainers / real tmux):** `send-local.int.test.ts`-style: Ask for status into a fake `claude` in a throwaway tmux server, its echo marked `status`, the reply marked `update`; a remote round trip over the existing sshd harness image, then dropping the connection sets the unreachable gap so a second ask goes out fresh with the "Asked fresh" sentence.
- **E2E (Playwright on FakeCore):** the header icon's tooltip on hover and focus in every state; disabled click toasts the reason; the pinned card and the dialog with their why lines; Ask anyway; the sidebar hover icon and pending icon; Running now icons and Ask all with its groups and counts; the Status settings rows and preview; ⇧⌘U and the palette.
- **Acceptance:** the real app, a fake agent in tmux: ask, see the receipt, the reply marked in the thread and in Home, ask again within 5 minutes and see the card with "which you got … ago", Ask anyway sends again.
- Nothing is ever typed into a real user session. Fixtures only; no real `~/.claude`.

## 7. Decided by the first user

- A button that asks the running agent for a status update.
- Asking again within 5 minutes, or when the agent certainly hasn't done anything since, shows the previous update and says why.
- The status is an icon with an informative hover state.
- Placement A: the agent header button. The same icon everywhere.
- The mockup is approved.

## 8. The builder's calls (for the first user to check)

1. **"Certain" is in-memory.** After an app restart, the unchanged rule can't apply until the next update is marked ("Switchboard started at 14:01, after that update"); the 5-minute rule still does. Being sure across a restart would mean trusting a gap Switchboard didn't watch.
2. **The terminal needs `cli.allowSend`** for `switchboard status`, as for `send`. The mockup argues it's safe without it, since it types only your configured prompt; turning that on is a one-line change if you want it.
3. **The certainty window starts when the turn ends.** The reply usually arrives while the agent is still busy, so "idle the whole time" counts from the first idle after the update.
4. **Composer messages that look like status requests now mark at the echo**, not at the send, for the same reason as the button.
