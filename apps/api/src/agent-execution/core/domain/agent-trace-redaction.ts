// G7 — capture governance, enforced at the single capture seam (where the raw
// agent stream first lands) BEFORE anything is persisted. Two levers:
//   1. content gating (`captureContent`): off → metadata/shape only; on → full
//      content, still secret-scrubbed.
//   2. secret scrubbing: always applied to any content that IS persisted.
// Pure functions, unit-tested in isolation.

import path from 'node:path';

import { scrubSecretsInString } from '../../../shared/core/domain/secret-scrub.js';

// The one string scrubber lives in the shared core (run-logging 0.9); re-exported for the
// trace's callers.
export { scrubSecretsInString } from '../../../shared/core/domain/secret-scrub.js';

import type { CapturedToolCall, CapturedTurn } from './agent.js';

const REDACTED = '[REDACTED]';

// A field whose KEY looks secret has its value dropped wholesale.
const SECRET_KEY_RE =
  /(authorization|cookie|passwd|password|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|bearer|credential)/i;

// Tool-input keys that name a filesystem path — under metadata-only capture we
// keep the basename (useful for "what did it touch") but never the full path.
const PATH_KEYS = new Set(['path', 'file_path', 'filepath', 'notebook_path', 'notebookpath']);

// One line of a harness transcript (JSONL), scrubbed by VALUE only
// (run-analysis-service 2.4). The line is parsed and each string value scrubbed
// on its own, so a secret inside an escaped string (a PEM key written with
// `\n`) is matched as the model saw it; keys are left alone, because a
// key-based rule would wipe every `*_tokens` count a transcript carries. A line
// that is not JSON is scrubbed as text.
export function scrubTranscriptLine(line: string): string {
  if (line.trim() === '') return line;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    // silent-catch-ok: parse probe — a line that is not JSON is scrubbed as text
    return scrubSecretsInString(line);
  }
  const scrubbed = scrubStrings(parsed);
  return scrubbed === parsed ? line : JSON.stringify(scrubbed);
}

// Every string value scrubbed by VALUE only, keys left alone (so `previewToken`
// and every `tokensIn` count survive): what a model is shown of a Rogo tool's
// answer goes through it too (`model-redaction.ts`).
export function scrubSecretsInValue(value: unknown): unknown {
  return scrubStrings(value);
}

// Every string value scrubbed; the same object back when nothing changed, so
// an untouched line keeps its bytes.
function scrubStrings(value: unknown): unknown {
  if (typeof value === 'string') return scrubSecretsInString(value);
  if (Array.isArray(value)) {
    const items = value.map((item: unknown) => scrubStrings(item));
    return items.some((item, i) => item !== value.at(i)) ? items : value;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    const scrubbed = entries.map(([k, v]) => [k, scrubStrings(v)] as const);
    return scrubbed.some(([, v], i) => v !== entries.at(i)?.[1])
      ? Object.fromEntries(scrubbed)
      : value;
  }
  return value;
}

// Recursively scrub a JSON-ish value: redact secret-keyed fields, scrub
// secret-looking strings, preserve structure otherwise.
export function scrubValue(key: string | null, value: unknown): unknown {
  if (key !== null && SECRET_KEY_RE.test(key)) return REDACTED;
  if (typeof value === 'string') return scrubSecretsInString(value);
  if (Array.isArray(value)) return value.map((v) => scrubValue(null, v));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, scrubValue(k, v)]),
    );
  }
  return value;
}

// Metadata for one tool-input field — never the full value.
function fieldMetadata(key: string, value: unknown): unknown {
  if (typeof value === 'string') {
    const bytes = Buffer.byteLength(value, 'utf8');
    if (PATH_KEYS.has(key.toLowerCase())) return { basename: path.basename(value), bytes };
    if (key.toLowerCase() === 'command') return { head: value.split(/\s+/)[0] ?? '', bytes };
    return { bytes };
  }
  if (Array.isArray(value)) return { items: value.length };
  if (value !== null && typeof value === 'object') return { keys: Object.keys(value).length };
  return value; // numbers / booleans are not sensitive
}

// Metadata-only view of a tool input: field names + sizes, basenames for paths,
// the head token of a Bash command — never the full content.
function toolInputMetadata(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).map(([k, v]) => [k, fieldMetadata(k, v)]));
}

// An ERROR result is Rogo's own message, not agent content: a schema rejection
// names a field and a type, and carries no repository content, no user data and
// no model output. Deleting it to a byte count is what turned a one-glance
// failure ("submit rejected: assumptions expected object, received string")
// into an hour of reading session files. So error text survives the content
// gate — still secret-scrubbed, and bounded so a huge stderr dump cannot bloat
// every turn row.
const ERROR_SUMMARY_MAX_BYTES = 1024;

function boundBytes(s: string, maxBytes: number): string {
  if (Buffer.byteLength(s, 'utf8') <= maxBytes) return s;
  const kept = Buffer.from(s, 'utf8').subarray(0, maxBytes).toString('utf8');
  // subarray can split a multi-byte char; toString leaves U+FFFD, drop it.
  const clean = kept.endsWith('�') ? kept.slice(0, -1) : kept;
  return `${clean}… [truncated from ${String(Buffer.byteLength(s, 'utf8'))} bytes]`;
}

// Rogo's own error text, kept wherever an error is stored (a refused call's result, an activity
// record's `error_detail`): secret-scrubbed and bounded like a refused call's result.
export function boundedErrorText(s: string): string {
  return boundBytes(scrubSecretsInString(s), ERROR_SUMMARY_MAX_BYTES);
}

function redactResultSummary(call: CapturedToolCall, captureContent: boolean): string | undefined {
  if (call.resultSummary === undefined) return undefined;
  if (captureContent) return scrubSecretsInString(call.resultSummary);
  if (call.isError === true) {
    return boundedErrorText(call.resultSummary);
  }
  return `[${String(Buffer.byteLength(call.resultSummary, 'utf8'))} bytes]`;
}

function redactToolCall(call: CapturedToolCall, captureContent: boolean): CapturedToolCall {
  const input = captureContent
    ? (scrubValue(null, call.input) as Record<string, unknown>)
    : toolInputMetadata(call.input);
  const resultSummary = redactResultSummary(call, captureContent);
  return {
    toolUseId: call.toolUseId,
    name: call.name,
    input,
    ...(resultSummary !== undefined && { resultSummary }),
    ...(call.isError !== undefined && { isError: call.isError }),
  };
}

// Redact one turn for persistence. `text` is dropped under metadata-only
// capture (textBytes is always kept); tool calls are reduced or scrubbed.
export function redactCapturedTurn(turn: CapturedTurn, captureContent: boolean): CapturedTurn {
  const text =
    captureContent && turn.text !== undefined ? scrubSecretsInString(turn.text) : undefined;
  return {
    index: turn.index,
    ...(text !== undefined && { text }),
    textBytes: turn.textBytes,
    toolCalls: turn.toolCalls.map((c) => redactToolCall(c, captureContent)),
    ...(turn.usage !== undefined && { usage: turn.usage }),
    startedAt: turn.startedAt,
    endedAt: turn.endedAt,
  };
}

export function redactCapturedTurns(
  turns: CapturedTurn[],
  captureContent: boolean,
): CapturedTurn[] {
  return turns.map((t) => redactCapturedTurn(t, captureContent));
}
