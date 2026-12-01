// Commands (spec 5.1): every action, reachable from the UI, the palette, keybindings and the terminal.

/** Who asked. The registry checks capability marks against it (spec 5.6). */
export type Caller = { kind: 'ui' } | { kind: 'cli' } | { kind: 'plugin'; id: string; granted: string[] };

/** Marks a command that types into agents. */
export type Capability = 'asks.answer' | 'agents.send';

export interface ArgSpec {
  name: string;
  type: 'string' | 'boolean';
  positional?: boolean;
  required?: boolean;
  description: string;
}

export interface CommandInfo {
  id: string;
  title: string;
  category: string;
  when?: string;
  cli?: string;
  args?: ArgSpec[];
  capability?: Capability;
  runsIn: 'main' | 'renderer';
}

/** `usage`: the args were wrong (no or several matching agents), so the terminal exits 2. */
export type CommandResult = { ok: true; value?: unknown } | { ok: false; error: string; usage?: true };

/** main -> renderer: a `runsIn: 'renderer'` command to run. */
export interface RunCommand {
  id: string;
  args: Record<string, unknown>;
}
