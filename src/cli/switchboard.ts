// The `switchboard` terminal command (spec 5.6), run with the app's own Node (resources/bin/switchboard).
// A thin client: it sends `{ argv, cwd }` to the running app over `<data>/cli.sock` and prints the reply.
// The app parses and runs the command. No Electron imports: this runs with ELECTRON_RUN_AS_NODE=1.
import { spawn } from 'node:child_process';
import { connect } from 'node:net';
import os from 'node:os';
import path from 'node:path';

interface Reply {
  exit: number;
  stdout: string;
  stderr: string;
}

const BUNDLE_ID = 'com.switchboard.app';
const WAIT_MS = 15_000;   // plan, Global Constraints; counted from this process's start, so the whole run stays near 15 s
const POLL_MS = 250;
const REPLY_MS = 40_000;  // past the registry's 30 s command timeout: a wedged app still gets an answer, never a hang
// SWITCHBOARD_DATA_DIR is the test-only override app-paths.ts reads too.
const dataDir = process.env.SWITCHBOARD_DATA_DIR || path.join(os.homedir(), 'Library/Application Support/Switchboard');
const SOCK = path.join(dataDir, 'cli.sock');

class NotUp extends Error {}

/** One request. Rejects with NotUp when nothing listens (no socket file, or a stale one), so it's safe to retry. */
function request(argv: string[]): Promise<Reply> {
  return new Promise((resolve, reject) => {
    let buf = '', connected = false;
    const c = connect(SOCK, () => {
      connected = true;
      c.write(`${JSON.stringify({ argv, cwd: process.cwd() })}\n`);
    });
    c.setEncoding('utf8');
    c.setTimeout(REPLY_MS, () => c.destroy(new Error("Switchboard didn't answer.")));
    c.on('data', (d: string) => (buf += d));
    c.on('error', (e: NodeJS.ErrnoException) => {
      reject(!connected && (e.code === 'ENOENT' || e.code === 'ECONNREFUSED') ? new NotUp() : e);
    });
    c.on('close', () => {
      try {
        const r = JSON.parse(buf) as Reply;
        if (typeof r.exit === 'number') return resolve(r);
      } catch {
        // no reply: the app quit mid-request
      }
      reject(new Error("Switchboard stopped before it answered."));
    });
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(argv: string[]): Promise<number> {
  let r: Reply | undefined;
  try {
    r = await request(argv);
  } catch (e) {
    if (!(e instanceof NotUp)) throw e;
    // Not running, starting up, or quitting: start it (or bring it forward), then wait for the socket.
    spawn('open', ['-b', BUNDLE_ID], { stdio: 'ignore' }).on('error', () => {}).unref();
    for (const end = performance.timeOrigin + WAIT_MS; !r && Date.now() < end; ) {
      await sleep(Math.min(POLL_MS, end - Date.now()));
      r = await request(argv).catch((err: unknown) => {
        if (err instanceof NotUp) return undefined;
        throw err;
      });
    }
    if (!r) throw new Error("Switchboard didn't start");
  }
  process.stdout.write(r.stdout);
  process.stderr.write(r.stderr);
  return r.exit;
}

main(process.argv.slice(2)).then(
  (code) => (process.exitCode = code),
  (e: unknown) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 1;
  }
);
