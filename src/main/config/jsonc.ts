// JSONC for settings.json and keybindings.json (spec 5.4): JSON plus // and /* */ comments and trailing
// commas. Edits splice the original text at token offsets, so comments, key order, formatting and keys
// the app doesn't know survive untouched. Hand-written: no dependencies (plan, Global Constraints).

export interface JsoncError {
  line: number;
  column: number;
  message: string;
}

/** One member of an object, or one element of an array. Offsets index the original text. */
interface Entry {
  key?: string;
  start: number; // the key, or the element
  valueStart: number;
  end: number; // just past the value
  comma: number; // the comma after it, or -1
}

interface Container {
  isArray: boolean;
  open: number;
  close: number;
  entries: Entry[];
}

class ParseError extends Error {
  constructor(
    readonly offset: number,
    message: string,
  ) {
    super(message);
  }
}

interface Token {
  type: '{' | '}' | '[' | ']' | ':' | ',' | 'string' | 'literal' | 'eof';
  start: number;
  end: number;
  value?: unknown;
}

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const WORD = /[A-Za-z_$][\w$]*/y;
const LITERALS: Record<string, unknown> = { true: true, false: false, null: null };
// Deeper nesting would overflow the stack (a RangeError, not a ParseError). No real config gets close.
const MAX_DEPTH = 256;

/** Throws ParseError. `root` is the top-level object or array, if that's what the text holds. */
function parse(text: string): { value: unknown; root?: Container } {
  const n = text.length;
  let pos = 0;
  let prevEnd = 0;
  let root: Container | undefined;

  function scan(): Token {
    for (;;) {
      const c = text[pos];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || (c === '\uFEFF' && pos === 0)) pos++;
      else if (text.startsWith('//', pos)) {
        const nl = text.indexOf('\n', pos);
        pos = nl < 0 ? n : nl + 1;
      } else if (text.startsWith('/*', pos)) {
        const endc = text.indexOf('*/', pos + 2);
        if (endc < 0) throw new ParseError(pos, 'Unterminated comment');
        pos = endc + 2;
      } else break;
    }
    const start = pos;
    if (pos >= n) return { type: 'eof', start, end: n };
    const c = text[pos];
    if ('{}[]:,'.includes(c)) return { type: c as Token['type'], start, end: ++pos };
    if (c === '"') {
      let i = pos + 1;
      while (i < n && text[i] !== '"' && text[i] !== '\n' && text[i] !== '\r') i += text[i] === '\\' ? 2 : 1;
      if (text[i] !== '"') throw new ParseError(start, 'Unterminated string');
      pos = i + 1;
      try {
        return { type: 'string', start, end: pos, value: JSON.parse(text.slice(start, pos)) };
      } catch {
        throw new ParseError(start, 'Invalid string');
      }
    }
    for (const re of [NUMBER, WORD]) {
      re.lastIndex = pos;
      const m = re.exec(text);
      if (!m) continue;
      const word = m[0];
      if (re === WORD && !(word in LITERALS)) throw new ParseError(start, `Unexpected '${word}'`);
      pos += word.length;
      return { type: 'literal', start, end: pos, value: re === NUMBER ? Number(word) : LITERALS[word] };
    }
    throw new ParseError(start, `Unexpected '${c}'`);
  }

  let tok = scan();
  const type = (): Token['type'] => tok.type; // a function: TS would otherwise keep a stale narrowing across advance()
  const advance = (): void => {
    prevEnd = tok.end;
    tok = scan();
  };
  const unexpected = (expected?: string): ParseError =>
    new ParseError(
      tok.start,
      type() === 'eof'
        ? 'Unexpected end of file'
        : `Unexpected '${text.slice(tok.start, tok.end)}'${expected ? `, expected ${expected}` : ''}`,
    );

  function value(depth: number): unknown {
    if (type() === 'string' || type() === 'literal') {
      const v = tok.value;
      advance();
      return v;
    }
    if (type() !== '{' && type() !== '[') throw unexpected('a value');
    if (depth >= MAX_DEPTH) throw new ParseError(tok.start, 'Nested too deeply');
    const isArray = type() === '[';
    const close = isArray ? ']' : '}';
    const open = tok.start;
    advance();
    const out: unknown[] | Record<string, unknown> = isArray ? [] : {};
    const entries: Entry[] = [];
    while (type() !== close) {
      const start = tok.start;
      let key: string | undefined;
      if (!isArray) {
        if (type() !== 'string') throw unexpected(`a key or '${close}'`);
        key = tok.value as string;
        advance();
        if (type() !== ':') throw unexpected("':'");
        advance();
      }
      const valueStart = tok.start;
      const v = value(depth + 1);
      const end = prevEnd;
      if (Array.isArray(out)) out.push(v);
      // defineProperty, not assignment: a "__proto__" key stays an ordinary key.
      else Object.defineProperty(out, key!, { value: v, writable: true, enumerable: true, configurable: true });
      let comma = -1;
      if (type() === ',') {
        comma = tok.start;
        advance();
      } else if (type() !== close) throw unexpected(`',' or '${close}'`);
      entries.push({ key, start, valueStart, end, comma });
    }
    if (depth === 0) root = { isArray, open, close: tok.start, entries };
    advance();
    return out;
  }

  if (type() === 'eof') return { value: undefined };
  const v = value(0);
  if (type() !== 'eof') throw unexpected();
  return { value: v, root };
}

