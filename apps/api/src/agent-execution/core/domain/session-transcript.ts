// A session's transcript as the CR read tools show it (_plans/cr-live-session-transcript-tool.md):
// each entry what the model said and called, or what was sent to it, cut to fixed caps. A harness
// reads its own file into these (`IHeadlessAgentRunner.readTranscript`); the format is the
// harness's, the shape is this. PURE.

import { oneLine } from '@rogo/api-schemas/primitives';

export const TRANSCRIPT_TEXT_MAX_CHARS = 500;
export const TRANSCRIPT_TOOL_INPUT_MAX_CHARS = 200;
export const TRANSCRIPT_TOOL_RESULT_MAX_CHARS = 300;

export interface TranscriptToolCall {
  readonly name: string;
  // The input, on one line, cut.
  readonly input: string;
}

export interface TranscriptToolResult {
  readonly isError: boolean;
  // Its first characters, on one line.
  readonly text: string;
}

// What a runner's `readTranscript` says when the harness keeps no transcript Rogo reads — told
// apart from `null`, a transcript that is not there (yet).
export const KEEPS_NO_TRANSCRIPT = 'keeps_none';

export interface SessionTranscriptEntry {
  readonly at: string | null;
  // `assistant`: the model's. `user`: sent to it — tool results, a prompt, a follow-up.
  readonly role: 'assistant' | 'user';
  readonly text: string | null;
  readonly toolCalls: readonly TranscriptToolCall[];
  readonly toolResults: readonly TranscriptToolResult[];
}

// A runner's read: the entries, `null` when the file is not there, or `KEEPS_NO_TRANSCRIPT`.
export type TranscriptRead = SessionTranscriptEntry[] | null | typeof KEEPS_NO_TRANSCRIPT;

// A tool's input as one short line: a string as it is, else its JSON.
export function toolInputLine(input: unknown): string {
  if (input === undefined || input === null) return '';
  const text = typeof input === 'string' ? input : JSON.stringify(input);
  return oneLine(text, TRANSCRIPT_TOOL_INPUT_MAX_CHARS);
}
