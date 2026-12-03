# Installing Switchboard

There is no .pkg file. The file you download is the **.dmg**: `Switchboard-<version>-arm64.dmg` for a Mac with
Apple silicon, or `Switchboard-<version>-x64.dmg` for an Intel Mac.

## What you need

- A Mac with Apple silicon (M1 or newer) or an Intel Mac. To check which you have, open the Apple menu >
  **About This Mac**: **Chip** says Apple M1 (or newer), and **Processor** says Intel.
- Claude Code, installed and working.
- Optional: tmux or herdr. To reply to a session from Switchboard, that Claude Code session must be running inside
  tmux or herdr. Sessions started anywhere else still show up, but you can only read them. Setup can install
  either one for you (step 4).

## 1. Download

Anyone can download Switchboard. You don't need a GitHub account or the GitHub command-line tool for this.

1. Open the newest release: [https://github.com/wpsmith/switchboard/releases/latest](https://github.com/wpsmith/switchboard/releases/latest).
2. Under **Assets**, click the DMG for your Mac to download it:
   - Apple silicon: `Switchboard-<version>-arm64.dmg` (for example `Switchboard-0.78.0-arm64.dmg`)
   - Intel: `Switchboard-<version>-x64.dmg`. Releases from before Intel builds began don't have one.

   You don't need the `.zip` files; those are for the updater. If you pick the Intel one on Apple silicon, it still
   runs (through Rosetta), and its first update moves it to the Apple silicon build.

## 2. Install

1. Open the downloaded `.dmg` file.
2. Drag **Switchboard** onto the **Applications** folder in the same window.
3. Eject the disk: in Finder's sidebar, click the eject button next to **Switchboard**.

## 3. Open it the first time

Switchboard isn't signed with an Apple Developer ID, so macOS blocks it the first time. You only do this once.

1. Open **Switchboard** from your Applications folder.
2. macOS says it can't check the app. Click **Done**.
3. Open **System Settings**, then **Privacy & Security**.
4. Scroll down. Next to the message about Switchboard, click **Open Anyway**, then confirm.

If macOS instead says Switchboard **"is damaged and can't be opened"**, open **Terminal** and run:

```sh
xattr -dr com.apple.quarantine /Applications/Switchboard.app
```

Then open Switchboard again.

## 4. First run

Switchboard lives in the menu bar and in its own window. On the first run:

- **Setup.** The window opens on **Setup**, a list of what Switchboard needs on this Mac. Each item has a tick
  when it's ready, and at most one button. Nothing installs until you click it, and each item says what it will
  download, how it's checked, and where it goes. Work down the list:
  1. **Claude Code.** Switchboard never installs Claude Code. If it's missing, click the link to Anthropic's
     install page, install it, then click **Re-check**.
  2. **Switchboard hook.** Click **Install the hook**. It shows the change it will make to your
     `~/.claude/settings.json` and keeps a backup of the file. Without it, Switchboard can't tell when a session
     stops or needs you. **Review your other notification hooks** opens **Claude Code hook**, which lists other
     notification hooks you may have, so you aren't told twice. Each has **Replace with Switchboard**, **Remove**
     and **Keep**. Once the hook is in, that screen also has **Remove the hook**.
  3. **tmux** or **herdr**: one is enough. Click **Install**.
  4. **GitHub CLI (gh)** and **GitHub sign-in**: these are for updates (see Updates below).
  5. **Ollama** and **Ollama model** (optional): see Asking questions below.
  6. **AWS CLI** and **AWS sign-in** (optional): for remote machines reached through AWS SSM, and Bedrock. The AWS
     CLI installs for you only, in `~/.local/share/aws-cli`. The sign-in item shows when a machine or Bedrock uses
     an AWS profile; **Set up** opens Terminal to create a profile that doesn't exist yet.

  If no folder on your PATH can take new commands, a **Command folder** item comes first. Click
  **Add ~/.local/bin**: it adds one line to your shell's startup file (`~/.zshrc` for zsh, `~/.bash_profile` or the
  one you already have for bash, a file of its own for fish), shows you the line and the file first, and keeps a
  backup. Open a new Terminal window afterwards.
  Click **Not now** to close Setup. It's always in **Settings** (Command-comma) > **Setup**.
- **The `switchboard` command.** Switchboard adds a `switchboard` command for Terminal and tells you where it put
  it, with an **Undo** button. It never replaces a command you already have.