function lineCol(text: string, offset: number): { line: number; column: number } {
  const before = text.slice(0, offset).split('\n');
  return { line: before.length, column: before[before.length - 1].length + 1 };
}

/** Empty or comment-only text is `undefined` with no errors (a file the user hasn't filled in yet). */
export function parseJsonc(text: string): { value: unknown; errors: JsoncError[] } {
  try {
    return { value: parse(text).value, errors: [] };
  } catch (e) {
    if (!(e instanceof ParseError)) throw e;
    return { value: undefined, errors: [{ ...lineCol(text, e.offset), message: e.message }] };
  }
}

/** Parses for an edit. A broken file is never rewritten: the caller shows the error instead. */
function parseForEdit(text: string): { value: unknown; root?: Container } {
  try {
    return parse(text);
  } catch (e) {
    if (!(e instanceof ParseError)) throw e;
    throw new Error(`JSONC error on line ${lineCol(text, e.offset).line}: ${e.message}`);
  }
}

const splice = (text: string, from: number, to: number, insert: string): string =>
  text.slice(0, from) + insert + text.slice(to);
const lineStart = (text: string, i: number): number => text.lastIndexOf('\n', i - 1) + 1;
const blank = (s: string): boolean => s.trim() === '';
const eolOf = (text: string): string => (text.includes('\r\n') ? '\r\n' : '\n');

/** The indentation of the first entry, if it starts its own line; otherwise two spaces. */
function indentOf(text: string, c: Container): string {
  const first = c.entries[0];
  if (!first) return '  ';
  const ls = lineStart(text, first.start);
  return ls > c.open && blank(text.slice(ls, first.start)) ? text.slice(ls, first.start) : '  ';
}

function serialize(v: unknown, multiline: boolean, unit: string, eol: string): string {
  const s = multiline ? JSON.stringify(v, null, unit) : JSON.stringify(v);
  if (s === undefined) throw new Error('Value is not JSON');
  return s.replace(/\n/g, eol + unit);
}

