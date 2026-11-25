// Self-test of the acceptance harness (tests/acceptance/harness.ts) and the stub claude.
// MOCK: tests/stubs/claude stands in for Claude Code (spec 7). tmux is real, on a private server.
// This must pass before the stage suites can fail for the right reason. Run: npm run test:accept -- --grep harness
import { test, expect } from '@playwright/test';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { launchAccept, STUB, STUB_READY_MS, type Accept } from './harness';

const run = promisify(execFile);
let acc: Accept;
test.beforeEach(async () => { acc = await launchAccept(); });
test.afterEach(async () => { await acc?.close(); });

test.describe('harness', () => {
  // A real Claude Code with permissions bypassed must never start in a test: every `claude` resolves to the stub.
  test('claude resolves to the stub, in new panes and in the app', async () => {
    expect((await acc.tmux('run-shell', 'command -v claude')).trim()).toBe(STUB);
    expect((await acc.tmux('show-options', '-gv', 'default-shell')).trim()).toBe('/bin/sh');
    const appPath = await acc.electronApp().evaluate(() => process.env.PATH ?? '');
    const found = appPath.split(':').map((d) => path.join(d, 'claude')).find((f) => fs.existsSync(f));
    expect(found).toBe(STUB);
  });

  test('addSession makes a tmux pane on the private server running the stub', async () => {
    const s = await acc.addSession('selftest');
    expect(await s.received()).toEqual([]);

    // The pane runs the stub directly, so its pid is the one `claude agents --json` reports.
    const panes = await acc.tmux('list-panes', '-a', '-F', '#{pane_id} #{pane_pid} #{session_name}:#{window_index}.#{pane_index}');
    expect(panes).toContain(` ${s.pid} selftest:0.0`);
    const { stdout } = await run('claude', ['agents', '--json'], { env: { ...process.env, PATH: `${path.resolve('tests/stubs')}:${process.env.PATH}`, STUB_STATE: acc.stubState } });
    expect(JSON.parse(stdout)).toEqual([expect.objectContaining({ pid: s.pid, sessionId: s.id, name: 'selftest', status: 'busy',
      cwd: path.join(acc.root, 'work/selftest') })]);

    // The idle screen shows Claude's input box: ❯ followed by a no-break space (findings §2).
    await expect.poll(() => acc.tmux('capture-pane', '-p', '-t', 'selftest')).toContain('❯ ');
    await s.setScreen('ask-menu');
    await expect.poll(() => acc.tmux('capture-pane', '-p', '-t', 'selftest')).toContain('Enter to select · ↑/↓ to navigate · Esc to cancel');
  });

  test('a bracketed paste plus Enter arrives as one message, byte for byte', async () => {
    const s = await acc.addSession('paste');
    const text = 'It\'s "quoted" $HOME `x`; rm -rf / && echo hi\nsecond line 🚀';
    // The sender's steps (spec 6.5), with set-buffer in place of load-buffer's stdin: a bracketed paste, Enter once the
    // pasted text shows in the input box, as the sender waits for it. The bash stub forks per message, so on a busy Mac
    // each one can take seconds to arrive: the polls wait for the stub's own signs, up to the harness's ceiling.
    const screen = () => acc.tmux('capture-pane', '-p', '-t', 'paste');
    const waits = { timeout: STUB_READY_MS };
    await acc.tmux('set-buffer', '-b', 'accept', text);
    await acc.tmux('paste-buffer', '-p', '-d', '-b', 'accept', '-t', 'paste');
    await expect.poll(screen, waits).toContain('  second line 🚀');
    await acc.tmux('send-keys', '-t', 'paste', 'Enter');
    await expect.poll(() => s.received(), waits).toEqual([text]);
    await acc.tmux('send-keys', '-t', 'paste', '-l', 'use 2525');
    await expect.poll(screen, waits).toContain('❯\u00a0use 2525');
    await acc.tmux('send-keys', '-t', 'paste', 'Enter');
    await expect.poll(() => s.received(), waits).toEqual([text, 'use 2525']);

    // Each message also becomes a typed user line in the transcript, next to the harness's own lines.
    await s.say('Pass 3 is done.');
    await s.typeInTerminal('thanks');
    const file = fs.readdirSync(path.join(acc.root, 'projects'), { recursive: true, encoding: 'utf8' }).find((f) => f.endsWith(`${s.id}.jsonl`))!;
    const lines = fs.readFileSync(path.join(acc.root, 'projects', file), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.map((l) => [l.type, l.message.content])).toEqual([
      ['user', text], ['user', 'use 2525'], ['assistant', [{ type: 'text', text: 'Pass 3 is done.' }]], ['user', 'thanks']]);
    for (const l of lines) expect(l).toMatchObject({ sessionId: s.id, cwd: path.join(acc.root, 'work/paste'), entrypoint: 'cli' });
  });

  // MOCK: tests/stubs/lavish-axi stands in for Lavish Editor; its output follows the real captures (findings §3).
  test('addReview serves the page, lists it for the stub lavish-axi, and a poll hands its notes over once', async () => {
    const s = await acc.addSession('rv-self');
    const r = await acc.addReview({ file: 'self.html', sessionName: 'rv-self', listening: false, notes: ['pick option B, "quoted"'] });
    expect(r.file).toBe(path.join(acc.root, 'work/rv-self/.lavish/self.html'));
    expect(r.title).toBe('self');
    const page = await fetch(r.url);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<title>self</title>');
    expect(r.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/session\/[0-9a-f]{16}$/);

    const env = { ...process.env, PATH: `${path.resolve('tests/stubs')}:${process.env.PATH}`, STUB_STATE: acc.stubState };
    const lavish = async (...args: string[]) => (await run('lavish-axi', args, { env })).stdout;
    const fixture = (n: string) => fs.readFileSync(path.resolve('tests/fixtures', n), 'utf8');
    const list = await lavish();
    expect(list).toContain(`sessions[1]{file,status,url,pending_prompts,listener}:\n  ${r.file},feedback,"${r.url}",1,none\n`);
    expect(list.replace(/^sessions[\s\S]*?\nvisual_guidance/m, '')).toBe(fixture('lavish-list.txt').replace(/^sessions[\s\S]*?\nvisual_guidance/m, ''));
    const poll = await lavish('poll', r.file, '--takeover', '--timeout-ms', '5000');
    expect(poll).toContain(`session:\n  file: ${r.file}\n  status: feedback\nprompts[1]{uid,prompt,selector,tag,text}:\n  "","pick option B, \\"quoted\\"","",message,Freeform message\nnext_step: `);
    expect(await lavish('poll', r.file, '--takeover', '--timeout-ms', '5000')).toBe(`session:\n  file: ${r.file}\n  status: waiting\n`);
    expect(await lavish()).toContain(`  ${r.file},open,"${r.url}",0,none\n`);

    // The transcript records the lavish-axi call, so the app can match the review to its session (spec 6.7).
    const file = fs.readdirSync(path.join(acc.root, 'projects'), { recursive: true, encoding: 'utf8' }).find((f) => f.endsWith(`${s.id}.jsonl`))!;
    const line = JSON.parse(fs.readFileSync(path.join(acc.root, 'projects', file), 'utf8').trim());
    expect(line.message.content[0]).toMatchObject({ type: 'tool_use', name: 'Bash', input: { command: `LAVISH_AXI_NO_OPEN=1 lavish-axi ${r.file}` } });

    // An ended session's review: its transcript is on disk under the given uuid, and nothing lists it as running.
    const uuid = '30efa232-db81-49e5-85fe-8e0605e18b8c';
    const ended = await acc.addReview({ file: 'ended.html', sessionName: null, listening: false, notes: [], lastSessionUuid: uuid });
    expect(ended.file).toBe(path.join(acc.root, 'work/ended-30efa232/.lavish/ended.html'));
    expect(fs.readdirSync(path.join(acc.root, 'projects'), { recursive: true, encoding: 'utf8' }).some((f) => f.endsWith(`${uuid}.jsonl`))).toBe(true);
    expect(await lavish()).toContain(`sessions[2]{file,status,url,pending_prompts,listener}:`);
    expect(await acc.webViews()).toEqual([]);
  });

  test('a session outside tmux, window, panels, tray and restart all work', async () => {
    const s = await acc.addSession('loose', { inTmux: false });
    expect(() => process.kill(s.pid, 0)).not.toThrow();
    expect(await acc.tmux('list-panes', '-a', '-F', '#{pane_pid}').catch(() => '')).not.toContain(String(s.pid));   // errors when no pane exists
    expect(await acc.window.title()).toBe('Switchboard');
    expect(await acc.panels()).toEqual([]);
    expect(typeof (await acc.trayTitle())).toBe('string');
    await acc.restart();
    expect(await acc.window.title()).toBe('Switchboard');
  });
});

