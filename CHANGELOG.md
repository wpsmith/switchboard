# Changelog

All notable changes to Switchboard. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.114.0] - 2026-12-14

### Added

- **cafe:** The Café is muted by default; the Sounds pill turns it on
- **cafe:** Your character's models have names, not numbers
- **cafe:** Your character can wear a hearing aid with glasses or sunglasses

### Fixed

- **cafe:** Café sounds play only while the café is on screen and nothing covers it

## [0.113.0] - 2026-12-13

### Fixed

- **cafe:** Run the launch historyGone check after the sessions are loaded (final review C-I1)
- **cafe:** Count streak badges by calendar day, not by points_days row (final review C-I2)
- **cafe:** Match team members only to local sessions (final review C-I3)
- **cafe:** Walk-ins play the door, joining the line rings the bell (final review R-I1)
- **sidebar:** Scope the composer typeahead's row rules to its listbox (final review R-I2)
- **cafe:** Points durability and the badge IPC boundary (final review C-M1, M2, M3, M6, M13)
- **cafe:** Learn teammates' agent names from the transcript head after a restart (final review C-M7)
- **cafe:** The points pill is the You panel's disclosure, and the panel has a Close button (final review T4.8 Minors 1, 5)

## [0.112.0] - 2026-12-13

### Added

- **cafe:** Evening lighting in dark mode, and the theme's sounds
- **demo-web:** POST /demo/patch for raising and closing asks mid-take
- **cafe:** Points rules: level curves and badge checks
- **store:** Migration 9: points_days, points_sessions and badges
- **cafe:** Sounds for the door, the line, thanks and dialogue, with a mute button
- **core:** Count real responses for The Café's points, in main
- **cafe:** Points and levels UI — tally/level pills, You panel, badges on tags, beta switch (tests pending)
- **cafe:** Compact line marks — rank+! by default, kind on hover/focus, full for the next in line
- **cafe:** Theme Shape kinds sphere, cone and sign, checked by shapeProblems; the app draws a sign's text on a CanvasTexture
- **cafe:** Corner Café gets the design's sign, chalkboard menu, faceted tree canopies and round lit bulbs (G4 B2-B5)

### Fixed

- **cafe:** Guard Sounds pill against mutations on tick
- **cafe:** Sounds pill churn - add sounds to all update calls, init attrs, guard undefined
- **cafe:** Header.update carries omitted fields forward and inits the Sounds pill attrs, so partial updates don't churn it (P5)
- **cafe:** Hide points pills when cafePoints is off (explicit undefined через the header merge); T4.8d wip
- **points:** Last7 is 7 calendar days by date (DST-safe, gaps as 0), toNext reads "320 of 500" as the spec says
- **cafe:** T4.8 points cleanup — one points pill next to Quests, a styled You panel, badges read out, tests that bite
- **cafe:** T4.9 compacts the line only — the guest at the table shows its kind in full
- **cafe:** Sounds load through the theme's asset URLs, and a failed load stays silent
- **cafe:** The Sounds pill shows the speaker icon, and bell/blip are the mockup's join chime and typing tick
- **cafe:** Correct speaker icon visibility - waves when sounds on, X when off

## [0.111.0] - 2026-12-11

### Added

- **cafe:** Key mapping through the camera, and the clash check
- **cafe:** Moves(): transitions, walk-in rules and the burst guard
- **cafe:** CameraGoal with dead zone, clamping and Whole café
- **cafe:** ThreeRig walks, thank-you beat and talking
- **cafe:** Dialogue text types out, skippable, whole for screen readers
- **core:** ParentId from Claude Code agent teams, read on mtime change
- **cafe:** A parent waits behind its open child (agent teams)
- **cafe:** On-demand render loop, pause when hidden, context loss
- **cafe:** The director plays moves: walk-ins, thank-yous, the line reordering
- **cafe:** The player walks by keys and clicks, talks by walking up, and the camera follows
- **cafe:** Walking to the noticeboard opens the +N more inside list, and a pick starts a talk

### Changed

- **cafe:** Clamp the follow camera in screen space so it pans, not world space
- **cafe:** Drop the dead follow deadZone and the voided room arg; cover preventDefault, save-on-walk-end, and reduced motion
- **cafe:** Merge the static room geometry by material (P3), and re-rule M1's texture-count clause to a per-character ceiling

### Fixed

