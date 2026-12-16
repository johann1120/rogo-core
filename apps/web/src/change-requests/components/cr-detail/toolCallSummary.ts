// One stored tool call (`agent_turns.tool_calls[]`) → the line the Transcript
// tab prints for it: the tool, a short target, and whether it failed.
//
// The input arrives already redacted by the api
// (apps/api/src/agent-execution/core/domain/agent-trace-redaction.ts), in one of two shapes:
//   - content capture (CAPTURE_AGENT_CONTENT=1): the scrubbed input itself —
//     `{ file_path: 'apps/web/README.md' }`, `{ command: 'pnpm test' }`.
//   - metadata only: every field reduced to its size — a path-keyed field to
//     `{ basename, bytes }`, `command` to `{ head, bytes }` (its first token),
//     any other string to `{ bytes }`.
// The target is read from whatever is stored: the full value when it is there,
// else the basename / head the redaction kept. Nothing the redaction dropped is
// guessed back — a metadata-only `pattern` is `{ bytes }`, so it prints nothing.

export interface StoredToolCall {
  readonly name: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly isError?: boolean | undefined;
}

export interface ToolCallSummary {
  readonly tool: string;
  // `null` when the stored input names nothing printable.
  readonly target: string | null;
  readonly failed: boolean;
}

// The keys the redaction treats as paths (its PATH_KEYS) — the ones whose
// metadata-only form keeps a basename.
const PATH_KEYS: ReadonlySet<string> = new Set([
  'path',
  'file_path',
  'filepath',
  'notebook_path',
  'notebookpath',
]);
const COMMAND_KEYS: ReadonlySet<string> = new Set(['command']);
const PATTERN_KEYS: ReadonlySet<string> = new Set(['pattern']);
// Printed only when stored as the string itself; metadata-only keeps no part.
const OTHER_KEYS: ReadonlySet<string> = new Set(['url', 'query']);

// The first field whose key is one of `keys` — matched case-insensitively,
// as the redaction matches them.
function fieldOf(input: Readonly<Record<string, unknown>>, keys: ReadonlySet<string>): unknown {
  for (const [key, value] of Object.entries(input)) {
    if (keys.has(key.toLowerCase())) return value;
  }
  return undefined;
}

function propOf(value: unknown, prop: string): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return Object.entries(value).find(([key]) => key === prop)?.[1];
}

function text(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

// The full path when captured; the basename when only metadata was.
function pathTarget(value: unknown): string | null {
  return text(value) ?? text(propOf(value, 'basename'));
}

// The full command when captured; else its first token, with an ellipsis when
// the stored byte count says the command went on past it.
function commandTarget(value: unknown): string | null {
  const full = text(value);
  if (full !== null) return full;
  const head = text(propOf(value, 'head'));
  if (head === null) return null;
  const bytes = propOf(value, 'bytes');
  const more = typeof bytes === 'number' && bytes > new TextEncoder().encode(head).length;
  return more ? `${head} …` : head;
}

// A search: the pattern (quoted, so it never reads as a path) when stored as
// a string, and where it searched.
function searchTarget(input: Readonly<Record<string, unknown>>): string | null {
  const pattern = text(fieldOf(input, PATTERN_KEYS));
  const where = pathTarget(fieldOf(input, PATH_KEYS));
  if (pattern !== null && where !== null) return `"${pattern}" in ${where}`;
  if (pattern !== null) return `"${pattern}"`;
  return where;
}

export function summarizeToolCall(call: StoredToolCall): ToolCallSummary {
  const target =
    commandTarget(fieldOf(call.input, COMMAND_KEYS)) ??
    searchTarget(call.input) ??
    text(fieldOf(call.input, OTHER_KEYS));
  return { tool: call.name, target, failed: call.isError === true };
}
