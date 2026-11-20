import { spawn } from 'node:child_process';

type Run = (cmd: string, args: string[]) => void;

const spawnDetached: Run = (cmd, args) => {
  spawn(cmd, args, { stdio: 'ignore', detached: true })
    .on('error', (e) => console.error('switchboard: sound failed:', e.message))
    .unref();
};

/** Plays a macOS system sound (Glass, Sosumi, ...) with afplay, as notify.sh did. Found on PATH, so tests can stub it. */
export function playSound(name: string, run: Run = spawnDetached): void {
  run('afplay', [`/System/Library/Sounds/${name}.aiff`]);
}