- **cafe:** Correct tie-break logic, add tie-break and note tests, clarify clash context
- **cafe:** Moves() Critical and Important fixes
- **cafe:** Camera-space clamping with corner bounds checking
- **cafe:** C1-C4 and I1-I6 from T3.4 review round 1
- **cafe:** Fix typing issues - prevent key activation, restore text on close, add caret/hint
- **cafe:** Complete T3.5 fix round 1 - add skipTyping, fix tests, prevent text input swallow
- **cafe:** T3.4 round 2 fixes - material needsUpdate, beat turn-then-wave, head pitch nod
- **cafe:** T3.5 round 2 - I6 tests, R1-1 to R1-3
- **cafe:** T3.5 round 2 - add Snapshot update test for M6
- **cafe:** T3.4 round 3 - test gaps and awake condition
- **teams:** Async I/O, 10s throttle, agentName from live sessions, cwd test
- **teams:** Extract shared agentName parser, add C1 and I1 tests

## [0.110.0] - 2026-12-10

### Added

- **core:** HistoryGone: notice an ended session's deleted transcript in the retention pass
- **cafe:** The state model: states, line in Home's order, the 25, seats
- **cafe:** Character cache with recolouring, threeRig poses, portraits
- **cafe:** Stable cast assignment, patronOf, Your character and its storage
- **cafe:** State words, accessible names and the DOM overlay
- **cafe:** Your character picker in Settings → Beta
- **cafe:** Characters, overlay, names, archived street and the header
- **cafe:** The dialogue box on needCard, the quest log with Home's sort toggle, paintInto

### Fixed

- **core:** Guard historyGone changed() on actual change; chunk remote paths in groups of 200
- **core:** Rewrite no-churn test to properly verify the guard works
- **cafe:** T2.1 fix round 1 - all 9 Important findings
- **cafe:** Dispose each character's skeletons with its materials, in the rig and the portraits
- **cafe:** T2.1 fix round 2 - I6, I9, I3/I4 tests, rulings
- **cafe:** T2.1 fix round 3 - ruling (b) test, real outward search, overlap fix
- **cafe:** Café fixture offline, away, pending, exact counts
- **cafe:** T2.1 fix round 4 - back-side search, face the blocker, reserve cells before waiters
- **cafe:** Fold fixture sanity test into cafe-room.spec.ts
- **cafe:** PatronOf redraws only colours on clash; lookClash model+swaps only (R9)
- **cafe:** Overlay performance, noticeboard group, focus preservation, clocks, and XSS tests
- **cafe:** Deterministic patronOf redraw test, cap case, remove duplicate lookClash calls
- **cafe:** Differential test proves only colours redrawn on clash
- **cafe:** PlayerOf keeps only saved colours for a saved model
- **cafe:** Overlay keeps the model's order within a group; sign transform cached; player rebuild proven
- **cafe:** An ended agent with an open ask still talks; the box's card ignores the clock; the name plate straddles the border
- **cafe:** Use queue position counter for distinct line ranks
- **cafe:** Draw rank only for queued characters, not guests
- **cafe:** Expose a settled signal and open P1's still window on it

## [0.109.0] - 2026-12-09

### Added

- **cafe:** Add the beta.cafe settings
- **cafe:** Theme types, seeds, nav grid and BFS path-finder
- **cafe:** Add view.cafe and cmd+4, when betaCafe
- **cafe:** Corner Café theme: room, spots, camera, lighting, cast and credits
- **cafe:** The hidden 4th view button, the cafe mode, and its lazy stub
- **cafe:** Settings → Beta with The Café switch and its group
- **cafe:** The lazy Café chunk renders Corner Café once, with the text equivalent and the agents chip

### Fixed

- **cafe:** Import Grid from nav.ts, not theme.ts
- **cafe:** T1.4 review fixes F1-F13
- **cafe:** Corner Café's walls and floor keep the kit's origin, the window spans tiles 1 to 3, the frame centres on target, and the back street and front lip are shapes
- **cafe:** Add styles for Beta screen credits and group
- **cafe:** Style Beta tag with proper class and tokens
- **cafe:** Use pill.srch look for Beta tag and preserve srow hint spacing
- **cafe:** Prevent Beta tag from stretching full width with justify-self
- **cafe:** Keep the kit's window glass and add the design's tinted pane; leave the Café from paintSwitcher
- **perf:** Correct memory units (KB→MB) and assert all required clips
- **cafe:** Minify three.js chunk with rolldown to stay under 800 KB
- **cafe:** Tag dark dead-space checks @p4 and validate PNG format
- **cafe:** Type minify plugin with rolldown types

## [0.108.0] - 2026-12-09

### Added

- **cafe:** Add Kenney Mini Characters 2.0, Furniture Kit 2.0 and generated Café sounds (all CC0) for Corner Café

### Fixed

- **cafe:** The lockfile records three 0.187.0 and @types/three 0.187.0 with their integrity and @types/three's dependencies
- **cafe:** Add impact-map coverage for asset files and pins-scroll spec

## [0.107.0] - 2026-12-09

### Fixed

- **thread:** Pinned asks keep their scroll, selection and focus through Snapshots and the clock's tick: each ask keeps its element, its body redrawn only when it changed and its waiting clock set in place, and a redrawn slot keeps its scrolled boxes' places

