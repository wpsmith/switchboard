import type { ThreadImage, ThreadItem } from '../../shared/types';
import { messageImages, SOURCE, sourcePaths } from './images';

export interface ToolUse {
  name: string;
  input: Record<string, unknown>;
  id: string;
}

export interface TranscriptEntry {
  uuid: string;
  parentUuid: string | null;
  type: string;
  ts: number;
  sessionId: string;
  cwd: string;
  entrypoint?: string;
  text: string;
  toolUses: ToolUse[];
  isToolResult: boolean;
  /** The `tool_use_id` of each tool_result block in a user entry. */
  toolResultIds: string[];
  /** The `tool_use_id` of each tool_result block whose text includes REJECTED_TEXT. The text isn't kept. */
  rejectedIds: string[];
  /** The line's `permissionMode`, when it's a string. */
  permissionMode?: string;
  isSidechain: boolean;
  isCrossSession: boolean;
  isSystemOrigin: boolean;
  /** Claude Code's own line for a turn that stopped on an API error (`isApiErrorMessage`). */
  isApiError: boolean;
  /** A user message's images, as references (thread images). */
  images: ThreadImage[];
  /** A meta line's "[Image: source: <path>]" files, for the typed message it follows (joinSources). */
  sources?: string[];
}

/** Claude Code's tool_result text when the user rejects a tool use at its permission prompt. */
export const REJECTED_TEXT = "doesn't want to proceed with this tool use";

export function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (b?.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('\n');
}

/** Extracts agentName from an 'agent-name' transcript line. Returns null if parsing fails or agentName is missing. */
export function extractAgentName(line: string): string | null {
  try {
    const parsed = JSON.parse(line);
    return typeof parsed.agentName === 'string' && parsed.agentName ? parsed.agentName : null;
  } catch {
    return null;
  }
}

/** Claude Code's wrappers for command output, notifications and other sessions: never a message the user typed. */
const NOT_TYPED = /^(?:<(?:bash-|local-command-|command-|task-notification|teammate-message)|\[Request interrupted|Another Claude session sent a message:)/;

/** A user line is the user's own message only if they typed (or queued) it (final review Critical 1). */
function typedByUser(obj: any, text: string): boolean {
  if (obj.isMeta === true || obj.isCompactSummary === true || NOT_TYPED.test(text.trimStart())) return false;
  if (obj.turnOrigin === undefined && obj.promptSource === undefined) return true; // older lines carry no origin
  return obj.turnOrigin === 'human' || obj.promptSource === 'typed' || obj.promptSource === 'queued';
}

/** `at`: the line's byte offset in its transcript, where its images are read again. */
export function parseLine(line: string, at?: number): TranscriptEntry | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  let obj: any;
  try {
    obj = JSON.parse(trimmed);
  } catch {
    return null;
  }

  // Skip unknown types that don't contribute to threads
  const knownTypes = [
    'assistant',
    'user',
    'system',
    'file-history-snapshot',
    'file-history-delta',
    'queue-operation',
    'tools-used',
    'last-prompt',
    'custom-title',
    'agent-name',
    'mode',
    'permission-mode',
    'atis-latch',
  ];

  if (!knownTypes.includes(obj.type)) {
    return null;
  }

  const uuid = obj.uuid || '';
  const parentUuid = obj.parentUuid || null;
  const type = obj.type || '';
  const ts = obj.timestamp ? Date.parse(obj.timestamp) : 0;
  const sessionId = obj.sessionId || obj.session_id || '';
  const cwd = obj.cwd || '';
  const entrypoint = obj.entrypoint;
  const isSidechain = obj.isSidechain === true;

  // Extract text based on type
  let text = '';
  let toolUses: ToolUse[] = [];
  let isToolResult = false;
  const toolResultIds: string[] = [];
  const rejectedIds: string[] = [];
  const permissionMode = typeof obj.permissionMode === 'string' ? obj.permissionMode : undefined;
  let isCrossSession = false;
  let isSystemOrigin = false;
  let images: ThreadImage[] = [];
  let sources: string[] = [];

  if (type === 'assistant') {
    // Assistant messages have message.content array
    const content = obj.message?.content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block.type === 'text') {
          text = block.text || '';
        } else if (block.type === 'tool_use') {
          toolUses.push({
            name: block.name || '',
            input: block.input || {},
            id: block.id || '',
          });
        }
      }
    }
  } else if (type === 'user') {
    // Check if this is a tool result
    const content = obj.message?.content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block?.type !== 'tool_result') continue;
        isToolResult = true;
        if (typeof block.tool_use_id !== 'string') continue;
        toolResultIds.push(block.tool_use_id);
        if (resultText(block.content).includes(REJECTED_TEXT)) rejectedIds.push(block.tool_use_id);
      }
    }

    // Check if this is a cross-session message
    if (obj.origin?.kind === 'peer') {
      isCrossSession = true;
      text = obj.origin.body || '';
    } else if (!isToolResult) {
      // Regular user message
      if (typeof obj.message?.content === 'string') {
        text = obj.message.content;
      } else if (Array.isArray(content)) {
        // Extract text from content blocks; an image's "[Image: source: <path>]" block is its text only when it has no other
        let source = '';
        for (const block of content) {
          if (typeof block === 'string') {
            text = block;
          } else if (block.text && SOURCE.test(block.text.trim())) {
            source ||= block.text;
          } else if (block.text) {
            text = block.text;
          }
        }
        text ||= source;
      }
      isSystemOrigin = !typedByUser(obj, text);
      if (!isSystemOrigin) images = messageImages(content, text, at);
      else if (Array.isArray(content)) sources = sourcePaths(content);
    }
  } else if (type === 'system') {
    text = obj.content || '';
  }

  // Skip entries that don't contribute to threads
  if (
    type === 'assistant' &&
    !text &&
    toolUses.length === 0 &&
    !obj.message?.content?.some((b: any) => b.type === 'thinking')
  ) {
    return null;
  }

  return {
    uuid,
    parentUuid,
    type,
    ts,
    sessionId,
    cwd,
    entrypoint,
    text,
    toolUses,
    isToolResult,
    toolResultIds,
    rejectedIds,
    permissionMode,
    isSidechain,
    isCrossSession,
    isSystemOrigin,
    isApiError: obj.isApiErrorMessage === true,
    images,
    ...(sources.length > 0 && { sources }),
  };
}

