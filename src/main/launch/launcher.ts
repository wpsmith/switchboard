import os from 'node:os';
import type { CommandRunner, LaunchForm, MachineId, SendResult } from '../../shared/types';
import { finalSlug } from '../exec/quote';
import { launchArgv, LAUNCH_FLAGS, settingsArgs } from './command';

const LAUNCH_MS = 10_000;
const pad = (n: number): string => String(n).padStart(2, '0');
const held = (detail: string): SendResult => ({ ok: false, held: 'error', detail });

/** Starts Claude from the New session form (spec 6.10). The tmux session is named after the name's final slug. */
export class Launcher {
  constructor(
    private readonly runners: Map<MachineId, CommandRunner>,
    private readonly now: () => number
  ) {}

  async launch(form: LaunchForm): Promise<SendResult> {
    const runner = this.runners.get(form.machine);
    if (!runner) return held(`No connection to ${form.machine}`);

    const slug = finalSlug(form.name);
    const d = new Date(this.now());
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;

    if (form.where === 'tmux') {
      const r = await runner.run(launchArgv({ ...form, name: slug }), { timeoutMs: LAUNCH_MS });
      if (r.code !== 0) return held(`tmux new-session failed: ${r.stderr.trim()}`);
      return { ok: true, receipt: `Started with tmux new-session at ${time}` };
    }

    if (form.where === 'herdr') {
      // Step 1: split pane
      const dir = form.machine === 'local' && form.dir.startsWith('~/') ? form.dir.replace(/^~/, os.homedir()) : form.dir;
      const split = await runner.run(
        ['herdr', 'pane', 'split', '--direction', 'right', '--cwd', dir],
        { timeoutMs: LAUNCH_MS }
      );
      if (split.code !== 0) return held(`herdr pane split failed: ${split.stderr.trim()}`);

      // Step 2: parse pane id (e.g., "w7:p2\n")
      const paneId = split.stdout.trim();
      if (!paneId) return held('herdr pane split returned no pane id');

      // Step 3: start agent
      const startArgs = ['herdr', 'agent', 'start', slug, '--kind', 'claude', '--pane', paneId, '--', ...LAUNCH_FLAGS, ...settingsArgs(form)];
      if (form.prompt) startArgs.push(form.prompt);
      const start = await runner.run(startArgs, { timeoutMs: LAUNCH_MS });
      if (start.code !== 0) return held(`herdr agent start failed: ${start.stderr.trim()}`);

      return { ok: true, receipt: `Started with herdr at ${time}` };
    }

    return held(`Unsupported where: ${form.where}`);
  }
}