## [0.106.0] - 2026-12-09

### Added

- **demo:** The browser demo wears the Mac window: traffic lights where main puts them, rounded corners and a 1 px edge; ?chrome=none leaves it off

## [0.105.0] - 2026-12-09

### Added

- **demo:** ?theme=dark|light sets the browser demo's appearance through Settings, kept for the tab; Copy shows Copied; /panel takes ?reset

### Fixed

- **thread:** A pinned ask keeps its whole height and its answer buttons under the summary, before and after a send: .pins isn't a scroll box the grid can squeeze, and the summary's Copy and Refresh sit on its header line, with only its text scrolling
- **markdown:** To-dos and search snippets show a table as its cells' text, without pipes or alignment rows, and search snippets drop the Markdown symbols, keeping their matches marked
- **thread:** A long pinned ask scrolls its message inside the ask, so its question and buttons stay in view and the pins stay bounded

## [0.104.0] - 2026-12-09

### Added

- **demo:** Npm run demo:web serves the real renderer in a browser on FakeCore with invented data, for recording tutorial and marketing videos

## [0.103.0] - 2026-12-08

### Fixed

- **thread:** The find bar's buttons take clicks again and the status icon is back before the bell: the summary panel sits inside the pins, not as a row of its own

## [0.102.0] - 2026-12-08

### Fixed

- **machines:** A banner-exchange timeout isn't unreachable, so a slow sign-in error is one notification

## [0.101.0] - 2026-12-08

### Added

- **thread:** Summarize in the thread header, the palette and the agent menu summarizes the thread with the ask-detection model, in a dismissable panel
- **composer:** @ suggests agents and / suggests skills and commands, as in Claude Code, with their source and description

## [0.100.0] - 2026-12-08

### Added

- **home:** A card's agent name and Open thread open the thread at the card's message, paging back to it and flashing it
- **agents:** Archive beside Remove hides an agent until anything happens: a new message, a restart, busy or a new ask brings it back, with nothing suppressed

### Fixed

- **asks:** A "?" in a table row is no question, so an ask card no longer cuts the table's header row out of its context
- **send:** A question prompt titled "Ask · <header>" takes the picked option, instead of "A different menu is showing"

## [0.99.0] - 2026-12-08

### Fixed

- **asks:** A permission prompt still on screen while output above it changes raises one ask, not one per screen read

## [0.98.0] - 2026-12-08

### Fixed

- **sidebar:** Count pills say what they count on hover and to screen readers, e.g. "86 unread messages"

## [0.97.0] - 2026-12-08

### Added

- **thread:** The header names a remote session's machine, with its cloud

### Fixed

- **cli:** A login shell too slow to answer is checked again later, with no note
- **scripts:** Gate and main locks take over a slot whose files macOS's /tmp cleanup removed, instead of waiting forever

## [0.96.0] - 2026-12-07

### Fixed

- **status:** A busy poll after the Stop hook stays idle until a newer transcript line
- **status:** The poll's "waiting" reads as idle mid-turn, not a status of its own
- **discover:** Background agents no longer crash startup; one bad session never stops a poll
- **discover:** Agents output that isn't JSON is no news, not "no sessions"

## [0.95.0] - 2026-12-03

### Added

- **panels:** A pause button keeps an auto-closing panel up until resumed; asks for the user's OK count as blocked asks

### Fixed

- **notify:** No Finished panel when the turn ended on an ask

## [0.94.0] - 2026-12-03

### Fixed

- **notify:** One Finished panel per turn

## [0.93.0] - 2026-12-03

### Fixed

- **core:** Push a Snapshot only when it changed; skip identical sidebar and feed redraws

## [0.92.0] - 2026-12-03

### Added

- **notify:** Notification types, rules engine with schedules and snoozes, grounded titles
- **notify:** Titles from the classifier's model, sharing its client, warm-up and limits
- **notify:** Titles in Core and panels, snooze menus and commands, the Rules section in Settings

### Fixed

- **machines:** A first probe that fails with an error ssh didn't name stays connecting, so an expired sign-in isn't told as unreachable too

## [0.91.0] - 2026-12-03

### Added

- **machines:** A cloud glyph by a machine's name when its SSH goes through AWS, Google Cloud or Azure

### Fixed

- **setup:** Gh and its sign-in are an optional GitHub group, out of the summary and the gear's dot

## [0.90.0] - 2026-12-03

### Added

- **setup:** Intel Macs get x86_64 tmux, gh and herdr

## [0.89.0] - 2026-12-03

### Added

