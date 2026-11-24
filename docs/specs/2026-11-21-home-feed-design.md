# Switchboard: the home feed (Home, Overview, Focus) — design

Date: 2026-11-21. Approved by the first user 2026-11-21 in Lavish. Builds on the main design (`2026-11-19-agent-inbox-design.md`, "the main spec" below) and fits the commands and config plan (`2026-11-21-commands-config-cli-plugins-design.md`, "the commands plan" below).

Clickable mockup: `docs/designs/home-feed.html`. Its sample data is made up. Where this document and the mockup disagree, this document wins.

## 1. Why

The main pane has nothing useful to show when no agent is open. Today the app avoids that by opening the oldest ask's agent, or the first agent, at launch (`src/renderer/main.ts`). That jumps the user into one thread and hides everything else.

The two problems the app exists for (main spec, section 1) both need a place that looks across all agents:
1. **An update the user asked for scrolls past.** It's in the agent's thread, but the user has to know which thread to look in.
2. **An agent states a need and carries on.** The sidebar's "Waiting on you" lists it, but as one line, with no context and no way to answer it there.

The home feed is that place. It is the main pane whenever no agent is open. It comes in three views, switched from the title bar:
- **Home:** a feed of what matters across all agents, grouped by time;
- **Overview:** four summary tiles above the same feed;
- **Focus:** one waiting item at a time, large, with its context and the answer UI.

## 2. Goals, non-goals, anti-goals

**Goals**
- Every open ask, review, failure and signed-out machine is visible on the home pane and can be answered or handled there, without opening the agent.
- Every update the user asked for, and every finished turn, shows up once in "New since you last looked" until it is seen.
- A glance at Overview answers "is anything wrong, and what is running?"
- Focus clears a backlog quickly, with enough context for a good answer.
- The three views share one feed and one set of card actions. Switching views never loses state.

**Non-goals (for now)**
- Filtering by agent, machine or folder beyond Overview's four tiles.
- Search in the feed. The agent's thread and Saved answers cover it.
- History older than yesterday on the home pane. It stays in each agent's thread.
- Grouping the same question from several agents into one card. That is noted for later (section 8).
- Workflow and agent-tree events (main spec stage 5).

**Anti-goals: failure even if it works**
- An open ask sinks out of sight: below the fold, into an older group, or behind a filter the user forgot was on.
- Answering from a card types into the wrong pane, or types free text into a pane showing a menu. Cards use the same sender and checks as the thread (main spec 6.5).
- The feed is noisy: every tool run, or every finished turn of a muted agent, gets a full card.
- The home pane is slow to open with 30 agents and a day of history.
- A removed (trashed) agent's history shows on the home pane.

## 3. Constraints and facts found

- **The Snapshot** (`src/shared/types.ts`) already has most of what the cards and tiles need:
  - `asks`: open asks, plus asks closed in the last 24 hours (Ruling 31), each with `kind`, `blocked`, `since`, `question`, `context`, `options`, `itemId` and `answerItemId`;
  - `sessions`, each with `status` (`busy`, `idle`, `ended`), `machine`, `cwd`, `target` (the pane label for receipts) and `lastActivity`;
  - `machines`, each with `state` and `since`;
  - `reviews`, each with `listening` and `sessionId`;
  - `todos` and `settings`.
- **Threads** come from `getThread(sessionId)`: up to 500 items of kind `agent`, `user`, `tools`, `receipt`, `review` or `gap`. There is no query across sessions.
- **"Update you asked for"** is detected in `src/main/core.ts`, not in `src/main/notify/policy.ts`. `policy.ts` only decides how a notification is delivered.
  - `send()` adds the session to an in-memory set `wantUpdate` when the user's text matches `isStatusRequest` (`src/main/asks/rules.ts`).
  - `maybeUpdate()` takes the session out of that set on the next agent message, and raises the `update` notification unless that thread is being viewed.
  - Only messages sent from the app count. A status request typed in the terminal doesn't. Nothing is stored, so a restart forgets a pending request.
