/**
 * Launch command builders for starting Claude Code sessions locally and remotely.
 */

import os from 'node:os';
import { shq, dq } from '../exec/quote';
import type { LaunchForm } from '../../shared/types';

/**
 * Standard launch flags passed to every Claude Code session.
 */
export const LAUNCH_FLAGS = ['--dangerously-skip-permissions', '--verbose', '--chrome'] as const;

/** `--settings <file>` for a settings file chosen in the form (spec 6.10); local only, since the path is on this Mac. */
export const settingsArgs = (form: LaunchForm): string[] =>
  form.machine === 'local' && form.settingsFile ? ['--settings', form.settingsFile] : [];

/**
 * Builds tmux argv. Locally there's no shell, so ~ is expanded with os.homedir(); on a remote,
 * SshRunner leaves a leading ~ unquoted for the remote shell to expand.
 */
export function launchArgv(form: LaunchForm): string[] {
  const dir = form.machine === 'local' && form.dir.startsWith('~/')
    ? form.dir.replace(/^~/, os.homedir())
    : form.dir;

  const argv = [
    'tmux', 'new-session', '-d', '-s', form.name, '-c', dir,
    'claude', ...LAUNCH_FLAGS, ...settingsArgs(form)
  ];

  if (form.prompt) {
    argv.push(form.prompt);
  }

  return argv;
}

/**
 * Builds the base tmux command string for shell execution.
 * Uses shq for directory quoting to preserve ~.
 */
function buildTmuxCommand(name: string, dir: string, extraArgs: string[] = []): string {
  const parts = [
    'tmux', 'new-session', '-d', '-s', name, '-c', shq(dir),
    'claude', ...LAUNCH_FLAGS, ...extraArgs
  ];
  return parts.join(' ');
}

/**
 * Builds a single-line shell command for launching a session.
 * Remote forms are wrapped as ssh <host> "<cmd>".
 */
export function launchCommandString(form: LaunchForm): string {
  const extraArgs = form.prompt ? [form.prompt] : [];
  const tmuxCmd = buildTmuxCommand(form.name, form.dir, extraArgs);

  if (form.machine === 'local') {
    return tmuxCmd;
  }

  // Remote: wrap in ssh with double quotes
  return `ssh ${form.machine} ${dq(tmuxCmd)}`;
}

/**
 * Builds the preview string shown in the form.
 * For local tmux, returns multi-line format with backslash continuation.
 * For local herdr, returns two-line format with pane split then agent start.
 */
export function launchPreview(form: LaunchForm): string {
  const settingsPart = settingsArgs(form).length ? ` --settings ${shq(form.settingsFile!)}` : '';
  if (form.machine === 'local' && form.where === 'tmux') {
    const tmuxPart = `tmux new-session -d -s ${form.name} -c ${shq(form.dir)}`;
    const promptPart = form.prompt ? ` ${shq(form.prompt)}` : '';
    const claudePart = `claude ${LAUNCH_FLAGS.join(' ')}${settingsPart}${promptPart}`;
    return `${tmuxPart} \\\n  ${claudePart}`;
  }

  if (form.machine === 'local' && form.where === 'herdr') {
    const splitLine = `pane=$(herdr pane split --direction right --cwd ${shq(form.dir)})   # new pane, prints its id`;
    const promptPart = form.prompt ? ` ${shq(form.prompt)}` : '';
    const startLine = `herdr agent start ${form.name} --kind claude --pane "$pane" -- ${LAUNCH_FLAGS.join(' ')}${settingsPart}${promptPart}`;
    return `${splitLine}\n${startLine}`;
  }

  return launchCommandString(form);
}

/** The resume command as argv, for running locally with no shell (the runner adds the tmux prefix). */
export function resumeArgv(name: string, dir: string, uuid: string): string[] {
  return ['tmux', 'new-session', '-d', '-s', name, '-c', dir, 'claude', ...LAUNCH_FLAGS, '--resume', uuid];
}

/**
 * Builds command string for resuming an existing session.
 */
export function resumeCommandString(name: string, dir: string, uuid: string): string {
  return buildTmuxCommand(name, dir, ['--resume', uuid]);
}
