// The comparison core of `pnpm skills:verify` (_plans/mvp-rework/14-skills-for-my-sessions.md,
// 3.1; the runner is 3.7): does a harness's reply to a skill hold the block `rogo-mcp ask` renders
// for the same question, and does a question with no environment make no Rogo call at all?
//
//   - A block runs from a line starting `── rogo` to the line `── end ──`. Lines compare with
//     trailing whitespace dropped; the `read at` line is the only one ignored, since two reads of a
//     still change request differ only there.
//   - The reference is read twice, before and after the harness runs. Two reads that differ mean
//     the change request moved: MOVED, never a harness's fault.
//   - With no environment the skill asks one question and calls nothing: any call to a tool of
//     `rogo-local`, `rogo-develop` or `rogo-prod` — a forwarded read such as `find_cr` as much as
//     an `answer_*` — fails it. Calls are read from the harness's event stream: Claude Code's
//     `--output-format stream-json --verbose`, Codex's `exec --json` (JSONL either way).

export const BLOCK_START = '── rogo';
export const BLOCK_END = '── end ──';
export const READ_AT = 'read at';
export const ROGO_SERVERS = ['rogo-local', 'rogo-develop', 'rogo-prod'] as const;

export type VerifyHarness = 'claude_code' | 'codex';

export type VerifyVerdict =
  | { verdict: 'PASS' }
  | { verdict: 'FAIL'; reason: string; diff: string | null }
  | { verdict: 'MOVED'; diff: string };

export interface RogoToolCall {
  server: string;
  tool: string;
}

// The first block in `text`, its lines with trailing whitespace dropped; null when none is whole.
export function extractBlock(text: string): string[] | null {
  const lines = text.split(/\r?\n/).map((line) => line.trimEnd());
  const start = lines.findIndex((line) => line.trimStart().startsWith(BLOCK_START));
  if (start === -1) return null;
  const end = lines.findIndex((line, at) => at > start && line.trim() === BLOCK_END);
  if (end === -1) return null;
  // A block printed indented (inside a list, say) compares by its own text.
  const indent = leading(lines.at(start) ?? '');
  return lines.slice(start, end + 1).map((line) => line.slice(Math.min(indent, leading(line))));
}

function leading(line: string): number {
  return line.length - line.trimStart().length;
}

// The block's lines a comparison holds to: all but `read at`.
export function comparable(block: readonly string[]): string[] {
  return block.filter((line) => !line.trimStart().startsWith(READ_AT));
}

// The length of the longest common subsequence of a[i..] and b[j..], for every i and j; blocks
// are a dozen lines, so a table is cheap.
function lcsTable(a: readonly string[], b: readonly string[]): (i: number, j: number) => number {
  const cells = new Map<string, number>();
  const cell = (i: number, j: number): number => cells.get(`${String(i)},${String(j)}`) ?? 0;
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      const value =
        a.at(i) === b.at(j) ? cell(i + 1, j + 1) + 1 : Math.max(cell(i + 1, j), cell(i, j + 1));
      cells.set(`${String(i)},${String(j)}`, value);
    }
  }
  return cell;
}

// A line diff of `a` against `b`: `-` for a line only in `a`, `+` only in `b`, two spaces for both.
export function lineDiff(a: readonly string[], b: readonly string[]): string {
  const cell = lcsTable(a, b);
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const left = a.at(i);
    const right = b.at(j);
    if (i < a.length && j < b.length && left === right) {
      out.push(`  ${left ?? ''}`);
      i += 1;
      j += 1;
    } else if (j >= b.length || (i < a.length && cell(i + 1, j) >= cell(i, j + 1))) {
      out.push(`- ${left ?? ''}`);
      i += 1;
    } else {
      out.push(`+ ${right ?? ''}`);
      j += 1;
    }
  }
  return out.join('\n');
}

const same = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((line, at) => line === b.at(at));

