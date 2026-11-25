# Switchboard: search across sessions — design

Date: 2026-11-23. Approved by the first user 2026-11-23 in Lavish. Builds on the main design (`2026-11-19-agent-inbox-design.md`, "the main spec"), the commands plan (`2026-11-21-commands-config-cli-plugins-design.md`) and the home feed (`2026-11-21-home-feed-design.md`).

Clickable mockup: `docs/designs/search.html` (branch `search-design`). Its sample data is made up. Where this document and the mockup disagree, this document wins.

This was written from the mockup's working copy, which had the connected flow in it, while the designer was still committing it. The latest commit on `search-design` at the time was `e88f20e` ("decided answers, C's resting sidebar, include removed"). The commit with the connected flow ("one search, four ways in") wasn't there yet. Section 7 lists what the user decided, word for word. Section 8 lists the designer's calls taken from that working copy.

## 1. Why

The user's request: "Add a search that will search across all sessions for something. This should be a fuzzy search across the local (and remote files, if available). Once it finds it or has multiple matches, it shows those matches. Clicking on them opens that session in Switchboard."

Today the only search is Saved answers (`repo.searchSaved`, a `LIKE` over three columns). Something said in a thread last week can only be found by opening threads one by one, and tool output or thinking can't be found at all, because Switchboard never stores them.

## 2. Goals, non-goals, anti-goals

**Goals**
- One search over every session's stored messages, on This Mac and on every remote machine. It also covers the raw transcripts (`~/.claude/projects/**/*.jsonl`) on This Mac and on each connected remote.
- Typos and dropped letters still match. Words can be in any order.
- Results are grouped by session. Opening one shows that session scrolled to the match, with every match marked and a find bar to step through them.
- There are four ways in, and they share one query, one set of filters and one opened-session view:
  - the ⇧⌘F overlay;
  - the Search view;
  - the sidebar field;
  - `%` in ⌘P.
- An offline machine says so, and its stored messages are still found.

**Non-goals (for now)**
- Find in this thread (⌘F). ⌘F stays free for it.
- Regular expressions, exact-phrase quotes and boolean operators.
- Searching Saved answers, reviews or to-dos. They have their own views.
- A `switchboard search` terminal command. The command has no `cli` name for now.
- Transcripts of sessions Switchboard doesn't list (section 5.3).

**Anti-goals (failures even if it works)**
- Typing stutters. Transcript search runs on the UI thread, or a stale search's results land under a newer query.
- The same text shows twice: once as a stored message and again as its transcript line.
- Tool output (logs, test runs) floods the results when nobody asked for it.
- A remote search leaves files behind on the remote, holds the shared ssh connection's channels so polls time out, or keeps running after the user moved on.
- A Snapshot redraw resets the sidebar field's text, caret or focus, or the sidebar comes back from a search with sections re-expanded or the scroll moved.
- Opening an old match shows the newest page with no sign of the match.

## 3. Constraints and facts found

- **The store** is `node:sqlite` (`src/main/store/db.ts`, `user_version` 5). `items(id TEXT PRIMARY KEY, session_id, kind, ts, text, …)` holds thread items.
  - It has implicit rowids, and nothing runs `VACUUM`.
  - Indexes: `items_session_ts`, `items_ts`.
  - The kinds are `agent`, `user`, `tools`, `receipt`, `review` and `gap`. A `tools` item's text is only a summary ("Ran 3 tools: Bash ×2, Edit"), because `nextItems` keeps tool names only.
- **An item's id is its transcript line's `uuid`** (`toThreadItems`, `src/main/transcript/parse.ts`). A session's id is its transcript's file name (`<uuid>.jsonl`), on This Mac and on remotes (`FIND_REMOTE`, `src/main/sessions/registry.ts`). Each line also carries `sessionId`, including subagent (sidechain) lines.
- **What is never stored:**
  - tool calls and their inputs;
  - tool results;
  - thinking;
  - sidechain lines;
  - user lines that the user didn't type (command output, notifications);
  - items deleted by retention (`pruneInactive`).
  These exist only in the transcripts.
- **FTS5 is available.** In both Node 26 and Electron 45's Node 24.22.3, `node:sqlite` is SQLite 3.54.1, with FTS5, the `unicode61` and `trigram` tokenizers, and `fts5vocab`. This was checked by running each in place.
- **Remote machines:**
  - Every remote runs commands through `SshRunner` (`src/main/exec/ssh.ts`), on one ControlMaster connection per host. `ChannelLimit` caps channels at 9, with 2 kept free from streams.
  - `runner.stream(argv, onData)` streams stdout and has `stop()`, which kills the process group.
  - `src/main/lavish/reviews.ts` already greps every remote transcript, with `sh -c 'grep -rhE … "$HOME/.claude/projects"'`.
  - Remote stored messages arrive through followers, so they are in `items` whatever the machine's state is now.