export function toThreadItems(entries: TranscriptEntry[], sessionId: string): ThreadItem[] {
  const items: ThreadItem[] = [];
  let pendingTools: { entry: TranscriptEntry; toolUse: ToolUse }[] = [];

  function flushTools() {
    if (pendingTools.length === 0) return;

    const toolNames = pendingTools.map((t) => t.toolUse.name);
    const text = summarizeTools(toolNames);
    const firstEntry = pendingTools[0].entry;

    items.push({
      id: firstEntry.uuid,
      sessionId,
      kind: 'tools',
      ts: firstEntry.ts,
      text,
    });

    pendingTools = [];
  }

  for (const entry of entries) {
    // Skip sidechain lines
    if (entry.isSidechain) continue;

    // Skip tool results
    if (entry.isToolResult) continue;

    // Handle assistant messages
    if (entry.type === 'assistant') {
      // If there are tool uses, add them to pending tools
      if (entry.toolUses.length > 0) {
        for (const toolUse of entry.toolUses) {
          pendingTools.push({ entry, toolUse });
        }
        continue;
      }

      // If there's text, flush pending tools and add the agent message
      if (entry.text) {
        flushTools();
        items.push({
          id: entry.uuid,
          sessionId,
          kind: 'agent',
          ts: entry.ts,
          text: entry.text,
        });
      }
    }

    // Handle user messages
    if (entry.type === 'user' && !entry.isToolResult) {
      // Skip system-originated user lines
      if (entry.isSystemOrigin) {
        continue;
      }

      flushTools();

      let text = entry.text;
      if (entry.isCrossSession) {
        text = `From another session: ${text}`;
      }

      items.push({
        id: entry.uuid,
        sessionId,
        kind: 'user',
        ts: entry.ts,
        text,
        ...(entry.images.length > 0 && { images: entry.images }),
      });
    }
  }

  // Flush any remaining tools
  flushTools();

  return items;
}

/**
 * Thread items for the next entry of a session. `run` holds its tool calls since the last item (and is
 * updated): a run of tool calls becomes one summary item when the run ends. Only tool names are kept.
 */
export function nextItems(run: TranscriptEntry[], entry: TranscriptEntry, sessionId: string): ThreadItem[] {
  if (entry.type === 'assistant' && entry.toolUses.length > 0 && !entry.isSidechain) {
    run.push({ ...entry, toolUses: entry.toolUses.map((t) => ({ ...t, input: {} })) });
    return [];
  }
  if (toThreadItems([entry], sessionId).length === 0) return [];
  return toThreadItems([...run.splice(0), entry], sessionId);
}

export function summarizeTools(names: string[]): string {
  if (names.length === 0) return 'Ran 0 tools';
  if (names.length === 1) return `Ran 1 tool: ${names[0]}`;

  // Count occurrences and track first appearance
  const counts = new Map<string, number>();
  const firstSeen = new Map<string, number>();

  names.forEach((name, index) => {
    counts.set(name, (counts.get(name) || 0) + 1);
    if (!firstSeen.has(name)) {
      firstSeen.set(name, index);
    }
  });

  // Sort by count (desc), then by first seen (asc)
  const sorted = Array.from(counts.entries()).sort((a, b) => {
    const countDiff = b[1] - a[1];
    if (countDiff !== 0) return countDiff;
    return (firstSeen.get(a[0]) || 0) - (firstSeen.get(b[0]) || 0);
  });

  // Format the summary
  const parts = sorted.map(([name, count]) => {
    return count > 1 ? `${name} ×${count}` : name;
  });

  return `Ran ${names.length} tools: ${parts.join(', ')}`;
}

export function askUserQuestions(
  e: TranscriptEntry
): { question: string; options: string[] }[] {
  const results: { question: string; options: string[] }[] = [];

  for (const toolUse of e.toolUses) {
    if (toolUse.name === 'AskUserQuestion') {
      const questions = toolUse.input.questions as any[];
      if (Array.isArray(questions)) {
        for (const q of questions) {
          const question = q.question || '';
          const options = (q.options || []).map((opt: any) => opt.label || '');
          results.push({ question, options });
        }
      }
    }
  }

  return results;
}

export function lavishFiles(e: TranscriptEntry): string[] {
  const files: string[] = [];

  for (const toolUse of e.toolUses) {
    if (toolUse.name === 'Bash') {
      const command = toolUse.input.command as string;
      if (command && command.includes('lavish-axi')) {
        // Extract file path from lavish-axi command
        // Handle env variable prefixes like LAVISH_AXI_NO_OPEN=1
        const match = command.match(/lavish-axi\s+(.+?)(?:\s|$)/);
        if (match) {
          const filePath = match[1].trim();
          // Remove any trailing arguments
          const cleanPath = filePath.split(/\s+/)[0];
          files.push(cleanPath);
        }
      }
    }
  }

  return files;
}
