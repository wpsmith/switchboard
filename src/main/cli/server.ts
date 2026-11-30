// The terminal command's socket (spec 5.6): `<data>/cli.sock`, mode 0600 in the 0700 data folder.
// One newline-delimited JSON request `{ argv, cwd }` per connection, one reply `{ exit, stdout, stderr }`.
// Nothing here logs what was asked: argv can hold text meant for an agent.
import fs from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { parseArgv } from '../../cli/argv';
import { formatReply } from '../../cli/format';
import type { CommandInfo } from '../../shared/commands';
import type { Settings } from '../../shared/types';
import type { CommandRegistry } from '../commands/registry';

export interface CliRequest {
  argv: string[];
  cwd: string;
}
export interface CliReply {
  exit: number;
  stdout: string;
  stderr: string;
}

export const MAX_REQUEST = 4 << 20;   // macOS caps argv at 1 MB, so a real request fits even JSON-escaped
const REQUEST_MS = 10_000;     // the request line must arrive this soon; a connection that sends nothing is dropped

/** Listens on `sock` (a stale file there is removed first). Returns a close that also removes the file. */
export function startCliServer(sock: string, handle: (req: CliRequest) => Promise<CliReply>): () => void {
  fs.rmSync(sock, { force: true });
  const conns = new Set<Socket>();
  const server = createServer((c) => {
    conns.add(c);
    c.on('close', () => conns.delete(c));
    c.on('error', () => {}); // the terminal went away; nothing to tell it
    c.setTimeout(REQUEST_MS, () => c.destroy());
    let buf = '';
    const reply = (r: CliReply) => c.end(`${JSON.stringify(r)}\n`);
    c.setEncoding('utf8');
    c.on('data', (d: string) => {
      buf += d;
      const nl = buf.indexOf('\n');
      if (nl < 0) return void (buf.length > MAX_REQUEST && c.destroy());
      c.removeAllListeners('data');
      c.setTimeout(0);
      let req: Partial<CliRequest> | undefined;
      try {
        req = JSON.parse(buf.slice(0, nl)) as Partial<CliRequest>;
      } catch {
        // falls through to the check below
      }
      if (!req || !Array.isArray(req.argv) || !req.argv.every((a) => typeof a === 'string') || typeof req.cwd !== 'string')
        return reply({ exit: 2, stdout: '', stderr: 'Switchboard got a request it could not read.\n' });
      handle({ argv: req.argv, cwd: req.cwd }).then(reply, (e: unknown) =>
        reply({ exit: 1, stdout: '', stderr: `${e instanceof Error ? e.message : String(e)}\n` }));
    });
  });
  server.on('error', (e) => console.error('switchboard: the terminal command socket failed:', e.message));
  // The socket is 0600 from the moment it exists: a pipe binds synchronously inside listen(), under this umask.
  const umask = process.umask(0o177);
  try {
    server.listen(sock, () => fs.chmodSync(sock, 0o600));
  } finally {
    process.umask(umask);
  }
  return () => {
    for (const c of conns) c.destroy();
    server.close();
    fs.rmSync(sock, { force: true });
  };
}

/** Parses argv against the registry, runs the command as the terminal (`caller: cli`), and formats the reply. */
export function cliHandler(reg: CommandRegistry, settings: () => Promise<Settings>, version: string): (req: CliRequest) => Promise<CliReply> {
  return async ({ argv, cwd }) => {
    const s = await settings();
    const all = reg.list();
    const p = parseArgv(argv, cwd, { byShortName: (n) => reg.byShortName(n), byId: (id) => all.find((c) => c.id === id), aliases: s.cli.aliases ?? {} }, fs.existsSync);
    if (p.kind === 'help') return { exit: 0, stdout: helpText(all, s.cli.aliases ?? {}), stderr: '' };
    if (p.kind === 'version') return { exit: 0, stdout: `${version}\n`, stderr: '' };
    if (p.kind === 'usage') return { exit: 2, stdout: '', stderr: `${p.message}\n` };
    const warn = p.warning ? `${p.warning}\n` : '';
    const r = await reg.execute(p.id, p.args, { kind: 'cli' }, s);
    if (!r.ok) return { exit: r.usage ? 2 : 1, stdout: '', stderr: `${warn}${r.error}\n` };
    const out = formatReply(p.id, r.value, p.json);
    return { ...out, stderr: warn + out.stderr };
  };
}

const flags = (c: CommandInfo): string =>
  (c.args ?? []).map((a) => (a.positional ? `[${a.name}]` : a.type === 'boolean' ? `[--${a.name}]` : `[--${a.name} x]`)).join(' ');

/** `--help`: the short names with their arguments, then the user's aliases (spec 5.6). */
export function helpText(cmds: CommandInfo[], aliases: Record<string, string>): string {
  const named = cmds.filter((c) => c.cli).map((c) => `  ${[c.cli, flags(c)].filter(Boolean).join(' ')}\n      ${c.title}\n`);
  const mine = Object.entries(aliases).map(([a, to]) => `  ${a} -> ${to}\n`);
  return [
    'Usage:\n',
    '  switchboard                 Show Switchboard\n',
    '  switchboard <folder>        Open the agents in a folder\n',
    '  switchboard <name> [args]   Run a short name\n',
    "  switchboard --command <id> [--arg value] [--json-args '<json>'] [--json]\n",
    '  switchboard --version\n',
    'Add --json to print a result as JSON.\n',
    'status --wait returns at once when it shows an update instead, as when its prompt is waiting to be typed ("Waiting to ask").\n\n',
    'Short names:\n',
    ...named,
    ...(mine.length ? ['\nYour aliases (cli.aliases):\n', ...mine] : [])
  ].join('');
}