- **Workers:** `src/main/claude-settings/scan-worker.ts` is the pattern. It is imported with electron-vite's `?nodeWorker` and terminated when done, and `tests/unit/build-scan-worker.test.ts` checks that the built chunk never imports `index.js`.
- **The renderer:**
  - `fuzzy.ts` matches letters in order. It is right for agent names and wrong for long messages, where letters in order match almost anything.
  - `palette.ts` has the one `.pal-wrap` overlay (⌘P quick open, ⌘⇧P commands, where `>` switches mode) and the one global keydown handler.
  - `thread.ts` pages backwards with `getThread(id, beforeId)` (500 items a page). `flashMsg(id)` already pages back until the item is loaded, then flashes it.
  - The sidebar rewrites `#side`'s `innerHTML` on every refresh. Its sections are collapsible, remembered in `sidebar.collapsed`, and ⌘B hides it (it becomes `inert`).
- **Removed sessions** have `trashedAt` set. They stay in the Snapshot. `restoreAgent(id)` (`views/trash.ts`) brings one back.
- **Test infrastructure:**
  - `tests/integration/harness` is a Testcontainers image (debian, real sshd and tmux; GNU grep).
  - `tests/acceptance/harness.ts` runs the real app against it, with `addSession({ machine: 'testbox' })`, `pause()` and `changes()`.
  - This Mac has BSD grep, `find -print0` and `xargs -0`, so the search script has to work with both greps. A prototype was checked on BSD grep.

## 4. Approaches considered

**Stored messages**
1. **The JS matcher over every item, each keystroke.** It is exact, but unbounded: a year of history is hundreds of thousands of rows read and scanned per keystroke.
2. **FTS5 with the `trigram` tokenizer.** It does substrings for free, but not typos, and the index is about 3× the text.
3. **FTS5 with `unicode61`, its vocabulary expanded by the shared matcher (chosen).** Each query word is matched against the index's distinct terms (`fts5vocab`) with the same fuzzy rule used everywhere. The matching terms become an FTS `OR` group, and the words are joined with `AND`. FTS returns a bounded candidate set. The JS matcher then scores it and finds the ranges to mark.
   - It is fast, because the vocabulary is far smaller than the text.
   - Typo-tolerant matching costs one vocabulary scan, cached.
   - The ranking and highlighting are the same as for transcripts.

**Transcripts**
1. **Import all transcript content into the database.** That duplicates gigabytes, and remote files would have to be copied over.
2. **ripgrep.** It isn't on every remote, and it would be a new dependency here.
3. **`grep` on each machine as a cheap pre-filter, streamed, with exact matching in a worker (chosen).**
   - One `sh` script runs `find … | xargs grep`. It is the same on This Mac and over ssh, so remote search needs nothing installed.
   - Only lines that match the longest word's one-typo pattern cross the wire.
   - A worker thread parses the JSON and runs the shared matcher, so a 5 MB line never blocks main.

## 5. Design

### 5.1 One search, four ways in

The query and the filters are one shared state (`src/renderer/search/state.ts`). Each surface reads it and writes it, so moving between them carries both.

- **The overlay (⇧⌘F, `search.open`).**
  - It is a wider `.pal-wrap` overlay with `role="dialog"` and `aria-label="Search all sessions"`. It holds:
    - the field, with the placeholder "Search all sessions";
    - the filter row (5.4);
    - the machine strip (5.7);
    - the grouped results (5.5);
    - a footer: "↑ ↓ move", "↵ open", "Tab filters", "Esc close", and on the right "Messages and transcripts".
  - The first row is always "See all N results in Search view". It is selected while the user types, so Enter in the field opens the Search view with the query and filters.
  - ↓ moves onto the results, and Enter on a result opens that session at it. ⌘↵ opens the Search view from any row, and a click on a result opens it.
  - Esc closes the overlay and gives focus back to where it was.
  - Reopening with ⇧⌘F brings back the last query, filters and selection. It works while typing in the composer, because the binding has no `when`.
  - If the Search view is already showing, ⇧⌘F focuses its field instead.
- **The Search view (`{ kind: 'search' }` in the router; `search.openView`, which has no default key).**
  - The main pane shows the field, the full filter bar, the machine strip, the results on the left and a preview on the right.
  - The preview is the selected match, with the item before and after it (`getAround`, 5.9) and the button "Open <session> ↵". With nothing selected, it says "The match you select shows here with the messages around it."
  - ↑ ↓ move the selection and the preview follows. Enter or Open opens the session, and its find bar gets "← Results", which goes back to the same list and selection.
  - Esc in the field, or Close, returns the main pane to what it showed before the Search view.