- **Finished turns** are raised by `turnFinished()` on a busy→idle change (the Stop hook or `claude agents --json`). They are notifications only. Nothing marks which thread item ended the turn.
- **Failures** have no producer today. `NotifyEvent` has `failed`, and its default is panel and sound, but nothing raises it. Claude Code writes API errors into the transcript as assistant messages with `"isApiErrorMessage": true`; 51 local transcripts have one. The parser (`src/main/transcript/parse.ts`) doesn't read that flag yet.
- **"Seen"** is kept only in the renderer's memory today (`seen` in `src/renderer/views/sidebar.ts`, marked `ponytail:`), so a reload marks everything read.
- **The busy agent's latest activity** isn't in the Snapshot. Only `lastActivity` (a time) is.
- **The sidebar already has** collapsible sections with counts when collapsed, and the laptop and globe icons for local and remote agents (`where()` in `sidebar.ts`). The home pane reuses the icons and leaves the sidebar as it is.
- **Markdown:** `src/renderer/markdown.ts` exports `renderMarkdown`, `renderInline` and `stripMarkdown`. Thread messages already use them.
- **The title bar** (`.bar` in `src/renderer/index.html`) holds the traffic lights, the Switchboard mark, the title and the version label (`.ver`). It is a drag region; `.bar button` is already `no-drag`.
- **Settings** are one JSON blob in the SQLite `settings` table today. The commands plan, stage 1, moves preferences to `settings.json` and keeps app state in the database.
- **In-flight work:**
  - **G5 (removing agents, main spec 6.11)** adds `sessions.trashed_at` and a Trash section. It is on branch `task-G5`, not yet in `main`. G5's schema change and this design's both need a new `PRAGMA user_version`; whichever merges second takes the next number.
  - **The commands plan, stage 1,** adds the command registry, the palette, `keybindings.json` and `settings.json`. It starts after wave G and G5 merge.
- **Database schema:** `items` has `id, session_id, kind, ts, text, source, ask_id, review_id`, with an index on `(session_id, ts)` only. The schema is at `user_version` 3.

## 4. Approaches considered

The mockup showed three directions. The user kept all three as views of one design.

| | Direction | Trade-off |
|---|---|---|
| **A, kept as Home** | A time-grouped feed of everything that matters | The most complete. After a busy hour it is a long scroll, and it doesn't show what busy agents are doing |
| **B, kept as Overview** | Four tiles above the same feed | Answers "is anything wrong?" at a glance. The tiles cost about 160 px of height |
| **C, kept as Focus** | One waiting item at a time, large | The least noise and the best answers. On its own it hides updates, which brings back problem 1, so it is a mode, not the default |

## 5. Design

### 5.1 Where it shows

- **The home pane is the main pane whenever no agent is open.** That is on launch, after the open agent is removed, and after the user goes back to it.
- **Launch opens the home pane**, in the remembered view (5.3). It no longer jumps to the oldest ask's agent. Notifications' Open and `onNavigate` from main still open an agent directly.
- **A new router view,** `{ kind: 'home' }`, joins the existing ones in `src/renderer/router.ts`. Which of the three views shows is the renderer state of that view, not three router kinds, so switching views redraws in place.
- **The sidebar stays as it is.** Opening an agent from the sidebar, or from a card's "Open thread", leaves the home pane. The title or ⌘1 to ⌘3 come back to it.

### 5.2 The switcher

- **Three icon buttons** in a segmented group at the far right of `.bar`:
  - **Home:** a house;
  - **Overview:** a 2×2 grid;
  - **Focus:** a viewfinder (four corners around a dot).
  - Inline SVG, 15 px, in 30×24 px buttons. Each has `aria-label` ("Home", "Overview", "Focus") and a tooltip naming the view and its shortcut, such as "Overview (⌘2)". The group is `role="group"` with `aria-label="View"`, and each button uses `aria-pressed`.
  - The pressed button gets the window colour, a teal ring and a teal icon, from the palette variables, so it works in light and dark. While an agent is open, no button is pressed.
  - The buttons are `no-drag`, as every `.bar` button is. The group sits well clear of the title and the version label.
- **Shortcuts:** ⌘1 Home, ⌘2 Overview, ⌘3 Focus. They work from anywhere in the window, including while an agent is open, which they leave. They also work while typing, because ⌘ and a digit types nothing.
- **Clicking "Switchboard" in the title bar** goes to whichever of Home or Overview was used last, never to Focus. That makes the title "back to the overview", and Focus is something you step into.
- **The default view** (`view.default`, in All settings under General, 2026-11-24): `last` (the default) opens the remembered view. `home`, `overview` or `focus` always opens that one. Coming back to the pane later, such as after removing the last agent, keeps the view it was in.
- **The remembered view** is the last of Home or Overview (`home.view`, 5.7). Launch opens it when `view.default` is `last`. Focus is not restored at launch; the builder's call, because opening the app on one large ask hides everything else.
- **The default on first run is Overview.** It answers both "what needs me?" and "is everything OK?" before the user reads a card. Its Waiting tile leads straight into Focus, and its feed is the same as Home's. The builder's call, recommended in the mockup's notes; the user can switch once and the choice is kept.

