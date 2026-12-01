import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommandRegistry, UsageError } from '../../../src/main/commands/registry';
import { DEFAULT_SETTINGS } from '../../../src/shared/defaults';

const SEND_ON = { ...DEFAULT_SETTINGS, cli: { ...DEFAULT_SETTINGS.cli, allowSend: true } };

const SEND_OFF = 'Sending text from the terminal is off. Set cli.allowSend to true to allow it.';
const send = (reg: CommandRegistry) => {
  const run = vi.fn(async () => 'typed');
  reg.register({ id: 'agent.send', title: 'Agent: Send Text', category: 'Agent', capability: 'agents.send', runsIn: 'main', run });
  return run;
};

afterEach(() => vi.useRealTimers());

describe('CommandRegistry', () => {
  it('blocks agents.send from the CLI unless cli.allowSend is true', async () => {
    const reg = new CommandRegistry(() => {});
    const run = send(reg);
    expect(await reg.execute('agent.send', {}, { kind: 'cli' }, DEFAULT_SETTINGS)).toEqual({ ok: false, error: SEND_OFF });
    expect(run).not.toHaveBeenCalled();
    expect(await reg.execute('agent.send', { text: 'hi' }, { kind: 'cli' }, SEND_ON)).toEqual({ ok: true, value: 'typed' });
    expect(run).toHaveBeenCalledWith({ text: 'hi' });
  });

  it('marks a UsageError thrown by a handler as usage, so the terminal exits 2', async () => {
    const reg = new CommandRegistry(() => {});
    reg.register({ id: 'x.usage', title: 'X: Usage', category: 'X', runsIn: 'main', run: async () => { throw new UsageError('Name one.'); } });
    reg.register({ id: 'x.fail', title: 'X: Fail', category: 'X', runsIn: 'main', run: async () => { throw new Error('Broke.'); } });
    expect(await reg.execute('x.usage', {}, { kind: 'cli' }, DEFAULT_SETTINGS)).toEqual({ ok: false, usage: true, error: 'Name one.' });
    expect(await reg.execute('x.fail', {}, { kind: 'cli' }, DEFAULT_SETTINGS)).toEqual({ ok: false, error: 'Broke.' });
  });

  it('lets the CLI run asks.answer commands', async () => {
    const reg = new CommandRegistry(() => {});
    reg.register({ id: 'asks.answerOption', title: 'Asks: Answer', category: 'Asks', capability: 'asks.answer', runsIn: 'main', run: async () => 1 });
    expect(await reg.execute('asks.answerOption', {}, { kind: 'cli' }, DEFAULT_SETTINGS)).toEqual({ ok: true, value: 1 });
  });

  it('always runs a capability command for the UI', async () => {
    const reg = new CommandRegistry(() => {});
    send(reg);
    expect(await reg.execute('agent.send', {}, { kind: 'ui' }, DEFAULT_SETTINGS)).toEqual({ ok: true, value: 'typed' });
  });

  it('needs the capability granted to a plugin', async () => {
    const reg = new CommandRegistry(() => {});
    const run = send(reg);
    const r = await reg.execute('agent.send', {}, { kind: 'plugin', id: 'p', granted: ['asks.answer'] }, DEFAULT_SETTINGS);
    expect(r.ok).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(await reg.execute('agent.send', {}, { kind: 'plugin', id: 'p', granted: ['agents.send'] }, DEFAULT_SETTINGS)).toEqual({ ok: true, value: 'typed' });
  });

  it('returns ok:false for an unknown id', async () => {
    expect((await new CommandRegistry(() => {}).execute('nope', {}, { kind: 'ui' }, DEFAULT_SETTINGS)).ok).toBe(false);
  });

  it('turns a thrown handler into ok:false with its message', async () => {
    const reg = new CommandRegistry(() => {});
    reg.register({ id: 'x', title: 'X', category: 'App', runsIn: 'main', run: async () => { throw new Error('boom'); } });
    expect(await reg.execute('x', {}, { kind: 'ui' }, DEFAULT_SETTINGS)).toEqual({ ok: false, error: 'boom' });
  });

  it('gives up on a handler after 30 s', async () => {
    vi.useFakeTimers();
    const reg = new CommandRegistry(() => {});
    reg.register({ id: 'slow', title: 'Slow', category: 'App', runsIn: 'main', run: () => new Promise(() => {}) });
    const p = reg.execute('slow', {}, { kind: 'ui' }, DEFAULT_SETTINGS);
    await vi.advanceTimersByTimeAsync(29_999);
    let settled = false;
    void p.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await p).toEqual({ ok: false, error: 'Slow took longer than 30 s and was stopped.' });
  });

  it("a command's timeoutMs(args) replaces the 30 s limit, and list() leaves the function out", async () => {
    vi.useFakeTimers();
    const reg = new CommandRegistry(() => {});
    const timeoutMs = vi.fn((a: Record<string, unknown>) => (a.wait === true ? 70_000 : 30_000));
    reg.register({ id: 'slow', title: 'Slow', category: 'App', runsIn: 'main', run: () => new Promise(() => {}), timeoutMs });
    const p = reg.execute('slow', { wait: true }, { kind: 'ui' }, DEFAULT_SETTINGS);
    let settled = false;
    void p.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(69_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await p).toEqual({ ok: false, error: 'Slow took longer than 70 s and was stopped.' });
    expect(timeoutMs).toHaveBeenCalledWith({ wait: true });
    expect(reg.list()[0]).not.toHaveProperty('timeoutMs');
  });

  it('sends renderer commands to the window', async () => {
    const toRenderer = vi.fn();
    const reg = new CommandRegistry(toRenderer);
    reg.register({ id: 'app.showCommands', title: 'App: Show All Commands', category: 'App', runsIn: 'renderer' });
    expect(await reg.execute('app.showCommands', { a: 1 }, { kind: 'ui' }, DEFAULT_SETTINGS)).toEqual({ ok: true });
    expect(toRenderer).toHaveBeenCalledWith({ id: 'app.showCommands', args: { a: 1 } });
  });

  it('keeps the first command for a short name and warns about the second', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reg = new CommandRegistry(() => {});
    reg.register({ id: 'a', title: 'A', category: 'App', cli: 'go', runsIn: 'renderer' });
    reg.register({ id: 'b', title: 'B', category: 'App', cli: 'go', runsIn: 'renderer' });
    expect(reg.byShortName('go')?.id).toBe('a');
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('lists plain command info, without handlers', () => {
    const reg = new CommandRegistry(() => {});
    reg.register({ id: 'x', title: 'X', category: 'App', runsIn: 'main', run: async () => {} });
    expect(reg.list()).toEqual([{ id: 'x', title: 'X', category: 'App', runsIn: 'main' }]);
  });
});
