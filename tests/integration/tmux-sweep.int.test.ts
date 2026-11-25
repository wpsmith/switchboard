// The sweep against real private tmux servers: it clears a crashed run's server and stale sockets, and leaves alone a
// server whose owner is alive, one without a pid in its name, and anything outside the test prefixes.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { killTmux, sweepTmux, TMUX_DIR, tmuxSocket } from '../tmux-sweep';

const tag = Math.random().toString(36).slice(2, 8);
const dead = `switchboard-test-999999-sw${tag}`;        // pid 999999 is above macOS's pid limit, so never alive
const mine = tmuxSocket('switchboard-test-');            // this process owns it
const noPid = `switchboard-accept-sw${tag}`;
const other = `sweepcheck-${process.pid}-${tag}`;
const stale = `switchboard-test-999999-st${tag}`;
const start = (s: string) => execFileSync('tmux', ['-L', s, '-f', '/dev/null', 'new-session', '-d', 'sleep 300']);
const up = (s: string) => { try { execFileSync('tmux', ['-L', s, 'list-sessions'], { stdio: 'ignore' }); return true; } catch { return false; } };

afterAll(async () => { for (const s of [dead, mine, noPid, other, stale]) await killTmux(s); });

test('sweepTmux clears dead-owner servers and stale sockets only', async () => {
  for (const s of [dead, mine, noPid, other]) start(s);
  fs.mkdirSync(TMUX_DIR, { recursive: true });
  fs.writeFileSync(path.join(TMUX_DIR, stale), '');   // a socket file with no server behind it

  const cleared = await sweepTmux();
  expect(cleared).toEqual(expect.arrayContaining([dead, stale]));
  expect(cleared).not.toEqual(expect.arrayContaining([mine]));
  expect([up(dead), fs.existsSync(path.join(TMUX_DIR, stale))]).toEqual([false, false]);
  expect([up(mine), up(noPid), up(other)]).toEqual([true, true, true]);
});
