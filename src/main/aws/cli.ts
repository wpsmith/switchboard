// The AWS CLI, as Switchboard uses it (aws spec 2): profile names, SSO sessions and `aws sso login`, always argv,
// never a shell. Nothing here reads ~/.aws itself, and nothing it reads is logged: only names and the one-time code leave.
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import type { CommandRunner } from '../../shared/types';

/** A profile name; a leading `-` would pass as an option. */
export const PROFILE = /^[\w.@+][\w.@+-]*$/;
export const NO_CLI = "The AWS CLI isn't installed. Install it in Settings → Setup.";
const RUN_MS = 10_000;

export function checkProfile(p: string): string {
  if (typeof p !== 'string' || !PROFILE.test(p)) throw new Error("That isn't an AWS profile name.");
  return p;
}

/** What the CLI, the SDK, SSM and Bedrock say when the AWS sign-in has run out. */
const SIGN_IN = [
  'ExpiredToken',
  'Token has expired',
  'Token is expired',
  'The SSO session associated with this profile',
  'security token included in the request is expired',
  'To refresh this SSO session run'
];

export const signInNeeded = (text: string): boolean => SIGN_IN.some((s) => text.includes(s));

/** `aws configure list-profiles`; null when the CLI isn't there or fails. */
export async function profiles(runner: CommandRunner, aws = 'aws'): Promise<string[] | null> {
  const r = await runner.run([aws, 'configure', 'list-profiles'], { timeoutMs: RUN_MS }).catch(() => null);
  return r?.code === 0 ? r.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : null;
}

/** The profile's SSO session, or its start URL (a profile from before sso-session sections), or null. */
export async function ssoSession(runner: CommandRunner, profile: string): Promise<string | null> {
  for (const key of ['sso_session', 'sso_start_url']) {
    const r = await runner.run(['aws', 'configure', 'get', key, '--profile', checkProfile(profile)], { timeoutMs: RUN_MS }).catch(() => null);
    const v = r?.code === 0 ? r.stdout.trim() : '';
    if (v) return v;
  }
  return null;
}

/** The device code and sign-in page `aws sso login` prints, as far as it has. */
export function parseLogin(out: string): { code?: string; url?: string } {
  const code = /Then enter the code:\s+([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(out)?.[1];
  const url = /^(https:\/\/\S+)$/m.exec(out)?.[1];
  return { ...(code && { code }), ...(url && { url }) };
}

export type Spawn = (cmd: string, args: string[], env?: NodeJS.ProcessEnv) => ChildProcess;
const spawnAws: Spawn = (cmd, args, env) => nodeSpawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: env ?? process.env });

/**
 * `aws sso login --profile <p>`, which opens the browser. `onOutput` gets the code and page as they appear. Resolves on
 * exit 0; otherwise rejects with the CLI's last line. The output is only parsed, never kept.
 */
export function ssoLogin(profile: string, o: { spawn?: Spawn; env?: NodeJS.ProcessEnv; signal: AbortSignal; timeoutMs: number; onOutput(x: { code?: string; url?: string }): void }): Promise<void> {
  return new Promise((resolve, reject) => {
    checkProfile(profile);
    const child = (o.spawn ?? spawnAws)('aws', ['sso', 'login', '--profile', profile], o.env);
    let out = '', shown = '', why: string | null = null;
    const stop = (reason: string) => {
      why ??= reason;
      child.kill();
    };
    const onAbort = () => stop('Cancelled.');
    o.signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => stop('Signing in took too long.'), o.timeoutMs);
    const read = (s: Buffer | string) => {
      out += String(s);
      const p = parseLogin(out), key = JSON.stringify(p);
      if (key !== shown && key !== '{}') {
        shown = key;
        o.onOutput(p);
      }
    };
    child.stdout?.on('data', read);
    child.stderr?.on('data', read);
    const done = (e: Error | null) => {
      clearTimeout(timer);
      o.signal.removeEventListener('abort', onAbort);
      out = '';
      if (e) reject(e);
      else resolve();
    };
    child.on('error', (e: NodeJS.ErrnoException) => done(new Error(e.code === 'ENOENT' ? NO_CLI : e.message)));
    // Stopped by us: done at exit, not when its pipes close, which a helper process it started could hold open.
    child.on('exit', () => void (why && done(new Error(why))));
    child.on('close', (code: number | null) => {
      if (why) return done(new Error(why));
      if (code === 0) return done(null);
      done(new Error(out.trim().split('\n').map((l) => l.trim()).filter(Boolean).at(-1) || `aws sso login exited with ${code}`));
    });
    if (o.signal.aborted) onAbort();
  });
}
