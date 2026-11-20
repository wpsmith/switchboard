import type { CommandRunner, HeldReason, MachineId, MachineState, SendResult, Session } from '../../shared/types';
import { herdrPromptArgv, tmuxPasteSteps } from './commands';
import { menuChoiceKeys, optionKeys } from './keys';
import { canType, classifyScreen, inputDraft } from './screen';
import { isDescendant, parsePs } from '../sessions/panes';

const CHECK_MS = 5_000;
const SEND_MS = 10_000;
const RECENT_MAX = 20;

type Live = Extract<Session['target'], { kind: 'tmux' | 'herdr' }>;
type Held = { ok: false; held: HeldReason; detail: string };
type Checked = { ok: true; screen: string; blocked: boolean } | Held;

const held = (reason: HeldReason, detail: string): Held => ({ ok: false, held: reason, detail });
const pad = (n: number): string => String(n).padStart(2, '0');

/**
 * Types replies into a session's pane, after checking the pane still runs this session's Claude
 * and shows its input box (spec 6.5). Nothing that is held is ever retried later.
 */
export class Sender {
  // ponytail: one global queue. tmux's 'switchboard' paste buffer is shared by every pane on a
  // server, so two sends must never interleave; per-machine queues if sends ever get slow.
  private queue: Promise<unknown> = Promise.resolve();
  private readonly sent = new Map<string, { text: string; ts: number }[]>();
  private readonly now: () => Date;

  constructor(
    private readonly deps: {
      runnerFor(m: MachineId): CommandRunner;
      machineState(m: MachineId): MachineState;
      tmuxPrefix?: string[];
      now?: () => Date;
    }
  ) {
    this.now = deps.now ?? (() => new Date());
  }

  send(s: Session, text: string): Promise<SendResult> {
    return this.serial(s, async (t, runner, c) => {
      if (c.blocked) return held('menu-showing', 'Claude is showing a menu');
      const state = classifyScreen(c.screen);
      if (!canType(state)) {
        return state === 'unknown' ? held('error', "Claude's input box isn't showing") : held('menu-showing', 'Claude is showing a menu');
      }
      if (inputDraft(c.screen) !== '') {
        return held('error', "Claude's input box already has text in it");
      }
      if (t.kind === 'tmux') {
        for (const step of tmuxPasteSteps(t.pane, text)) {
          const r = await runner.run(this.tmux(step.argv), { input: step.input, timeoutMs: SEND_MS });
          if (r.code !== 0) return held('error', `${step.argv[1]} failed: ${r.stderr.trim()}`);
        }
      } else {
        const r = await runner.run(herdrPromptArgv(t.pane, text), { timeoutMs: SEND_MS });
        if (r.code !== 0) {
          const out = r.stdout + r.stderr;
          return out.includes('agent_blocked') ? held('menu-showing', 'Claude is showing a menu') : held('error', `herdr agent prompt failed: ${out.trim()}`);
        }
      }
      const list = this.sent.get(s.id) ?? [];
      list.push({ text, ts: this.now().getTime() });
      this.sent.set(s.id, list.slice(-RECENT_MAX));
      return this.receipt(t);
    });
  }

  pickOption(s: Session, optionIndex: number): Promise<SendResult> {
    return this.serial(s, async (t, runner, c) => {
      const state = classifyScreen(c.screen);
      const keys =
        state === 'trust' || (state === 'menu' && c.screen.includes('Held message from another session'))
          ? menuChoiceKeys(optionIndex)
          : state === 'menu' || state === 'permission'
            ? optionKeys(optionIndex)
            : null;
      if (!keys) return held('error', 'No menu is showing');
      const argv = t.kind === 'tmux' ? this.tmux(['tmux', 'send-keys', '-t', t.pane, ...keys]) : ['herdr', 'agent', 'send-keys', t.pane, ...keys];
      const r = await runner.run(argv, { timeoutMs: SEND_MS });
      return r.code === 0 ? this.receipt(t) : held('error', `send-keys failed: ${(r.stdout + r.stderr).trim()}`);
    });
  }

