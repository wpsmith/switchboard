import type { CommandRunner, MachineId, MachineState } from '../../shared/types';
import { classifySshError } from '../exec/ssh';
import { powerMonitor } from 'electron';

export interface MachineMonitorOpts {
  now(): number;
  backoffMs: number[];
}

/**
 * Monitors a machine's connectivity by probing it periodically.
 * Follows an exponential backoff pattern and resets on wake from sleep.
 */
export class MachineMonitor {
  readonly id: MachineId;
  private readonly runner: CommandRunner;
  private readonly opts: MachineMonitorOpts;
  private backoffIndex = 0;
  private callback: (() => void) | null = null;
  /** The first probe failed with an error ssh didn't name, so the state is still 'connecting'. */
  private doubted = false;

  state: MachineState = 'connecting';
  since: number;

  constructor(id: MachineId, runner: CommandRunner, opts: MachineMonitorOpts) {
    this.id = id;
    this.runner = runner;
    this.opts = opts;
    this.since = opts.now();
  }

  /**
   * Probes the machine by running 'true' with a 15s timeout.
   * Returns the new state based on the result.
   */
  async probe(): Promise<MachineState> {
    const result = await this.runner.run(['true'], { timeoutMs: 15000 });

    let newState: MachineState;
    if (result.code === 0) {
      newState = 'connected';
      this.backoffIndex = 0; // the next outage backs off from the start again
    } else {
      const classification = classifySshError(result.stderr, result.code);
      if (classification === 'signed-out') {
        newState = 'signed-out';
      } else if (classification === 'unreachable') {
        newState = 'unreachable';
      } else {
        // An error ssh didn't name (our own timeout, say, on a busy Mac) says nothing new about a sign-in that expired.
        // Nor, as the very first answer, about the machine: one more probe decides, so a host whose sign-in expired
        // isn't told as unreachable and then signed out (two notifications for one cause). A second one is unreachable.
        if (this.state === 'connecting' && !this.doubted) {
          this.doubted = true;
          newState = 'connecting';
        } else newState = this.state === 'signed-out' ? 'signed-out' : 'unreachable';
      }
    }

    if (newState !== this.state) {
      this.state = newState;
      this.since = this.opts.now();
      if (this.callback) {
        this.callback();
      }
    }

    return newState;
  }

  /**
   * Registers a callback to be called when the state changes.
   */
  onChange(cb: () => void): void {
    this.callback = cb;
  }

  /**
   * Called when the system wakes from sleep.
   * Resets backoff and probes immediately.
   */
  async wake(): Promise<void> {
    this.backoffIndex = 0;
    await this.probe();
  }

  /**
   * Returns the next backoff duration in milliseconds.
   * Follows the backoffMs pattern and stays at the last value.
   * Public so higher-level retry scheduling code can access backoff durations.
   */
  nextBackoffMs(): number {
    const backoff = this.opts.backoffMs[this.backoffIndex];
    if (this.backoffIndex < this.opts.backoffMs.length - 1) {
      this.backoffIndex++;
    }
    return backoff;
  }
}

/**
 * Returns the sign-in command for an AWS SSO profile.
 */
export function signInCommand(profile?: string): string {
  return profile ? `aws sso login --profile ${profile}` : 'aws sso login';
}

/**
 * Installs a powerMonitor 'resume' handler that calls wake() on each monitor.
 * This ensures machines are probed immediately when the system wakes from sleep.
 */
export function installWakeHandler(monitors: MachineMonitor[]): void {
  powerMonitor.on('resume', () => {
    for (const monitor of monitors) {
      monitor.wake().catch((err) => {
        console.error(`Failed to wake monitor ${monitor.id}:`, err);
      });
    }
  });
}
