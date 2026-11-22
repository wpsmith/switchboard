// How the `switchboard` command reads its arguments (spec 5.6). Runs in the app, against the registry.
import path from 'node:path';
import type { ArgSpec, CommandInfo } from '../shared/commands';

export interface CliRegistry {
  byShortName(name: string): CommandInfo | undefined;
  byId(id: string): CommandInfo | undefined;
  /** The user's cli.aliases: alias -> command id or short name. */
  aliases: Record<string, string>;
}

export type Parsed =
  | { kind: 'run'; id: string; args: Record<string, unknown>; json: boolean; warning?: string }
  | { kind: 'help' }
  | { kind: 'version' }
  | { kind: 'usage'; message: string };

const usage = (message: string): Parsed => ({ kind: 'usage', message: `${message} See switchboard --help.` });

/**
 * No args: `app.focus`. A short name or alias (built-ins win over aliases): that command. An existing path:
 * `agents.openFolder`. `--command <id>`: any command. Then `--<arg> value`, boolean `--flag`, `--json-args '<json>'`,
 * `--json`, and one positional for the first positional arg. A `folder` arg resolves against `cwd`, and defaults to it.
 */
export function parseArgv(argv: string[], cwd: string, reg: CliRegistry, exists: (p: string) => boolean): Parsed {
  const [first, ...rest] = argv;
  if (first === undefined) return { kind: 'run', id: 'app.focus', args: {}, json: false };
  if (first === '--help' || first === '-h') return { kind: 'help' };
  if (first === '--version' || first === '-v') return { kind: 'version' };

  let cmd: CommandInfo | undefined, tail = rest, warning: string | undefined;
  const preset: Record<string, unknown> = {};
  if (first === '--command') {
    const id = rest[0];
    if (!id) return usage('--command needs a command id.');
    cmd = reg.byId(id);
    if (!cmd) return usage(`There's no command ${id}.`);
    tail = rest.slice(1);
  } else if ((cmd = reg.byShortName(first))) {
    if (Object.hasOwn(reg.aliases, first)) warning = `The alias ${first} is ignored: ${first} is a built-in name.`;
  } else if (Object.hasOwn(reg.aliases, first)) {
    const to = reg.aliases[first];
    cmd = reg.byId(to) ?? reg.byShortName(to);
    if (!cmd) return usage(`The alias ${first} runs ${to}, which isn't a command.`);
  } else if (!first.startsWith('-') && exists(path.resolve(cwd, first))) {
    cmd = reg.byId('agents.openFolder');
    preset.folder = path.resolve(cwd, first);
  }
  if (!cmd) return usage(`switchboard doesn't know ${first}.`);

  const specs = cmd.args ?? [];
  const spec = (name: string): ArgSpec | undefined => specs.find((s) => s.name === name);
  const args: Record<string, unknown> = { ...preset };
  let json = false;
  for (let i = 0; i < tail.length; i++) {
    const t = tail[i]!;
    if (t === '--json') json = true;
    else if (t === '--json-args') {
      let v: unknown;
      try {
        v = JSON.parse(tail[++i] ?? '');
      } catch {
        return usage('--json-args needs a JSON object.');
      }
      if (v === null || typeof v !== 'object' || Array.isArray(v)) return usage('--json-args needs a JSON object.');
      Object.assign(args, v);
    } else if (t.startsWith('--')) {
      const s = spec(t.slice(2));
      if (!s) return usage(`${cmd.cli ?? cmd.id} has no ${t}.`);
      if (s.type === 'boolean') args[s.name] = true;
      else {
        const v = tail[++i];
        if (v === undefined) return usage(`${t} needs a value.`);
        args[s.name] = v;
      }
    } else {
      const s = specs.find((x) => x.positional);
      if (!s || s.name in args) return usage(`${cmd.cli ?? cmd.id} doesn't take ${t}.`);
      args[s.name] = t;
    }
  }
  if (spec('folder')) args.folder = path.resolve(cwd, typeof args.folder === 'string' ? args.folder : '.');
  return { kind: 'run', id: cmd.id, args, json, ...(warning ? { warning } : {}) };
}
