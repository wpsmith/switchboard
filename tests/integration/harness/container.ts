// Integration harness: a Testcontainers container with real sshd and tmux (see Dockerfile).
// MOCK: the container's `claude` (tests/stubs/claude) and `lavish-axi` (fake-lavish-axi.sh) are
// stand-ins, because the real ones need accounts (spec 7).
// Never touches the user's ~/.ssh: each run makes a fresh key and an ssh config in a temp folder,
// passed to ssh with -F, so neither their config, their known_hosts nor their agent are used.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { GenericContainer, Wait, getContainerRuntimeClient } from 'testcontainers';

const run = promisify(execFile);
const TESTS = path.resolve(import.meta.dirname, '../..');
// A fixed tag that outlives the run, so later builds reuse Docker's layer cache.
const IMAGE = 'switchboard-harness:latest';
const HOST = 'switchboard-harness';

/** opts.beside: ~/.fake is a Docker volume shared with a second container, for execBeside. */
export async function startHarness(opts: { beside?: boolean } = {}): Promise<{
  host: string; // Host alias in configFile: user dev, key auth. `pw@<host>` is the password-only user.
  configFile: string;
  exec(cmd: string[]): Promise<string>; // runs as dev in the container; throws on a non-zero exit
  // With opts.beside: like exec, but in a second container that shares ~/.fake, so it still works
  // while this one is paused (a frozen container can't exec). Appends there are real appends to the same file.
  execBeside(cmd: string[]): Promise<string>;
  pause(): Promise<void>;
  unpause(): Promise<void>;
  stop(): Promise<void>;
}> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-harness-'));
  const key = path.join(dir, 'id_ed25519');
  await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'switchboard-harness', '-f', key]);

  const image = await GenericContainer.fromDockerfile(TESTS, 'integration/harness/Dockerfile').build(IMAGE, { deleteOnExit: false });
  // A named volume starts as a copy of the image's ~/.fake (empty, owned by dev).
  const fake = opts.beside ? [{ source: `sb-harness-fake-${randomUUID().slice(0, 8)}`, target: '/home/dev/.fake' }] : [];
  const c = await image
    .withBindMounts(fake)
    .withExposedPorts(22)
    .withCopyContentToContainer([{ content: fs.readFileSync(`${key}.pub`, 'utf8'), target: '/home/dev/.ssh/authorized_keys', mode: 0o644 }])
    .withWaitStrategy(Wait.forLogMessage(/Server listening on/))
    .start();

  const configFile = path.join(dir, 'ssh_config');
  fs.writeFileSync(
    configFile,
    [
      `Host ${HOST}`,
      `  HostName ${c.getHost()}`,
      `  Port ${c.getMappedPort(22)}`,
      '  User dev',
      `  IdentityFile ${key}`,
      '  IdentitiesOnly yes',
      '  IdentityAgent none',
      `  UserKnownHostsFile ${path.join(dir, 'known_hosts')}`,
      '  StrictHostKeyChecking accept-new',
      '  LogLevel ERROR', // keeps "Permanently added ... to known hosts" out of stderr
      ''
    ].join('\n')
  );

  const beside = fake.length ? await new GenericContainer(IMAGE).withBindMounts(fake).withCommand(['sleep', 'infinity']).start() : undefined;
  const client = (await getContainerRuntimeClient()).container;
  const docker = client.getById(c.getId());
  let paused = false;
  const execIn = async (box: typeof c, cmd: string[]) => {
    const r = await box.exec(cmd, { user: 'dev', workingDir: '/home/dev' });
    if (r.exitCode !== 0) throw new Error(`harness exec ${JSON.stringify(cmd)} exited ${r.exitCode}: ${r.output}`);
    return r.stdout;
  };
  return {
    host: HOST,
    configFile,
    exec: (cmd) => execIn(c, cmd),
    async execBeside(cmd) {
      if (!beside) throw new Error('harness: execBeside needs startHarness({ beside: true })');
      return execIn(beside, cmd);
    },
    async pause() {
      await docker.pause();
      paused = true;
    },
    async unpause() {
      await docker.unpause();
      paused = false;
    },
    async stop() {
      if (paused) await docker.unpause();
      await c.stop();
      await beside?.stop();
      for (const v of fake) await client.dockerode.getVolume(v.source).remove();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}
