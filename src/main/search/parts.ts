import type { HitRole } from '../../shared/search';
import { parseLine, resultText } from '../transcript/parse';

export interface LinePart {
  role: HitRole;
  text: string;
  /** The part's index in its line: a transcript hit's key is `${machine}:${file}:${line}:${i}`. */
  i: number;
}

/**
 * A transcript line split into its searchable parts (search spec 5.3). `parseLine` gives the flags (sidechain, system
 * origin, tool results); the blocks come from the line itself. Null for a line that doesn't parse, or of a type that
 * holds nothing to search, or anything that throws. The text is untrusted data: it is only ever matched and shown as text.
 */
export function linePartsOf(json: string): { uuid: string; sessionId: string; ts: number; parts: LinePart[] } | null {
  try {
    return partsOf(json);
  } catch {
    return null;
  }
}

function partsOf(json: string): { uuid: string; sessionId: string; ts: number; parts: LinePart[] } | null {
  const e = parseLine(json);
  if (!e || !['assistant', 'user', 'system'].includes(e.type)) return null;
  const obj = JSON.parse(json.trim());
  const content: any[] = Array.isArray(obj.message?.content) ? obj.message.content : [];
  const found: [HitRole, string][] = [];

  if (e.type === 'assistant') {
    for (const b of content) {
      if (b?.type === 'text') found.push([e.isSidechain ? 'subagent' : 'claude', b.text]);
      else if (b?.type === 'thinking') found.push(['thinking', b.thinking]);
      else if (b?.type === 'tool_use') found.push(['tool-call', `${b.name} ${JSON.stringify(b.input ?? {})}`]);
    }
  } else if (e.isToolResult) {
    for (const b of content) if (b?.type === 'tool_result') found.push(['tool-output', resultText(b.content)]);
  } else {
    found.push([e.type === 'system' || e.isSystemOrigin ? 'other' : e.isSidechain ? 'subagent' : 'you', e.text]);
  }

  const parts = found
    .filter(([, text]) => typeof text === 'string' && text.length > 0)
    .map(([role, text], i) => ({ role, text, i }));
  return { uuid: e.uuid, sessionId: e.sessionId, ts: e.ts, parts };
}