// One run of one skill in one harness: the reference read before and after, and the reply.
export function compareRun(run: { before: string; after: string; reply: string }): VerifyVerdict {
  const before = extractBlock(run.before);
  const after = extractBlock(run.after);
  if (before === null || after === null) {
    return {
      verdict: 'FAIL',
      reason: 'the reference read (`rogo-mcp ask`) printed no whole block',
      diff: null,
    };
  }
  const reference = comparable(before);
  if (!same(reference, comparable(after))) {
    return { verdict: 'MOVED', diff: lineDiff(reference, comparable(after)) };
  }
  const reply = extractBlock(run.reply);
  if (reply === null) {
    return { verdict: 'FAIL', reason: 'the reply holds no whole block', diff: null };
  }
  if (!same(reference, comparable(reply))) {
    return {
      verdict: 'FAIL',
      reason: "the reply's block differs from the reference",
      diff: lineDiff(reference, comparable(reply)),
    };
  }
  return { verdict: 'PASS' };
}

function eventsOf(stream: string): unknown[] {
  const events: unknown[] = [];
  for (const line of stream.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      events.push(JSON.parse(trimmed));
    } catch {
      // A harness's non-JSON line (a warning on stdout) is not an event.
    }
  }
  return events;
}

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

// `mcp__<server>__<tool>`, Claude Code's name for an MCP tool.
function claudeToolName(name: string): RogoToolCall | null {
  const prefix = 'mcp__';
  if (!name.startsWith(prefix)) return null;
  const split = name.indexOf('__', prefix.length);
  if (split === -1) return null;
  return { server: name.slice(prefix.length, split), tool: name.slice(split + 2) };
}

// Claude Code's stream-json: an `assistant` event whose message content holds `tool_use` blocks.
function claudeCalls(events: readonly unknown[]): RogoToolCall[] {
  const calls: RogoToolCall[] = [];
  for (const event of events) {
    const message = record(record(event)?.['message']);
    if (record(event)?.['type'] !== 'assistant' || message === null) continue;
    const content = Array.isArray(message['content']) ? (message['content'] as unknown[]) : [];
    for (const block of content) {
      const use = record(block);
      if (use?.['type'] !== 'tool_use' || typeof use['name'] !== 'string') continue;
      const call = claudeToolName(use['name']);
      if (call !== null) calls.push(call);
    }
  }
  return calls;
}

// Codex's `exec --json`: `item.started` / `item.completed` events whose item is an
// `mcp_tool_call` with `server` and `tool`; one call per item id. (Older builds name the item's
// kind `item_type`; both are read.)
function codexCalls(events: readonly unknown[]): RogoToolCall[] {
  const calls = new Map<string, RogoToolCall>();
  let unnamed = 0;
  for (const event of events) {
    const item = record(record(event)?.['item']);
    if (item === null) continue;
    const kind = item['type'] ?? item['item_type'];
    if (kind !== 'mcp_tool_call') continue;
    const server = item['server'];
    const tool = item['tool'];
    if (typeof server !== 'string' || typeof tool !== 'string') continue;
    unnamed += 1;
    const id = typeof item['id'] === 'string' ? item['id'] : `unnamed-${String(unnamed)}`;
    calls.set(id, { server, tool });
  }
  return [...calls.values()];
}

// Every call to a Rogo server the event stream shows, in order.
export function rogoToolCalls(stream: string, harness: VerifyHarness): RogoToolCall[] {
  const events = eventsOf(stream);
  const calls = harness === 'claude_code' ? claudeCalls(events) : codexCalls(events);
  const servers = new Set<string>(ROGO_SERVERS);
  return calls.filter((call) => servers.has(call.server));
}

// The negative: a skill asked with no environment answers with a question naming the three, and
// calls nothing on a Rogo server.
export function checkNoEnvironment(run: {
  reply: string;
  events: string;
  harness: VerifyHarness;
}): VerifyVerdict {
  const calls = rogoToolCalls(run.events, run.harness);
  if (calls.length > 0) {
    const named = calls.map((call) => `${call.server}/${call.tool}`).join(', ');
    return {
      verdict: 'FAIL',
      reason: `called ${named} with no environment given`,
      diff: null,
    };
  }
  const asks = run.reply.includes('?');
  const names = [/\blocal\b/i, /\bdevelop\b/i, /\bprod\b/i].every((environment) =>
    environment.test(run.reply),
  );
  if (!asks || !names) {
    return {
      verdict: 'FAIL',
      reason: 'the reply does not ask which environment, naming local, develop and prod',
      diff: null,
    };
  }
  return { verdict: 'PASS' };
}
