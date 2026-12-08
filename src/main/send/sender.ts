import type { Ask, AskKind, CommandRunner, HeldReason, MachineId, MachineState, SendResult, Session } from '../../shared/types';
import { herdrPromptArgv, tmuxPasteSteps } from './commands';
import { menuChoiceKeys, optionKeys } from './keys';
import { canType, classifyScreen, inputDraft, menuOf, promptOptions, promptText, QUESTION_TITLE, unnumbered, type ScreenState } from './screen';
import { isDescendant, parsePs } from '../sessions/panes';
import type { Outcome } from '../../shared/outcome';

const CHECK_MS = 5_000;
const SEND_MS = 10_000;
const RECENT_MAX = 20;
const ECHO_WAIT_MS = 2_000; // how long the pasted text gets to show up in the box before Enter
const OUTCOME_MS = [500, 2_000]; // when, after a key answer, the pane is looked at again
const NOT_SENT = "Your text is in Claude's input box but wasn't sent: ";

type Live = Extract<Session['target'], { kind: 'tmux' | 'herdr' }>;
type Held = { ok: false; held: HeldReason; detail: string };
type Checked = { ok: true; screen: string; blocked: boolean } | Held;

const held = (reason: HeldReason, detail: string): Held => ({ ok: false, held: reason, detail });
const pad = (n: number): string => String(n).padStart(2, '0');