  /** The last 20 texts sent to this session, oldest first, so the detector can mark them source 'app'. */
  recent(sessionId: string): { text: string; ts: number }[] {
    return [...(this.sent.get(sessionId) ?? [])];
  }

  private serial(s: Session, act: (t: Live, runner: CommandRunner, c: { screen: string; blocked: boolean }) => Promise<SendResult>): Promise<SendResult> {
    const p = this.queue.then(async (): Promise<SendResult> => {
      const t = s.target;
      if (t.kind === 'none') return held('read-only', 'This session is not in tmux or herdr');
      try {
        if (this.deps.machineState(t.machine) !== 'connected') return held('machine-offline', `${t.machine} is not connected`);
        const runner = this.deps.runnerFor(t.machine);
        const c = t.kind === 'tmux' ? await this.checkTmux(s, t, runner) : await this.checkHerdr(s, t, runner);
        return c.ok ? await act(t, runner, c) : c;
      } catch (e) {
        return held('error', e instanceof Error ? e.message : String(e));
      }
    });
    this.queue = p;
    return p;
  }

  private async checkTmux(s: Session, t: Live, runner: CommandRunner): Promise<Checked> {
    const d = await runner.run(this.tmux(['tmux', 'display-message', '-p', '-t', t.pane, '#{pane_pid}']), { timeoutMs: CHECK_MS });
    if (d.code !== 0) return held('pane-gone', `tmux pane ${t.label} is gone`);
    const panePid = Number(d.stdout.trim());
    const ps = await runner.run(['ps', '-A', '-o', 'pid=,ppid='], { timeoutMs: CHECK_MS });
    if (ps.code !== 0) return held('error', `ps failed: ${ps.stderr.trim()}`);
    if (s.pid === null || (s.pid !== panePid && !isDescendant(s.pid, panePid, parsePs(ps.stdout)))) {
      return held('wrong-process', `tmux pane ${t.label} no longer runs this session`);
    }
    const cap = await runner.run(this.tmux(['tmux', 'capture-pane', '-p', '-t', t.pane]), { timeoutMs: CHECK_MS });
    if (cap.code !== 0) return held('pane-gone', `tmux pane ${t.label} is gone`);
    return { ok: true, screen: cap.stdout, blocked: false };
  }

  private async checkHerdr(s: Session, t: Live, runner: CommandRunner): Promise<Checked> {
    const g = await runner.run(['herdr', 'agent', 'get', t.pane], { timeoutMs: CHECK_MS });
    if (g.code !== 0) return held('pane-gone', `herdr pane ${t.label} is gone`);
    // `agent get` wraps one agent in result.agent (tests/fixtures/herdr-agent-get.json, herdr 0.9.1).
    const j = JSON.parse(g.stdout) as { result?: { agent?: HerdrAgent } & HerdrAgent };
    const a = j.result?.agent ?? j.result;
    if (a?.agent_session?.value !== s.id) return held('wrong-process', `herdr pane ${t.label} no longer runs this session`);
    const r = await runner.run(['herdr', 'pane', 'read', t.pane, '--source', 'visible'], { timeoutMs: CHECK_MS });
    if (r.code !== 0) return held('pane-gone', `herdr pane ${t.label} is gone`);
    return { ok: true, screen: r.stdout, blocked: a.agent_status === 'blocked' };
  }

  private tmux(argv: string[]): string[] {
    return argv[0] === 'tmux' ? ['tmux', ...(this.deps.tmuxPrefix ?? []), ...argv.slice(1)] : argv;
  }

  private receipt(t: Live): SendResult {
    const d = this.now();
    return { ok: true, receipt: `Typed into ${t.kind} pane ${t.label} at ${pad(d.getHours())}:${pad(d.getMinutes())}` };
  }
}

interface HerdrAgent {
  agent_status?: string;
  agent_session?: { value?: string };
}