### 5.3 The feed (Home, and Overview below its tiles)

**Header.** The view's name, then one line of counts:
- "N waiting on you", with "M over an hour" in red when there are any;
- "K new since HH:MM", or "nothing new since HH:MM";
- "R running";
- "A agents on B machines".

On the right are the sort toggle (5.5) and **Mark all as seen**.

**Groups,** in this order. Each heading shows only when it has something in it.
1. **Now.** Two parts:
   - **Needs you:** every open ask (all kinds, including `failure` and `machine`). An open item never moves to an older group, however old it is; it leaves only when it closes. Answered in this visit, its card turns into a receipt row in place (5.4).
   - **New since you last looked:** updates the user asked for, and finished turns, newer than the last-seen time (5.6).
   - With nothing in either part, a calm line: "Nothing needs you. Nothing new since HH:MM. N agents are running."
2. **Earlier today:** since local midnight, and not new. Updates, finished turns, asks closed today (as handled rows with their receipt), and "Caught up on N messages" lines from reconnects.
3. **Yesterday:** the same, for the day before.

Nothing older shows. Each agent's thread keeps it.

**Order within groups** (pure function, 5.10):
- **Needs you:** blocked first, then asks where the agent went ahead. Within each part, by `since`, following the sort toggle. "Blocked" means `ask.blocked` is true. Question prompts, permission and trust prompts, reviews with a listener, machine sign-ins and failures are always blocked (main spec 6.4).
- **Every other group:** by time, following the sort toggle.
- Groups never swap places.

**Folding (for 30 agents).** Two or more finished turns in a row from one agent in one group fold into one line, "Finished 4 turns", that expands on click. Updates the user asked for never fold.

**Muted agents.** Their asks show as usual; a missed ask is the failure this app exists to prevent. Their finished turns don't appear in "New since you last looked", only in the older groups. That matches "a muted session is badge only" (main spec 6.9).

**Trashed agents (G5).** Their updates, finished turns and history don't show. Their asks were closed as handled when they were removed. A new ask brings the agent back (main spec 6.11), so it shows as usual.

### 5.4 Cards

Every card's first line shows:
- the agent's status dot;
- the laptop or globe icon, reusing `where()` from `sidebar.ts` (export it rather than copy it);
- the agent's name;
- its machine's label as a tag ("This Mac" for local);
- its folder, in mono, truncated with the full path as a tooltip;
- on the right, the waiting clock (open asks) or the time.

A machine card shows the globe, the machine's label, a "machine" tag and how it is reached.

**Need cards** (open asks) add a kind line, coloured by the clock's tone (amber under an hour, red after):
- **Kind words:** "Blocked on you", "Asked and carried on", "Question prompt", "Permission prompt", "Review waiting for your notes", "Machine signed out" or "Turn failed".
- **The reason after it:** "the agent stopped and is waiting", "it went ahead with a guess", and so on.

Then the question or request, with the ask's context as Markdown (`renderInline`), then the actions:

