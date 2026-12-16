// dsh's session log (`<sessions root>/<project key>/<session id>/session.jsonl`, `session-log.ts`)
// read as transcript entries (_plans/cr-live-session-transcript-tool.md, 2.3). dsh appends and
// fsyncs each event as it happens, so the log read mid-run holds every message committed so far.
// The entries are three row types: `assistant/message` (its `text` and `tool-call` blocks;
// `reasoning` is left out), `tool/result` (`tool-result` blocks with `isError`) and
// `user/message` (a prompt or follow-up). The streamed chunk rows — the log's bulk — are
// rejected on their head and never parsed. Every kept line is secret-scrubbed before it is read.

import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

import { isRecord, oneLine } from '@rogo/api-schemas/primitives';

import { scrubTranscriptLine } from '../../../../core/domain/agent-trace-redaction.js';
import {
  type SessionTranscriptEntry,
  TRANSCRIPT_TEXT_MAX_CHARS,
  TRANSCRIPT_TOOL_RESULT_MAX_CHARS,
  type TranscriptToolCall,
  type TranscriptToolResult,
  toolInputLine,
} from '../../../../core/domain/session-transcript.js';
import { absentOrWarn, lineSkipped } from '../state-read.js';

type Json = Record<string, unknown>;

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

// `{"type":"<type>"` — the first key of every row dsh writes.
const KEPT_HEAD = /^\{"type":"(?:assistant\/message|tool\/result|user\/message)"/;

const blocksOf = (content: unknown): Json[] =>
  Array.isArray(content) ? content.filter((block) => isRecord(block)) : [];

// The `text` blocks of a content list, joined.
function textOf(content: unknown): string {
  return blocksOf(content)
    .filter((block) => block['type'] === 'text')
    .map((block) => str(block['text']))
    .filter((text) => text !== '')
    .join(' ')
    .trim();
}

function assistantEntry(at: string | null, data: Json): SessionTranscriptEntry | null {
  const message = data['message'];
  if (!isRecord(message)) return null;
  const toolCalls: TranscriptToolCall[] = blocksOf(message['content'])
    .filter((block) => block['type'] === 'tool-call')
    .map((block) => ({
      name: str(block['name']) || '?',
      input: toolInputLine(block['arguments']),
    }));
  const text = textOf(message['content']);
  if (text === '' && toolCalls.length === 0) return null;
  return {
    at,
    role: 'assistant',
    text: text === '' ? null : oneLine(text, TRANSCRIPT_TEXT_MAX_CHARS),
    toolCalls,
    toolResults: [],
  };
}

function resultEntry(at: string | null, data: Json): SessionTranscriptEntry | null {
  const message = data['message'];
  if (!isRecord(message)) return null;
  const toolResults: TranscriptToolResult[] = blocksOf(message['content'])
    .filter((block) => block['type'] === 'tool-result')
    .map((block) => ({
      isError: block['isError'] === true,
      text: oneLine(textOf(block['content']), TRANSCRIPT_TOOL_RESULT_MAX_CHARS),
    }));
  if (toolResults.length === 0) return null;
  return { at, role: 'user', text: null, toolCalls: [], toolResults };
}

function userEntry(at: string | null, data: Json): SessionTranscriptEntry | null {
  const text = textOf(data['content']);
  if (text === '') return null;
  return {
    at,
    role: 'user',
    text: oneLine(text, TRANSCRIPT_TEXT_MAX_CHARS),
    toolCalls: [],
    toolResults: [],
  };
}

// One line of the log as an entry; null for every other row, and for a torn final line.
function dshTranscriptEntry(raw: string): SessionTranscriptEntry | null {
  if (!KEPT_HEAD.test(raw)) return null;
  let row: unknown;
  try {
    row = JSON.parse(scrubTranscriptLine(raw));
  } catch (error: unknown) {
    lineSkipped('dsh.transcript', raw, error);
    return null;
  }
  if (!isRecord(row) || !isRecord(row['data'])) return null;
  const { type, time, data } = row as { type: unknown; time: unknown; data: Json };
  const at =
    typeof time === 'number' && Number.isFinite(time) ? new Date(time).toISOString() : null;
  if (type === 'assistant/message') return assistantEntry(at, data);
  if (type === 'tool/result') return resultEntry(at, data);
  return userEntry(at, data);
}

// The log from the CR store's copy of the session's folder (one-cr-store 7.3): its `session.jsonl`;
// null when the copy holds none.
export function copiedDshTranscript(
  copied: readonly { readonly relative: string; readonly content: Uint8Array }[],
): SessionTranscriptEntry[] | null {
  const log = copied.find((file) => file.relative === 'session.jsonl');
  if (log === undefined) return null;
  const entries: SessionTranscriptEntry[] = [];
  for (const line of Buffer.from(log.content).toString('utf8').split('\n')) {
    const entry = dshTranscriptEntry(line);
    if (entry !== null) entries.push(entry);
  }
  return entries;
}

// The log's entries, in file order, in one streamed pass; null when the file cannot be read.
export async function readDshTranscript(file: string): Promise<SessionTranscriptEntry[] | null> {
  const entries: SessionTranscriptEntry[] = [];
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- resolved under the configured session root.
  const stream = createReadStream(file, { encoding: 'utf8' });
  const lines = createInterface({ input: stream, crlfDelay: Number.POSITIVE_INFINITY });
  try {
    for await (const line of lines) {
      const entry = dshTranscriptEntry(line);
      if (entry !== null) entries.push(entry);
    }
  } catch (error: unknown) {
    return absentOrWarn(null, { reader: 'dsh.transcript', path: file })(error);
  } finally {
    lines.close();
    stream.destroy();
  }
  return entries;
}