- **update:** Download the build for this Mac's arch (arm64 or x64)
- **ship:** Build, check and release an Intel (x64) DMG and zip beside the arm64 ones
- **update:** Check and download releases over HTTPS from the public repo, without gh
- **thread:** Image chips in user messages, and the image preview
- **thread:** Join a pasted message's "[Image: source:]" line onto it; read the block, then the file, else say it's gone
- **aws:** The AWS CLI helpers: profile names, SSO sessions, and aws sso login with its code
- **asks:** Bedrock names an expired AWS sign-in, tells once, and reset() starts afresh
- **aws:** Core signs in to AWS one at a time, re-checks every signed-out machine, resets Bedrock, and plans what a sign-in covers
- **setup:** The AWS CLI row installs AWS's signed pkg for this user only, and the AWS sign-in row sets up a missing profile
- **aws:** The sign-in dialog says what Sign in to AWS covers and shows its code, and Model settings signs Bedrock in again
- **aws:** Open on Bedrock's expired sign-in notification goes to Model settings

### Fixed

- **cli:** Link the switchboard command into Intel Homebrew's /usr/local/bin too
- **aws:** A cancelled or timed-out sign-in ends when aws exits, not when a helper lets go of its output

## [0.88.0] - 2026-12-02

### Added

- **site:** Marketing site with screenshots from invented FakeCore data
- **site:** Pages deploy, site name guard, tighter overlay shots
- **panels:** After notify.stackAfterSec a panel that stays moves into a bottom-right stack of rows, past four the oldest fold into +N more
- **panels:** Stacked panels go into a deck like Notification Center's grouped stack; the header lays out the real app icon as macOS does

### Fixed

- **home:** The Overview's counts say 1 update and 1 agent, not 1 updates and 1 agents

## [0.87.0] - 2026-12-02

### Fixed

- **thread:** The pinned ask shows its message as Markdown
- **asks:** Answer options come only from the sentence that asks
- **asks:** The classifier lists options only when the question offers a choice
- **asks:** A model's options must be in the question or the list under it

## [0.86.0] - 2026-12-02

### Added

- **asks:** Warm a local model ahead of the first ask, and keep it loaded for classifier.keepAlive

### Fixed

- **test-impact:** Route insights-ollama.int.test.ts to the int-model step, as vitest.int.config.ts does
- **asks:** The warm-up's type, and the shipped settings schema with classifier.keepAlive

## [0.85.0] - 2026-12-02

### Added

- **setup:** Shared types, the setup.checkUpdates setting, the setupOffered flag and a cache folder
- **setup:** Detect tools and versions, managed copies, and the install folder
- **setup:** Pins, sources, verified downloads and installers for tmux, herdr, gh and Ollama
- **setup:** The checklist, each row's state and its one action
- **setup:** Setup in Core, IPC and FakeCore; first run opens #setup; latest versions a minute after start and every 6 hours
- **setup:** The Setup screen, first in Settings and at first run, with the gear's update dot
- **setup:** Each download says before the click what it is, how it's checked and where it goes
- **setup:** The PATH line follows the account's login shell (zsh, bash, fish), and counts only once a new login shell has the folder
- **setup:** Claude Code updates itself with its own `claude update`, once a version, backing off after a failure; the row and a sidebar note say what it did

### Fixed

- **setup:** A missing ~/.claude/settings.json is planned as {} and created on Install; the hook row waits for Claude Code
- **setup:** A click's error no longer shows under a row a later check found done
- **setup:** The PATH line goes in the file the login shell reads, Update replaces Setup's copy where it is, and a stalled download stops
- **setup:** The Ollama model row downloads the model suggested for this Mac's memory

## [0.84.0] - 2026-12-02

### Added

- **asks:** The model has the final say on text asks; the suggested local model is picked by memory

## [0.83.0] - 2026-12-02

### Added

- **hooks:** Remove the hook on Settings → Claude Code hook

## [0.82.0] - 2026-12-02

Maintenance only: no changes to the app.

## [0.81.0] - 2026-12-02

### Fixed

- **test:** Test runs never put a window on screen

## [0.80.0] - 2026-12-02

### Changed

- **install:** Where an update problem shows, why the hook is removed by hand, where the command link is

## [0.79.0] - 2026-12-01

### Changed

- A step-by-step install guide for Mac users, linked from the README

## [0.78.0] - 2026-12-01

Maintenance only: no changes to the app.

## [0.77.0] - 2026-12-01

### Fixed

- **palette:** A failed command list says so in > mode instead of an empty list

## [0.76.0] - 2026-12-01

### Fixed

- **palette:** Keys typed right after opening the palette land in its field

## [0.75.0] - 2026-12-01

Maintenance only: no changes to the app.

## [0.74.0] - 2026-12-01

### Fixed

- **claude-settings:** Poll the open file, so a change the folder watcher never reports still shows
- **claude-settings:** Save waits for a slow JSON worker, and a check answering under Save changes? saves nothing

## [0.73.0] - 2026-12-01

### Added

- **status:** Switchboard status in the terminal

### Fixed

- **status:** Final review fixes: sidebar focus, mute checkbox, agent arg, wording

