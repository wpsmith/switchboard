#!/usr/bin/env node
import { connect, Socket } from 'net';
import { existsSync } from 'fs';
import { resolve } from 'path';
import { homedir } from 'os';
import { execFileSync } from 'child_process';

interface HookInput {
  event: 'stop' | 'notification';
  sessionId: string;
  message: string;
  cwd: string;
  tty: string | null;
}

// Skip headless runs (sdk-cli, sdk-*)
if (process.env.CLAUDE_CODE_ENTRYPOINT?.startsWith('sdk')) {
  process.exit(0);
}

// How long to wait for the socket to connect and for `ps` to name the tty. Claude Code waits for the hook, so
// both are short; SWITCHBOARD_HOOK_TIMEOUT_MS overrides both (tests on a busy machine pass a generous value).
const overrideMs = Number(process.env.SWITCHBOARD_HOOK_TIMEOUT_MS) || 0;
const CONNECT_MS = overrideMs || 200;
const PS_MS = overrideMs || 1000;

// Determine socket path
const sockPath =
  process.env.SWITCHBOARD_HOOK_SOCKET ||
  resolve(homedir(), 'Library/Application Support/Switchboard/hook.sock');

// Exit quickly if socket doesn't exist
if (!existsSync(sockPath)) {
  process.exit(0);
}

// Read stdin
let input = '';
process.stdin.on('data', (chunk) => {
  input += chunk.toString();
});

process.stdin.on('end', () => {
  try {
    const raw = JSON.parse(input);

    // Claude Code 2.1.x sends snake_case fields; support both for back-compat
    const event = process.argv[2] || raw.event;
    const sessionId = raw.session_id || raw.sessionId;
    const message = raw.message;
    const cwd = raw.cwd;
    const tty = raw.tty;
    // Claude Code 2.1.x: the turn's last message (Stop) and what a Notification is about; either may be missing.
    const lastMessage = typeof raw.last_assistant_message === 'string' ? raw.last_assistant_message.slice(0, 4000) : undefined;
    const kind = typeof raw.notification_type === 'string' ? raw.notification_type : undefined;

    // Extract terminal environment variables
    const env = {
      TMUX_PANE: process.env.TMUX_PANE,
      ITERM_SESSION_ID: process.env.ITERM_SESSION_ID,
      __CFBundleIdentifier: process.env.__CFBundleIdentifier
    };

    // Determine TTY by walking parent processes if not provided
    let finalTty = tty;
    if (!finalTty) {
      finalTty = getTty();
    }

    const hookMessage = {
      event,
      sessionId,
      message,
      cwd,
      env,
      ...(lastMessage && { lastMessage }),
      ...(kind && { kind }),
      tty: finalTty
    };

    // Connect to socket with timeout
    const socket: Socket = connect(sockPath);
    const timeout = setTimeout(() => {
      socket.destroy();
      process.exit(0);
    }, CONNECT_MS);

    socket.on('connect', () => {
      clearTimeout(timeout);
      socket.write(JSON.stringify(hookMessage) + '\n');
      socket.end();
    });

    socket.on('error', () => {
      clearTimeout(timeout);
      process.exit(0);
    });

    socket.on('close', () => {
      clearTimeout(timeout);
      process.exit(0);
    });
  } catch (err) {
    // Silently fail on parse errors
    process.exit(0);
  }
});

/**
 * The controlling terminal of the shell Claude Code ran this hook from (Terminal.app focus finds its tab by it).
 * Not `tty`: stdin is the JSON pipe, so that always says "not a tty".
 */
function getTty(): string | null {
  try {
    const tty = execFileSync('ps', ['-o', 'tty=', '-p', String(process.ppid)], { encoding: 'utf-8', timeout: PS_MS }).trim();
    return /^ttys?\w+$/.test(tty) ? `/dev/${tty}` : null; // '??' when there is none
  } catch {
    return null;
  }
}
