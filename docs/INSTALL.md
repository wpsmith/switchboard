# Installing Switchboard

There is no .pkg file. The file you download is the **.dmg**: `Switchboard-<version>-arm64.dmg` for a Mac with
Apple silicon, or `Switchboard-<version>-x64.dmg` for an Intel Mac.

## What you need

- A Mac with Apple silicon (M1 or newer) or an Intel Mac. To check which you have, open the Apple menu >
  **About This Mac**: **Chip** says Apple M1 (or newer), and **Processor** says Intel.
- Claude Code, installed and working.
- Access to the Switchboard repository on GitHub. It is private, so ask the owner to add you as a collaborator,
  then accept the email invitation.
- Optional: tmux or herdr. To reply to a session from Switchboard, that Claude Code session must be running inside
  tmux or herdr. Sessions started anywhere else still show up, but you can only read them.

## 1. Download

1. Go to the Switchboard repository on GitHub and click **Releases**.
2. On the newest release, open **Assets**.
3. Click the DMG for your Mac to download it:
   - Apple silicon: `Switchboard-<version>-arm64.dmg` (for example `Switchboard-0.85.0-arm64.dmg`)
   - Intel: `Switchboard-<version>-x64.dmg` (for example `Switchboard-0.85.0-x64.dmg`). Intel builds start at 0.85.0.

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

- **Claude Code hook.** The window opens on **Claude Code hook**. It shows the change it will make to your
  `~/.claude/settings.json` and keeps a backup of the file. Click **Install the hook**. Without it, Switchboard
  can't tell when a session stops or needs you. If you click **Not now**, you can do it later in
  **Settings** (Command-comma) > **Claude Code hook**. The same screen lists other notification hooks you may have,
  so you aren't told twice. Each has **Replace with Switchboard**, **Remove** and **Keep**. Once the hook is in,
  the screen also has **Remove the hook**.
- **The `switchboard` command.** Switchboard adds a `switchboard` command for Terminal and tells you where it put
  it, with an **Undo** button. It never replaces a command you already have.
- **Asking questions (optional).** A card offers to set up a local model with Ollama. Switchboard uses it to spot
  when an agent is asking you something. It runs on your Mac, and nothing leaves it. You can set it up, choose
  another provider, or click **Not now**. It's in **Settings** > **Model settings** any time.
- **Remote machines (optional).** Switchboard also watches Claude Code on the machines in your `~/.ssh/config`
  (it leaves out git hosts like GitHub). To stop it connecting to one, untick it under
  **Settings** > **Notifications** > **Machines**.

## Updates

Switchboard checks for new versions by itself and offers **Restart now**, **Install when I quit** or **Later**.
Because the repository is private, it uses the GitHub command-line tool to download them. Set this up once in
Terminal:

```sh
brew install gh
gh auth login
```

You also need your collaborator access to the repository. Without these, updates don't install by themselves, and
you install each new version by downloading the new `.dmg` and repeating steps 1 and 2. You can check by hand from
the menu bar icon: **Check for updates**.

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

If you skipped step 2, the command is a link named `switchboard` in one of `/opt/homebrew/bin`, `/usr/local/bin`,
`~/.local/bin` or `~/bin`: the first one that's on your PATH and that you can write to. You can delete that link. If you gave it a short name, delete that link too.

## Troubleshooting

- **The release page says "404" or I can't see Assets.** You don't have access yet. Ask the owner to add you as a
  collaborator, and accept the invitation email.
- **macOS says Switchboard "is damaged".** Run the `xattr` command from step 3, then open it again.
- **Nothing shows up when my sessions stop or need me.** The hook isn't installed. Open **Settings** >
  **Claude Code hook** and click **Install the hook**, then start a new Claude Code session.
- **I can read a session but can't reply.** That session isn't running in tmux or herdr. Start Claude Code inside
  one of them.
- **Updates fail.** Check that `gh` is installed and signed in: run `gh auth status` in Terminal. The sidebar
  shows a line that says why the last check failed.