## [0.72.0] - 2026-12-01

### Fixed

- **ship:** When the DMG step fails on hdiutil "Resource busy", detach the leftover image and make the DMG again

## [0.71.0] - 2026-12-01

### Fixed

- **gate:** Count a full pass only for main's own history

## [0.70.0] - 2026-12-01

### Added

- **status:** Ask for status from the sidebar
- **status:** Ask for status from Running now and the feed
- **status:** Ask all running agents for status

### Fixed

- **status:** Sidebar menu pops from Core, asks in the window, confirms Remove; row icon on focus, queued pending mark with the icon's tip
- **status:** Each home placement of the ask icon has its own tooltip id; tests for the home sentences
- **status:** Ask all reads each agent again at send, focuses Done, holds Cancel and Esc while sending; held and queued tests

## [0.69.0] - 2026-11-30

### Fixed

- **runner:** Signal a process group only while its id is still ours; the group test says how its stream ended

## [0.68.0] - 2026-11-30

### Fixed

- **hook:** The launch offer and Settings → Claude Code hook each redraw their own pane

## [0.67.0] - 2026-11-30

Maintenance only: no changes to the app.

## [0.66.0] - 2026-11-30

Maintenance only: no changes to the app.

## [0.65.0] - 2026-11-27

### Added

- **status:** Ask for status in core, command and key
- **status:** Ask for status in the agent header
- **status:** A status prompt goes through the held-send queue, pending while it waits

### Fixed

- **status:** App-start fresh note, one copy per ask, stale-poll certainty
- **status:** The icon's position class no longer reads as the header (.head)
- **status:** Review round 1
- **status:** Review minors on the queued status prompt

## [0.64.0] - 2026-11-27

Maintenance only: no changes to the app.

## [0.63.0] - 2026-11-25

Maintenance only: no changes to the app.

## [0.62.0] - 2026-11-25

### Changed

- **spike:** Local model bake-off, with a held-out ask set

## [0.61.0] - 2026-11-25

### Fixed

- **ssh:** No orphaned session-manager-plugin: SshRunner runs its own master, and ends each ssh's whole process group
- **ssh:** Review follow-ups for the owned master
- **ssh:** Masters end on will-quit too; a control folder per Switchboard; tests for each review point
- **ssh:** The master uses ControlMaster=auto, so a socket a SIGKILLed master left can't block the host (review I3)

## [0.60.0] - 2026-11-25

Maintenance only: no changes to the app.

## [0.59.0] - 2026-11-25

### Added

- **send:** Held messages resend on their own (send.autoResend), then ask to Send again

## [0.58.0] - 2026-11-25

### Added

- **status:** Shared ask-for-status rule and copy
- **status:** Per-session status facts

### Fixed

- **status:** Type held as HeldReason

## [0.57.0] - 2026-11-25

### Fixed

- **classifier:** Temperature 0 for a model of the user's own (Ollama, gateway), not Bedrock

## [0.56.0] - 2026-11-25

### Changed

- **search:** Score long messages without a full rescan

## [0.55.0] - 2026-11-25

Maintenance only: no changes to the app.

## [0.54.0] - 2026-11-25

### Fixed

- A failed update copy moves the half copy aside and logs restored only when the old app is back

## [0.53.0] - 2026-11-25

Maintenance only: no changes to the app.

## [0.52.0] - 2026-11-25

Maintenance only: no changes to the app.

## [0.51.0] - 2026-11-25

### Added

- **search:** Transcript search is on (stage 2)

## [0.50.0] - 2026-11-25

Maintenance only: no changes to the app.

## [0.49.0] - 2026-11-25

### Added

- **search:** Transcript results, machine progress and transcript cards

### Fixed

- **search:** Streamed results keep scroll and focus, no early no-match, failed chip test, load-tolerant search specs

## [0.48.0] - 2026-11-25

### Fixed

- **claude-settings:** Review follow-ups (versions, compare counts, refresh and results copy)

## [0.47.0] - 2026-11-25

Maintenance only: no changes to the app.

## [0.46.0] - 2026-11-25

### Added

- **search:** Transcript search over local and remote machines

## [0.45.0] - 2026-11-25

### Added

- **claude-settings:** Local-only model grouping with checked output, a risk floor and a per-project cache
- **claude-settings:** The insights panel, applied to the buffer, with Remove from N projects

### Fixed

- **claude-settings:** Ask Ollama for its models once a minute, re-check the cached summary, and keep the background refine from rejecting
- Resolve the cse-t11 merge in schema.ts, list claude.insights.model's effect test, regenerate the settings schema
- **claude-settings:** The changed-on-disk bar after the disk changes back, mid-save, with a syntax error, and under a backup compare
- **claude-settings:** Remove from N projects removes each project line as spelled, one write per file; the first model list never holds the panel
- **claude-settings:** The local model's refine asks at temperature 0, tolerates a reply whose outer object doesn't parse, and asks once more (sampled) within its timer

