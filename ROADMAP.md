# Roadmap

Where Switchboard is today, and where it's going. There are no dates or version numbers here: plans change, and an
item can move, shrink or be dropped. Items are listed as **works today**, **listed, not built** (you can see it in
the app, but it's disabled) or **planned**.

## Where it is today

**Coding agents.** Claude Code only.

- Sessions on this Mac, and on the machines in your `~/.ssh/config` over SSH, with nothing installed on them.
- Every Claude Code session shows up and can be read. To answer or reply from Switchboard, the session must be
  running inside tmux or herdr.
- A Claude Code hook in `~/.claude/settings.json` tells Switchboard when a session stops or needs you.
- Ask detection finds the questions and menus an agent is waiting on. It uses rules first, and a model when one is
  set up.
- The Claude settings editor opens Claude Code, Claude Desktop and Switchboard's own settings files, on this Mac.
  Its permission insights use a local model.

**Models for ask detection** (Settings > Model settings):

| Provider | Status |
| --- | --- |
| Local model (Ollama) | Works today. Runs on your Mac, and nothing leaves it. |
| Hugging Face models for Ollama | Works today. Search the Hub for GGUF models, pick a quantization, and Ollama downloads it as `hf.co/<model>:<quant>`. No account needed. |
| OpenAI-compatible gateway | Works today. Any server with a `/chat/completions` endpoint, a model name and an optional key, such as LiteLLM, vLLM or LM Studio. |
| Amazon Bedrock | Works today. Claude Haiku, with a Bedrock API key or an AWS profile. |
| Anthropic subscription | Listed, not built. |
| Anthropic API | Listed, not built. |
| OpenAI | Listed, not built. |
| xAI Grok | Listed, not built. |
| Google Gemini | Listed, not built. |

Until you pick one, Switchboard uses the first that's ready: Ollama, then a gateway, then Bedrock, else rules only.

Permission insights in the settings editor use Ollama on this Mac only, whatever ask detection uses. That stays
true: your transcripts are not sent to a hosted model for insights.

## More coding agents

Switchboard is built around Claude Code today, but most of it isn't specific to Claude Code. The plan is an
**agent adapter**: one piece per agent that does the agent-specific parts, so the inbox, threads, asks and replies
work the same for every agent. Claude Code moves behind the same adapter first, with no change in what it does,
which is the test that the shape is right.

An adapter covers five things:

1. **Finding sessions:** which terminal panes and processes are this agent, and which folder each runs in, on this
   Mac and over SSH.
2. **Reading transcripts:** where the agent keeps its conversation, and how to turn it into a thread.
3. **Hooks or notifications:** how the agent says it stopped or needs you. Where an agent has no hooks, Switchboard
   falls back to watching the pane and the transcript.
4. **Detecting asks and menus:** what the agent's questions, permission prompts and menus look like on screen.
5. **Replying into the pane:** the keys that pick a menu option or send a message, through tmux or herdr.

Not every agent gives all five. An agent with no transcript on disk, for example, can still be found and answered
but has a thinner thread. Switchboard will say what each agent supports.

Agents being looked at, in no fixed order:

- OpenCode
- OpenAI Codex CLI
- Gemini CLI
- Aider
- Cursor's CLI
- GitHub Copilot CLI
- other terminal agents, as people ask for them

The settings editor gets the same treatment: Codex's and OpenCode's settings files, through the same kind of
provider it uses for Claude Code's. Codex's file is TOML, so that needs a TOML editor and writer.

## More model providers

These are for ask detection, and the local ones for insights too. Many hosted services speak the OpenAI chat format
and should already work through the gateway entry, though they aren't tested by name. A named entry means
Switchboard knows the service: it asks only for what it needs, checks it, and says plainly what's wrong when it
fails.

**Local**

- Ollama: works today.
- LM Studio, llama.cpp's server and vLLM: work today through the gateway. Planned: found automatically, the way
  Ollama is, with a model picker.
- MLX on Apple silicon: planned, where it makes sense, through its OpenAI-compatible server.

**Hugging Face**

- The Hub, for local models through Ollama: works today.
- Inference Providers and Inference Endpoints: planned, with a Hugging Face token.

**Hosted**

- Anthropic API and Anthropic subscription: listed, not built.
- OpenAI, Google Gemini and xAI Grok: listed, not built.
- Mistral, Groq and OpenRouter: planned.
- Azure OpenAI and Google Vertex AI: planned.
- Amazon Bedrock: works today. Being built: a Sign in to AWS button in Model settings when the profile has expired
  (see AWS sign-in below).

**Gateways**

- LiteLLM and other OpenAI-compatible gateways: work today.

## Other planned work

- **Setup.** A Setup screen that checks and installs what Switchboard needs on this Mac (gh, tmux or herdr, the hook,
  Ollama and a model) is being built. Later: the same checklist for remote machines, which today you set up
  yourself.
- **AWS sign-in.** Being built. The AWS CLI as a Setup item, a Set up AWS sign-in action, and a Sign in to AWS
  button for a signed-out machine and for an expired Bedrock profile in Model settings. After signing in,
  Switchboard reconnects and tries again.
- **Remote settings files.** The settings editor and its insights for remote machines, over the SSH connection
  Switchboard already has, with backups kept on the remote.
- **Plugins.** Packages that add commands, settings, keybindings and listeners for asks and agents, run in one
  separate process, with an install prompt that shows what each one can do. Then plugin views in the sidebar or
  next to a session. The agent adapters above are the last stage of this.
- **Signing and notarization.** Releases signed with an Apple Developer ID and notarized, so macOS opens Switchboard
  the first time without Open Anyway. The ship script already supports it; it needs the certificate.
- **Public releases.** Today the repository and its releases are private, and updates use your GitHub CLI login.
  Planned: releases anyone can download, and updates that don't need gh.
- **Intel and universal builds.** Being built. Today there's only an Apple silicon build.

### Linux, then Windows

- Electron already runs on all three, and most of Switchboard isn't tied to the Mac.
- **Linux** comes first. It needs Show in terminal for Linux terminals, Linux paths and downloads for the Setup
  checklist, and AppImage and .deb releases. tmux already works there.
- **Windows** comes after that. Replying into a session needs tmux, so on Windows that works for agents running inside
  WSL. It also needs Windows Terminal support, an .exe installer and a Windows code-signing certificate.

## How to suggest something

Open an issue on GitHub in this repository: what you'd like, and what you'd use it for.
