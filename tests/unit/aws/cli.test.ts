// The AWS CLI helpers (aws spec 2). A stub `aws` shell script on PATH stands in for the CLI, with a temp HOME,
// AWS_CONFIG_FILE and AWS_SHARED_CREDENTIALS_FILE, so nothing reads this Mac's own AWS setup or runs its CLI.
import { afterAll, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkProfile, NO_CLI, parseLogin, profiles, signInNeeded, ssoLogin, ssoSession } from '../../../src/main/aws/cli';
import { LocalRunner } from '../../../src/main/exec/runner';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-aws-')));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const bin = path.join(tmp, 'bin'), home = path.join(tmp, 'home');
fs.mkdirSync(bin);
fs.mkdirSync(path.join(home, '.aws'), { recursive: true });
const config = path.join(tmp, 'config');
fs.writeFileSync(config, `[profile stretch]
sso_session = acme
region = us-west-2

[profile bedrock]
sso_session = acme

[profile legacy]
sso_start_url = https://legacy.awsapps.com/start

[profile plain]
region = us-east-1

[sso-session acme]
sso_start_url = https://acme.awsapps.com/start
`);
// The stub reads only the temp config: list-profiles, configure get, and sso login per STUB_LOGIN.
fs.writeFileSync(path.join(bin, 'aws'), `#!/bin/sh
case "$1 $2" in
  "configure list-profiles") sed -n 's/^\\[profile \\(.*\\)\\]$/\\1/p' "$AWS_CONFIG_FILE"; exit 0;;
  "configure get")
    key="$3"; prof="$5"
    awk -v p="[profile $prof]" -v k="$key" '$0==p{on=1;next} /^\\[/{on=0} on && $1==k{print $3; f=1} END{exit f?0:1}' "$AWS_CONFIG_FILE"; exit $?;;
  "sso login")
    echo "Attempting to automatically open the SSO authorization page in your default browser."
    echo "If the browser does not open or you wish to use a different device to authorize this request, open the following URL:"
    echo ""
    echo "https://device.sso.us-west-2.amazonaws.com/"
    echo ""
    echo "Then enter the code:"
    echo ""
    echo "KQWP-RTZD"
    case "$STUB_LOGIN" in
      ok) echo "Successfully logged into Start URL: https://acme.awsapps.com/start"; exit 0;;
      fail) echo "Error when retrieving token from sso: Token has expired and refresh failed" >&2; exit 255;;
      hang) sleep 30; exit 0;;
    esac;;
esac
exit 2
`, { mode: 0o755 });
const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: home, AWS_CONFIG_FILE: config, AWS_SHARED_CREDENTIALS_FILE: path.join(tmp, 'credentials') };
const runner = new LocalRunner({ env });

describe('checkProfile', () => {
  test.each(['stretch', 'dev.admin', 'me@acme', 'a+b', 'x_1-2'])('accepts %s', (p) => expect(() => checkProfile(p)).not.toThrow());
  test.each(['-x', '--profile', 'a b', 'a;b', '', '$(x)'])('refuses %j', (p) => expect(() => checkProfile(p)).toThrow("That isn't an AWS profile name."));
});

describe('signInNeeded', () => {
  test.each([
    'An error occurred (ExpiredToken) when calling the StartSession operation',
    'Token has expired and refresh failed',
    "Token is expired. To refresh this SSO session run 'aws sso login' with the corresponding profile.",
    "The SSO session associated with this profile has expired. To refresh this SSO session run 'aws sso login' with the corresponding profile.",
    'The SSO session associated with this profile is invalid.',
    'The security token included in the request is expired'
  ])('yes: %s', (t) => expect(signInNeeded(t)).toBe(true));
  test.each(['Connection timed out', 'Throttling: Rate exceeded', 'model does not exist'])('no: %s', (t) => expect(signInNeeded(t)).toBe(false));
});

describe('profiles and sessions, from the CLI', { timeout: 30_000 }, () => {
  test('list-profiles', async () => {
    expect(await profiles(runner)).toEqual(['stretch', 'bedrock', 'legacy', 'plain']);
  });
  test('null without the CLI', async () => {
    expect(await profiles(new LocalRunner({ env: { ...env, PATH: '/usr/bin:/bin' } }))).toBeNull();
  });
  test('the sso_session, else the start URL, else null', async () => {
    expect(await ssoSession(runner, 'stretch')).toBe('acme');
    expect(await ssoSession(runner, 'legacy')).toBe('https://legacy.awsapps.com/start');
    expect(await ssoSession(runner, 'plain')).toBeNull();
  });
});

describe('parseLogin', () => {
  test('device code and page', () => {
    expect(parseLogin('open the following URL:\n\nhttps://device.sso.us-west-2.amazonaws.com/\n\nThen enter the code:\n\nKQWP-RTZD\n')).toEqual({
      code: 'KQWP-RTZD', url: 'https://device.sso.us-west-2.amazonaws.com/'
    });
  });
  test('PKCE: a page, no code', () => {
    expect(parseLogin('open the following URL:\n\nhttps://oidc.us-east-1.amazonaws.com/authorize?response_type=code&client_id=abc\n')).toEqual({
      url: 'https://oidc.us-east-1.amazonaws.com/authorize?response_type=code&client_id=abc'
    });
  });
  test('nothing yet', () => expect(parseLogin('Attempting to automatically open')).toEqual({}));
});

describe('ssoLogin', { timeout: 30_000 }, () => {
  const run = (mode: string, o: { signal?: AbortSignal; timeoutMs?: number; PATH?: string } = {}) => {
    const seen: { code?: string; url?: string }[] = [];
    const p = ssoLogin('stretch', { env: { ...env, STUB_LOGIN: mode, ...(o.PATH && { PATH: o.PATH }) }, signal: o.signal ?? new AbortController().signal, timeoutMs: o.timeoutMs ?? 10_000, onOutput: (x) => seen.push(x) });
    return { p, seen };
  };
  test('passes on the code and page, and resolves on exit 0', async () => {
    const { p, seen } = run('ok');
    await p;
    expect(seen.at(-1)).toEqual({ code: 'KQWP-RTZD', url: 'https://device.sso.us-west-2.amazonaws.com/' });
  });
  test("rejects with the CLI's last line", async () => {
    await expect(run('fail').p).rejects.toThrow('Error when retrieving token from sso: Token has expired and refresh failed');
  });
  test('cancel kills it', async () => {
    const ac = new AbortController();
    const { p } = run('hang', { signal: ac.signal });
    setTimeout(() => ac.abort(), 200);
    await expect(p).rejects.toThrow('Cancelled.');
  });
  test('times out', async () => {
    await expect(run('hang', { timeoutMs: 300 }).p).rejects.toThrow('Signing in took too long.');
  });
  test('no CLI', async () => {
    await expect(run('ok', { PATH: '/usr/bin:/bin' }).p).rejects.toThrow(NO_CLI);
  });
  test('refuses a name that would pass as an option', async () => {
    await expect(ssoLogin('-x', { env, signal: new AbortController().signal, timeoutMs: 1000, onOutput: () => {} })).rejects.toThrow("That isn't an AWS profile name.");
  });
});