## [0.44.0] - 2026-11-24

### Added

- **asks:** Say what a permission answer did

## [0.43.0] - 2026-11-24

### Added

- **search:** Transcript line parts and the grep pre-filter

### Fixed

- **search:** Refresh the vocabulary when new messages are stored
- **search:** Update the vocabulary incrementally, cap grep variants, guard line parsing

## [0.42.0] - 2026-11-24

### Added

- **search:** Search across sessions is on (stage 1)

## [0.41.0] - 2026-11-24

### Added

- **search:** Open a hit at the match, with marks and a find bar
- **search:** The Search view with preview
- **search:** Sidebar search field at the bottom of the sidebar
- **claude-settings:** The editor screen with file list, schema completion, Save anyway and Create
- **claude-settings:** Previous versions (view, compare, restore) and the changed-on-disk bar

### Fixed

- **search:** Stop paging at a target's time or once it's gone, keep marks and selections across Snapshots
- **claude-settings:** A file picked while another is still opening wins
- **claude-settings:** Review fixes for the editor screen
- **claude-settings:** Save asks the JSON worker for this text's problems
- **claude-settings:** A JSON check the worker never answers gives up after 3 s; Save writes the text it checked
- **search:** Sidebar previews never stop the sidebar's search; preview follows a filter; msgs focus ring; e2e launches wait for keybindings

## [0.40.0] - 2026-11-24

### Added

- **search:** % in quick open searches messages
- **search:** The ⇧⌘F search overlay

### Fixed

- **search:** % results reach quick open
- **search:** % tokens go over the shared filters, not the defaults
- **search:** Review fixes - cancel on close, 1200-item fixture, complete e2e tests, sel===null consistency
- **search:** Add stop() to prevent late events, complete e2e assertions per review
- **test:** Search overlay tests round 3
- **search:** Scope search styles, overlay keyboard, stale and restore re-search, N more selection

## [0.39.0] - 2026-11-24

### Fixed

- **ssh:** Calls made at once with no master yet wait for one to bring it up
- **machines:** One notification per problem per outage; an unnamed probe error keeps a sign-out

## [0.38.0] - 2026-11-24

### Added

- **appearance:** The Dock icon takes the accent while the app runs
- **appearance:** The Appearance screen in Settings: mode, palettes and the logo mark
- **appearance:** The palette editor: duplicate, edit light and dark, live checks, preview, import and export
- **settings:** All settings edits settings.json and keybindings.json as JSON with schema completions, and lists every keyboard shortcut
- **settings:** View.default picks the launch view (last, home, overview or focus); JSON saves go through writeSettingsFile
- **settings:** Each enum value is described in the JSON editor's completions; anthropic says coming soon

### Fixed

- **appearance:** A failed write redraws from settings; the arrow-key test waits for the real redraw; the Switchboard fallback on delete is tested
- **dock-icon:** Add missing test case, use encodeURIComponent, add onerror handler
- **appearance:** Editor review round 1: one too-large message, saved import ids, in-flight writes, built-in basedOn, a static preview bar
- **settings:** The shipped keybindings schema lists settings.openJson and keybindings.openJson
- **appearance:** Import and Revert back to the reviewed behaviour; an unmatched import saves as a new palette

## [0.37.0] - 2026-11-24

### Fixed

- Every setting does what it says (settings audit)
- **ship:** An upload waiting to retry gives up the queue, so a newer version uploads meanwhile
- **home:** Ask cards show their message as Markdown; the question keeps its inline code

## [0.36.0] - 2026-11-24

Maintenance only: no changes to the app.

## [0.35.0] - 2026-11-24

Maintenance only: no changes to the app.

## [0.34.0] - 2026-11-24

### Added

- **settings:** Model settings picks the provider from one Model dropdown

### Fixed

- **settings:** The hook offer at launch shows in the main pane, not the Settings modal
- **settings:** Claude settings shows its editor; screens keep scroll and focus; the hook only on its screen; no settings links in the sidebar

## [0.33.0] - 2026-11-24

### Added

- **search:** Shared matcher and search types
- **search:** Renderer search state and results list
- **search:** FTS5 index on items and MessageSearch
- **search:** Search IPC, Core and FakeCore, commands and keys

### Changed

- **search:** Skip impossible typo checks in wordScore

### Fixed

- Search acceptance tests now assert real results
- **search:** Add restore button and aria attrs to more rows

## [0.32.0] - 2026-11-24

### Fixed

- Catch a settings change made before the folder watcher goes live; steady two load-sensitive tests

## [0.31.0] - 2026-11-24

### Added

