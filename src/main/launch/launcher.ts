import type { CommandRunner, LaunchForm, MachineId, SendResult } from '../../shared/types';
import { finalSlug } from '../exec/quote';
import { launchArgv } from './command';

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
    // ponytail: tmux on this Mac only; remote launches come with T29, herdr when there's a command for it.
    if (form.where !== 'tmux') return held("Starting sessions in herdr isn't built yet");
    const runner = form.machine === 'local' ? this.runners.get('local') : undefined;
    if (!runner) return held("Starting sessions on other machines isn't built yet");
    const r = await runner.run(launchArgv({ ...form, name: finalSlug(form.name) }), { timeoutMs: LAUNCH_MS });
    if (r.code !== 0) return held(`tmux new-session failed: ${r.stderr.trim()}`);
    const d = new Date(this.now());
    return { ok: true, receipt: `Started with tmux new-session at ${pad(d.getHours())}:${pad(d.getMinutes())}` };
  }
}
