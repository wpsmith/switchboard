export interface DetectResult {
  isAsk: boolean;
  blockedCue: boolean;
  wentAheadCue: boolean;
  options: string[];
  question: string;
}

const ASK_PATTERNS = [
  /should\s+I\b/i,
  /\bwhich\b/i,
  /do\s+you\s+want/i,
  /can\s+you\b/i,
  /would\s+you\b/i,
  /\bI\s+need\b/i,
  /let\s+me\s+know\b/i,
  /waiting\s+for\b/i,
  /I'll\s+wait\b/i,
  /before\s+I\s+continue\b/i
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
  /waiting\s+for\b/i,
  /before\s+I\s+continue\b/i,
  /I'll\s+wait\b/i
];

export function detectByRules(text: string): DetectResult {
  const result: DetectResult = {
    isAsk: false,
    blockedCue: false,
    wentAheadCue: false,
    options: [],
    question: ''
  };

  // Check if text contains a question mark
  const hasQuestionMark = text.includes('?');

  // Check for ask patterns
  const hasAskPattern = ASK_PATTERNS.some(pattern => pattern.test(text));

  // Determine if it's an ask
  result.isAsk = hasQuestionMark || hasAskPattern;

  if (!result.isAsk) {
    return result;
  }

  // Check for went-ahead cues
  result.wentAheadCue = WENT_AHEAD_CUES.some(pattern => pattern.test(text));

  // Check for blocked cues
  result.blockedCue = BLOCKED_CUES.some(pattern => pattern.test(text));

  // Extract question (sentence with ? or the main ask phrase)
  if (hasQuestionMark) {
    const questionMatch = text.match(/[^.!]*\?/);
    if (questionMatch) {
      result.question = questionMatch[0].trim();
    }
  }

  // Extract options from question or text after colon
  const colonMatch = text.match(/:\s*([^.!?]+)/);
  const searchText = colonMatch ? colonMatch[1] : result.question || text;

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