- **appearance:** Colour mixing, derived tokens and the editor's checks
- **appearance:** Appearance settings, palette resolving and its CSS, with checked custom values
- **appearance:** Import and export custom palettes as JSON
- **appearance:** Palette and mode applied before first paint, live in the window and panels

### Fixed

- **appearance:** CustomId suffix length, isColour hasOwn check, import order, test assertions
- **styles:** The --late comment names the prototype's #C2410C again
- **appearance:** Answer the palette channel from module load; fallback test tells resolved from unapplied

## [0.30.0] - 2026-11-24

### Added

- **ship:** --release-pending releases every unreleased tag; the upload queue runs the newest version first

### Fixed

- **ship:** Queue release uploads one at a time, upload each file separately and retry with backoff

## [0.29.0] - 2026-11-24

### Added

- **settings:** Settings modal with a gear, File > Settings… and ⌘,; Model settings with Bedrock key or profile, an OpenAI-compatible gateway and providers coming soon
- **classifier:** The OpenAI-compatible gateway asks for no reasoning; tested on a real Ollama

## [0.28.0] - 2026-11-24

### Added

- **appearance:** Ten palettes, light and dark; palette 1 contrast and colour-blind fixes

### Changed

- **appearance:** CvdGap uses 'typical' instead of null; export dE; remove unused DEFAULT_PALETTE

## [0.27.0] - 2026-11-24

### Added

- **terminal:** Show in terminal opens Ghostty; auto is iTerm, then Ghostty, else Terminal

## [0.26.0] - 2026-11-24

### Fixed

- **ship:** An upload replaces a draft release a failed upload left, instead of skipping it as released

## [0.25.0] - 2026-11-24

### Fixed

- **ship:** Refuse, not warn, without a full test run in the last 5 versions
- **ship:** --release-only skips the full test gate; it publishes a version that already shipped

## [0.24.0] - 2026-11-23

### Added

- **ship:** Upload the release in the background so a ship never blocks the next merge

## [0.23.0] - 2026-11-23

### Added

- **home:** Icon buttons for Mark all as seen and the tile filters, by Oldest/by Newest, a tooltip for the cut-off summary

## [0.22.0] - 2026-11-23

### Added

- **ship:** Every ship tags, changelogs and releases its version; npm run release is ship

## [0.21.0] - 2026-11-23

A command palette and quick open for agents, with keyboard shortcuts you can rebind.

### Added

- **commands:** The command palette (⌘⇧P), quick open for agents (⌘P), and `keybindings.json` for your own shortcuts.

### Fixed

- **commands:** ⌘↑ and ⌘↓ step through asks only when you aren't typing.
- **commands:** The palette lines up with the window's layout instead of a fixed position.
- **sidebar:** ⌘B comes from the default keybindings, and one press toggles the sidebar once.

## [0.20.0] - 2026-11-23

Show in terminal now works for a session that no terminal is showing.

### Added

- Show in terminal opens a new terminal window attached to a live session when no open terminal shows it.

## [0.19.0] - 2026-11-23

The home feed matches its approved design.

### Fixed

- **home:** Details of the Home, Overview and Focus views now match the approved mockup.

## [0.18.0] - 2026-11-23

The Claude settings editor gets its settings service: files are read, saved and watched through the app, with path checks.

### Added

- **claude-settings:** A settings service behind the Claude settings editor, with path checks and a watcher that notices when a file changes on disk.

### Fixed

- **claude-settings:** A save in progress is never mistaken for a change on disk; non-text content and symlinked older backups are refused.

## [0.17.0] - 2026-11-23

Two fixes: the Focus card's slide-in no longer stalls, and the terminal command's install check gives a slow login shell more time.

### Fixed

- **home:** A redraw while the Focus card slides in keeps the slide going.
- **cli:** The install check's login shell gets 15 seconds, so a slow shell isn't mistaken for a broken one.

## [0.16.0] - 2026-11-23

You can now hide the whole sidebar.

### Added

- **sidebar:** Hide the whole sidebar with a toggle in the title bar or ⌘B.

## [0.15.0] - 2026-11-23

The `switchboard` terminal command now installs and repairs itself.

### Added

- **cli:** The terminal command installs itself, repairs a broken link and offers a short name, after checking nothing else already uses it.
- **cli:** The sidebar's install note has a dismiss button.

### Fixed

- **cli:** Only Switchboard's own links are repaired or removed, and a shell that fails to start never counts as a free name.

## [0.14.0] - 2026-11-22

The home pane gains Overview and Focus, its other two views.

### Added

- **home:** Overview: summary tiles and filters above the feed.
- **home:** Focus: one waiting item at a time, large, with its context and the answer controls.

## [0.13.0] - 2026-11-22

The Home feed arrives: everything that needs you, across all agents, in one place.

### Added

- **home:** The Home feed, with cards, quick answers, sorting and "seen" tracking. Held quick answers and "Tell it to continue" show their reason on the card.

