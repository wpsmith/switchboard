# Switchboard: design

Date: 2026-11-19
Status: draft, for review
Clickable prototype: `docs/designs/app-designs.html` (open it in a browser). Its "How the prototype works" section describes every component in detail and is part of this spec. Where this document and the prototype disagree, this document wins.

## 1. Why

The user runs many Claude Code sessions at once, on this Mac and on EC2 machines, inside tmux or herdr. Two things keep going wrong:

1. The user asks a session for an update. It replies and carries on, and the reply scrolls out of view before they see it.
2. A session says it needs something from them, then keeps working. The user misses the request, can't answer in time, and the agent asks again and again.

The user wants one desktop app that collects these messages, lets them reply in a threaded view, and keeps a record of their answers. It is a communication tool and a way to see into all running sessions. It is for them only. Agents never read from it.

Success: no ask goes unseen, an update they asked for is always findable, and they can answer any session without hunting for its terminal.

## 2. Scope

Version 1 is stages 1 to 4. The user said all four are needed before the app is usable.

| Stage | Contents | Prototype markers |
|---|---|---|
| 1. Core | Find local sessions; thread per session built from transcripts; detect asks; "Waiting on you" queue; reply by typing into tmux or herdr; menu bar count; notifications; start a new local session | 1–5, 7, 11–13, 15, 16, 20, 26–28 |
| 2. Keeping things | The app's own message store (thread text only); to-dos; saved answers; links between asks and replies; retention setting | 6, 10, 13, 14 |
| 3. Lavish reviews | Reviews in their session's thread and in "Waiting on you"; open inside the app; relay unsent notes; relaunch the session that made a review | 9, 17–19 |
| 4. Remote machines | EC2 hosts over SSH, tmux and herdr there; machine status and catch-up; remote Lavish through a tunnel; start sessions remotely | 8, plus the remote parts of 7, 11, 20 |

Later, not in version 1: stage 5, workflows and agents (prototype markers 21–25). The prototype's design for them stays the reference.

## 3. Goals, non-goals, anti-goals

**Goals**
- Every ask from every session reaches one queue, oldest first, with how long it has waited.
- Every session has a thread that keeps its agent messages and the user's messages, including updates.
- The user can reply to any session from the app (or from a notification), and the agent treats it exactly as typed input.
- Answers can be saved and searched. Anything can be put on a to-do list.
- Works the same for local and remote sessions, in tmux or herdr.

**Non-goals for version 1**
- Workflow and agent views (stage 5).
- Agents reading the app's data, such as an answer bank they consult.
- Phone or web access, other users, sync between machines.
- Agents other than Claude Code (herdr can run others; ignore them).
- A terminal emulator inside the app. The app sends text and reads transcripts; the user still uses their terminals.
- Claude Code's session-to-session message sockets (ruled out, see section 5).

**Anti-goals (it fails even if it works)**
- An ask is missed. A false alarm is better than a missed ask.
- Text is typed into the wrong pane, or into a pane that isn't at Claude's input prompt.
- It is noisy: a notification every time a session finishes a turn.
- It copies the bulk of the transcripts (1.9 GB today) into its own store.
- It needs anything installed on the remote machines.

## 4. Constraints and facts found

- **Platform:** macOS only. Node 26.13.1 via Homebrew. The user's own machine.
- **Transcripts:** `~/.claude/projects/<encoded folder>/<session-uuid>.jsonl`, one JSON object per line, each with a stable `uuid`, `parentUuid`, `type`, `timestamp`, `cwd` and `sessionId`. The format is not a published API and may change. A session that works in a worktree can log under the parent project's folder; the `cwd` field on each line is the reliable location.
- **Sessions:** `claude agents --json` lists active sessions (interactive and background) with name, folder, status and, for tmux, the pane. `~/.claude/sessions/<pid>.json` holds similar data per process.
- **Retention:** Claude Code deletes transcripts after `cleanupPeriodDays` (default 30; the user has not changed it; their oldest transcript is from Oct 20).
- **Sending:** tested on 2026-11-19 with a scratch session.
  - `tmux send-keys` arrives as an ordinary user turn, and the agent treats it as the user's instruction.
  - A Claude session-to-session socket message was held for approval in the target terminal, because the sessions' permission modes differed. Once released, the agent treated it as a request from another session, not from the user.
  - herdr has `herdr agent prompt` to submit a prompt to an agent pane, and `herdr --machine <name> <command>` for saved remote machines.
- **Starting sessions:** the user wants every interactive `claude` launch to run inside tmux or herdr with `--dangerously-skip-permissions --verbose --chrome`, using the zsh `claude` function in `~/.dotfiles/.autoload/.functions`. It's in place, and `.zshrc` loads it in normal terminals. It isn't loaded inside Claude Code's own shells (where `CLAUDECODE` is set), which is the intended behaviour. Sessions started outside tmux or herdr are read-only in the app. 5 of 8 live sessions were in that state on 2026-11-19.
- **Model access:** Claude Code here runs on Amazon Bedrock (its status line says so). There's also a LiteLLM gateway configuration (`~/.claude/settings.litellm.json`).
- **Remote machines:** from `~/.ssh/config`: `cutlass`, `claymore`, `stretch-dev`, `stretch-ws`. All are EC2 instances reached through an AWS SSM `ProxyCommand` with profile `qa-dev`. AWS sign-in expires; instances can be stopped. Git hosts in the config (github.com, bitbucket.org and others) and `ftp.example.net` are not agent machines.
- **Lavish:** `lavish-axi` (a Node CLI) lists review sessions with `file`, `status`, `url`, `pending_prompts` and `listener`. The URL is a local server, `http://127.0.0.1:4387/session/<id>`. On 2026-11-19, 4 reviews had queued notes that no agent had received (for example 8 on issue 506 and 5 on issue 588), and none had an agent listening.
- **Existing hooks:** `~/.claude/hooks/notify.sh` runs on Stop and Notification. **The app replaces it entirely** (the user, 2026-11-19), so the app must cover everything it does today:
  - a sound and a floating panel bottom-right that doesn't take focus (Glass for Stop, Sosumi for Notification);
  - panels that stack;
  - Stop panels that close after 15 seconds with a countdown;
  - a click on a panel that focuses the session's terminal (tmux pane, iTerm session, or Terminal.app tab);
  - a mute switch (`notify.sh beep off`);
  - skipping headless runs (`CLAUDE_CODE_ENTRYPOINT` starting with `sdk`);
  - a workflow phase line (stage 5).