| Kind | Quick actions | Always |
|---|---|---|
| `text` | each option (the first is primary), Reply… (a composer in the card) | Open thread, Mark handled, to-do |
| `question-prompt` | each option as "1. Label", sent as key presses (`answerOption`) | Open thread, Mark handled, to-do |
| `permission`, `trust` | Yes, No, as key presses | Open thread, Mark handled, to-do |
| `review` | Open review (the review's tab in the agent) | Open thread, Mark handled, to-do |
| `machine` | Sign in (opens the existing sign-in confirmation, main spec 6.8), I've signed in | Mark handled, to-do |
| `failure` (new, 5.8) | Tell it to continue (types "continue"), Show in terminal, Reply… | Open thread, Mark handled, to-do |

- **Quick answers and Reply** use the same IPC as the pinned ask: `answerOption(askId, i)` and `send(sessionId, text, askId)`. A held send (main spec 6.5) keeps the card and shows the reason under the actions. The typed text stays in the card's composer.
- **The receipt.** On success, the card turns into one teal line in place: the agent, then the `SendResult.receipt` ("Typed "1025 is right" into tmux pane app:1 at 11:42"), and Open thread. It stays there until the user leaves the home pane. After that the ask is closed and shows in Earlier today as a handled row.
- **Mark handled** calls `markHandled(askId)`, and the card turns into "Marked handled at HH:MM. Nothing was sent."
- **The to-do icon** is the same toggle as in the thread, on the ask's item. It shows the existing To do section in the sidebar.
- **A session that can't take replies** (read-only, or its machine offline): the quick answers and Reply are disabled, with the reason from the thread's notice (main spec 6.5), such as "Not in tmux or herdr" or "Machine offline". Open thread and Mark handled still work.

**Info cards:**
- **Update you asked for** (teal edge):
  - the kind line, plus a "New" tag while it is new;
  - "You asked "…" at HH:MM";
  - the agent's message in full Markdown (`renderMarkdown`), folded at about 8 lines with "Show all";
  - actions: Open thread, Mark read (while new), to-do.
- **Finished its turn:** a compact one-line card, the turn's last agent message through `stripMarkdown` and truncated ("Finished its turn" when it had no text). Open and to-do.
- **History rows** (Earlier today, Yesterday): one line each, with an icon, the agent, the text, the time and Open. They cover handled asks ("You answered "CUT". Typed into tmux pane …"), reconnects ("Connected again after 2h 5m. Caught up on 14 messages.") and notes sent to a review.

### 5.5 The sort toggle

- **A two-option segmented control** in the feed's header: "↑ Oldest first" and "↓ Newest first". It has an up or down arrow icon, `aria-pressed` and a tooltip. The group is labelled "Sort the feed". The pressed option gets the switcher's teal ring.
- **What it changes:** time order within every group. In Needs you it applies within the blocked and went-ahead parts, and blocked always leads. Newest first only changes which blocked item is on top.
- **Default:** Oldest first, because how long an agent has waited matters most.
- **Where:** Home, and Overview's feed. Overview hides it under the Running and Machines filters, which aren't in time order. Focus doesn't use it (5.9).
- **Kept** as `home.sortOrder` (5.7). Home and Overview share it.

### 5.6 "Since you last looked" and Mark all as seen

- **An item is new** when it is newer than both:
  - `homeSeenAt`: when the user last marked all as seen (app state, 5.7);
  - its agent's `seenAt`: when the user last had that agent's thread open (new, per session).
- **Opening an agent's thread** sets that agent's `seenAt` to now. This also replaces the sidebar's in-memory `seen` map, so unread counts survive a reload. That retires its `ponytail:` note.
- **Mark read** on one card sets that agent's `seenAt` to the card's time.
- **Mark all as seen** sets `homeSeenAt` to now. "New since you last looked" empties into Earlier today, and the header says "nothing new since HH:MM".
- Open asks are never "seen away". Seen only affects updates and finished turns.

### 5.7 Settings

| Key | Values | Default | Kind |
|---|---|---|---|
| `home.view` | `"home"`, `"overview"` | `"overview"` | preference |
| `home.sortOrder` | `"oldest"`, `"newest"` | `"oldest"` | preference |
| `homeSeenAt` | epoch ms | unset (everything from yesterday is new) | app state |

- **Now:** all three go in the `settings` blob, as `Settings.home = { view, sortOrder }` and `Settings.homeSeenAt`. They are written through the existing `updateSettings`. Switching between Home and Overview writes `home.view`. Choosing Focus doesn't.
- **Once the commands plan's stage 1 lands:**
  - `home.view` and `home.sortOrder` become `settings.json` keys, declared in its schema with these enums, defaults and descriptions. They are moved by its one-off settings move.
  - `homeSeenAt` is app state and stays in the database, like `hooksOffered`.
- **Commands** (the commands plan, stage 1): `view.home` "Show Home", `view.overview` "Show Overview" and `view.focus` "Answer in Focus", category "View". Their default keybindings are `cmd+1`, `cmd+2` and `cmd+3`, with no `when`, so a user can rebind them. Also `home.markAllSeen` "Mark All as Seen", and `home.toggleSort` "Toggle Feed Sort Order", with no default key.
- **Until stage 1,** the renderer wires ⌘1 to ⌘3 directly with one `keydown` listener. Stage 1 replaces that listener with the keybindings above. Nothing else changes.

### 5.8 Data: what exists and what's new

**Already there (no change):**
- open and recently closed asks, with kind, blocked, since, question, context and options;
- sessions with status, machine, folder, pane label and mute;
- machines with state and since;
- reviews with listening;
- to-dos;
- `answerOption`, `send`, `markHandled`, `reopen` and `getThread`;
- receipts and `gap` items in threads;
- `clockStyle` for the clock's tone.

**New, in the order a builder would add them:**
1. **Failures become asks.**
   - The parser reads `"isApiErrorMessage": true` and passes it on the entry.
   - When a session goes idle and its last agent item is an API error, core raises an ask of the new kind `failure`, with `blocked: true`. The question is "The turn stopped with an error." The context is the error text and the last tool summary.
   - The ask closes like any other: answered (sending anything, such as "continue"), handled, or answered in the terminal.
   - It raises the existing `failed` notification (panel and sound by default). That is the event's first producer.
   - Making it an ask gives it the clock, the sidebar's Waiting on you, Focus and every card action without new plumbing.
2. **Marks on thread items.**
   - `ThreadItem.mark?: 'update' | 'turn-end'`, stored in a new column `items.mark`.
   - **Update:** set by `maybeUpdate` on the agent message that answers a status request, whether or not the thread is being viewed. Only the notification still skips a viewed thread.
   - **Also update:** status requests typed in the terminal (`onUserItem` with `source: 'terminal'`) now count too. They are the scroll-past case this feature exists for. The builder's call; notifications for them follow the existing rule.
   - **Turn-end:** set by `turnFinished` on that session's last agent item since its last user item.
   - **Restart:** `wantUpdate` stays in memory, so a status request pending across a restart is not marked. A known ceiling, noted with `ponytail:`.
3. **`getFeed(since: number): Promise<FeedEntry[]>`**, a new IPC call:
   - `FeedEntry = { item: ThreadItem; asked?: ThreadItem }`. `asked` is the user's status request, for an update.
   - It returns items since `since` (the renderer passes yesterday's local midnight): those with a mark, receipts, and `gap` items. It excludes trashed sessions (once G5 lands), newest first, up to 500.
   - Add an index on `items(ts)`.
   - The renderer calls it when the home pane opens and again, debounced to once a second, when a Snapshot arrives while the home pane shows.
4. **`Session.seenAt: number`** (new column `sessions.seen_at`), in the Snapshot, plus `markSeen(sessionId, ts)` over IPC. "Mark all as seen" uses `updateSettings({ homeSeenAt })`.
5. **`Session.activity?: { text: string; ts: number }`** in the Snapshot.
   - It is the session's latest agent message or tool-run summary, raw. The renderer takes the first line through `stripMarkdown`.
   - Core keeps it in memory, updates it as items are stored, and seeds it at start from the last items of `repo.thread(id, 5)`.
   - Running now and Focus's All clear use it.
6. **`Settings.home` and `Settings.homeSeenAt`** (5.7).

**Overview tiles, mapped:**

| Tile | Shows | From |
|---|---|---|
| Waiting on you | count; oldest clock; red/amber split bar; the first two asks | Snapshot `asks` (open), `clockStyle` |
| Running now | count of busy agents on connected machines; up to 3 with their activity; "+N more" | `sessions` (status, machine), **new** `activity` |
| Finished since HH:MM | count of new updates and finished turns; how many are updates; up to 3 | **new** `getFeed`, `seenAt`, `homeSeenAt` |
| Machines | connected of total; each machine's state and agent count | `machines`, `sessions` |

**Focus's context** uses the existing `getThread(sessionId)`. Around the ask's `itemId` it takes up to 3 items before and everything after, up to 10 items. No new call.

### 5.9 Overview and Focus

**Overview**
- **The four tiles** (5.8) sit in a row above the feed. Each is a button.
- **Waiting on you opens Focus.** The other three filter the feed below. Clicking the pressed tile again, or "Show everything", clears the filter.
  - **Running now:** every busy agent as a compact card with its activity and Open.
  - **Finished since HH:MM:** the new items, in full.
  - **Machines:** sign-in cards first, then a row per machine with its state, how it is reached and its agent count, then today's reconnect rows.
- **Filters reset** when the user leaves Overview. A filter is never remembered, so no one comes back to a feed missing its asks.
- **In narrow windows,** tile headers stay on one line and truncate. The tile grid uses `minmax(0, 1fr)` columns.

**Focus**
- **The queue** is the open asks: blocked first, then went ahead, oldest first within each. It ignores the sort toggle, because Focus is for clearing the asks that hold agents up longest.
- **The focus card** has three parts, and its middle part scrolls so the answer area is always in view:
  - **Header:** tinted amber or red by the clock. It shows the agent, icon, machine tag, folder, pane label and a large clock, then the kind and reason ("Asked and carried on: it went ahead with a guess · asked at 09:50 · still working").
  - **Context:** the messages before the ask, the ask itself with an amber or red rule, then "Since it asked, Nh Nm ago, it kept going" and what the agent did since (Markdown, with long messages folded). It also shows the screen text for permission prompts, the review's file for reviews, and the error for failures.
  - **Answer:**
    - quick answers as large buttons (question prompts show each option's description);
    - for `text` and `failure` asks, a composer like the thread's (main spec 6.5: grows to 8 lines, Enter sends, Shift+Enter for a new line);
    - Open thread, Mark handled, Later and to-do.
    - A one-line hint says where the answer goes ("It's typed into tmux pane …", or "Yes presses 1, No presses 3").
- **The queue strip** at the bottom shows every other item as a small card with its clock and a one-line summary. Clicking one brings it forward.
- **After an answer:**
  - a teal banner shows the receipt, and the next item slides in from the right (no animation with `prefers-reduced-motion`);
  - **Later** moves to the next item for this visit only;
  - a held send keeps the item and shows the reason.
- **All clear,** when nothing is waiting, shows a check, "All clear. Nothing is waiting on you." and two boxes:
  - "Since you last looked at HH:MM": this visit's receipts, then new updates (each opens in place) and finished turns;
  - "Running now": each busy agent with its activity and Open.
- **A new ask** arriving while Focus shows joins the strip in queue order. It doesn't replace the item being answered.

### 5.10 Code layout

- **`src/renderer/home/order.ts`:** pure functions. `needsOrder(asks, sortOrder)`, `focusQueue(asks)`, `groupFeed({ asks, entries, sessions, now, homeSeenAt, sortOrder })` (which returns the groups with their items, including folding and the muted and trashed rules), and `isNew(entry, session, homeSeenAt)`.
- **`src/renderer/views/home.ts`:** the home view. It holds the switcher state, the three renderers, the cards and the sort toggle, and registers `{ kind: 'home' }` with the router.
- **Styles:** go in `styles.css` and use only the palette variables, so dark mode needs nothing extra. The mockup's classes (`.fc`, `.tile`, `.fcard`, `.qc`, `.views`, `.sortseg`) are a starting point.
- **The switcher markup** goes into `.bar` in `index.html`, after `.ver`.
- **Main side:** the parser flag; the failure ask in the detector or lifecycle; `mark` in `maybeUpdate` and `turnFinished`; `activity`; `seenAt`; `getFeed`; and the migration (one `user_version` step, numbered after G5's).

### 5.11 Order of work

- **Starts after G5 merges into `main`,** so the trash filter, the migration number and the "after removing, show the next agent or the empty state" behaviour (main spec 6.11) all land on one base. "The empty state" there becomes the home pane.
- **It doesn't wait for the commands plan.** Stage 1 later wraps the switcher, the sort toggle and Mark all as seen in commands (5.7).
- **Steps,** each mergeable on its own:
  1. Data: failure asks, marks, `getFeed`, `seenAt` and `activity`.
  2. Home view and the switcher.
  3. Overview.
  4. Focus.

## 6. Testing

- **Unit tests:**
  - `order.ts`:
    - blocked before went-ahead in both sort orders;
    - time order within each part and group;
    - an old open ask stays in Now;
    - the midnight boundaries for Earlier today and Yesterday, including across a DST change;
    - folding runs of finished turns, and updates never folding;
    - muted agents' turns kept out of "New";
    - trashed agents' entries left out;
    - `isNew` against `homeSeenAt` and `seenAt`;
    - `focusQueue` ignoring the sort order.
  - **Parser:** `isApiErrorMessage` lines, using a fixture copied from a real transcript with its text made neutral.
  - **Core, with fakes:**
    - an API error followed by idle raises one `failure` ask and one `failed` notification, and a later send closes it;
    - `maybeUpdate` marks the item whether or not the thread is viewed, and skips the notification when it is;
    - a terminal-typed status request marks the next agent item;
    - `turnFinished` marks the turn's last agent item;
    - `activity` follows the latest agent or tools item and is seeded at start;
    - `getFeed` returns marked items, receipts and gaps since the bound, leaves out trashed sessions, and is capped.
  - **Store:** the migration on a version-3 database (and on G5's version), and `seen_at` round trips.
- **End-to-end tests (Playwright on FakeCore).** FakeCore gains `getFeed`, `markSeen`, the new Snapshot fields and a fixture with:
  - a blocked and a went-ahead ask;
  - one ask over an hour old;
  - a question prompt, a permission prompt, a review, a signed-out machine and a failure;
  - a long Markdown update with a table;
  - finished turns today and yesterday;
  - a remote agent and a muted one.

  The tests cover:
  - **Launch:** opens the home pane in Overview on first run, and in the remembered view after switching and relaunching.
  - **The switcher:** each button and ⌘1 to ⌘3 switch views and set `aria-pressed`. The title goes back to the last of Home or Overview. Opening an agent clears the pressed state, and a button brings the home pane back.
  - **Home:**
    - the groups and their headings;
    - Needs you order in both sort orders;
    - a quick answer turns into a receipt row and the sidebar count drops;
    - Reply… with Enter;
    - Mark handled, and the to-do icon adding a To do row;
    - Show all on the long update renders its table;
    - Mark all as seen empties "New".
  - **The sort toggle:** flips the order, persists across a reload, and is shared with Overview.
  - **Overview:**
    - each tile's counts;
    - the Waiting tile opens Focus;
    - the Running, Finished and Machines filters, and Show everything;
    - no toggle under Running and Machines.
  - **Focus:**
    - blocked-first order;
    - answering shows the receipt and moves to the next item;
    - Later;
    - a held send keeps the item with its reason;
    - the sign-in card opens the existing confirmation;
    - All clear when the last item is answered.
  - **Empty states:** nothing waiting and nothing new in each view; and no agents at all ("No agents yet" with New session).
  - **Light and dark** (`emulateMedia`), for one screen per view: the switcher's pressed state and the clock tones stay readable (the existing contrast test covers the colours).
- **Acceptance tests.** Keep the existing ones green, and add one, because failures and marks come from real transcripts. In the test tmux:
  - a status request typed into the pane, then the agent's reply, shows as an update in `getFeed`;
  - a transcript with an API error line, then idle, raises a `failure` ask.

## 7. Decided by the first user

- The home pane has three views, Home, Overview and Focus, as one design.
- The views are switched by three icons at the far right of the title bar.
- Focus's queue is blocked first, then went ahead, oldest first within each.
- An Oldest first / Newest first toggle for the feed. Blocked asks always lead Needs you.
- The mockup (`docs/designs/home-feed.html`) as approved, including Overview's Waiting tile opening Focus.

## 8. The builder's calls (for the first user to review)

Most consequential first.

1. **Launch opens the home pane,** not the oldest ask's agent (5.1).
2. **Failures become an ask kind** (`failure`, always blocked), detected from `isApiErrorMessage` when the session goes idle. That makes the `failed` notification real (5.8).
3. **Status requests typed in the terminal count** for "update you asked for", not only ones sent from the app (5.8).
4. **Overview is the first-run default.** `home.view` remembers Home or Overview, never Focus (5.2).
5. **The title goes back** to the last of Home or Overview (5.2).
6. **"New" is per agent and global:** opening a thread marks that agent seen, and Mark all as seen marks everything. This also makes the sidebar's unread counts survive a reload (5.6).
7. **The home pane shows today and yesterday only.** Older history stays in threads (5.3).
8. **Muted agents' finished turns stay out of "New".** Their asks always show (5.3).
9. **Runs of finished turns fold per agent.** Updates never fold (5.3).
10. **Overview's filters reset** on leaving it (5.9).
11. **Focus ignores the sort toggle** (5.9).
12. **Order:** after G5; independent of the commands plan, which later wraps the shortcuts in `view.*` commands (5.7, 5.11).
13. **Later:** the same question from several agents could be grouped into one card in Focus, once there are enough agents for it to matter.

## 9. Left to the builder

- The fold length for long updates, the debounce interval, and `getFeed`'s cap.
- Exact wording beyond what is quoted here, following the mockup.
- Whether `order.ts` lives under `src/renderer/home/` or `src/shared/` (shared if main ever needs it, such as for the menu bar).
- Animation timing for Focus's slide-in.
