// Reviews over SSH against the harness container: real sshd and grep, and the container's MOCK
// `lavish-axi` (tests/integration/harness/fake-lavish-axi.sh, spec 7), which prints the listing and poll
// files written here. MOCK: `send` records the message instead of typing it (typing is Task 13's to test).
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import { SshRunner } from '../../src/main/exec/ssh';
import { Reviews } from '../../src/main/lavish/reviews';
import { Repo } from '../../src/main/store/repo';
import { openDb } from '../../src/main/store/db';
import type { Session } from '../../src/shared/types';
import { startHarness } from './harness/container';

type Harness = Awaited<ReturnType<typeof startHarness>>;

const FILE = '/home/dev/work/.lavish/notes.html';
const SID = '7d0c1e22-5b7a-4c1e-9f3d-2a6b8e4f0c11';
const PROJECTS = '/home/dev/.claude/projects';
const listing = `sessions[1]{file,status,url,pending_prompts,listener}:\n  ${FILE},feedback,"http://127.0.0.1:4387/session/0a1b2c3d4e5f6071",3,none\n`;
const poll = `session:\n  file: ${FILE}\n  status: feedback\nprompts[3]{uid,prompt,selector,tag,text}:\n` +
  `  "","First: keep the header","",message,Freeform message\n` +
  `  "","Second, with \\"quotes\\" and a comma","",message,Freeform message\n` +
  `  "",Third note,"",message,Freeform message\nnext_step: "..."\n`;
const lavishCall = JSON.stringify({ type: 'assistant', uuid: 'u-1', parentUuid: null, isSidechain: false, timestamp: new Date().toISOString(),
  sessionId: SID, cwd: '/home/dev/work', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't-1', name: 'Bash',
    input: { command: `LAVISH_AXI_NO_OPEN=1 lavish-axi ${FILE}` } }] } });

describe('Reviews over the harness', () => {
  let h: Harness;
  const controlDir = fs.mkdtempSync('/tmp/sb-ctl-'); // /tmp: macOS caps socket paths at 104 bytes
  const write = (file: string, text: string) => h.exec(['sh', '-c', 'mkdir -p "$(dirname "$2")" && printf %s "$1" > "$2"', 'sh', text, file]);

  beforeAll(async () => {
    h = await startHarness();
    await write('/home/dev/.fake/lavish-list.txt', listing);
    await write('/home/dev/.fake/lavish-poll.txt', poll);
    await write(`${PROJECTS}/-home-dev-work/${SID}.jsonl`, lavishCall + '\n');
  }, 300_000);

  afterAll(async () => {
    await h?.stop();
    fs.rmSync(controlDir, { recursive: true, force: true });
  });

  test('the listing and the poll output are parsed, and the notes come out in order', async () => {
    const live: Session = { id: SID, machine: h.host, name: 'notes', cwd: '/home/dev/work', transcriptPath: '', pid: 1, status: 'idle',
      target: { kind: 'tmux', machine: h.host, pane: '%0', label: 'notes:0.0' }, muted: false, lastActivity: 0 };
    const sent: string[] = [];
    const reviews = new Reviews({
      repo: new Repo(openDb(':memory:')),
      runner: new SshRunner({ host: h.host, controlDir, configFile: h.configFile }),
      projectsDir: PROJECTS,
      sessions: () => [live],
      send: async (_id, text) => (sent.push(text), { ok: true, receipt: 'sent' }),
      now: Date.now,
      title: async () => null
    });
    const [r] = await reviews.poll();
    expect(r).toMatchObject({ file: FILE, title: 'notes', pendingNotes: 3, listening: false, sessionId: SID, lastSessionUuid: SID });
    expect(await reviews.relayNotes(r!.id)).toMatchObject({ ok: true });
    expect(sent).toEqual(['My 3 notes on the review "notes":\n1. First: keep the header\n2. Second, with "quotes" and a comma\n3. Third note']);
    // The poll used the notes up.
    expect(await reviews.relayNotes(r!.id)).toEqual({ ok: false, held: 'error', detail: 'No notes to send' });
  });
});