- **Code signing:** none. This is a locally installed app, with no Apple Developer ID.
- **Testing rule (the user's global instructions):** use Testcontainers for integration tests with real dependencies. Fall back to mocks only when no container is possible, and say so.
- **Git rule:** commit messages must not include AI attribution lines.

## 5. Approaches considered

| Decision | Options | Chosen | Why |
|---|---|---|---|
| How messages are captured | (A) read transcripts; (B) hooks only; (C) the app runs agents through the Agent SDK | **A** | Hooks miss text an agent writes mid-turn, which is exactly the "says it needs X and carries on" case. C would mean giving up the terminal workflow. |
| How replies are sent | Type into the pane (tmux or herdr); Claude's session sockets | **Type into the pane** | Tested: socket messages are held for approval and carry another session's authority, not the user's. |
| Platform | Electron with TypeScript; native Swift; Tauri; local web server in a browser; extending herdr web UI | **Electron with TypeScript** | Reuses the prototype UI, supports macOS notification actions and inline reply, and works well with Testcontainers. Swift would mean rebuilding the UI and has no official Testcontainers. Tauri's desktop notification actions are weak. A web page has no menu bar item. herdr web UI covers herdr only. |
| Layout | (A) triage inbox; (B) session channels; (C) session wall | **A and B merged** | The queue answers "what's blocked on me"; channels keep each session's story. |
| What the app stores | Thread text only; nothing (links only); everything | **Thread text only** | About 1% of transcript size. Threads, to-dos and saved answers survive Claude's cleanup. |
| Remote machines | Plain SSH with nothing installed; a helper on each remote; herdr's remote machines only | **Plain SSH** | Nothing to install or update on remotes. herdr's machines only cover herdr panes. |
| Spotting asks in text | Word-matching rules; a fast model; both | **Both** (the user) | Rules catch the clear cases for free. The model catches oddly worded asks, and a missed ask is the failure that matters most. |
| How notifications are shown | macOS notifications; the app's own floating panels | **The app's own panels** | With no Developer ID, macOS notification buttons and reply can't be relied on. Panels are also what the user is used to from `notify.sh`, which the app replaces. |
| Calling the model | The Anthropic TypeScript SDK; running `claude -p` for each message | **The SDK** | `claude -p` starts the whole CLI for every message, which takes seconds and runs hooks and plugins. It also writes transcripts, which the app would then pick up as sessions. |

## 6. Design

### 6.1 Shape of the app

An Electron app with three parts:

- **Main process (Node, TypeScript):** all the work. Finding sessions, reading transcripts, detecting asks, sending text, Lavish, SSH, the store, notifications and the menu bar item.
- **Renderer:** the UI, ported from the prototype's HTML, CSS and render functions. It talks to the main process over IPC and holds no state that matters.
- **Store:** SQLite in `~/Library/Application Support/Switchboard/`.

The app keeps running with its window closed, so the menu bar item and notifications keep working. It starts at login (a setting, on by default; my call).

### 6.2 Machines and sessions

- A machine is "This Mac" or a remote host. Each machine has a state: connected, connecting, signed out, or unreachable.
- Sessions are found with `claude agents --json`, run locally or over SSH, every few seconds (the interval is the builder's call).
- Each session is matched to the place replies go:
  - a tmux pane, from `claude agents --json` or by matching the Claude process to `tmux list-panes`;
  - a herdr pane, from `herdr agent list`;
  - or neither, which makes it read-only.
- **First launch:** the app imports the thread text of every transcript still on disk, which is history back to about Oct 20. Asks from the last 48 hours come in open. Older ones come in closed, so "Waiting on you" isn't flooded with stale questions. *(My call. The import is about 1% of the 1.9 GB, a one-off bulk read before the normal file following starts.)*
- A session that has ended stays in the app with its thread (from the store), shown as ended. Whether ended sessions are hidden after some days is the builder's call, with a setting.

### 6.3 Reading transcripts

- **Local:** watch each active session's transcript file and read new bytes from the last stored offset.
- **Remote:** over the machine's SSH connection, read new bytes from the stored offset (for example `tail -c +<offset+1> -F <file>`).
- Byte offsets per file are stored, so a restart or reconnect continues where it left off. That is the catch-up after a machine was offline. A "Caught up on N messages" line marks the gap in the thread.
- The parser turns transcript lines into thread items:
  - the agent's text messages;
  - The user's messages;
  - one summary line per run of tool calls ("Ran 6 tools: Edit ×3, Bash ×2, Read");
  - `AskUserQuestion` calls, with their questions and options;
  - `lavish-axi` commands, to link reviews to sessions.
  
  Unknown line types are skipped, never fatal. The parser lives in one module, tested against fixtures copied from real transcripts, so a format change is fixed in one place.

### 6.4 Asks

An ask is anything that is waiting on the user. The kinds:

| Kind | Detected from | Quick answers |
|---|---|---|
| Question prompt | an `AskUserQuestion` call | its options |
| Question or request in text | **any** agent text message, not just the last in a turn, that asks the user something or needs something from them. That covers questions ("should I", "which", "do you want", ending in "?") and requests that aren't questions ("I need the staging URL; using the default for now", "let me know", "waiting for you to"). Detected by the model when one answers, else by rules (see 6.4.1). | "X or Y" choices in the text, if clear |
| Permission or trust prompt | reading the pane's screen (`tmux capture-pane`, or `herdr pane read`), locally and on remotes. These prompts never reach the transcript. On this Mac, the app's own Notification hook (see 6.9) also gives an instant signal. *(My call: reading the screen works everywhere without installing anything on remotes.)* | Yes / No, when the screen shows them |
| Review | a Lavish review whose `listener` is active for this session | none; open the review |
| Machine sign-in | a remote machine in the signed-out state | Sign in to AWS |

**Blocked vs. went ahead** (the user agreed; it drives notifications). An ask is **blocked** if the session went idle right after asking: the agent stopped and is waiting. Wording like "waiting for you", "I'll wait" or "let me know before I continue" also counts as blocked; the user notes agents often say "waiting". An ask **went ahead** if the session kept working after asking, as with "I'm going with 1025 for now and carrying on". Question prompts, permission prompts, reviews with a listener and machine sign-ins are always blocked. On this Mac, the Stop hook event marks the moment a session goes idle. Elsewhere, the session's status from `claude agents --json` does.

#### 6.4.1 The model, with rules as the fallback

1. **Rules** run on every agent text message: question patterns, request patterns ("I need", "can you", "let me know", "waiting for"), and "X or Y" options. Their answer stands when there's no model, the call fails, times out or returns no verdict, or the message is very short. A `! command` for the user to run is always an ask, and isn't put to the model (every model missed it in the bake-off).
   - **The model has the final say (the user, 2026-12-01):** when it answers, its verdict (ask or not, blocked, options) decides, a rule's false flag included. On text the rules weren't tuned on, rules first left a 27% false-flag rate (`docs/spikes/2026-11-25-local-model-bakeoff.md`, `docs/designs/2026-12-01-ask-model-final-say.md`). Permission and trust screens, AskUserQuestion menus and failures are structural and never go to the model.
   - **A choice of actions (the user, 2026-11-21):** "do X, or I can do Y" is an ask, though it asks no question ("Commit and push them there, or I can copy them over as a patch."). It was the one labelled ask in the corpus the rules missed. An optional offer on its own ("I can fix them if you want", "tell me if you want X") is still not an ask. On the corpus the rules alone now catch all 23 asks and flag 11.8% of the 195 messages (11.3% before).
2. **The model** checks every agent text message, apart from very short ones (the builder sets the cut-off).
   - **Model:** Claude Haiku 5.5. The user chose the fast-model option. If accuracy turns out poor, Claude Opus 5.5 is the step up.
   - **Fallback to Haiku 4.5 (the user, 2026-11-21):** Haiku 5.5 isn't on every account yet (a 404 on Bedrock in us-west-2 for the account this Mac uses). When the provider says the model doesn't exist or the account can't use it (a 404, or a 400 or 403 about the model), the same call is made with Haiku 4.5 (`anthropic.claude-haiku-4-5` on Bedrock, without `effort`, which 4.5 refuses), and 4.5 is used from then on. Haiku 5.5 is tried again once every 24 hours, so the app moves up by itself when the account gets it. This is kept in memory only: each launch, and each new provider setup, starts on 5.5. Other errors are handled as before (point 5). The model in use is logged when it changes, and Settings → Model settings says "Using Claude Haiku 4.5 (5.5 isn't available on this account)." A local model or a gateway uses the one model it's given and never falls back. On the corpus, Haiku 4.5 after the rules caught all 23 asks (`docs/spikes/2026-11-21-local-model.md`).
   - **How it's called:** the Anthropic TypeScript SDK. On Bedrock that's the `AnthropicBedrockMantle` client from `@anthropic-ai/bedrock-sdk` with model `anthropic.claude-haiku-5-5`. It signs in one of two ways, and needs one (the user, 2026-11-23):
     - **A Bedrock API key**, saved in Settings. The client takes it as its `apiKey` and sends it as a bearer token, the role `AWS_BEARER_TOKEN_BEDROCK` plays for the AWS tools. A saved key is used before any profile.
     - **An AWS profile and region:** the ones Claude Code uses (the `env` block of its settings.json), else the ones in Settings. A profile alone is enough; the SDK reads its credentials on the first request.
     - With neither, ask detection is rules only, and Model settings says what to add. It always says which of the two is in use.
   - **What it returns:** structured output (`output_config.format`) with `is_ask`, `blocked` and `options`. It runs at low effort with a small `max_tokens`.
3. **Settings → Model settings** (the user, 2026-11-23; it was "Ask detection"): the provider, its credentials, and an off switch. The providers are a local model through Ollama, Amazon Bedrock, and an OpenAI-compatible gateway.
   - **OpenAI-compatible gateway** (it replaces the Anthropic-compatible gateway): a base URL (http or https only), a model name and an API key. The call goes to `{baseUrl}/chat/completions` with plain `fetch`, with the system prompt as the first message and the bearer key, if one is saved (a server on the Mac may need none). It asks for structured output with `response_format: { type: "json_schema" }`, and for no reasoning with `reasoning_effort: "none"` (a reasoning model answers at once, as Haiku does at low effort; checked live, Ollama's qwen3 otherwise thinks for minutes on a busy Mac). A server that refuses either (a 400 or 422) gets the call again without both, and from then on, and the classifier's lenient JSON reading (as for Ollama) takes the answer. A settings file that already says `gateway` keeps its URL, and needs a model name before the gateway is asked.
   - **API keys** (the Bedrock key and the gateway's) are kept with Electron's `safeStorage`, encrypted with a key in the macOS Keychain, in `secrets.json` in the data folder, owner-only. They are never in settings.json, never logged, and never sent back to the window: once saved it shows "Saved" with Replace and Clear.
   - **Coming soon**, listed but not selectable: an Anthropic subscription (sign in with claude.ai), the Anthropic API (a key), OpenAI, xAI Grok and Google Gemini. They have no client yet. A settings file that already says `anthropic` still reads cleanly, but means rules only, and Model settings says the Anthropic API is coming soon.
   - **Local model (the user, 2026-11-21):** Ollama's Anthropic-compatible API at `http://127.0.0.1:11434`. Nothing leaves the Mac.
     - **Choosing a model:** Settings has a model picker. It lists the models Ollama already has, and searches Hugging Face for GGUF models (the public `huggingface.co/api/models` search, no account). Choosing one pulls it through Ollama (`hf.co/<owner>/<repo>[:<quant>]`), showing progress, and makes it the model.
     - **Don't assume Ollama:** on first launch, and whenever no model is set up, the app shows a setup card. It checks in order and says what's missing: Ollama installed (link to ollama.com/download), Ollama running ("Open Ollama"), and a model pulled (the picker, with the recommended model first). Until then, ask detection is rules only, and the app says so. The app never installs Ollama itself.
     - **Defaults (the user, 2026-11-25):** with no `classifier.provider` in settings.json, the provider in force is the first available of: the local model, when Ollama is installed and answering (with no model yet, the setup card shows); the OpenAI-compatible gateway, when it has a URL and a model; Bedrock, when there's a saved key or an AWS profile; else off. Model settings lists them in that order and says "Chosen automatically: …" with why, with **Keep this choice** to write it. Any choice the user makes is written to settings.json and never replaced; Reset in All settings goes back to the automatic one. An existing settings file keeps its provider.
     - **Recommended model (the user, 2026-12-01):** picked by the Mac's memory: `qwen3.6:35b-a3b-q4_K_M` from 64 GB, `gemma4:26b-a4b` from 32 GB, else `qwen3`, from the bake-off (`docs/spikes/2026-11-25-local-model-bakeoff.md`). The picker lists it first with why ("Picked for 64 GB of memory: …"). It is only suggested: a model the user has set is never replaced.
4. **Privacy:** the text of agent messages is sent to that provider. The user's own messages and tool output are never sent.
5. **A local model is loaded ahead of time (the user, 2026-12-02):** at start, and whenever the model settings change, the app loads it in the background (90 s at most), and calls fall to the rules until it has loaded. Each call asks Ollama to keep it loaded for `classifier.keepAlive` (30m), never for good. A call that times out loads it again.
6. **If the model can't be reached** or returns an error, the rules' answer stands, and the app shows "Model settings: rules only". Nothing in the thread is held back while waiting for the model; an ask comes in when the model answers, a moment later.
7. **After the first-launch import** (Ruling 33), up to 200 recent agent messages the rules didn't flag go to the model, newest first, 2 at a time. If there's no model then (no local model set up yet, or a failed call), the check waits, and runs once the model is available later in the same run. A call that fails puts its message back and pauses the check again.

**An ask closes** when:
- The user answers it from the app or a notification. The app links the reply to that ask.
- The user types a message into the session's terminal after the ask. This closes **only the most recent open ask**, marked "answered in terminal", and one click reopens it. Older open asks stay open. *(My call: guessing wrong should leave an ask open, not close it.)*
- The user marks it handled.
- For reviews, the notes are sent. For machines, the machine reconnects.

The app records which message answered which ask, because transcripts don't record that.

A false alarm costs one click ("Mark handled"). A missed ask is the failure this app exists to prevent, so detection should lean towards flagging.

### 6.5 Sending replies

- **tmux:** paste the text as a bracketed paste (`tmux load-buffer` and `paste-buffer -p`), then press Enter, so multi-line text arrives as one message. Remote: the same commands over SSH.
- **herdr:** `herdr agent prompt`. Remote: over SSH, or `herdr --machine` if the machine is saved in herdr.
- **Check before typing.** Confirm the pane still runs this session's Claude process and shows Claude's main input box. For tmux, use `tmux capture-pane` and the pane's process. For herdr, use `herdr pane read` and `herdr agent get` / `pane process-info`.
  - A **busy** session counts as ready. Claude Code queues typed input while it works, and "went ahead" asks come from busy sessions. *(My call.)*
  - If Claude is showing a menu, such as a permission prompt, a question prompt or the trust prompt, don't type free text. The message isn't sent. It stays in the composer, or in the notification's reply, with the reason. *(My call.)* **Amended 2026-11-25:** when it was held before anything was typed, because a menu is up or Claude's input box isn't showing yet, it waits above the composer ("Not sent yet — will resend when Claude's input box is back (1 of 1)") and is resent on its own once the session's screen shows the empty input box, up to `send.autoResend` times (0–5, default 1), each through every check of a normal send. It never goes twice: a send that got as far as typing is never resent. Then it waits with "Still not sent — … Send again?" and a `not-sent` notification. Editing or deleting it, a newer reply to the same ask, the ask being answered another way, or the session being muted, removed or ended cancels it.
- **Answering a question prompt.** The terminal shows a question prompt as a menu, so its answer is a key press (the option's number, or arrows and Enter), not typed text. Quick answers for question prompts must send the right keys. This needs a short spike against a real session before it's built (see section 8).
- **Images** (the user, 2026-11-20). Images can be pasted or dropped into the composer, or picked with an attach button. They show as thumbnails above the text, each with a remove button. On Send:
  - each image is saved under `~/Library/Application Support/Switchboard/attachments/` as a PNG;
  - for a remote session it is first copied to `/tmp/switchboard-attachments/` on that machine, over the machine's SSH connection (`cat >` through the existing runner, nothing installed);
  - the message sent is the text, then each image's file path on its own line. Claude Code reads a pasted image path as an attached image. A spike confirms this against a real session before it's relied on; if it doesn't, the fallback is the same path with an explicit "Read this image: <path>" line.
- **The composer** (the user, 2026-11-20). It is a full-width multi-line box in the app's own font, with no resize handle. It grows with the text, including wrapped lines, up to about 8 lines, then scrolls. It shows "Enter to send, Shift+Enter for a new line, @ for an agent, / for a skill or command". When a session can't take replies, the box is not shown at all. A clear notice takes its place, saying why (not in tmux or herdr, or the machine is offline) with what to do: "Show in terminal" and "Copy resume command" (`cd <folder> && claude --resume <session id>`) for a session outside tmux or herdr, or "Sign in to AWS" / "Check again" for an offline machine.
- **Composer typeahead** (the user, 2026-12-08). As in Claude Code, `@` at the start of the message or after whitespace lists the session's agents (subagents), and `/` there lists its skills and slash commands.
  - Each row shows the name, where it comes from (user, project, or plugin and its name; for `/`, also skill or command) and the first line of its frontmatter `description`. The list filters as you type: names starting with the text first (a plugin's also by its part after `plugin:`), shortest first, then fuzzy matches, best first.
  - ↑/↓ move, Enter or Tab picks, Esc closes it until the caret leaves that word. Enter only sends while the list is shut. Picking an agent types `@agent-<name> ` (plugin agents `@agent-<plugin>:<name> `), the mention Claude Code resolves when the message is sent; picking a skill or command types `/<name> ` (plugin ones `/<plugin>:<name> `).
  - Accessibility: the box keeps its textbox role (a combobox can't be multi-line) with `aria-autocomplete="list"`, `aria-haspopup="listbox"` and `aria-controls` naming the list; the list is a `listbox` of `option` rows, and `aria-activedescendant` on the box names the chosen one. A status line says how many suggestions there are.
  - The names come from `~/.claude/agents/**/*.md`, `~/.claude/skills/*/SKILL.md` and `~/.claude/commands/**/*.md`; the same under the session folder's `.claude`; and the `agents`, `skills` and `commands` folders of each enabled plugin. A plugin is enabled when the `enabledPlugins` of `~/.claude/settings.json`, then the project's `.claude/settings.json` and `.claude/settings.local.json`, sets it true, and `~/.claude/plugins/installed_plugins.json` has a user install of it or a project install for this folder. Agents need a frontmatter `name`; a skill's name is its `name` or its folder; a command's is its path under `commands/`, `/` becoming `:`. When names clash, project beats user beats plugin.
  - Only frontmatter is read, and only `name` and `description` are used: one `sh` command prints each file's lines up to the closing `---`, and only the `"name@marketplace": true|false` pairs of the settings files. The same command runs locally and, for a remote session, on its machine over the existing SSH connection (`$CLAUDE_CONFIG_DIR` or `~/.claude` there). Main caches the list per machine and folder: 10 s locally, 2 min for a remote machine. The composer asks for it when it opens and again whenever a list opens; the old list is served while the new one is read, and an unreachable machine offers nothing new.
  - Claude Code's built-in commands (`/help`, `/compact`, ...) aren't listed: the CLI has no list of them to read, and a copied list would drift from the installed version.
- **Receipts.** Every sent message gets a receipt in the thread ("Typed into tmux pane claymore:1 at 09:18"). If the send fails, the message stays in the composer with the reason.

### 6.6 The app's store and retention

- The store keeps: machines, sessions, thread items (text only, with the transcript `uuid`), asks and their links to answers, to-dos, saved answers, Lavish reviews, file offsets and settings.
- Tool call details are not stored. They stay in Claude's transcripts.
- The retention setting defaults to 1 year (my call), based on last activity. Saved answers and to-dos are kept until the user deletes them.
- Separately, the app may suggest raising Claude's `cleanupPeriodDays`. It doesn't change Claude's settings itself.

### 6.7 Lavish reviews

- Reviews are listed by running `lavish-axi` locally, and over SSH on remotes. Polling is fine.
- **Matching a review to a session:** search transcripts for the session that ran `lavish-axi` on the review's file, and take the latest. The file's folder alone isn't enough, because of worktrees.
- **In the thread:** a review card where the agent opened the review. A review tab per review opens the review URL in an Electron web view. Remote reviews go through an SSH tunnel to that machine's Lavish port, and the tunnel's local port is the builder's call.
- **Notes nobody received:** for a review with queued notes but no listener, the app can collect the notes by acting as the listener (`lavish-axi poll`, with `--takeover` if it has to), then type them into the session as one message. This uses up the notes, which is fine, because their original listener is gone. The app asks the user before doing it.
- **Relaunching the session:** for a review whose session isn't running, run `claude <flags> --resume <session-uuid>` in a new tmux session in that session's folder. Then the notes can be sent to it.

### 6.8 Remote machines

- One SSH connection per machine, shared using ControlMaster and ControlPersist. Its control socket lives in `/tmp/switchboard-<uid>/ssh`, because a path inside "Application Support" is too long for macOS socket paths (104 bytes). It goes through the user's own `~/.ssh/config`, so SSM, users and keys work as they do in Terminal. The app never reads key files.
- The machine list comes from `~/.ssh/config`, leaving out git hosts. Settings let the user turn hosts on or off; `ftp.example.net` is off by default (my call).
- **States:**
  - **Signed out:** the SSH or SSM error says the AWS token or SSO session has expired.
  - **Unreachable:** a timeout, or the target isn't connected (for example, the instance is stopped).
  - **Connecting:** while reconnecting.

  The app retries with backoff. A signed-out machine becomes an ask.
- **Signing in again** (the user's rule: ask first). "Sign in to AWS" opens a confirmation with the exact command, `aws sso login --profile qa-dev`, and two choices:
  - **Run it:** the app runs it, and the browser sign-in opens.
  - **I'll run it myself:** the app copies the command.

  It never runs on its own.
- **The signed-out ask is actionable** (the user, 2026-11-20). Clicking it, or its "Sign in to AWS" button, opens that confirmation. It also has an **"I've signed in"** button for when they signed in another way. That button checks the machine at once, and if it now connects, the ask closes and the session list refreshes. If it's still signed out, it says so in the ask.
- **Remote sessions** work like local ones: list sessions, read transcripts, send to panes, start sessions, run `lavish-axi`. Everything goes over the shared connection.

### 6.9 Notifications (the app's own panels)

- **How they're shown:** the app's own floating panels, not macOS notifications. They sit bottom-right on the main display and stack, newest on top, like `notify.sh` today.
  - They don't take focus, and they show on every Space and over full-screen apps. In Electron: a frameless, transparent window of type `panel`, always on top, visible on all workspaces.
  - Each panel shows the session, what happened, up to two quick answers, Reply (which focuses the panel so you can type), Open (the ask in the app), and Show in terminal (focus the session's terminal, as `notify.sh`'s click does).
  - The prototype draws them top-right inside its mock window. The real app puts them bottom-right.
- **Show in terminal opens a live session (2026-11-23):** "If the session is live, open a tmux/herdr terminal session (first in iTerm; if iTerm isn't available then Terminal)." One command everywhere the button shows:
  - A tmux client is attached to the pane's session (or, for herdr on this Mac, a hook named its terminal app): focus that app, window and pane, as before.
  - Otherwise, a live session (not ended, in tmux or herdr) gets a new window that attaches to it: `tmux attach-session -t =<session> \; select-window -t <pane> \; select-pane -t <pane>` with the app's tmux socket arguments, or `herdr agent attach <pane>`; on a remote machine, the same inside `ssh -t <host>` with the app's shared connection options (no BatchMode, so ssh may ask). Every word is shell-quoted, and the line goes to AppleScript as an argument, never into the script text.
  - The window opens in iTerm when it's installed, then Ghostty (asked about 2026-11-23: "iTerm, Ghosty, or Terminal"), else Terminal; the `terminal.app` setting (`auto`, `iterm`, `ghostty`, `terminal`; default `auto`) picks one. Installed means the app is in /Applications or ~/Applications.
  - Ghostty uses its AppleScript dictionary (Ghostty 1.3 and later): `new window with configuration` a surface configuration whose `initial input` is the line and a newline, so the line is typed into the login shell like iTerm's `write text` and Terminal's `do script`.
  - An ended session, or one outside tmux and herdr, focuses only what the hook saw, as before.
- **Sounds:** the same macOS system sounds as now: Sosumi for blocked asks and failures, Glass for updates and finished turns. A mute switch in the menu bar item turns sounds off, replacing `notify.sh beep off`.
- **How long they stay:** blocked asks and failures stay until the user acts or dismisses them. Everything else closes after about 9 seconds with a countdown bar; finished turns close after 15 seconds, as now. The menu bar count still holds everything.
  - **Minimize (the user, 2026-11-21):** a panel that stays has a minimize button next to ×. Minimized, it shrinks to one line in the stack: the session name, what happened, and the ask's clock. It is not closed, and the ask stays open. Clicking the line expands it again. A new panel for the same ask replaces it, expanded.
  - **The deck (the user, 2026-12-02):** "Notifications should continue as they are but after a minute, the notification should stack with other notifications at the bottom right." Then, with screenshots of panels in a tall column of full cards: they should "stack like cards like the notification center does", macOS Notification Center's grouped stack. A panel that stays opens where it always has. After `notify.stackAfterSec` (default 60; 0 stacks it at once) it joins the deck at the bottom-right of the primary display's work area, with newer panels above it.
    - Shut, the deck shows its newest card in full (quick answers, Reply, Open, Show in terminal). The edges of up to two cards behind it peek out under it, 9 px each, inset 10 px and then 20 px on both sides and dimmer, and its header has a "+N" for the cards behind it. Those cards are hidden, not closed: their asks stay open, and a half-typed reply keeps.
    - Clicking the deck (its top card, its edges or "+N"; not its buttons, reply box or links) opens it into the column: every card, newest on top, with Show less above it to shut it again. A deck of one is just its card.
    - Dismissing the top card, or answering it, brings the next one forward. A reminder for a stacked ask brings its card to the top of the deck, with its sound.
    - Nothing moves from under the pointer: a panel due to join waits while the pointer is over it or over the deck, or while one of the deck's cards is being answered or replied to; a reminder's card waits the same way. A panel being answered or replied to (or showing that its answer wasn't sent) never joins. Shutting the deck with a card in it being answered puts that card on top.
    - How it's built: each card stays its own window, so nothing about a card changes when it moves; the top card's page draws the edges under its card, and the newest card's page draws Show less above it in the open deck. One window per card, so the deck never has windows overlapping each other's cards.
    - Moves aren't animated: macOS's animated window move blocks until it ends, one window at a time. The deck follows the work area when a display is added or removed or the Dock moves. Quiet hours open no panels, so nothing new joins it.
  - **The header (the user, 2026-12-02):** laid out as a macOS notification: the real app icon (build/icon-small.svg, drawn for small sizes) at a fixed 32 px, inset by the card's padding, its top on the app-name line; "Switchboard", the time and the title in their own column, 10 px to its right.
  - **Hover pauses (the user, 2026-11-21):** while the pointer is over a panel that closes by itself, its countdown pauses (the bar stops too). It resumes from where it stopped when the pointer leaves. This works without the panel having focus.
  - **Pause closing (the user, 2026-12-03):** a panel that closes by itself has a pause button in its header, before the bell. Pressed, its countdown and bar stop until it's pressed again (Resume closing, a play icon), wherever the pointer is; it never closes or stacks meanwhile, as with a held panel. Resumed, it runs on with what was left once the pointer is off it.
- **Event types and defaults** (from the prototype's settings screen):

  | Event | Default |
  |---|---|
  | Blocked on you | panel and sound |
  | Asked and went ahead | panel |
  | Update you asked for arrived, and you've moved on | panel |
  | Reminder | panel, every 30 minutes, up to 3 times |
  | Agent or workflow failed | panel and sound; stage 5 adds workflow failures |
  | Machine problem | panel |
  | Session finished its turn | badge only; this replaces the Stop panels |

  Each type can be set to panel and sound, panel, badge only, or off. A muted session is badge only. Quiet hours make everything badge only.
- **macOS Focus** doesn't apply to the app's own panels. "Follow macOS Focus" stays in the design only if the builder finds a dependable way to read whether Focus is on (see risk 3). Otherwise it's dropped, and quiet hours remain.
- **Detecting an update you asked for:** the user sent a message that asks for status ("update", "status", "where are you" and similar), and the next agent text reply arrives while they aren't looking at that session's thread. My call; easy to tune.
- **Installing Switchboard as a Claude Code hook** (approved by the user; made generic 2026-11-25), on Settings → Claude Code hook:
  - On first run, the app shows the planned change to `~/.claude/settings.json`, then makes it once they confirm, keeping a backup. It adds the app's own small hook command for the Stop and Notification events, and leaves every other hook as it is.
  - **Other notification hooks:** the screen also lists hooks in the Claude settings files the app knows (the user's, and each known project's `.claude/settings.json` and `.claude/settings.local.json`; managed files are read only) that look like notification scripts. The match is narrow, and the screen says what matched: a script named for notifying (`notify.sh`, `claude-notify`), `terminal-notifier`, `osascript … display notification`, `notify-send`, `alerter`, `ntfy`, Pushover, `afplay` or `say`. The word "notification" alone doesn't count, as hooks on that event pass it. Each has **Replace with Switchboard** (it goes, and Switchboard's hook is made sure of in the user's file; in that file, in the same write), **Remove** and **Keep** (hidden until the screen is opened again). Nothing changes without a click; each change backs the file up first and shows a receipt with the backup's path.
  - The hook passes each event to the running app, for example over a local socket. The event carries the session ID, the hook event name, its message, the environment variables that locate the terminal (`TMUX_PANE`, `ITERM_SESSION_ID`, `__CFBundleIdentifier`) and the controlling tty.
  - It skips headless runs, and it exits at once and silently if the app isn't running. Asks in transcripts are still caught when the app starts, and prompts on screen are found again.
  - A script a hook ran is never deleted; only the hook entry goes.

### 6.10 Starting sessions

As in the prototype's New session form:
- machine;
- folder, with a browser of the machine's folders;
- session name, made into a slug from the folder name;
- optional first message;
- tmux or herdr;
- **Settings** (the user, 2026-11-21: "When launching a new local Mac session, allow me to select which settings file to use in ~/.claude/"), on This Mac only; for a remote machine the field is hidden. "Default (settings.json)" passes no flag. The other choices are the other `~/.claude/settings*.json` files by name, sorted, leaving out settings.local.json and backups. Main lists the names and never reads the files. A chosen file adds `--settings '<absolute path>'` after the three flags, for tmux and herdr. Claude Code's help says `--settings <file-or-json>` is a "Settings file or JSON string to load more settings from", so the file layers on top of `~/.claude/settings.json` rather than replacing it, and the form says so. The last choice is remembered as `launch.settingsFile` in Switchboard's own settings.json (spec 5.4 of the commands spec). If that file has gone, the form falls back to the default and shows a note;
- a live preview of the exact command, with the three flags.

Commands are built with proper shell quoting. A leading `~` is left unquoted so it expands. Remote commands are wrapped as `ssh <host> "<command>"`. If Claude shows its "trust this folder?" prompt, which never reaches the transcript, the app spots it with `tmux capture-pane` and shows it as a blocked ask with Yes and No.

### 6.11 UI

Port the prototype, with the Switchboard logo in the title bar: the jack-and-cable mark (`build/logo-mark.svg`) at 18 px, then the name and the version.

**Light and dark mode** (the user, 2026-11-20). The app follows the macOS appearance setting, switching live when it changes. This covers the main window, the floating panels, dialogs and the tray menu. Dark mode uses a dark palette with the same meaning for every colour: the amber-to-red waiting clock, teal for actions and receipts, and red for problems. Text contrast stays at WCAG AA or better in both modes. In dark mode the Switchboard mark uses the dark palette's teal and amber, and its empty jacks keep a ring light enough to read. Lavish review pages show as they are: the app doesn't restyle other people's pages. Colour palettes, and a light or dark mode chosen in the app rather than the system's, are in `docs/specs/2026-11-23-color-palettes-design.md`. Version 1 includes prototype markers 1–20 and 26–28. Markers 21–25 (workflows and agents) are hidden until stage 5. Everything else, including the waiting clock, the to-do icon, pinned asks, receipts, read-only states and the notification settings screen, behaves as the prototype and its annotations describe.

**Removing agents (the user, 2026-11-21).** Removing an agent only hides it in Switchboard. Its files under `~/.claude/` are never touched, and its stored thread is kept.
- **Swipe:** swiping left on an agent row in a machine group (This Mac, and remote machines the same way) reveals a trash button at the row's right edge.
  - This works with a two-finger trackpad swipe (horizontal wheel) and with a mouse drag.
  - Swiping right, pressing Escape or clicking elsewhere hides the button again. Clicking it removes the agent at once, with no confirmation.
- **From the open agent:** a trash button sits in the header at the top right, next to the mute bell.
  - Clicking it asks first: "Remove <name> from Switchboard? Its files in ~/.claude stay." It has Remove and Cancel buttons; Enter, or the Delete or Backspace key, confirms, and Escape cancels.
  - After removing, the window shows the next agent, or the empty state.
- **Trash:** removed agents move to a Trash section at the bottom of the sidebar, collapsed by default and showing a count. Each row there has Restore.
  - The agent's open asks close as handled. Its to-dos and saved answers stay.
- **Undo:** for 30 seconds after a removal, ⌘Z restores the most recent one, unless focus is in a text field (input, textarea, or contenteditable), where ⌘Z stays the field's own undo. A small "Removed <name> — ⌘Z to undo" note shows for those 30 seconds.
- **It comes back by itself** if a new ask arrives from a removed agent. A missed ask is the failure this app exists to prevent, so the ask shows as usual. New messages without an ask leave it in Trash.
- **Storage:** stored in the app's database (`sessions.trashed_at`), so it survives restarts.

**Archiving agents (the user, 2026-12-08).** Archive hides an agent the way Remove does, until anything happens; then it comes back by itself.
- **Where:** an archive-box button sits beside the header trash button ("Archive — returns when it's active again"). The agent menu has Archive next to Remove from Switchboard, and a swiped sidebar row shows an archive button beside its trash button. Archive acts at once, with no confirmation and no undo note. After archiving the open agent, the window shows the next agent, or the empty state.
- **Archived:** archived agents leave their machine group (and the palette's agent list) for an Archived section above Trash. It's collapsed by default and shows a count. Each row there has Restore.
- **It comes back** as soon as any of these happens: a new message is read (its last activity moves), its process restarts (a new pid, or it's back after ending), it goes busy, or a new ask arrives.
- **Nothing is suppressed:** unlike Remove, archiving leaves its open asks open, and its notifications and panels show as for any live agent, while archived and after.
- **Remove wins:** removing an archived agent puts it in Trash, and activity doesn't bring it out of there. Only an ask or Restore does, as for any removed agent. Restore clears both flags.
- **Storage:** `sessions.archived_at` (migration 8), so it survives restarts.

### 6.12 Updates (the user, 2026-11-21)

There's no Apple Developer ID, so Electron's built-in updater (Squirrel.Mac needs a signed app) can't be used. The app updates itself from the public repo's GitHub releases over plain HTTPS, with no login and no token (the user, 2026-12-02; until then the repo was private and updates went through the user's `gh` login).

- **Who gets updates:** anyone. The repo is public, so nothing needs signing in or installing.
- **Installer:** each release has a DMG (`Switchboard-<version>-arm64.dmg`, the app plus an Applications link) for first installs, and the zip the updater uses.
- **Intel Macs (the user, 2026-12-02):** from the first release with Intel builds, each release also has `Switchboard-<version>-x64.dmg` and `-x64.zip`. There's no universal build: it would double the download for everyone to save picking a file. `Switchboard-<version>-arm64.zip` keeps its name and meaning for good, since every copy from 0.1 downloads it with `--pattern Switchboard-*-arm64.zip`. A copy updates to the zip for the arch it runs as; the Intel build under Rosetta takes the arm64 one.
- **Signing:** none for now. The README and release notes explain the first open: System Settings → Privacy & Security → Open Anyway. The release script has a signing and notarization step that runs only when a Developer ID identity and notary credentials are configured.
- **Releases:** `npm run release [patch|minor|major]`.
  - It requires a clean tree on `main`, then runs the typecheck and unit tests.
  - It bumps the version (a commit and a `v<version>` tag), builds and packs the app, and zips it as `Switchboard-<version>-arm64.zip`, and builds the DMG.
  - It pushes `main` and the tag, then creates the GitHub release with the zip and the DMG using `gh release create`.
- **Checking:** the packaged app checks 1 minute after start, then every 6 hours, and from "Check for updates" in the menu bar item.
  - It reads `https://api.github.com/repos/<the repo in package.json>/releases/latest`, unauthenticated: GitHub allows 60 such requests an hour, and a check is every 6 hours.
  - A newer version than the running one is downloaded from its zip's `browser_download_url` (the zip for the arch it runs as) and unpacked into the data folder. gh isn't used: it would only be a fallback for a public download, and it was the main way updates failed.
  - It is checked before it's offered: the bundle ID must be `com.switchboard.app` and the version must match the tag.
  - If GitHub can't be reached, its rate limit is reached, or the download fails, the check fails quietly, and Settings shows why.
  - The dev build (`electron .`) never checks.
- **Asking:** a downloaded update is offered as "Switchboard X is ready", with **Restart now**, **Install when I quit** and **Later**. The offer shows in the sidebar and the menu bar item.
  - "Later" offers it again at the next check.
  - "Install when I quit" swaps the app in when Switchboard quits, and doesn't reopen it.
- **Installing:** a small detached script waits for the app to exit, then:
  1. moves the current bundle aside, to `updates/previous.app` in the data folder;
  2. copies the new bundle into the same place (usually `/Applications/Switchboard.app`);
  3. reopens it for "Restart now".

  If the copy fails, it puts the previous bundle back.

### 6.13 Summarize (the user, 2026-12-08)

The thread header has a **Summarize** button just before the Ask for status icon, which stays right before the bell (ask-for-status spec 5.1). It is also in the palette (`agent.summarize`, "Agent: Summarize Thread") and the sidebar's agent menu ("Summarize thread"). All of them open the agent's thread with its summary panel.

- **Model:** the one ask detection uses (`classifier.provider`, auto-picked when unset, with its model, region, profile, saved key and keepAlive), through the same clients (`asks/classifier.ts`'s `generate`). `summary.model`, when set, is asked in its place. Empty means the classifier's own model, or Haiku 5.5 on Bedrock (Haiku 4.5 when the account doesn't have 5.5).
- **Input:** the user and agent messages and the tool-name lines (never tool output), oldest first. They are kept from the newest end until a per-provider budget runs out: about 10k characters for Ollama, 40k for a gateway and 120k for Bedrock. One message is cut at 2,000 characters. The prompt says how many older messages were left out.
- **Output:** short plain-English markdown under **Doing**, **Done**, **Blocked or waiting on you** and **Next steps**. It shows in a dismissable panel at the top of the pinned area (inside `.pins`, since the thread pane's grid rows are positional), rendered through `markdown.ts`. Its header line has "Summarized HH:MM, N messages", "M older messages left out" when any were, "K new messages since" once more arrive, and the **Copy** and **Refresh** buttons; only the summary's text scrolls, in a panel at most 240 px (30% of the window) high. The pinned asks under it never shrink: `.pins` isn't a scroll box, the panel, the status card and a long ask's message (120 px) scroll inside, so an ask's question and buttons always show, two or more asks scroll as a list, and the messages get what's left.
- **Running:** the call runs in main (`summarize` IPC). While it runs, the button shows a spinner and a second click waits for the same run. The time limit is 120 s for Ollama, since a cold model has to load first, and 60 s for the others.
- **Can't summarize:** with no provider, Ollama not installed or not running, no model chosen, or a gateway without a URL and model, the button stays dimmed and its tooltip says why. A click shows the reason in the panel with a **Model settings** button. A failed call shows one line in the panel: "Ollama isn't running", "The model took longer than 60 s…", "The model X isn't available…", or the error's first line.
- **Cache:** main keeps the last summary per session in memory, never on disk. Clicking again shows it with its "new since" count, and Refresh makes a new one.
- **Privacy:** the transcript goes to the configured provider and nowhere else. Nothing of the transcript or the summary is logged.
- **Tests:** `tests/unit/summary.test.ts` covers the prompt, the trimming, provider selection and the cache, with a stub model. `tests/e2e/summary.spec.ts` runs FakeCore with a fake model. `tests/integration/summary-ollama.int.test.ts` runs a real Ollama in a container (qwen3:0.6b).

## 7. Testing

- **Unit tests:**
  - transcript parser, against fixtures copied from real transcripts with content scrubbed;
  - ask detection and blocked vs. went ahead;
  - command builders, especially quoting for tmux, herdr and SSH;
  - slugs;
  - matching reviews to sessions;
  - retention.
- **Integration tests with Testcontainers:** a container with an SSH server, tmux, and a stand-in `claude` script. The script writes transcript lines and records what's typed into its pane. Tests cover:
  - finding sessions over SSH;
  - reading new transcript lines and catching up after a dropped connection;
  - a send round trip, including multi-line text;
  - the check before typing;
  - starting a session remotely;
  - the unreachable state.
  
  The real `claude` and `lavish-axi` can't run in a container without accounts, so both are stand-ins there (the builder confirms whether `lavish-axi` can run in a container). This is the one place mocks are used, for that reason.
- **App tests:** Playwright's Electron support for the main UI flows the prototype shows.
- **Smoke test by hand:** before release, against the user's real sessions and one EC2 machine.

## 8. Risks to check early

1. **Answering a question prompt with keys.** How Claude's terminal UI takes an option choice, and how to tell from the screen that it's showing one. Spike against a real session.
2. **Seeing whether Claude is at its input prompt** from `tmux capture-pane` output. This is what keeps text out of the wrong place.
3. **The floating panels:**
   - A window that doesn't take focus but can still take typing once Reply is clicked.
   - Showing on every Space and over full-screen apps.
   - Whether macOS Focus state can be read at all.
4. **`lavish-axi poll --takeover`** to collect unsent notes. Confirm it returns the queued notes as expected.

## 9. Decisions from the user (2026-11-19)

1. **Spotting asks:** both rules and a model (6.4.1).
2. **No Apple Developer ID.** It's a locally installed app only, so notifications are the app's own panels (6.9).
3. **Blocked vs. went ahead:** yes, and "waiting" wording counts as blocked (6.4).
4. **AWS sign-in:** always ask first, either to run the command or to have the user run it (6.8).
5. **Notification scripts:** the app's own hook and panels take over; other notification hooks are offered for replacing or removing (4, 6.9).
6. **The `claude` shell function:** in place, in `~/.dotfiles/.autoload/.functions` (4).
7. **Name:** Switchboard (the user, 2026-11-19). The app, window, data folder (`~/Library/Application Support/Switchboard/`), hook and test settings all use it. The doc and plan file names keep their original `agent-inbox` names.
8. **Local model:** a local model through Ollama, any GGUF model from Hugging Face. New installs are walked through setting up Ollama and a model; a recommended model is chosen by scoring against Haiku (the user, 2026-11-21; 6.4.1).
9. **Updates:** the app's own updater, using GitHub releases (over HTTPS since the repo went public, 2026-12-02; `gh` before). It asks first, offering restart now or install on quit, and releases come from a local `npm run release` with a DMG installer. Signing and notarization are left ready for a future Developer ID (the user, 2026-11-21; 6.12).
10. **Panels:** panels that stay can be minimized, and hovering pauses the countdown of panels that close by themselves (the user, 2026-11-21; 6.9).
11. **Used by others:** no personal names, hosts, AWS profiles or paths in the code or fixtures. Machine settings (which hosts, which AWS profile) come from each user's own `~/.ssh/config` (the user, 2026-11-21; 6.8).
12. **Sidebar:** sections collapse from their headers, a bar divides them, and an icon marks each agent as local (laptop) or remote (globe) (the user, 2026-11-21; 6.11).
13. **Removing agents:** swipe left or use the header trash button to hide an agent in a Trash section; ⌘Z undoes it for 30 s; no files are touched (the user, 2026-11-21; 6.11). **Archive** hides it the same way until anything happens, with nothing suppressed (the user, 2026-12-08; 6.11).

## 10. Left to the builder

- How the renderer is structured: plain TypeScript render functions like the prototype, or a small framework.
- The IPC shape and the database schema details.
- Polling intervals, backoff timings, and the local port used for remote Lavish tunnels.
- Packaging and local code signing.
- How the app detects "the app is running" for `notify.sh`, for example a pid file or a socket.
- Copy, beyond what the prototype already uses.