/**
 * Types replies into a session's pane, after checking the pane still runs this session's Claude
 * and shows its input box (spec 6.5). It never retries: Core resends some holds (send/resend.ts).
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
      echoWaitMs?: number;
      outcomeMs?: number[];
    }
  ) {
    this.now = deps.now ?? (() => new Date());
  }

  send(s: Session, text: string): Promise<SendResult> {
    return this.serial(s, async (t, runner, c) => {
      if (c.blocked) return held('menu-showing', 'Claude is showing a menu');
      const state = classifyScreen(c.screen);
      if (!canType(state)) {
        return state === 'unknown' ? held('not-ready', "Claude's input box isn't showing") : held('menu-showing', 'Claude is showing a menu');
      }
      if (inputDraft(c.screen) !== '') {
        return held('error', "Claude's input box already has text in it");
      }
      if (t.kind === 'tmux') {
        const [load, paste, enter] = tmuxPasteSteps(t.pane, text);
        for (const step of [load, paste]) {
          const r = await runner.run(this.tmux(step.argv), { input: step.input, timeoutMs: SEND_MS });
          if (r.code !== 0) return held('error', `${step.argv[1]} failed: ${r.stderr.trim()}`);
        }
        // A menu can come up between the first capture and the Enter, which would pick its default (final review I4).
        const notShown = await this.pasteShown(t, runner);
        if (notShown) return notShown;
        const r = await runner.run(this.tmux(enter.argv), { timeoutMs: SEND_MS });
        if (r.code !== 0) return held('error', `${enter.argv[1]} failed: ${r.stderr.trim()}`);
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

  /** Presses the keys for one of the ask's options, only if the menu on screen is that ask's own (final review C2). */
  pickOption(s: Session, ask: Ask, optionIndex: number): Promise<SendResult> {
    return this.serial(s, async (t, runner, c) => {
      if (ask.options[optionIndex] === undefined) return held('error', 'No such option');
      const state = classifyScreen(c.screen);
      if (state !== 'menu' && state !== 'permission' && state !== 'trust') return held('error', 'No menu is showing');
      if (!showsAsk(ask, c.screen, state)) return held('menu-showing', 'A different menu is showing');
      const keys = unnumbered(state, c.screen) ? menuChoiceKeys(optionIndex) : optionKeys(optionIndex);
      const argv = t.kind === 'tmux' ? this.tmux(['tmux', 'send-keys', '-t', t.pane, ...keys]) : ['herdr', 'agent', 'send-keys', t.pane, ...keys];
      const r = await runner.run(argv, { timeoutMs: SEND_MS });
      return r.code === 0 ? this.receipt(t) : held('error', `send-keys failed: ${(r.stdout + r.stderr).trim()}`);
    });
  }

  /**
   * After pickOption: looks at the pane again at each of outcomeMs, until the ask's menu is gone. Null if the
   * pane can't be read. Not queued: a capture never touches the paste buffer.
   */
  async outcome(s: Session, ask: Ask): Promise<Outcome | null> {
    const t = s.target;
    if (t.kind === 'none') return null;
    const runner = this.deps.runnerFor(t.machine), start = Date.now();
    let o: Outcome = 'open';
    for (const ms of this.deps.outcomeMs ?? OUTCOME_MS) {
      await new Promise((r) => setTimeout(r, Math.max(0, start + ms - Date.now())));
      const argv = t.kind === 'tmux' ? this.tmux(['tmux', 'capture-pane', '-p', '-t', t.pane]) : ['herdr', 'pane', 'read', t.pane, '--source', 'visible'];
      const cap = await runner.run(argv, { timeoutMs: CHECK_MS }).catch(() => null);
      if (!cap || cap.code !== 0) return null;
      o = outcomeOf(ask, cap.stdout);
      if (o !== 'open') return o;
    }
    return o;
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

  /** Captures until the pasted text shows in the input box; a hold result if it doesn't, or a menu came up. */
  private async pasteShown(t: Live, runner: CommandRunner): Promise<Held | null> {
    const until = Date.now() + (this.deps.echoWaitMs ?? ECHO_WAIT_MS);
    for (;;) {
      const cap = await runner.run(this.tmux(['tmux', 'capture-pane', '-p', '-t', t.pane]), { timeoutMs: CHECK_MS });
      if (cap.code !== 0) return held('pane-gone', `${NOT_SENT}tmux pane ${t.label} is gone`);
      const state = classifyScreen(cap.stdout);
      if (canType(state) && inputDraft(cap.stdout) !== '') return null;
      // 'error', not 'menu-showing': the text is in the box already, so it must never be resent on its own.
      if (state === 'menu' || state === 'permission' || state === 'trust') return held('error', `${NOT_SENT}Claude is showing a menu`);
      if (Date.now() >= until) {
        return held('error', NOT_SENT + (canType(state) ? "Claude's input box looks empty" : "Claude's input box isn't showing"));
      }
      await new Promise((r) => setTimeout(r, 100));
    }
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

/** What `screen` shows after answering `ask`: its menu gone, still up, or a different menu in its place. */
export function outcomeOf(ask: Ask, screen: string): Outcome {
  const state = classifyScreen(screen);
  if (state !== 'menu' && state !== 'permission' && state !== 'trust') return 'closed';
  return showsAsk(ask, screen, state) ? 'open' : 'other';
}

// The screen states each kind of ask's menu shows as. Edit, create and MCP approvals classify as a generic menu.
const ASK_SCREENS: Partial<Record<AskKind, ScreenState[]>> = { 'question-prompt': ['menu'], permission: ['permission', 'menu'], trust: ['trust'] };
const norm = (s: string): string => s.replace(/\s+/g, ' ').trim();

/**
 * True when the menu on screen is this ask's: the right kind, its options first in the menu's own list,
 * and (question prompts) the same question, or (others) the ask's question in the prompt and each line of its
 * context a whole line of it. Read the way the detector reads it (`promptOptions`, `promptText`), so its own asks match.
 */
function showsAsk(ask: Ask, screen: string, state: ScreenState): boolean {
  if (!ASK_SCREENS[ask.kind]?.includes(state)) return false;
  const shown = promptOptions(screen);
  if (ask.options.some((o, i) => norm(o) !== norm(shown[i] ?? ''))) return false;
  if (ask.kind === 'question-prompt') {
    return norm(menuOf(screen, state).prompt.filter((l) => !QUESTION_TITLE.test(l)).join(' ')) === norm(ask.question);
  }
  const p = promptText(screen);
  const lines = [p.question, ...p.context.split('\n')].map(norm);
  const inQuestion = !norm(ask.question) || ` ${lines.join(' ')} `.includes(` ${norm(ask.question)} `);
  return inQuestion && ask.context.split('\n').every((l) => !norm(l) || lines.includes(norm(l)));
}