- **The sidebar field (decided: docked at the bottom of the sidebar).**
  - A slim field (`.side-search`, with the plain placeholder "Search all sessions" and no ⇧⌘F hint) stays in view at the bottom of `#side` while the list scrolls.
  - While it is focused and empty, a "Recent:" line shows the last searches.
  - Typing into the resting field switches the sidebar to search: it replaces the list above the field with results in a compact form, 2-line snippets, anchored to the field. A few results sit just above it, and more grow upward until they fill the sidebar, which then scrolls. The best match is at the top of the stack, so reading order and ↑ ↓ are the same as everywhere else.
  - A "Filters" toggle sits just above the field and reads "Filters · on" when a filter is set. The filters are the shared ones: a filter set here holds in the overlay, the Search view and `%`, and the other way round.
  - The main pane previews the selected match in the real session view as the user arrows. The find bar shows the pill "Preview · Enter to open". Enter moves focus into that session, and ⌘↵ opens the Search view.
  - Esc, emptying the field, or Clear in the find bar brings the sidebar back exactly as it was: the same sections collapsed, the same scroll position, the same session selected. A second Esc moves focus out of the field.
  - With the sidebar hidden (⌘B), the field is hidden too. ⇧⌘F still opens the overlay.
  - **Implementation constraint:** the field lives outside the redrawn part. `#side` gets two children, `#side-list`, which `renderSidebar` redraws, and `.side-search`, which is built once. That way a Snapshot never touches the field. `#side-list` is the part that scrolls, with the field below it: a sticky field in a scrolling `#side` would scroll the list to its end whenever it took focus.
- **`%` in ⌘P.**
  - In quick open, text starting with `%` searches, the way `>` lists commands.
  - It shows one row per session: its best match on one line, "+N" for the rest, and the match's time.
  - Typed filters: `m:<machine label or id>` (`m:mac` is This Mac), `in:local` or `in:remote`, `since:today`, `since:7d` or `since:30d`, `kind:msg`, `kind:tx` or `kind:tool`, and `is:removed`.
  - Quick open's rule stays: the top result is selected, and Enter opens it. ⌘↵ opens the Search view with the tokens turned into filters.
  - Empty, it shows tips. Quick open's no-match line becomes "No matching agents. Type % to search messages, > for commands."
  - The field's placeholder becomes "Search agents by name, or start with % to search messages".

From every surface, opening a result runs the same `openHit` (5.6). Each keystroke is debounced by 150 ms, then starts a new search, which cancels the one before (5.11). The last 5 queries are kept in `localStorage` (`switchboard.recentSearches`). The overlay and the Search view show them as "Recent searches" while the field is empty, with the tips "Typos are fine: migratoin finds migration." and "Words can be in any order."

### 5.2 Matching (one rule, `src/shared/search-match.ts`)

