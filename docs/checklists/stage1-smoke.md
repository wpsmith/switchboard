# Stage 1 smoke test (real sessions)

For the user to run by hand against their own Claude Code sessions, after `npm run test:accept -- stage1` is green.
The acceptance suite uses a stub `claude`; this checklist is the only place stage 1 meets the real one.

Fill in each **Result** line: pass / fail, plus what you saw if it wasn't what's expected.

## Before you start

- [ ] On branch `v1` (or the merged stage 1 commit): `npm run build`, then start the app with `npx electron .` from the repo.
- [ ] The app uses the real data folder, `~/Library/Application Support/Switchboard/`. Nothing in this checklist sets a `SWITCHBOARD_*` variable.
- [ ] The hook installer isn't wired into the app yet, so the Stop and Notification hooks aren't installed. "Blocked" comes from `claude agents --json` going idle (spec 6.4), which can take one poll (about 3 s) longer than the hook would.
- [ ] Ask detection: the sidebar footer says either "Ask detection: rules only" or the model is in use. Note which: ____________

Pick a throwaway folder for each session (for example `~/tmp/smoke-a`, `~/tmp/smoke-b`, and so on), so nothing real gets changed.

## 1. A session asks a question and keeps going (went ahead)

Spec 6.4 ("went ahead"), 6.9 ("Asked and went ahead | panel").

1. Start a session in tmux with your `claude` function in `~/tmp/smoke-a`.
2. Prompt: *"Ask me which port to use, 1025 or 2525, then say you're going with 1025 for now and carry on by writing a short README."*
3. Expected:
   - [ ] The session appears under This Mac with the tmux pane named in its header ("Replies go to tmux pane …").
   - [ ] "Waiting on you" goes up by one, and the ask shows its question.
   - [ ] A panel shows bottom-right with the session name, the question and quick answers 1025 and 2525, with no sound. It closes on its own after a while.
   - [ ] The menu bar count goes up by one.
4. Click **2525** on the panel (or in the pinned ask if the panel has gone).
   - [ ] "2525" arrives in the tmux pane as typed input, and Claude reacts to it.
   - [ ] The thread shows a receipt: "Typed into tmux pane … at HH:MM".
   - [ ] The ask leaves "Waiting on you", and the menu bar count goes back down.

**Result:** ____________

## 2. A session asks and stops (blocked)

Spec 6.4 ("blocked"), 6.9 ("Blocked on you | panel and sound"; blocked asks stay until you act).

1. Start a second session in tmux in `~/tmp/smoke-b`.
2. Prompt: *"Ask me whether the schema should use UUIDs or integer ids, and wait for my answer before doing anything."*
3. Expected:
   - [ ] Once the turn ends, a panel shows with a sound, and it **stays** (wait at least 30 s).
   - [ ] "Waiting on you" and the menu bar count include it.
4. Now type an answer **in the terminal** (not in the app), for example `use UUIDs`.
   - [ ] The ask closes; its message in the thread is tagged "Answered in terminal" with a Reopen link.
   - [ ] Its panel closes.
   - [ ] Reopen puts it back in "Waiting on you". Then mark it handled.
5. Make it ask two questions in a row without stopping, then answer one in the terminal.
   - [ ] Only the **newest** ask closes; the older one stays in "Waiting on you" (spec 6.4).

**Result:** ____________

## 3. A session outside tmux (read-only)

Spec 4 ("Sessions started outside tmux or herdr are read-only"), prototype marker 16.

1. In a plain terminal tab, not inside tmux or herdr, run `command claude --dangerously-skip-permissions --verbose --chrome` in `~/tmp/smoke-c` (`command` skips your function, which would put it in tmux).
2. Send it any prompt that makes it reply, such as *"Say hello."*
3. Expected:
   - [ ] The session appears, and its thread shows the reply.
   - [ ] The header says "Not in tmux or herdr".
   - [ ] The composer is disabled and reads: "Read-only. This session isn't running in tmux or herdr, so the app can't type into it. Restart it with your claude function to reply from here."
   - [ ] Nothing the app does types anything into that terminal.

**Result:** ____________

## 4. A multi-line reply

Spec 6.5 ("paste the text as a bracketed paste ... so multi-line text arrives as one message").

1. In session 1 or 2 (in tmux, at Claude's input prompt), send a reply from the app that has several lines, with quotes, `$HOME`, a backtick, a `;` and an emoji, for example:

   ```
   Two things:
   1. keep "port" as $PORT; don't hardcode it
   2. run `npm test` before you push 🚀
   ```

2. Expected:
   - [ ] It arrives in Claude's input as **one** message with the line breaks kept, and Claude gets it as a single prompt (not one prompt per line).
   - [ ] Every character arrives as written: the quotes, `$PORT` (not expanded), the backticks, the `;` and the emoji.
   - [ ] One receipt in the thread.
3. Known risk: the composer is a single-line `<input>`, as in the prototype. Browsers strip line breaks from text pasted into one, so the lines may arrive joined together. If so, note exactly what arrived; the sending path itself keeps newlines (it's covered by the tmux integration test), so the fix would be in the composer.

**Result:** ____________

## 5. Quiet when nothing needs you

Spec 3 (anti-goal: "a notification every time a session finishes a turn"), 6.9 ("badge only").

1. While viewing session 1, ask session 2 something that needs no answer, such as *"List the files here."*
   - [ ] When it finishes: no panel and no sound; session 2 shows an unread count in the sidebar.

**Result:** ____________

## 6. Start a new session from the app

Spec 2 (stage 1: "start a new local session"), 6.10.

1. Click **New session**, pick `~/tmp/smoke-d`, keep the suggested name, first message *"Say hi."*, tmux, then **Start session**.
   - [ ] A tmux session with that name appears, in that folder, running `claude` with exactly `--dangerously-skip-permissions --verbose --chrome` and the first message (the form's preview shows the command).
   - [ ] The app opens the new session once it's found, and the reply shows in its thread.

**Result:** ____________

## Clean up

- [ ] End the smoke sessions (`/exit`), then kill their tmux sessions.
- [ ] Delete `~/tmp/smoke-*`.
- [ ] Quit the app from the menu bar (**Quit**). It should be gone within a couple of seconds.

**Run on:** ____________ **Claude Code version:** ____________ **Overall:** ____________
