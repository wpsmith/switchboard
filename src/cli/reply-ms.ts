// How long the terminal command waits for the app's reply (ask-for-status spec 5.10). Its own file with no imports, so
// the CLI bundle takes it in whole: switchboard.ts runs alone, with no chunks from the app. For the same reason the
// app's builtins.ts keeps its own copy of the --timeout rule; reply-ms.test.ts checks the two agree.

const REPLY_MS = 40_000; // past the registry's 30 s command timeout: a wedged app still gets an answer, never a hang
const WAIT_S = 300;
const WAIT_MAX_S = 3600; // setTimeout fires at once past ~24 days, so a huge --timeout would end the wait at once

/** agent.askStatus's --timeout in ms: seconds, at most an hour; anything but a positive number is the default. */
export function waitMs(a: Record<string, unknown>): number {
  const s = Number(a.timeout);
  return Math.min(Number.isFinite(s) && s > 0 ? s : WAIT_S, WAIT_MAX_S) * 1000;
}

/**
 * 40 s; with wait on, the --timeout (waitMs) plus 20 s: past that command's own limit of --timeout + 10 s by the same
 * 10 s. wait and timeout count from --wait, --timeout and --json-args alike, the last one given winning, as the app reads them.
 */
export function replyMs(argv: string[]): number {
  const a: Record<string, unknown> = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--wait') a.wait = true;
    else if (argv[i] === '--timeout') a.timeout = argv[++i];
    else if (argv[i] === '--json-args') {
      try {
        Object.assign(a, JSON.parse(argv[++i] ?? ''));
      } catch {
        // the app answers it with a usage error
      }
    }
  }
  return a.wait === true ? waitMs(a) + 20_000 : REPLY_MS;
}
