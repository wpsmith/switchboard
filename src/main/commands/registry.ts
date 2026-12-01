import type { Caller, CommandInfo, CommandResult, RunCommand } from '../../shared/commands';
import type { Settings } from '../../shared/types';

export type Command = CommandInfo & {
  run?: (args: Record<string, unknown>) => Promise<unknown>;
  /** How long `run` may take with these args, in place of TIMEOUT_MS (such as agent.askStatus waiting for a reply). */
  timeoutMs?: (args: Record<string, unknown>) => number;
};

/** IPC args are untrusted: anything but a plain object becomes `{}`. */
export function argsOf(x: unknown): Record<string, unknown> {
  return x !== null && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
}

export const TIMEOUT_MS = 30_000;
/** A handler's error about its args, not a failure: the terminal exits 2 (usage) for it rather than 1. */
export class UsageError extends Error {}

export const SEND_OFF = 'Sending text from the terminal is off. Set cli.allowSend to true to allow it.';

/**
 * Every command (spec 5.1). `execute` never throws: an unknown id, a missing capability, a thrown handler
 * or a timeout (30 s, or the command's own timeoutMs) all come back as `{ ok: false }`. `runsIn: 'renderer'` commands go to `toRenderer`.
 */
export class CommandRegistry {
  private cmds = new Map<string, Command>();
  private short = new Map<string, Command>();

  constructor(private readonly toRenderer: (c: RunCommand) => void) {}

  register(c: Command): void {
    if (this.cmds.has(c.id)) throw new Error(`Command ${c.id} is already registered`);
    this.cmds.set(c.id, c);
    if (!c.cli) return;
    const first = this.short.get(c.cli);
    if (first) console.warn(`Short name "${c.cli}" is already ${first.id}; ${c.id} doesn't get it`);
    else this.short.set(c.cli, c);
  }

  list(): CommandInfo[] {
    return [...this.cmds.values()].map(({ run: _run, timeoutMs: _ms, ...info }) => info);
  }

  byShortName(name: string): CommandInfo | undefined {
    return this.short.get(name);
  }

  async execute(id: string, args: Record<string, unknown>, caller: Caller, settings: Settings): Promise<CommandResult> {
    const c = this.cmds.get(id);
    if (!c) return { ok: false, error: `There's no command ${id}.` };
    const denied = this.denied(c, caller, settings);
    if (denied) return { ok: false, error: denied };
    if (c.runsIn === 'renderer') {
      this.toRenderer({ id, args });
      return { ok: true };
    }
    if (!c.run) return { ok: false, error: `${c.title} has no handler.` };
    let timer: NodeJS.Timeout | undefined;
    const ms = c.timeoutMs?.(args) ?? TIMEOUT_MS;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${c.title} took longer than ${Math.round(ms / 1000)} s and was stopped.`)), ms);
    });
    try {
      return { ok: true, value: await Promise.race([c.run(args), timeout]) };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e), ...(e instanceof UsageError && { usage: true as const }) };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Why `caller` may not run `c` (spec 5.6), or undefined when it may. */
  private denied(c: Command, caller: Caller, settings: Settings): string | undefined {
    const cap = c.capability;
    if (!cap || caller.kind === 'ui') return undefined;
    if (caller.kind === 'plugin') return caller.granted.includes(cap) ? undefined : `The plugin ${caller.id} hasn't been granted ${cap}.`;
    if (cap === 'agents.send' && settings.cli.allowSend !== true) return SEND_OFF;
    return undefined;
  }
}