- **Normalise:** NFKD, strip combining marks, lower case. **Words** are runs of `[\p{L}\p{N}]` (this is how FTS5's `unicode61` splits too). Query words are deduplicated.
- **`wordScore(q, w)`** compares a query word with a text word. It returns the first rule that holds:
  - **3:** `w` contains `q`. For a `q` under 3 letters, `w` has to start with `q`.
  - **2, a typo:** `q` has at least 4 letters, and its optimal-string-alignment distance to `w`, or to `w`'s first `|q|` letters, is at most 1. That covers one substitution, insertion, deletion or swap, so `migratoin`, `tmeout` and `flky` all match.
  - **1, dropped letters:** `q` has at least 3 letters, starts with `w`'s first letter, is a subsequence of `w`, and `|q| ≥ 0.6·|w|`.
  - **0:** no match.
- **`matchText(words, text)`** gives `{ score, ranges }`, or null.
  - Every word must hit some word of the text, in any order.
  - The score is the sum of each word's best `wordScore`.
  - The ranges index the original text and are merged.
  - A substring hit marks just the matched part, when the word normalises to the same length. Otherwise it marks the whole word, as typo and dropped-letter hits always do.
- **`snippet(text, ranges, len)`** gives `{ text, ranges, before, after }`. It is a window of `len` characters that starts up to 45 characters before the first range, at a word boundary. `before` and `after` say whether it was cut, and the renderer adds "… ".
- **`matchSnippet(words, text, len)`** gives `matchText`'s score and `snippet` of its ranges, the same values, but stops reading a long text once every word's best score is known (a 3, or a 2 where the text can't hold a 3) and the window is covered. Stored-message search uses it (5.11).

### 5.3 What is searched, and no duplicates

- **Stored messages** are items of kind `agent` and `user`, through the FTS index (5.9). `tools`, `receipt`, `review` and `gap` items aren't indexed.
- **Transcript lines** are split into parts, each with a role:

  | Part | Role | Words shown | Deduplicated against items |
  |---|---|---|---|
  | assistant `text` block | `claude` (`subagent` on a sidechain line) | "Claude" / "subagent" | yes, by `uuid` |
  | user text the user typed | `you` | "You" | yes, by `uuid` |
  | assistant `thinking` block | `thinking` | "thinking" | no (never stored) |
  | assistant `tool_use` block | `tool-call` | "tool call" | no (only its name is in a `tools` summary) |
  | user `tool_result` block | `tool-output` | "tool output" | no; searched only with Tool output on |
  | user lines not typed by the user, `system` lines | `other` | "transcript" | no |

  The rule for no duplicates: a `claude` or `you` part whose line `uuid` is an item id in the store is dropped, because the stored message already matches it. Everything else is transcript-only. That covers tool calls, thinking, tool output, subagents, and history that retention pruned or that was never imported.
- **Sessions Switchboard doesn't list** (its line's `sessionId` matches no session, which can only happen on a remote host that was never discovered) are dropped, because there is nothing to open. Section 8 has this as a call.

### 5.4 Filters

These are the defaults. Every surface edits the same `SearchFilters`.

| Filter | Control (overlay, view, sidebar) | `%` token | Default |
|---|---|---|---|
| `machine` | select: "All machines", then each machine's label | `m:` | `'all'` |
| `where` | segment "Both", "Local", "Remote" (`aria-label="Local or remote"`) | `in:` | `'all'` |
| `since` | select "Any time", "Today", "Last 7 days", "Last 30 days" | `since:` | `'any'` |
| `messages` | tick "Messages" | `kind:msg` | on |
| `transcripts` | tick "Transcripts" (title "Tool calls, thinking and history from the transcript files") | `kind:tx` | on |
| `toolOutput` | tick "Tool output", disabled unless Transcripts is on (title "Tool output lines (test failures, logs) from the transcripts. Off by default.") | `kind:tool` | off |
| `removed` | tick "Include removed" (title "Sessions in the Trash") | `is:removed` | off |

- "Today" means since local midnight.
- The filters are not persisted across launches, and they go back to the defaults with "Clear filters".

### 5.5 Results

- **Grouping and ranking:**
  - A group is one session. Its head shows the local or remote icon (`where()`), the name, the "Removed" tag, the machine label for a remote, the folder and the match count.
  - Sessions sort by their best hit's score, then by their newest hit.
  - Within a session, hits sort by score, then newest first.
  - The overlay and the Search view show 3 hits per session, then "N more in <session>", which expands. The sidebar shows 2. `%` shows 1.
- **A row:**
  - a kind tag, "message" or "transcript";
  - the role words (5.3);
  - "line N" for a transcript hit;
  - the time;
  - the snippet, with the marks as `<mark>`. Its length is 160 characters in the overlay and the view, 110 in the sidebar and 90 in `%`.
- **The count line:** "N matches in M sessions", and while Include removed is off, " · +K in removed sessions" as a button that turns it on.
- **Removed sessions** show only with Include removed on. They carry the "Removed" tag and a "Restore" button, which runs `agent.restore` with the session's id.
- **No matches:**
  - "No matches for “q”", then "Filters are on." with "Clear filters" when they are, otherwise "Searched messages and transcripts in N sessions.";
  - then "<machine> is offline, so its transcripts weren't searched." for each offline machine;
  - then "K matches in removed sessions: include them" when there are some.
- **Streaming:**
  - Transcript hits join their session's group, or add a new one, as they arrive.
  - The selection stays on the same hit (it is tracked by hit key, not by index), and the rows above it don't jump.
  - A new group goes in rank order, but below the selected row's group while the user has a row selected.
- **Caps:**
  - Stored candidates: the newest 2000 rows (`STORED_CAP`).
  - Transcripts: 200 lines per file and 2000 hits per machine (`TX_CAP`).
  - When a cap is hit, the count line adds "Showing the newest matches. Add a word or a filter to narrow it."

### 5.6 Opening a result

`openHit(hit, group, words, from)` navigates to `{ kind: 'session', id, tab: 'thread' }`. It gives the thread view a find state: the query words, the session's hits oldest first, the current one, and `from`, which is `'overlay' | 'view' | 'sidebar' | 'quick'`.

- **Paging to the match.** If the hit's item isn't loaded, the thread pages back with `getThread(id, beforeId)` until it is (the existing `flashMsg` loop, generalised), or until the session's first item is loaded. A transcript hit pages until the oldest loaded item is no newer than the hit's `ts`.
- **The target** is scrolled to the centre, outlined (`.hit-cur`) and flashed once. The flash is off under `prefers-reduced-motion`.
- **Every match is marked.** After each paint, the text nodes of every hit item are wrapped with `<mark class="hit">` using `matchText`. Code blocks are included, and attributes and links' `href`s are not. The marks come back after any redraw.
- **A transcript hit** shows inline at its time, as a card (`.txcard`) labelled "From the transcript · <role words> · <file name>:<line> · HH:MM". The card holds the hit's snippet window of up to 600 characters, marked. Cards are render-only, and they go away with the find state.
- **The find bar** sits between the pins and the messages (`role="search"`, `aria-label="Matches in this session"`). It shows:
  - "← Results", only when the session was opened from the Search view;
  - “query”;
  - "i of n in <session>";
  - ‹ and › (`aria-label` "Previous match" and "Next match", with the titles "Previous match (⇧⌘G)" and "Next match (⌘G)");
  - the sidebar's preview pill;
  - "Clear" (title "Esc").
- **Keys:**
  - ⌘G and ⇧⌘G (`search.nextMatch` and `search.previousMatch`, `when: 'searchMarks'`) step through the matches, paging as needed.
  - Esc clears the marks and the find bar, unless focus is in a field that uses Esc itself.
  - Navigating to another session clears them too, unless the move came from `openHit`.
- **A removed session** opens like any other. Its head shows "Removed" and "Restore".

### 5.7 Remote machines

The machine strip (`aria-label="Machines searched"`) has one chip per machine in scope.

| State | Chip | Stored messages | Transcripts |
|---|---|---|---|
| connected, done | "<label> n" | searched | searched |
| connected, searching | "<label>", a spinner, "searching", a bar, "p%" | searched | streaming |
| not `connected` (connecting, signed out, unreachable) or turned off | "<label> offline · stored messages only · n", with the title "Offline: its transcripts were not searched. Its stored messages, up to HH:MM, were." | searched | skipped |
| failed | "<label> transcripts failed · n", with ssh's first stderr line as the title | searched | partial |

- **Progress:**
  - The script prints `@@total <files>` first, then `@@done <k>` after each batch of 64 files, so p = done ÷ total.
  - The stored-to time is the newest stored item's `ts` on that machine (`repo.lastItemTs(machine)`).
- **No traces:** the remote runs only `find`, `xargs`, `grep` and `sh`, and writes nothing.
- **Channels:** a search holds one stream channel per machine through the existing `SshRunner.stream`, and so `ChannelLimit`'s reserve keeps polls and probes moving.

### 5.8 Removed sessions

- Stored and transcript hits in removed sessions are always counted.
- While Include removed is off, they are left out of the groups and shown only as the count (5.5).
- With it on, they are ranked like the rest and tagged.

### 5.9 Data and APIs

- **Migration 6** (`db.ts`) runs in one transaction, like step 5:

  ```sql
  CREATE VIRTUAL TABLE items_fts USING fts5(text, content='items', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2');
  CREATE VIRTUAL TABLE items_vocab USING fts5vocab(items_fts, 'row');
  CREATE TRIGGER items_fts_ai AFTER INSERT ON items WHEN new.kind IN ('agent', 'user')
    BEGIN INSERT INTO items_fts(rowid, text) VALUES (new.rowid, new.text); END;
  CREATE TRIGGER items_fts_ad AFTER DELETE ON items WHEN old.kind IN ('agent', 'user')
    BEGIN INSERT INTO items_fts(items_fts, rowid, text) VALUES ('delete', old.rowid, old.text); END;
  INSERT INTO items_fts(rowid, text) SELECT rowid, text FROM items WHERE kind IN ('agent', 'user');
  PRAGMA user_version = 6;
  ```

  - Item text is never updated (`addItems` is `ON CONFLICT DO NOTHING`), so there is no update trigger.
  - The index keys on `items.rowid`, which `VACUUM` may renumber. Anything that ever vacuums must refill `items_fts` (with `'delete-all'`, then the `INSERT … SELECT` above), and the migration says so in a comment.
- **`MessageSearch` (`src/main/search/messages.ts`)** answers stored-message searches.
  - **The vocabulary:** `SELECT term, doc FROM items_vocab`, cached for 60 seconds. In between, when `max(rowid)` of `items` has moved, only the new `agent` and `user` rows are read, split with `queryWords` and counted in, and only a new term clears the cached expansions it scores for.
  - **Expanding each word:** the terms with `wordScore > 0`, best score first, then most documents, at most 64. The raw word is always added as a prefix term (`"word"*`), so words stored in the last minute still match.
  - **The MATCH expression:** `("t1" OR "t2" OR "w"*) AND (…)`. Every term is double-quoted, with `"` doubled, so the query can't inject FTS syntax.
  - **The query:** a join of `items_fts`, `items` and `sessions`, with `MATCH ?` and `ts >= ?` (and machine or where on `sessions.machine`), `ORDER BY i.ts DESC LIMIT 2000`.
  - **Then:** `matchSnippet(…, 600)` over each row for its score and snippet (`matchText` and `snippet`, without marking past the window). The hits are split into kept and removed, then grouped (`groupHits`, `src/shared/search.ts`).
- **`TranscriptSearch` (`src/main/search/transcripts.ts`)**, for each machine in scope that is connected, or `'local'`:
  - It runs `runner.stream(['sh', '-c', SEARCH_SH, 'sh', root, pattern, skip], onData)`.
    - `root` is `projectsDir` on This Mac and `''` on a remote, where the script uses `$HOME/.claude/projects`.
    - `pattern` is `grepPattern(longest query word)`: an ERE alternation of the word and its one-edit variants. Each position is replaced by `.`, deleted, swapped with the next, or has a `.` inserted. Words under 4 letters, and words over 32 letters (`MAX_VARIANT_LETTERS`: the pattern grows as letters², and Linux caps one argument at 128 KB), get only the word.
    - `skip` is `1` when Tool output is off, and adds `grep -v '"type":"tool_result"'`.
    - Every value is a positional argument, never part of the script text.
  - The script, `SEARCH_SH`:

    ```sh
    root=${1:-$HOME/.claude/projects}; pat=$2; skip=$3
    [ -d "$root" ] || { echo "@@total 0"; exit 0; }
    echo "@@total $(find "$root" -type f -name '*.jsonl' | wc -l | tr -d ' ')"
    find "$root" -type f -name '*.jsonl' -print0 | LC_ALL=C xargs -0 -n 64 sh -c 'pat=$1; skip=$2; shift 2
    if [ "$skip" = 1 ]; then grep -nHEi -m 200 -e "$pat" -- "$@" | grep -v "\"type\":\"tool_result\""; else grep -nHEi -m 200 -e "$pat" -- "$@"; fi
    echo "@@done $#"' sh "$pat" "$skip"
    ```

    - Exit codes 0, 1 and 123 mean done. Anything else is failed.
    - Every other word is checked in the worker.
    - "Letters dropped" beyond one letter isn't in the pre-filter, so in transcripts only the one-typo rule finds it. The pre-filter's `ponytail:` comment names this ceiling.
  - Chunks go to one worker per search (`src/main/search/worker.ts`, imported with `?nodeWorker`), tagged with the machine.
    - The worker splits lines (`LineBuffer`) and reads the `file:line:json` prefix. It parses the JSON and splits it into parts (`linePartsOf`, `src/main/search/parts.ts`).
    - It drops lines with `ts < since` and tool-output parts unless asked for. It runs `matchText` and `snippet(…, 600)`.
    - It posts `{ machine, hits, progress }` at most every 100 ms.
  - Main then:
    - deduplicates `claude` and `you` parts with one `repo.existingIds(uuids)` query;
    - maps each hit to its session, dropping those it doesn't list;
    - splits off removed sessions;
    - emits a `SearchEvent`.
  - Cancelling stops every stream and terminates the worker.
- **Types (`src/shared/search.ts`):**

  ```ts
  export interface SearchFilters { machine: MachineId | 'all'; where: 'all' | 'local' | 'remote'; since: 'any' | 'today' | '7d' | '30d';
    messages: boolean; transcripts: boolean; toolOutput: boolean; removed: boolean }
  export type HitRole = 'you' | 'claude' | 'subagent' | 'thinking' | 'tool-call' | 'tool-output' | 'other';
  export interface SearchHit {
    key: string;                 // message: the item id; transcript: `${machine}:${file}:${line}:${part}`
    sessionId: string; machine: MachineId; source: 'message' | 'transcript'; role: HitRole; ts: number; score: number;
    snippet: { text: string; ranges: [number, number][]; before: boolean; after: boolean };
    itemId?: string;             // message hits
    file?: string; line?: number // transcript hits
  }
  export interface SearchGroup { sessionId: string; machine: MachineId; removed: boolean; best: number; latest: number; hits: SearchHit[] }
  export type MachineSearch =
    | { state: 'searching'; n: number; done: number; total: number | null }
    | { state: 'done'; n: number } | { state: 'offline'; n: number; storedTo: number | null }
    | { state: 'failed'; n: number; error: string };
  export interface SearchResults { id: number; groups: SearchGroup[]; removedHits: number; capped: boolean; machines: Record<MachineId, MachineSearch> }
  export type SearchEvent = { id: number; machine: MachineId; hits: SearchHit[]; removedHits: number; capped?: boolean; status: MachineSearch };
  ```

- **IPC (`InboxApi`, `CHANNELS`):**
  - `search(id: number, query: string, filters: SearchFilters): Promise<SearchResults>`. It returns the stored-message results at once, and starts transcript search when `filters.transcripts` is on. It cancels any earlier id. The `id` comes from a counter in the renderer, and events for an older id are ignored on both sides.
  - `cancelSearch(id: number): Promise<void>`.
  - `getAround(sessionId: string, itemId: string): Promise<ThreadItem[]>`: the item, with the one before and the one after it.
  - The push `onSearchEvent(cb)` (channel `inbox:searchEvent`), wired like `onSnapshot`.
- **FakeCore** runs the real `MessageSearch` over an in-memory `Repo`, seeded from the fixture's `threads`.
  - The fixture's optional `search.transcripts` (machine → `{ delayMs?: number; lines: { file: string; line: number; json: string }[] }`) goes through the real `linePartsOf`, matcher and deduplication, and is emitted as events after `delayMs`.
  - Offline machines come from the Snapshot's machine states.

### 5.10 Commands and keys

| Id | Title | Category | Key | Where |
|---|---|---|---|---|
| `search.open` | "Search All Sessions" | "Search" | `cmd+shift+f` (no `when`) | renderer |
| `search.openView` | "Open Search View" | "Search" | none | renderer |
| `search.nextMatch` | "Next Match" | "Search" | `cmd+g`, `when: 'searchMarks'` | renderer |
| `search.previousMatch` | "Previous Match" | "Search" | `cmd+shift+g`, `when: 'searchMarks'` | renderer |

- `search.open` and `search.openView` take an optional `query` argument.
- The context gains `searchMarks`, which is on while a find state is on screen.
- All four are rebindable in `keybindings.json`. ⌘F stays free.

### 5.11 Performance and cancellation

- **Main thread:**
  - A stored search is one FTS query plus matching at most 2000 rows. Its budget is under 100 ms on 200k items, with a warm vocabulary.
  - Refreshing the vocabulary (a scan of `items_vocab`) happens at most once a minute. New items in between cost one `max(rowid)` query and a read of just those rows.
  - Transcript lines never touch main's thread. Main only moves chunks to the worker and runs one deduplication query per batch.
- **Each keystroke:** the renderer debounces for 150 ms, then calls `search(++id, …)`. Main stops the previous streams and terminates its worker before it starts the new one. Late events from the old worker carry its id and are dropped.
- **On close** (the overlay closing, Esc in the sidebar, leaving the Search view), the renderer calls `cancelSearch(id)`. Results already shown stay until the query changes.
- **One search runs at a time,** app-wide. A search from another surface cancels the running one, and the first surface keeps what it has.

### 5.12 Code layout

- `src/shared/search-match.ts`: `normalize`, `queryWords`, `wordScore`, `matchText`, `matchSnippet`, `snippet` and `parseTokens` (pure; used by main, the worker and the renderer).
- `src/shared/search.ts`: the types, `DEFAULT_FILTERS`, `groupHits`, `mergeEvent` and `sinceMs`.
- `src/main/search/messages.ts`, `grep.ts` (`grepPattern`, `SEARCH_SH`), `parts.ts`, `worker.ts`, `transcripts.ts` and `index.ts` (the `Search` class Core and FakeCore use: `search`, `cancel`, `getAround`, events).
- `src/renderer/search/state.ts` (the shared query, filters, results, selection and recent searches), `results.ts` (the grouped list, machine strip, count line and empty states, in full, compact and flat forms), `overlay.ts`, `view.ts` (registers `{ kind: 'search' }`), `sidebar-field.ts` and `find.ts` (the thread's find state, marks, cards and find bar).
- Changed: `palette.ts` (the `%` mode), `thread.ts` (the find hooks), `sidebar.ts` and `index.html` (`#side-list` and `.side-search`), `router.ts` (the view kind), `commands.ts` (the context key and cases), `keybindings.ts` (the defaults), `builtins.ts` (the commands), `ipc.ts`, `preload`, `core.ts`, `fake-core.ts`, `db.ts`, `repo.ts` and `styles.css` (palette variables only).

### 5.13 Order of work

1. **Messages:** the matcher, migration 6, `MessageSearch`, the IPC and the commands, the results component, opening a hit with marks and the find bar, the overlay, the Search view, the sidebar field and `%`. In this stage the Transcripts and Tool output ticks are hidden and `transcripts` is forced off. It ships on its own.
2. **Transcripts:** `parts.ts`, `grepPattern` and `SEARCH_SH`, the worker, `TranscriptSearch` over local and ssh, streaming in the UI, the machine strip's progress and offline states, and transcript cards in the thread. Then the ticks show.

## 6. Testing

- **Unit (Vitest):**
  - **`search-match`:**
    - `migratoin`, `tmeout` and `flky` match;
    - word order doesn't matter;
    - a word under 3 letters is a prefix match only;
    - every word must match;
    - the scores order substring, then typo, then dropped;
    - ranges on accented text;
    - snippet windows and their cut flags;
    - `parseTokens` for each token, with unknown tokens left as words.
  - **`groupHits` and `mergeEvent`:**
    - the ranking and its tie-breaks;
    - removed hits are split off;
    - merging keeps the selected key's position.
  - **Store** (real `node:sqlite` in memory):
    - migration 6 from v5 indexes the existing agent and user items only;
    - inserts index, and `pruneInactive` removes from the index;
    - `MessageSearch` finds the typo, prefix and multi-word cases, applies the filters, caps at 2000 newest, and counts removed;
    - quoting is safe for `"`, `*`, `NEAR` and `-`;
    - the vocabulary cache refresh;
    - `existingIds`, `lastItemTs` and `getAround`.
  - **`parts.ts`,** on synthetic fixture lines (never real transcripts):
    - each role;
    - sidechain lines are `subagent`;
    - tool_result is only `tool-output`;
    - lines it can't parse or doesn't know are skipped.
  - **`grepPattern`:**
    - for every one-edit variant of a word, the real `grep -Ei` matches it;
    - an unrelated word doesn't match;
    - this runs against the local BSD grep binary.
  - The built worker chunk never imports `index.js` (extend `build-scan-worker.test.ts`'s check).
- **Integration (`npm run test:int`):**
  - **Local `TranscriptSearch`,** with the real `LocalRunner`, real grep and the real worker, on a temp `projectsDir` of fixture JSONL:
    - streamed events;
    - progress totals;
    - Tool output on and off;
    - deduplication against a real in-memory `Repo`;
    - cancellation kills the grep (no child is left) and stops further events.
  - **Remote,** in the Testcontainers harness (`tests/integration/harness`, GNU grep), using the real `SshRunner`:
    - the same fixtures written to `/home/dev/.claude/projects` give the same hits as locally;
    - pausing the container mid-search ends that machine as failed, without hanging the search;
    - the search holds one channel, so a poll in parallel still succeeds;
    - the container shows no new files afterwards.
- **E2E (Playwright on FakeCore):**
  - the overlay: ⇧⌘F while typing in the composer, Enter on the term opens the Search view with the query and filters, ↓ then Enter opens the session, ⌘↵, Esc gives focus back, reopening keeps the state;
  - the Search view: preview follows ↑ ↓, Open, ← Results restores the list and selection, Close returns to the previous pane;
  - the sidebar field: docked at the bottom, typing shows results above it, the preview pill, Enter focuses the thread, Esc restores the collapsed sections, scroll and selection, a Snapshot mid-typing keeps the text and caret, hidden with ⌘B;
  - `%` in ⌘P: tokens, Enter opens the top result, ⌘↵ opens the Search view with the filters set;
  - opening an old match pages back to it (a 1,200-item thread), the marks, i of n, ⌘G and ⇧⌘G, Esc clears;
  - Include removed: the count, Restore;
  - stage 2: transcript rows stream in without moving the selection, the offline chip and its line, the transcript card in the thread;
  - light and dark for the overlay and the sidebar (`emulateMedia`).
- **Acceptance (real Core, `tests/acceptance`):**
  - A1 (stage 1): a typo search finds a message that a local stub session said, and a message from a remote session after the container is paused (stored messages only, and the chip says offline).
  - A2 (stage 2): a tool call line appended by a local and a remote stub session (new `StubSession.sayToolRun`) is found as a transcript hit and isn't duplicated by its stored text, and `changes()` on the remote is empty.

## 7. Decided by the first user

- Scope: stored messages and raw transcripts (`~/.claude/projects/**/*.jsonl`) locally, and the same on remote machines when connected.
- Removed sessions: yes, behind an "Include removed" filter.
- Shortcut: ⇧⌘F.
- Tool output: yes, behind the Transcripts filter, off by default.
- "⇧⌘F should open the Palette overlay. User hitting enter on the search term should open the Search View. Sidebar search should be the experience from the sidebar search input. ⌘P with % should also work."
- "Sidebar search should be at the bottom of the sidebar."
- The mockup: "approved".

## 8. The builder's calls (for the first user to review)

Most consequential first.

1. **FTS5 with vocabulary expansion** for stored messages, not a scan (4, 5.9). It adds an index about the size of the text, and a one-off index build when migration 6 runs.
2. **The transcript pre-filter uses one word's one-typo pattern.** So in transcripts, "letters dropped" beyond one letter isn't found, while stored messages find it (5.9).
3. **Transcripts of sessions Switchboard doesn't list are dropped,** not offered for import (5.3).
4. **Only one search runs at a time.** Starting one cancels the other surface's transcript search (5.11).
5. **The sidebar preview doesn't mark the session seen** (team lead ruling R1): the preview only reads; Enter or a click opens the session, and only that marks it seen, as any open does (5.1).
6. **No title-bar button for the Search view.** It is reached by Enter or ⌘↵ in the overlay, ⌘↵ from the sidebar and `%`, and `search.openView` (5.1, 5.10).
7. **The progress bar counts files, not bytes** (5.7).
8. **Filters reset each launch.** Only the recent queries are remembered (5.4).
9. **⌘G and ⇧⌘G step through matches** (5.10).
10. These come from the mockup's working copy:
    - "See all N results in Search view" is the overlay's first row, selected while typing;
    - Enter on `%` results opens the top result;
    - Esc or Close leaves the Search view to the previous pane;
    - the sidebar results grow upward from the field.

## 9. Left to the builder

- The exact debounce (100 to 200 ms), the batch size, and the caps in 5.5, if measurements say otherwise.
- The markup and classes, following the mockup's `.pal`, `.filters`, `.mstrip`, `.rgrp`, `.rrow`, `.findbar`, `.txcard` and `.sidefield`.
- Whether `search.open` and `search.openView` gain a `cli` name later.
