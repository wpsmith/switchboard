// How long the terminal command waits for the app's reply (ask-for-status spec 5.10). Its own file, so the CLI bundle
// takes it in whole: switchboard.ts runs alone, with no chunks from the app.

const REPLY_MS = 40_000; // past the registry's 30 s command timeout: a wedged app still gets an answer, never a hang

/**
 * 40 s; with --wait, the --timeout seconds (300 by default, at most 3600, as agent.askStatus reads them) plus 20 s:
 * past that command's own limit of --timeout + 10 s by the same 10 s.
 */
export function replyMs(argv: string[]): number {
  if (!argv.includes('--wait')) return REPLY_MS;
  const i = argv.indexOf('--timeout'), s = i < 0 ? NaN : Number(argv[i + 1]);
  return (Math.min(Number.isFinite(s) && s > 0 ? s : 300, 3600) + 20) * 1000;
}
