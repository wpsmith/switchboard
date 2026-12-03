// Notification titles (notification rules spec 2): the rules' title at once, and the model's when it answers in time.
// A model's title is only kept when it's grounded in the message: it may not bring in a word or number of its own.
import type { AskKind, NotifyEvent } from '../../shared/types';

export interface TitleInput {
  /** The session's name, which the title starts with. */
  name: string;
  event: NotifyEvent;
  /** What the title is about: the ask's question and context, the turn's last message, or the hook's message. */
  text: string;
}

export interface TitleResult {
  title: string;
  subtitle?: string;
  /** For a finished turn only: the type the model gave it, when it's another (failed, or info). */
  event?: NotifyEvent;
}

const RULE_MAX = 60;
const TITLE_MAX = 70;
const SUBTITLE_MAX = 90;
/** How much of the message the model is shown. */
export const TITLE_TEXT_MAX = 2000;

/** `text` on one line, cut at a word to `max` characters with "…". */
export function cut(text: string, max = RULE_MAX): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const head = t.slice(0, max - 1), sp = head.lastIndexOf(' ');
  return (sp > max / 2 ? head.slice(0, sp) : head).replace(/[\s,;:.-]+$/, '') + '…';
}

/** The first line of a prompt that says something, cut. */
const firstLine = (text: string): string => cut(text.split('\n').find((l) => l.trim()) ?? '');

/** The title when there's no model's (notification rules spec 2, the rules' table). */
export function rulesTitle(r: { event: NotifyEvent; name: string; kind?: AskKind; question?: string }): string {
  const { name } = r, q = firstLine(r.question ?? '');
  const asks = (): string => {
    if (r.kind === 'failure') return `${name} stopped with an error`;
    if (r.kind === 'trust') return `${name} asks you to trust this folder`;
    if (r.kind === 'permission') return q ? `${name} needs permission: ${q}` : `${name} needs permission`;
    return q ? `${name} asks: ${q}` : `${name} is waiting on you`;
  };
  switch (r.event) {
    case 'blocked': return asks();
    case 'reminder': return `Still waiting: ${asks()}`;
    case 'went-ahead': return `${name} asked and carried on`;
    case 'failed': return `${name} stopped with an error`;
    case 'turn-finished': return `${name} finished`;
    case 'update': return `${name} sent the update you asked for`;
    case 'info': return q ? `${name}: ${q}` : name;
    default: return name;
  }
}

export const TITLE_SYSTEM =
  'You write the title of a desktop notification about a message from a coding agent. The title is at most 60 characters, ' +
  'starts with the agent\'s name, and says what the agent needs or did, e.g. "api-refactor finished: tests pass", ' +
  '"infra-plan needs permission to run terraform", "docs-site asks which theme to use". Use only facts and words from the ' +
  'message: never add a number, name or detail it does not have. The subtitle is one more fact from the message, at most 80 ' +
  'characters, or empty. For a finished turn, type is "failed" if the message says it failed or hit an error, "info" if it ' +
  'only reports progress or says nothing was done or decided, else "finished". Reply with only a JSON object, no other text: ' +
  '{"type": "finished", "failed" or "info", "title": "...", "subtitle": "..."}.';

export const TITLE_SCHEMA = {
  type: 'object',
  properties: { type: { type: 'string', enum: ['finished', 'failed', 'info'] }, title: { type: 'string' }, subtitle: { type: 'string' } },
  required: ['type', 'title', 'subtitle'],
  additionalProperties: false
};

const EVENT_WORDS: Record<NotifyEvent, string> = {
  blocked: 'it asks and waits for an answer', 'went-ahead': 'it asked and carried on', update: 'it answers a status request',
  reminder: 'it still waits for an answer', failed: 'it stopped with an error', machine: 'a machine needs attention',
  'turn-finished': 'it finished its turn', 'not-sent': "a message to it wasn't sent", info: 'a message from it'
};

/** What the model is asked about. */
export const titlePrompt = (i: TitleInput): string =>
  `Agent: ${i.name}\nEvent: ${EVENT_WORDS[i.event]}\nMessage:\n${i.text.slice(0, TITLE_TEXT_MAX)}`;

/**
 * Words a title may use that its message needn't have: they say what kind of notification it is. Everything else of
 * four letters or more must be in the message.
 */
const FRAME = new Set(
  ('needs need asks asked wants wanted waiting waits still finished finish failed fails stopped error permission approve approval ' +
    'answer reply question choose choice pick which what whether update status done ready carried carrying assumed guessed ' +
    'with from that this your about into over').split(' ')
);

const stem = (w: string): string => w.toLowerCase().slice(0, 5);

/** Every word of four letters or more in `title`, but the name and FRAME's, and every number, is in `text` (by its first five letters). */
export function grounded(title: string, text: string, name: string): boolean {
  const src = text.toLowerCase();
  const words = new Set((src.match(/[a-z][a-z'-]*/g) ?? []).map(stem));
  const has = (w: string) => [...words].some((x) => x.startsWith(stem(w)));
  for (const w of title.replace(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), ' ').match(/[A-Za-z][A-Za-z'-]{3,}/g) ?? []) {
    const lw = w.toLowerCase().replace(/['-]+$/, '');
    if (FRAME.has(lw)) continue;
    if (!has(lw)) return false;
  }
  for (const n of title.match(/\d+(?:[.,]\d+)?/g) ?? []) if (!src.includes(n)) return false;
  return true;
}

const MODEL_EVENT: Record<string, NotifyEvent> = { finished: 'turn-finished', failed: 'failed', info: 'info' };

/** The model's title from its reply, or null when there's none or it isn't grounded in the message. */
export function parseTitle(reply: string, input: TitleInput, objects: (t: string) => Iterable<unknown>): TitleResult | null {
  for (const v of objects(reply)) {
    const o = v as { title?: unknown; subtitle?: unknown; type?: unknown };
    if (typeof o.title !== 'string' || !o.title.trim()) continue;
    let title = o.title.replace(/\s+/g, ' ').trim().replace(/^["']|["']$/g, '');
    if (!title.toLowerCase().startsWith(input.name.toLowerCase())) title = `${input.name}: ${title}`;
    title = cut(title, TITLE_MAX);
    if (!grounded(title, input.text, input.name)) return null;
    const sub = typeof o.subtitle === 'string' ? cut(o.subtitle, SUBTITLE_MAX) : '';
    const event = input.event === 'turn-finished' && typeof o.type === 'string' ? MODEL_EVENT[o.type] : undefined;
    return { title, ...(sub && grounded(sub, input.text, input.name) && { subtitle: sub }), ...(event && event !== 'turn-finished' && { event }) };
  }
  return null;
}
