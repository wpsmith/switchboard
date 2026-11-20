#!/usr/bin/env node
import { connect, Socket } from 'net';
import { readFileSync, existsSync } from 'fs';
import { resolve } from 'path';
import { homedir } from 'os';
import { execSync } from 'child_process';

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
      tty: finalTty
    };

    // Connect to socket with timeout
    const socket: Socket = connect(sockPath);
    const timeout = setTimeout(() => {
      socket.destroy();
      process.exit(0);
    }, 200);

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

function getTty(): string | null {
  try {
    // Walk up parent processes to find tty
    let pid = process.pid;
    for (let i = 0; i < 10; i++) {
      const psOutput = readFileSync(`/proc/${pid}/stat`, 'utf-8');
      const parts = psOutput.split(' ');
      const ttyNr = parseInt(parts[6], 10);
      if (ttyNr > 0) {
        // Try to map tty number to device
        // This is a simplified version; real implementation would be more robust
        return `/dev/ttys${String(ttyNr).padStart(3, '0')}`;
      }
      const ppid = parseInt(parts[3], 10);
      if (ppid <= 1) break;
      pid = ppid;
    }
  } catch {
    // /proc doesn't exist on macOS, use fallback
    try {
      const tty = execSync('tty', { encoding: 'utf-8' }).trim();
      if (tty && tty !== 'not a tty') {
        return tty;
      }
    } catch {
      // Ignore
    }
  }
  return null;
}
