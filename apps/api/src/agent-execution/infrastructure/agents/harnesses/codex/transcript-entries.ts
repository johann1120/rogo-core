// Codex's rollout (`$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<ts>-<threadId>.jsonl`, `rollout.ts`)
// read as transcript entries (_plans/cr-live-session-transcript-tool.md, 2.3). One JSON object per
// line; the entries are its `response_item` lines: a `message` from the assistant (`output_text`)
// or the user (`input_text`), a `function_call` / `custom_tool_call` (the model's tool calls —
// `exec` is Codex's code-mode tool, Rogo's MCP tools are called from inside it), and their
// `*_output`. Developer messages, reasoning (encrypted), sub-agent messages and the `event_msg`
// stream are left out. Codex writes no error flag on a tool output: only `exec`'s own
// "Script failed" marks one. Every line is secret-scrubbed before it is read. The parse is pure;
// `readCodexTranscript` reads the file.

import { isRecord, oneLine } from '@rogo/api-schemas/primitives';

import { scrubTranscriptLine } from '../../../../core/domain/agent-trace-redaction.js';
import {
  type SessionTranscriptEntry,
  TRANSCRIPT_TEXT_MAX_CHARS,
  TRANSCRIPT_TOOL_RESULT_MAX_CHARS,
  toolInputLine,
} from '../../../../core/domain/session-transcript.js';
import { lineSkipped } from '../state-read.js';
import { readRollout } from './rollout.js';

type Json = Record<string, unknown>;

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

// `exec`'s own words for a script that threw (the other outputs say "Script completed").
const EXEC_FAILED = 'Script failed';

// A content list's texts joined, or a string as it is.
function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => (isRecord(block) ? str(block['text']) : ''))
    .filter((text) => text !== '')
    .join(' ');
}

function messageEntry(at: string | null, payload: Json): SessionTranscriptEntry | null {
  const role = payload['role'];
  if (role !== 'assistant' && role !== 'user') return null;
  const text = textOf(payload['content']).trim();
  if (text === '') return null;
  return {
    at,
    role,
    text: oneLine(text, TRANSCRIPT_TEXT_MAX_CHARS),
    toolCalls: [],
    toolResults: [],
  };
}

function callEntry(at: string | null, payload: Json, input: unknown): SessionTranscriptEntry {
  const name = str(payload['name']) || '?';
  const namespace = str(payload['namespace']);
  return {
    at,
    role: 'assistant',
    text: null,
    toolCalls: [
      { name: namespace === '' ? name : `${namespace}.${name}`, input: toolInputLine(input) },
    ],
    toolResults: [],
  };
}

function outputEntry(at: string | null, payload: Json): SessionTranscriptEntry {
  const text = textOf(payload['output']);
  return {
    at,
    role: 'user',
    text: null,
    toolCalls: [],
    toolResults: [
      {
        isError: payload['type'] === 'custom_tool_call_output' && text.startsWith(EXEC_FAILED),
        text: oneLine(text, TRANSCRIPT_TOOL_RESULT_MAX_CHARS),
      },
    ],
  };
}

function entryOf(line: Json): SessionTranscriptEntry | null {
  if (line['type'] !== 'response_item') return null;
  const payload = line['payload'];
  if (!isRecord(payload)) return null;
  const at = typeof line['timestamp'] === 'string' ? line['timestamp'] : null;
  switch (payload['type']) {
    case 'message': {
      return messageEntry(at, payload);
    }
    case 'function_call': {
      return callEntry(at, payload, payload['arguments']);
    }
    case 'custom_tool_call': {
      return callEntry(at, payload, payload['input']);
    }
    case 'function_call_output':
    case 'custom_tool_call_output': {
      return outputEntry(at, payload);
    }
    default: {
      return null;
    }
  }
}

// The rollout of a thread, read as entries; null when it is not there (a session that has not
// written yet, or a state dir this process does not see).
export async function readCodexTranscript(
  codexHome: string,
  threadId: string,
): Promise<SessionTranscriptEntry[] | null> {
  if (threadId === '') return null;
  const text = await readRollout(codexHome, threadId);
  return text === null ? null : codexTranscriptEntries(text);
}

// The rollout from the CR store's copy of the session's files (one-cr-store 7.3): the one file the
// harness reported; null when the copy holds none.
export function copiedCodexTranscript(
  copied: readonly { readonly relative: string; readonly content: Uint8Array }[],
): SessionTranscriptEntry[] | null {
  const [rollout] = copied;
  return rollout === undefined
    ? null
    : codexTranscriptEntries(Buffer.from(rollout.content).toString('utf8'));
}

// The rollout's entries, in file order. A line that is not JSON (a torn tail) is skipped.
export function codexTranscriptEntries(text: string): SessionTranscriptEntry[] {
  const entries: SessionTranscriptEntry[] = [];
  for (const raw of text.split('\n')) {
    if (!raw.includes('"response_item"')) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(scrubTranscriptLine(raw));
    } catch (error: unknown) {
      lineSkipped('codex.transcript', raw, error);
      continue;
    }
    if (!isRecord(parsed)) continue;
    const entry = entryOf(parsed);
    if (entry !== null) entries.push(entry);
  }
  return entries;
}