/** Adds `prefix + value` as the container's last entry, matching the file's layout. */
function insertLast(text: string, c: Container, prefix: string, v: unknown): string {
  const eol = eolOf(text);
  const unit = indentOf(text, c);
  const last = c.entries.at(-1);
  const inside = text.slice(c.open + 1, c.close);
  if (!last && blank(inside) && !inside.includes('\n')) {
    return splice(text, c.open + 1, c.close, eol + unit + prefix + serialize(v, true, unit, eol) + eol);
  }
  const ls = lineStart(text, c.close);
  if (ls > c.open && blank(text.slice(ls, c.close))) {
    // The closing bracket has its own line: the new entry goes on the line before it, after any comments.
    const out = splice(text, ls, ls, unit + prefix + serialize(v, true, unit, eol) + eol);
    return last && last.comma < 0 ? splice(out, last.end, last.end, ',') : out;
  }
  const at = !last ? c.open + 1 : last.comma >= 0 ? last.comma + 1 : last.end;
  const sep = last && last.comma < 0 ? ', ' : ' ';
  return splice(text, at, at, sep + prefix + serialize(v, false, unit, eol));
}

function removeEntry(text: string, c: Container, i: number): string {
  const e = c.entries[i];
  const prev = c.entries[i - 1];
  if (e.comma < 0 && prev) {
    // The last entry takes the comma before it along.
    if (blank(text.slice(prev.end, e.start).replace(',', ''))) return splice(text, prev.end, e.end, '');
    // A comment sits between them: keep it, drop the comma and the entry separately.
    return splice(removeSpan(text, e.start, e.end), prev.comma, prev.comma + 1, '');
  }
  return removeSpan(text, e.start, e.comma >= 0 ? e.comma + 1 : e.end);
}

/** Removes [from, to), and the whole line when nothing else is on it. */
function removeSpan(text: string, from: number, to: number): string {
  const ls = lineStart(text, from);
  const nl = text.indexOf('\n', to);
  const le = nl < 0 ? text.length : nl;
  if (blank(text.slice(ls, from)) && blank(text.slice(to, le))) return splice(text, ls, nl < 0 ? le : le + 1, '');
  while (text[to] === ' ' || text[to] === '\t') to++;
  return splice(text, from, to, '');
}

/**
 * Sets a top-level key of an object, or removes it when `value` is `undefined`. Every other byte is kept.
 * New keys use the file's indentation (two spaces by default). Throws on a broken file or a non-object.
 */
export function setTopLevelKey(text: string, key: string, value: unknown | undefined): string {
  const { value: current, root } = parseForEdit(text);
  if (current === undefined) {
    if (value === undefined) return text;
    const eol = eolOf(text);
    const fresh = `{${eol}  ${JSON.stringify(key)}: ${serialize(value, true, '  ', eol)}${eol}}${eol}`;
    return blank(text) ? fresh : text.trimEnd() + eol + fresh;
  }
  if (!root || root.isArray) throw new Error('Expected a JSON object at the top level');
  // With duplicate keys, the last one is in effect (as in JSON.parse).
  const i = root.entries.map((e) => e.key).lastIndexOf(key);
  if (value === undefined) {
    // Remove every copy, one at a time, so offsets stay fresh.
    return i < 0 ? text : setTopLevelKey(removeEntry(text, root, i), key, undefined);
  }
  if (i < 0) return insertLast(text, root, `${JSON.stringify(key)}: `, value);
  const e = root.entries[i];
  const multiline = text.slice(root.open, root.close).includes('\n');
  return splice(text, e.valueStart, e.end, serialize(value, multiline, indentOf(text, root), eolOf(text)));
}

/** Appends to a top-level array, keeping every other byte. Throws on a broken file or a non-array. */
export function appendToArray(text: string, value: unknown): string {
  const { value: current, root } = parseForEdit(text);
  if (current === undefined) {
    const eol = eolOf(text);
    const fresh = `[${eol}  ${serialize(value, true, '  ', eol)}${eol}]${eol}`;
    return blank(text) ? fresh : text.trimEnd() + eol + fresh;
  }
  if (!root || !root.isArray) throw new Error('Expected a JSON array at the top level');
  return insertLast(text, root, '', value);
}
