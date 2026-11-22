import { describe, expect, it } from 'vitest';
import { parseArgv, type CliRegistry } from '../../../src/cli/argv';
import { CommandRegistry } from '../../../src/main/commands/registry';
import { registerBuiltins } from '../../../src/main/commands/builtins';
import type { CoreApi } from '../../../src/shared/ipc';

// The real built-in commands (plan Task 4), so the short names and arg specs are the shipped ones.
const reg = new CommandRegistry(() => {});
registerBuiltins(reg, {} as CoreApi, { focusWindow: () => {}, toWindow: () => {} });
const CWD = '/work/repo';
const lookup = (aliases: Record<string, string> = {}): CliRegistry => ({
  byShortName: (n) => reg.byShortName(n),
  byId: (id) => reg.list().find((c) => c.id === id),
  aliases
});
const parse = (argv: string[], aliases?: Record<string, string>, exists = (p: string) => p === CWD) => parseArgv(argv, CWD, lookup(aliases), exists);

describe('parseArgv (spec 5.6)', () => {
  it('runs app.focus with no arguments', () => {
    expect(parse([])).toEqual({ kind: 'run', id: 'app.focus', args: {}, json: false });
  });

  it('opens an existing folder, resolved against the cwd', () => {
    expect(parse(['.'])).toEqual({ kind: 'run', id: 'agents.openFolder', args: { folder: CWD }, json: false });
    expect(parse(['/abs/x'], {}, (p) => p === '/abs/x')).toMatchObject({ id: 'agents.openFolder', args: { folder: '/abs/x' } });
  });

  it('maps new with a positional folder and flags to agent.newSession', () => {
    expect(parse(['new', './x', '--name', 'a', '--prompt', 'hi there'])).toEqual({
      kind: 'run', id: 'agent.newSession', args: { folder: `${CWD}/x`, name: 'a', prompt: 'hi there' }, json: false
    });
  });

  it('gives new the current folder when none is named', () => {
    expect(parse(['new', '--name', 'a'])).toMatchObject({ args: { folder: CWD, name: 'a' } });
  });

  it('sets json for waiting --json', () => {
    expect(parse(['waiting', '--json'])).toEqual({ kind: 'run', id: 'asks.listWaiting', args: {}, json: true });
  });

  it('runs any command with --command and its flags', () => {
    expect(parse(['--command', 'asks.markHandled', '--askId', 'q1'])).toEqual({ kind: 'run', id: 'asks.markHandled', args: { askId: 'q1' }, json: false });
  });

  it('merges --json-args', () => {
    expect(parse(['--command', 'asks.answerOption', '--json-args', '{"askId":"q1","index":2}'])).toMatchObject({ args: { askId: 'q1', index: 2 } });
    expect(parse(['--command', 'asks.answerOption', '--json-args', '[1]'])).toMatchObject({ kind: 'usage' });
  });

  it('maps a positional to the first positional arg', () => {
    expect(parse(['--command', 'agent.send', '--id', 's1', 'hello'])).toMatchObject({ args: { id: 's1', text: 'hello' } });
  });

  it('runs the user’s aliases', () => {
    expect(parse(['w'], { w: 'asks.listWaiting' })).toMatchObject({ kind: 'run', id: 'asks.listWaiting' });
    expect(parse(['w2'], { w2: 'waiting' })).toMatchObject({ kind: 'run', id: 'asks.listWaiting' });
  });

  it('ignores an alias named like a built-in, with a warning', () => {
    const r = parse(['new', '.'], { new: 'asks.listWaiting' });
    expect(r).toMatchObject({ kind: 'run', id: 'agent.newSession' });
    expect(r.kind === 'run' && r.warning).toContain('new');
  });

  it('gives usage for an unknown name, an unknown flag or a missing value', () => {
    for (const argv of [['nosuch'], ['waiting', '--nope'], ['new', '--name'], ['--command', 'no.such'], ['waiting', 'extra']]) {
      const r = parse(argv);
      expect(r.kind, argv.join(' ')).toBe('usage');
      expect(r.kind === 'usage' && r.message).toContain('switchboard --help');
    }
  });

  it('knows --help and --version', () => {
    expect(parse(['--help'])).toEqual({ kind: 'help' });
    expect(parse(['-h'])).toEqual({ kind: 'help' });
    expect(parse(['--version'])).toEqual({ kind: 'version' });
  });
});
