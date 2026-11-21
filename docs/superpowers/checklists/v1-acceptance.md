# Switchboard v1 acceptance

Task 30. Part 1 is the automated gate. Part 2 maps every spec section to the passing tests that prove it.
Part 3 is the packaged build. Part 4 is the first run on the user's own Mac, for the user to do by hand.

## 1. Automated gate

Run from the repo root (branch `v1`):

```sh
npm run typecheck && npm test && npm run test:int && npm run build && npm run test:e2e && npm run test:accept
```

All of them must pass. `test:accept` runs 24 tests: the harness self-tests and the stage 1, 2, 3 and 4 acceptance
suites. `test:int` needs Docker (Testcontainers, a real sshd and tmux).

## 2. Spec traceability

Paths are under `tests/`. Each row names at least one passing test file. The test names in quotes are the clearest proof.

| Spec section | Tests that prove it |
|---|---|
| 1 Why (success: no ask unseen, an update you asked for is findable, answer any session without hunting for it) | `acceptance/stage1.accept.spec.ts` ("a went-ahead ask reaches the queue and a panel, and a panel answer types into the pane", "an update you asked for is findable after you move on"); `integration/core-local.int.test.ts` ("ask, send, receipt and the ask closing round-trip in under 10 s") |
| 2 Scope, stage 1 (core) | `acceptance/stage1.accept.spec.ts` (all 8 tests); `acceptance/harness.accept.spec.ts` |
| 2 Scope, stage 2 (keeping things) | `acceptance/stage2.accept.spec.ts` ("threads survive a restart and Claude deleting the transcript", "to-dos and saved answers persist and are searchable", "first launch imports history; only asks from the last 48 hours open") |
| 2 Scope, stage 3 (Lavish reviews) | `acceptance/stage3.accept.spec.ts` (all 3 tests) |
| 2 Scope, stage 4 (remote machines) | `acceptance/stage4.accept.spec.ts` (all 5 tests); `acceptance/harness-remote.accept.spec.ts` |
| 3 Goals | queue oldest first: `e2e/core-ui.spec.ts` ("the sidebar lists what is waiting on you, oldest first"); reply from the app or a panel: `e2e/panels.spec.ts`, `acceptance/stage1.accept.spec.ts`; saved and searchable answers, to-dos: `e2e/keeping.spec.ts`, `unit/core.todos.test.ts`; same for local and remote: `acceptance/stage4.accept.spec.ts` |
| 3 Non-goals (stage 5 hidden) | `e2e/core-ui.spec.ts` ("stage 5 is hidden: no Agents tab, workflow cards or agent rows (spec 6.11, markers 21-25)") |
| 3 Anti-goal: a missed ask | `unit/asks/rules.test.ts` ("flags rhetorical questions as asks (lean towards flagging)"); `unit/asks/detector.test.ts`; `unit/transcript/import.test.ts` |
| 3 Anti-goal: the wrong pane, or a pane not at the prompt | `integration/send-local.int.test.ts` ("a pane whose process is not the session's is never typed into (Review Focus 3)", "a menu on screen holds the message and nothing reaches the pane"); `unit/send/sender.test.ts`; `acceptance/stage1.accept.spec.ts` ("a menu on screen holds the reply and never types it") |
| 3 Anti-goal: noise | `acceptance/stage1.accept.spec.ts` ("finished turns are badge only: no panel"); `unit/notify/policy.test.ts`; `e2e/panels.spec.ts` ("badge-only and muted deliveries open no panel") |
| 3 Anti-goal: copying the bulk of the transcripts | `unit/transcript/import.test.ts` ("a 60 MB transcript (90% tool output) imports with peak RSS growth under 200 MB"); `unit/transcript/parse.test.ts` ("drops tool results") |
| 3 Anti-goal: anything installed on remotes | `acceptance/stage4.accept.spec.ts` ("nothing was installed on the remote") |
| 4 Constraints and facts (launch flags, notify.sh behaviour, sdk runs skipped, no signing) | `unit/launch/command.test.ts` ("has the expected flags in order"); `unit/notify/hook-server.test.ts` ("exits 0 without connecting when CLAUDE_CODE_ENTRYPOINT=sdk-cli"); `unit/notify/focus.test.ts`; `unit/app-paths.test.ts`; `unit/login-path.test.ts` (the unsigned app opened from the Dock still finds tmux, claude, herdr, aws and lavish-axi) |
| 5 Approaches (transcripts, typing into the pane, the app's own panels, the SDK for the model) | `unit/transcript/follow.test.ts`; `integration/send-local.int.test.ts`; `e2e/panels.spec.ts`; `unit/asks/classifier.test.ts` |
| 6.1 Shape (main, renderer, store; keeps running with no window; starts at login) | `e2e/ipc.spec.ts` (typed IPC, window lifecycle, menu bar item); `e2e/launch.spec.ts`; `unit/tray.test.ts`; `unit/store/repo.test.ts`; `unit/shared/defaults.test.ts` (launch at login on by default); `acceptance/harness.accept.spec.ts` ("a session outside tmux, window, panels, tray and restart all work") |
| 6.2 Machines and sessions (discovery, pane matching, read-only, first launch import, ended sessions) | `unit/sessions/discover.test.ts`; `unit/sessions/panes.test.ts` ("matches session to tmux pane using process tree"); `unit/transcript/import.test.ts` ("asks from a transcript 3 days old come in handled, asks from 1 hour ago stay open"); `e2e/core-ui.spec.ts` ("the sidebar footer shows import progress while the first-launch import runs (Ruling 33)"); `acceptance/stage2.accept.spec.ts` |
| 6.3 Transcripts (follow from the offset, half-written lines, remote catch-up, the parser) | `unit/transcript/follow.test.ts` ("a line still being written is held; the offset stops at the last newline"); `unit/transcript/parse.test.ts`; `integration/remote.int.test.ts` ("a paused machine goes unreachable, then catches up with a gap line and no duplicates"); `acceptance/stage4.accept.spec.ts` ("an unreachable machine is shown and catches up when it is back") |
| 6.4 Asks (kinds, blocked vs. went ahead, closing) | `unit/asks/detector.test.ts`; `unit/asks/lifecycle.test.ts` ("closes only the newest open ask, as answered-in-terminal"); `unit/core.machines.test.ts` ("a signed-out machine becomes a blocked machine ask with no session"); `unit/lavish/reviews.test.ts`; `acceptance/stage1.accept.spec.ts` ("typing in the terminal closes only the newest ask", "a blocked ask keeps its panel open") |
| 6.4.1 Rules, then a model | `unit/asks/rules.test.ts`; `unit/asks/detector.test.ts` ("does not call the model when the rules match", "raises an ask on a model yes"); `unit/asks/classifier.test.ts` ("sends bedrock request with correct model and output config", "returns null and flips status to rules-only on API error"); `e2e/core-ui.spec.ts` ("rules-only ask detection is shown in the sidebar footer") |
| 6.5 Sending replies (bracketed paste, herdr, check before typing, question prompt keys, held sends, receipts) | `integration/send-local.int.test.ts` ("quotes, $, backticks, ;, newlines and emoji arrive byte for byte as one message (Review Focus 1)"); `integration/remote.int.test.ts` (the same over SSH); `unit/send/sender.test.ts` ("a held message is never sent later on its own (spec 6.5)", "a question-prompt option is its digit alone, no Enter"); `unit/send/screen.test.ts`; `e2e/core-ui.spec.ts` ("a held send keeps the text in the composer and shows why") |
| 6.5 Images (2026-11-20) | `unit/send/attachments.test.ts` (saved as PNG, the "Read this image" line, copied to a remote); `integration/remote.int.test.ts` ("an image sent to a remote session is copied there and its remote path is typed after the text (spec 6.5)"); `e2e/core-ui.spec.ts` ("a pasted image shows as a thumbnail and is sent with the text, then the thumbnails clear", "a dropped image can be removed again before sending", "the attach button picks images from a file picker") |
| 6.5 The composer (2026-11-20) | `e2e/core-ui.spec.ts` ("the composer is a full-width box in the app font, with no resize handle and a hint", "the composer grows with wrapped text up to 8 lines, then scrolls", "composer is a textarea that sends multi-line text, Shift+Enter adds a newline", "a session outside tmux and herdr has no composer, only a notice with what to do", "a session on a signed-out machine has no composer; Sign in to AWS opens the sign-in confirmation", "a session on an unreachable machine says so, with no sign-in button") |
| 6.6 Store and retention | `unit/store/repo.test.ts`; `unit/store/retention.test.ts` ("a session inactive 400 days loses its items and closed asks, keeps its to-do and saved answer; ..."); `unit/core.todos.test.ts`; `e2e/keeping.spec.ts`; `acceptance/stage2.accept.spec.ts` |
| 6.7 Lavish reviews (listing, matching, in-app web view, relaying notes, relaunching, remote tunnel) | `unit/lavish/list.test.ts`; `unit/lavish/match.test.ts`; `unit/lavish/reviews.test.ts`; `integration/lavish.int.test.ts`; `integration/tunnel.int.test.ts`; `e2e/reviews.spec.ts`; `acceptance/stage3.accept.spec.ts`; `acceptance/stage4.accept.spec.ts` ("a remote review opens through a tunnel") |
| 6.8 Remote machines (shared connection, fail fast, states and backoff, ssh config hosts, sign in again) | `integration/ssh-runner.int.test.ts` ("a second run reuses the control socket", "a host that asks for a password fails fast instead of hanging (Review Focus 4)"); `unit/machines/machine.test.ts`; `unit/machines/sshconfig.test.ts`; `unit/core.machines.test.ts` ("'run' runs aws sso login --profile qa-dev on this Mac, then checks the machine", "'copy' copies the command and runs nothing", "turning hosts on and off applies without a restart"); `unit/renderer/signin-dialog.test.ts`; `e2e/machines.spec.ts`; `integration/remote.int.test.ts` |
| 6.8 The signed-out ask is actionable (2026-11-20) | `e2e/machines.spec.ts` ("clicking the ask opens the sign-in confirmation; nothing runs until Run it", "the Sign in to AWS buttons open the confirmation too", "I've signed in checks the machine: connected, the ask closes", "I've signed in while still signed out says so in the ask", "picking the signed-out machine in the menu bar opens Sign in to AWS for it"); `unit/core.machines.test.ts` ("checkMachine probes at once: ..."); `unit/tray.test.ts` ("a signed-out machine's ask opens the Sign in to AWS dialog for that machine (spec 6.8)") |
| 6.9 Notifications (panels, sounds, how long they stay, event defaults, quiet hours, reminders, replacing notify.sh) | `unit/notify/panels.test.ts`; `unit/notify/policy.test.ts`; `unit/notify/reminders.test.ts`; `unit/notify/hook-server.test.ts`; `unit/notify/focus.test.ts`; `unit/hooks/settings-edit.test.ts` ("writes a timestamped backup with original bytes"); `unit/hooks/install-flow.test.ts` (hookScript: the packaged hook is `Resources/app.asar.unpacked/out/hook/switchboard-hook.js`); `e2e/panels.spec.ts`; `e2e/hook-setup.spec.ts` ("first run shows the planned change, and Replace notify.sh makes it with a backup"); `unit/tray.test.ts` (Mute sounds); `e2e/ipc.spec.ts` ("the menu bar Mute sounds checkbox changes settings.notify.soundsOn") |
| 6.10 Starting sessions | `unit/launch/command.test.ts`; `unit/launch/folders.test.ts`; `unit/launch/launcher.test.ts`; `integration/launch-local.int.test.ts` ("starts claude in a session named after the slug, with the three flags and the first message"); `integration/remote.int.test.ts` ("a remote launch creates the tmux session on the container"); `e2e/new-session.spec.ts`; `acceptance/stage1.accept.spec.ts` ("a new session starts in tmux with the three flags"); `acceptance/stage4.accept.spec.ts` ("a new session can be started on the remote"); trust prompt: `unit/asks/detector.test.ts` ("raises a blocked trust ask with the prompt options") |
| 6.11 UI (prototype port, Brand logo, menu bar) | `e2e/core-ui.spec.ts` ("the title bar carries the Brand logo", "clicking an ask opens its session with the ask pinned", "picking an ask in the menu bar opens the app on it"); `unit/renderer/format.test.ts`; `unit/tray.test.ts` |
| 6.11 Light and dark mode (2026-11-20) | `e2e/theme.spec.ts` ("the main window switches palettes live, logo included", "a system change re-themes the window, its background and a new panel"); `unit/renderer/contrast.test.ts` (WCAG AA in both palettes; no literal colours outside the variables). The tray menu is a native menu, so macOS draws it in the system appearance. |
| 7 Testing (unit, Testcontainers integration, Playwright app tests) | every file above; harness: `integration/harness/container.ts`, `acceptance/harness.ts`; the smoke test by hand: `docs/superpowers/checklists/stage1-smoke.md` and part 4 below |
| 8 Risks (1 option keys, 2 input prompt detection, 3 panels, 4 `poll --takeover`) | 1: `unit/send/sender.test.ts` ("ask-menu: sends optionKeys and never pastes"); 2: `unit/send/screen.test.ts`; 3: `e2e/panels.spec.ts` ("Reply focuses the reply input, and Enter sends it for the ask"); 4: `unit/lavish/reviews.test.ts` ("relayNotes polls with the exact flags from the findings and sends the notes as one message"), `integration/lavish.int.test.ts` |
| 9 Decisions from the user | 1: 6.4.1 rows; 2: `e2e/panels.spec.ts`; 3: `unit/asks/detector.test.ts` ("is blocked at once on a blocked cue"); 4: `unit/core.machines.test.ts` ("'copy' copies the command and runs nothing"); 5: `e2e/hook-setup.spec.ts`; 6: `unit/launch/command.test.ts`; 7 (name Switchboard): `e2e/launch.spec.ts` ("app opens a window titled Switchboard"), `unit/app-paths.test.ts` |
| 10 Left to the builder (packaging) | part 3 below; `unit/hooks/install-flow.test.ts` (hookScript); `unit/login-path.test.ts` |

## 3. Packaged build

```sh
npm run build && npm run pack
```

This makes the unsigned app `dist/mac-arm64/Switchboard.app` (`electron-builder.yml`: appId `com.wpsmith.switchboard`,
product name `Switchboard`, `--mac dir`, `identity: null`).

- [ ] Run `npm run pack` from a checkout with a real `node_modules` folder. In a git worktree whose `node_modules` is a symlink,
  `npm ls` reports the SDK's own dependencies as missing, so electron-builder leaves them out and the app can't start.
- [ ] `dist/mac-arm64/Switchboard.app/Contents/Resources/app.asar.unpacked/out/hook/switchboard-hook.js` exists
  (`asarUnpack: out/hook/**`). That's the path the hook-setup view writes into `settings.json`.
- [ ] Copy `Switchboard.app` to `/Applications`. The first time, open it with right-click then Open (it's unsigned).

## 4. First run on the user's Mac (by hand)

Open the app from `/Applications` (from the Dock or Finder, not a terminal), so it starts with launchd's minimal PATH.

**Result** for each item: pass or fail, plus what you saw if it wasn't what's expected.

- [ ] **Startup.** The window opens within about 5 s. (The app reads your login shell's PATH and waits up to 5 s for it. On this
  Mac `zsh -ilc` takes about 20 s with no terminal, because gitstatus can't start, so the app falls back to
  `/opt/homebrew/bin`, `/usr/local/bin` and `~/.local/bin` in front of the PATH.) Result: ____________
- [ ] **Tools found.** Local sessions in tmux appear under This Mac (tmux and claude found), and remote machines get a state
  (ssh and the SSM `aws` ProxyCommand found). Result: ____________
- [ ] **Import.** The first-launch import runs, and the sidebar footer shows its progress until it's done. Asks from the last
  48 hours are open, and older ones are closed. Result: ____________
- [ ] **settings.json.** The window opens on the hook-setup view. It shows the planned change to `~/.claude/settings.json`: the
  `notify.sh` Stop and Notification entries come out, and the app's hook goes in. The command is
  `ELECTRON_RUN_AS_NODE=1 "/Applications/Switchboard.app/Contents/MacOS/Switchboard" "/Applications/Switchboard.app/Contents/Resources/app.asar.unpacked/out/hook/switchboard-hook.js" stop`
  (and the same with `notification`). Result: ____________
- [ ] **Confirm.** Click Replace notify.sh. The backup it names exists next to `settings.json` and matches the old file byte for
  byte. Result: ____________
- [ ] **Hook.** In a new Claude session, finish a turn. The Stop event reaches the app (the session's badge updates, and with
  the defaults no panel opens), and no `notify.sh` panel or Glass sound comes from the old hook. Result: ____________
- [ ] **Signed-out machine from the menu bar.** If a machine is signed out, pick its line in the menu bar menu. The window opens
  on the Sign in to AWS dialog for that machine, and nothing runs until you choose Run it. Result: ____________
- [ ] **Launch at login.** Settings has launch at login on. After you log out and back in, the menu bar item is there.
  Result: ____________
- [ ] **Light and dark.** Switch the macOS appearance. The window, the panels and the menu bar menu follow it. Result: ____________

Then ask: tag `v1.0.0`?