## [0.12.0] - 2026-11-22

A small fix to the Claude settings editor's insights.

### Fixed

- **claude-settings:** Permission insights work again after a merge left part of them unconnected.

## [0.11.0] - 2026-11-22

The `switchboard` terminal command, the All settings screen, and the groundwork for permission insights.

### Added

- **cli:** The `switchboard` command, which talks to the running app over a local socket.
- **config:** The All settings screen, and notices when a settings file has a problem.
- **claude-settings:** Saving a Claude settings file first keeps a private backup in Switchboard's data folder; the hook setup saves the same way.
- **claude-settings:** Permission insights: rules grouped by command prefix, with a floor on how risky a suggestion can be.
- **claude-settings:** Transcripts are scanned in the background to feed the insights.
- **claude-settings:** A bundled copy of the Claude Code settings schema, kept fresh from the web.

### Fixed

- **claude-settings:** A file is checked again just before it's replaced, so a write by Claude Code during a save is reported as a conflict instead of being lost.
- **config:** A setting with the wrong type of value is ignored instead of being written to settings.json.
- **cli:** The command's socket is private to you, and connections that never send a request are dropped.

## [0.10.0] - 2026-11-22

The home pane appears: with no agent open, Switchboard now opens on Home, with a view switcher and shortcuts.

### Added

- **home:** The home pane, its view switcher and keyboard shortcuts; Switchboard opens on it at launch.

### Fixed

- **home:** Each home command runs once.
- **asks:** An API error read after its session went idle still raises a failure ask.

## [0.9.0] - 2026-11-22

The data behind the home feed: grouping, ordering, update marks and failure asks.

### Added

- **asks:** A session that stops on an API error raises a "failed" ask, with a notification.
- **feed:** Updates and finished turns are marked, with recent activity and what you've seen per agent.
- **home:** Feed items are grouped, ordered and folded.

## [0.8.0] - 2026-11-22

The first pieces of the Claude settings editor: a real JSON editor and a permission rule matcher, plus built-in commands.

### Added

- **claude-settings:** The settings editor's screen, with the Monaco JSON editor.
- **claude-settings:** The list of Claude settings files Switchboard can find.
- **claude-settings:** A permission rule matcher that reads which uses were rejected and which permission modes ran.
- **commands:** Built-in commands; every UI action goes through the command registry.

### Fixed

- **claude-settings:** No suggested allow rule can let through a use you rejected.

## [0.7.0] - 2026-11-22

Groundwork for the home feed: items now remember when you've seen them.

### Added

- **feed:** Item marks and "seen" times, stored for the home feed.

### Fixed

- **feed:** The feed's database migration runs in one transaction.

## [0.6.0] - 2026-11-21

Long threads open faster.

### Changed

- A thread shows its newest 500 items, with "Earlier messages" to page back.

## [0.5.0] - 2026-11-21

Choose which Claude settings file a new local session starts with.

### Added

- **launch:** Pick a `~/.claude` settings file when starting a new local session; the choice is remembered.

## [0.4.0] - 2026-11-21

A rebuild of 0.3.0 with no changes to the app.

## [0.3.0] - 2026-11-21

Switchboard gets its logo.

### Changed

- The title bar shows the Switchboard logo.

## [0.2.0] - 2026-11-21

The first version built and installed by `npm run ship`. No changes to the app since 0.1.0.

## [0.1.0] - 2026-11-21

The first version of Switchboard: one macOS app that collects your Claude Code sessions, on this Mac and on remote machines over SSH, shows what each one is waiting on you for, and lets you answer without finding its terminal.

### Added

- Finds local Claude Code sessions in tmux and herdr, and remote ones over shared SSH connections, and keeps each one's conversation as a thread, with messages shown as Markdown.
- Detects when a session asks you something or is blocked on a permission prompt, and lists it in "Waiting on you", oldest first.
- Answer from the app: replies, quick answers to menus, and images pasted into a reply, with checks before anything is typed into a session.
- Floating notification panels and a menu bar item with the waiting count; panels pause while you hover and shrink to one line.
- Start new local and remote sessions from the app.
- To-dos, saved answers, and a one-time import of your history with a retention setting.
- Lavish reviews open in a tab next to the session that made them, on remote machines too.
- Machine status, sign-in prompts and host toggles for remote machines.
- Ask detection with Claude Haiku, falling back to rules, or a local model through Ollama, with a Hugging Face model picker.
- Settings in `settings.json` (JSON with comments), read live, and a command registry.
- Removing agents: swipe left or use the header's trash button, a Trash section, and ⌘Z to undo.
- Collapsible sidebar sections that show how many items they hold.
- Light and dark mode, following the system.
- Updates from GitHub releases, with a banner in the sidebar and menu bar items.
- The app version next to the title, and the Patch panel app icon.