- **Asking questions (optional).** Switchboard can use a local model with Ollama to spot when an agent is asking
  you something. It runs on your Mac, and nothing leaves it. Setup's **Ollama** and **Ollama model** items install
  both. After Setup, a card offers the same, or another provider; click **Not now** to hide it. It's in
  **Settings** > **Model settings** any time.
- **Remote machines (optional).** Switchboard also watches Claude Code on the machines in your `~/.ssh/config`
  (it leaves out git hosts like GitHub). To stop it connecting to one, untick it under
  **Settings** > **Notifications** > **Machines**.

## Updates

Switchboard checks for new versions by itself and offers **Restart now**, **Install when I quit** or **Later**.
Updates install themselves.

Until the next version, the updater still downloads through the GitHub command-line tool, gh. Setup installs gh
for you. Do this once:

1. Open **Settings** (Command-comma) > **Setup**.
2. Next to **GitHub CLI (gh)**, click **Install**.
3. Next to **GitHub sign-in**, click **Sign in**. A code shows in the row. Click **Copy code**, then
   **Open GitHub**, paste the code on the page that opens, and approve.

If you'd rather use your own gh, install it and run `gh auth login` in Terminal; Setup sees it either way.
Without gh, install each new version by downloading the new `.dmg` and repeating steps 1 and 2. You can check by
hand from the menu bar icon: **Check for updates**.

Setup also looks for newer versions of the tools on its list. A dot on the **Settings** gear means some are waiting:
open **Setup** and click **Update** on each. Nothing updates by itself, and Setup only updates copies it
installed. For your own copies, it says how to update them.

## Uninstall

1. Remove the hook: open **Settings** > **Claude Code hook**, click **Remove the hook**, then **Yes, remove it**.
   This takes Switchboard's entries out of `~/.claude/settings.json` and leaves your other hooks as they are. A
   backup of the file goes in Switchboard's data folder.
2. Remove the `switchboard` command: click the menu bar icon, then **Uninstall the switchboard command**.
3. Quit Switchboard: click the menu bar icon, then **Quit**.
4. Drag **Switchboard** from Applications to the Trash.
5. In Finder, choose **Go** > **Go to Folder**, enter `~/Library/Application Support/Switchboard`, and move that
   folder to the Trash. It holds Switchboard's settings, history, and backups.

If you skipped step 1, remove the hook by hand: open `~/.claude/settings.json` in a text editor. Under `"hooks"`, in
`"Stop"` and in `"Notification"`, delete each entry whose `"command"` contains `switchboard-hook.js`. Leave your
other hooks as they are.

The tools Setup installed stay where it put them: `tmux`, `herdr` and `gh` in `~/.local/bin`, and `Ollama.app` in
Applications. Delete them if you don't need them. If Setup added a line to your shell's startup file
(`~/.zshrc`, `~/.bash_profile`, `~/.bash_login` or `~/.profile`), it ends with `# added by Switchboard`; you can
delete that line too. For fish, delete `~/.config/fish/conf.d/switchboard.fish`.

If you skipped step 2, the command is a link named `switchboard` in one of `/opt/homebrew/bin`, `/usr/local/bin`,
`~/.local/bin` or `~/bin`: the first one that's on your PATH and that you can write to. You can delete that link. If you gave it a short name, delete that link too.

## Troubleshooting

- **macOS says Switchboard "is damaged".** Run the `xattr` command from step 3, then open it again.
- **Nothing shows up when my sessions stop or need me.** The hook isn't installed. Open **Settings** > **Setup**
  and click **Install the hook**, then start a new Claude Code session.
- **I can read a session but can't reply.** That session isn't running in tmux or herdr. Start Claude Code inside
  one of them.
- **Updates fail.** Until the next version, automatic updates need gh installed and signed in. Open **Settings** >
  **Setup**: the **GitHub CLI (gh)** and **GitHub sign-in** items say what's missing. The sidebar also shows a line
  that says why the last check failed. You can always download the newest `.dmg` instead.
- **A remote machine or ask detection says the AWS sign-in expired.** Click **Sign in to AWS** on the machine's
  ask, or in **Settings** > **Model settings** for Bedrock. Your browser opens; finish signing in there. One sign-in
  reconnects every machine on the same SSO session.
- **A Setup item shows an error.** It says what went wrong, and nothing was installed. Click **Try again**. If it
  says a file is in the way, Setup didn't put that file there and won't replace it.
