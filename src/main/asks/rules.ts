export interface DetectResult {
  isAsk: boolean;
  blockedCue: boolean;
  wentAheadCue: boolean;
  /** A `! command` for the user to run: structural, so a model doesn't override it. */
  runThis: boolean;
  options: string[];
  question: string;
}

/** Waits on the user's OK ("…and on your OK to stop the workers", "needs your approval before it runs"). */
const YOUR_OK = /\b(?:on|for|needs?|wants?|get)\s+your\s+(?:OK|okay|go-ahead|approval|sign-off|say-so)\b/i;

/** Request cues in prose (spec 6.4.1): each asks the user for something. An offer ("I can fix it if you want") has none. */
const ASK_PATTERNS = [
  /\bshould\s+I\b/i,
  /\bdo\s+you\s+(?:want|prefer)\b/i,
  /\b(?:can|could|would)\s+you\b/i,
  /\bI\s+need\s+(?:you|your|the|a|an|to\s+know)\b/i,
  /\bI\s+(?:don't|do\s+not)\s+know\s+(?:your|which|what|whether)\b/i,
  /\blet\s+me\s+know\b/i,
  /\bwaiting\s+(?:for|on)\s+(?:you|your)\b/i,
  /\bI'll\s+wait\s+(?:for\s+you|until\s+you|on\s+you)\b/i,
  /\bplease\b/i,
  /\bsay\s+when\b/i,
  YOUR_OK,
  // A choice of actions for the user, with no question: "Commit and push them there, or I can copy them over as a
  // patch." The corpus's optional offers ("I can fix them if you want") never put "or I can" after an alternative.
  /,\s*or\s+I\s+(?:can|could)\b/i
];

const WENT_AHEAD_CUES = [
  /for\s+now\b/i,
  /going\s+with\b/i,
  /carrying\s+on\b/i,
  /until\s+you\s+say\b/i,
  /unless\s+you\b/i,
  /using\s+the\s+default\b/i
];

const BLOCKED_CUES = [
  /waiting\s+(?:for|on)\s+(?:you|your)\b/i,
  /before\s+I\s+continue\b/i,
  /I'll\s+wait\b/i,
  YOUR_OK
];

/** A command for the user to run at Claude's prompt (`! aws sso login`): Claude Code's way of asking them to run it. */
const RUN_THIS = /(?:^|`)!\s[a-z]/m;

/** Spaces as long as the text they stand for, so a match in the masked message is at the same place in the message. */
const blank = (m: string): string => ' '.repeat(m.length);

/** The message without code, URLs, quoted lines and table rows: those can hold a "?" or "which" that asks nothing. Same length. */
function withoutCode(text: string): string {
  return text
    .replace(/```[\s\S]*?(?:```|$)/g, blank)
    .replace(/`[^`\n]*`/g, blank)
    .replace(/\bhttps?:\/\/\S+/g, blank)
    .replace(/^\s*>.*$/gm, blank)
    .replace(/^[ \t]*\|.*$/gm, blank); // ponytail: rows with a leading pipe only; a pipe-less table row still counts
}

/** The sentence that asks: the question, else the first sentence with a request cue ("Let me know which key: CUT or PCD."). */
function askingSentence(text: string, code: string, question: string): string {
  if (question) return question;
  for (const m of code.matchAll(/[^.!?\n]+[.!?]?/g)) {
    if (ASK_PATTERNS.some((re) => re.test(m[0])) || /^[\W\d]*which\b/i.test(m[0])) return text.slice(m.index, m.index + m[0].length).trim();
  }
  return '';
}

/** The list right under the text up to `end` ("Which store?\n\n1. Postgres\n2. SQLite"): the question's choices. */
function choiceList(text: string, end: number): string {
  const items: string[] = [];
  for (const line of text.slice(end).split('\n').slice(1)) {
    if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) items.push(line);
    else if (line.trim() || items.length) break;
  }
  return items.join('\n');
}

/** The options (a model's) that the sentence asking names, or the list under it; one from elsewhere is dropped. */
export function keepAsked(options: string[], text: string): string[] {
  const asking = askingSentence(text, withoutCode(text), detectByRules(text).question);
  if (!asking) return [];
  const where = `${asking}\n${choiceList(text, text.indexOf(asking) + asking.length)}`.toLowerCase();
  return options.filter((o) => o.trim() && where.includes(o.trim().toLowerCase()));
}

export function detectByRules(text: string): DetectResult {
  const result: DetectResult = {
    isAsk: false,
    blockedCue: false,
    wentAheadCue: false,
    runThis: RUN_THIS.test(text),
    options: [],
    question: ''
  };

  const code = withoutCode(text);
  const p = code.replace(/"[^"\n]*"|\u201c[^\u201d\n]*\u201d/g, ' '); // and without quoted text
  const sentences = p.split(/(?<=[.!?])\s+|\n+/);
  // A question sentence, and "which" only in question form: sentence-initial (or in a question sentence).
  const hasQuestionMark = sentences.some((s) => /\?[\s*_)\]]*$/.test(s));
  const whichQuestion = sentences.some((s) => /^[\W\d]*which\b/i.test(s));
  const hasAskPattern = ASK_PATTERNS.some((pattern) => pattern.test(p));

  result.isAsk = hasQuestionMark || whichQuestion || hasAskPattern || result.runThis;

  if (!result.isAsk) {
    return result;
  }

  // Check for went-ahead cues
  result.wentAheadCue = WENT_AHEAD_CUES.some(pattern => pattern.test(text));

  // Check for blocked cues
  result.blockedCue = BLOCKED_CUES.some(pattern => pattern.test(text));

  // The question sentence, found where code can't hold its "?", then taken from the message so its code stays
  if (hasQuestionMark) {
    const questionMatch = /[^.!\n]*\?/.exec(code);
    if (questionMatch) {
      result.question = text.slice(questionMatch.index, questionMatch.index + questionMatch[0].length).trim();
    }
  }

  // Options only from the sentence that asks, after a colon in it ("Which key: CUT or PCD?"): an "X, Y or Z" elsewhere
  // in the message is part of what it says, not a choice
  const asking = askingSentence(text, code, result.question);
  const searchText = asking.slice(asking.indexOf(':') + 1);

  // Helper to clean option by removing common verb/word prefixes
  const cleanOption = (opt: string): string => {
    return opt.trim().replace(/^(?:I\s+use\s+|be\s+|use\s+|have\s+|do\s+)/i, '').trim();
  };

  // Helper to check if a string looks like a valid option (not question text)
  const looksLikeOption = (opt: string): boolean => {
    const cleaned = cleanOption(opt);
    // An option typically: starts with capital/number, or is very short (1-2 words), and doesn't contain question verbs
    if (/^[A-Z0-9]/.test(cleaned)) return true; // Starts with capital or number
    if (cleaned.split(/\s+/).length <= 2 && !/\b(should|it|the|a|an)\b/i.test(cleaned)) return true;
    return false;
  };

  // Pattern for "X or Y" or "X, Y or Z"
  // Match whole phrases (1-3 words) like "10 MB" or simple words like "1025"
  const phrasePattern = '\\w+(?:\\s+\\w+){0,2}';

  // First try "X, Y or Z" pattern (three options)
  const complexOrMatch = searchText.match(new RegExp(`(${phrasePattern}),\\s+(${phrasePattern})\\s+or\\s+(${phrasePattern})(?:[\\?\\.,]|$)`, 'i'));
  if (complexOrMatch && looksLikeOption(complexOrMatch[1])) {
    result.options = [cleanOption(complexOrMatch[1]), cleanOption(complexOrMatch[2]), cleanOption(complexOrMatch[3])];
  } else {
    // Try "X or Y" pattern (two options)
    const simpleOrMatch = searchText.match(new RegExp(`(${phrasePattern})\\s+or\\s+(${phrasePattern})(?:[\\?\\.,]|$)`, 'i'));
    if (simpleOrMatch) {
      result.options = [cleanOption(simpleOrMatch[1]), cleanOption(simpleOrMatch[2])];
    }
  }

  return result;
}

export function isStatusRequest(text: string): boolean {
  const lowerText = text.toLowerCase().trim();

  // Exclude imperative uses like "update the X"
  if (/^update\s+the\s+\w+/i.test(text)) {
    return false;
  }

  // Check if it starts with status keywords
  if (lowerText.startsWith('status') || lowerText.startsWith('where are you')) {
    return true;
  }

  // Check for "give me an update" or similar request patterns
  if (lowerText.includes('give me an update') || lowerText.includes('give me a status')) {
    return true;
  }

  // Single word "status?" or "update?" at start
  if (/^(status|update)\??$/i.test(text)) {
    return true;
  }

  return false;
}
