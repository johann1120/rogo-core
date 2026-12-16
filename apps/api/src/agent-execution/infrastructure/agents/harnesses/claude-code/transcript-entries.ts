// Claude Code's transcript (`<CLAUDE_CONFIG_DIR>/projects/<slug>/<sessionId>.jsonl`) read as
// transcript entries (_plans/cr-live-session-transcript-tool.md, 2.2). One JSON object per line;
// the entries are the `assistant` lines (text, `tool_use`) and the `user` lines (a prompt or
// follow-up as text, `tool_result` with `is_error`). Thinking, attachments and the SDK's own
// bookkeeping lines are left out. Every line is secret-scrubbed before it is read. The parse is
// pure; `readClaudeTranscript` reads the file.

import { readFile } from 'node:fs/promises';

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
import { claudeTranscriptFiles } from './transcript-files.js';

type Json = Record<string, unknown>;

// A tool result's content: a string, or a list of blocks whose text is joined.
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => (isRecord(block) && typeof block['text'] === 'string' ? block['text'] : ''))
    .filter((text) => text !== '')
    .join(' ');
}

interface Blocks {
  texts: string[];
  toolCalls: TranscriptToolCall[];
  toolResults: TranscriptToolResult[];
}

// One content block into the text, tool calls or tool results it adds to.
function addBlock(block: unknown, into: Blocks): void {
  if (!isRecord(block)) return;
  const kind = block['type'];
  if (kind === 'text' && typeof block['text'] === 'string') into.texts.push(block['text']);
  if (kind === 'tool_use') {
    into.toolCalls.push({
      name: typeof block['name'] === 'string' ? block['name'] : '?',
      input: toolInputLine(block['input']),
    });
  }
  if (kind === 'tool_result') {
    into.toolResults.push({
      isError: block['is_error'] === true,
      text: oneLine(resultText(block['content']), TRANSCRIPT_TOOL_RESULT_MAX_CHARS),
    });
  }
}

function blocksOf(content: unknown): Blocks {
  const blocks: Blocks = { texts: [], toolCalls: [], toolResults: [] };
  if (typeof content === 'string') blocks.texts.push(content);
  else if (Array.isArray(content)) for (const block of content) addBlock(block, blocks);
  return blocks;
}

function entryOf(line: Json): SessionTranscriptEntry | null {
  const role = line['type'];
  if (role !== 'assistant' && role !== 'user') return null;
  const message = line['message'];
  if (!isRecord(message)) return null;
  const { texts, toolCalls, toolResults } = blocksOf(message['content']);
  const joined = texts.join(' ').trim();
  if (joined === '' && toolCalls.length === 0 && toolResults.length === 0) return null;
  return {
    at: typeof line['timestamp'] === 'string' ? line['timestamp'] : null,
    role,
    text: joined === '' ? null : oneLine(joined, TRANSCRIPT_TEXT_MAX_CHARS),
    toolCalls,
    toolResults,
  };
}

// The main transcript file of a session, read as entries; null when it is not there (a session
// that has not written yet, or one whose cwd is gone). `recorded`: the files a finished run
// recorded, read when the cwd is not known — the main one is `<sessionId>.jsonl`.
export async function readClaudeTranscript(
  configDir: string,
  cwd: string,
  sessionId: string,
  recorded?: readonly string[],
): Promise<SessionTranscriptEntry[] | null> {
  const [file] =
    cwd === '' && recorded !== undefined
      ? recorded.filter((path) => path.endsWith(`/${sessionId}.jsonl`))
      : claudeTranscriptFiles(configDir, cwd, sessionId);
  if (file === undefined) return null;
  let text: string;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the harness's own layout
    text = await readFile(file, 'utf8');
  } catch (error: unknown) {
    return absentOrWarn(null, { reader: 'claude.transcript', path: file })(error);
  }
  return claudeTranscriptEntries(text);
}

// The main transcript of a session from the CR store's copy of its files (one-cr-store 7.3): the
// `<sessionId>.jsonl` the first reported path is; null when the copy holds none.
export function copiedClaudeTranscript(
  sessionId: string,
  copied: readonly { readonly relative: string; readonly content: Uint8Array }[],
): SessionTranscriptEntry[] | null {
  const main = copied.find((file) => file.relative === `${sessionId}.jsonl`);
  return main === undefined
    ? null
    : claudeTranscriptEntries(Buffer.from(main.content).toString('utf8'));
}

// The transcript's entries, in file order. A line that is not JSON is skipped. Sidechain lines (a
// subagent's, written into the main file by older SDKs) are left out: the main session is read.
export function claudeTranscriptEntries(text: string): SessionTranscriptEntry[] {
  const entries: SessionTranscriptEntry[] = [];
  for (const raw of text.split('\n')) {
    if (raw.trim() === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(scrubTranscriptLine(raw));
    } catch (error: unknown) {
      lineSkipped('claude.transcript', raw, error);
      continue;
    }
    if (!isRecord(parsed) || parsed['isSidechain'] === true) continue;
    const entry = entryOf(parsed);
    if (entry !== null) entries.push(entry);
  }
  return entries;
}
