// What Codex recorded about a run, read from its own session record
// (_plans/subscription-fallback/design.md, D7; spike 2026-10-03). codex-acp
// drops Codex's rate-limit updates (codex-acp#227) and its `usage_update` is
// context occupancy only; the rollout file
// `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<ts>-<threadId>.jsonl` holds both:
// each `token_count` event carries the run's cumulative tokens and, when the
// backend sent its headers, `rate_limits` — `primary` and `secondary` windows
// (`used_percent` 0–100, `window_minutes`, `resets_at` epoch seconds) and
// `credits`. Read after the run, with no extra request and no token refresh.
//
// Overage (Q12) is not stated by Codex; it is inferred — a window used up with
// paid credits on hand — and unverified against a live plan.
//
// Each model call is a top-level `token_usage_record` (CR-15): its own
// response id, turn id and per-call `usage`, which `requestsOfRollout` turns
// into one request. Codex records no send time, so a request's start is null;
// its model is the one the latest same-turn `turn_context` before it named.

import type { Dirent } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { isRecord } from '@rogo/api-schemas/primitives';
import type {
  UsageSnapshot,
  UsageWindow,
} from '../../../../../models/core/domain/subscriptions/subscription.js';
import type { ModelRequest, TokenUsage } from '../../../../core/domain/agent.js';
import { absentOrWarn, lineSkipped } from '../state-read.js';

interface RawWindow {
  used_percent?: unknown;
  window_minutes?: unknown;
  resets_at?: unknown;
}

interface TokenCount {
  info?: { total_token_usage?: Record<string, unknown> } | null;
  rate_limits?: {
    primary?: RawWindow | null;
    secondary?: RawWindow | null;
    credits?: { has_credits?: unknown; unlimited?: unknown } | null;
  } | null;
}

// The rollout of `threadId` (codex-acp's session id), or null.
export async function rolloutPath(codexHome: string, threadId: string): Promise<string | null> {
  const root = path.join(codexHome, 'sessions');
  const suffix = `-${threadId}.jsonl`;
  const queue = [root];
  for (let dir = queue.pop(); dir !== undefined; dir = queue.pop()) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- under the harness's own state dir.
    const entries = await readdir(dir, { withFileTypes: true }).catch(
      absentOrWarn([] as Dirent[], { reader: 'codex.rollout', path: dir }),
    );
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) queue.push(full);
      else if (entry.name.startsWith('rollout-') && entry.name.endsWith(suffix)) return full;
    }
  }
  return null;
}

// Why a line was skipped, as a fixed reason: a parse error's message can quote the line.
type SkipReason =
  | 'invalid_json'
  | 'invalid_shape'
  | 'invalid_counts'
  | 'bad_timestamp'
  | 'repeated_response_id';

function skipped(line: string, reason: SkipReason): null {
  lineSkipped('codex.rollout', line, new Error(reason));
  return null;
}

// A line is an envelope only when it parses to an object: `null`, an array or
// a bare value is valid JSON with no field to read.
function isEnvelope(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// The line's envelope, or null after logging why it was skipped.
function envelopeOf(line: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    // silent-catch-ok: skipped() logs it with the fixed invalid_json reason; the parse error can quote the line
    return skipped(line, 'invalid_json');
  }
  return isEnvelope(parsed) ? parsed : skipped(line, 'invalid_shape');
}

function tokenCountOf(line: string): TokenCount | null {
  if (line.trim() === '') return null;
  const parsed = envelopeOf(line);
  if (parsed === null) return null;
  const payload = parsed['payload'] ?? parsed;
  return isEnvelope(payload) && payload['type'] === 'token_count' ? payload : null;
}

function windowName(minutes: number | null, fallback: string): string {
  if (minutes === 300) return 'five_hour';
  if (minutes === 10_080) return 'seven_day';
  return minutes === null ? fallback : `${String(minutes)}_minutes`;
}

function windowOf(raw: RawWindow | null | undefined, fallback: string): UsageWindow | null {
  if (raw == null || typeof raw.used_percent !== 'number') return null;
  const minutes = typeof raw.window_minutes === 'number' ? raw.window_minutes : null;
  return {
    name: windowName(minutes, fallback),
    usedPercent: raw.used_percent,
    resetsAt: typeof raw.resets_at === 'number' ? new Date(raw.resets_at * 1000) : null,
  };
}

// The last rate-limit reading in a rollout, as a snapshot; null when the
// backend sent none.
export function planUsageOfRollout(text: string, observedAt: Date): UsageSnapshot | null {
  let last: TokenCount['rate_limits'] = null;
  for (const line of text.split('\n')) {
    const count = tokenCountOf(line);
    if (count?.rate_limits != null) last = count.rate_limits;
  }
  if (last == null) return null;
  const windows = [windowOf(last.primary, 'primary'), windowOf(last.secondary, 'secondary')].filter(
    (w): w is UsageWindow => w !== null,
  );
  const credits = last.credits;
  const overage =
    credits?.has_credits === true &&
    credits.unlimited !== true &&
    windows.some((w) => w.usedPercent >= 100);
  return { windows, source: 'codex rollout', observedAt, overage };
}

// The run's cumulative tokens, from its last `token_count`; null when none.
export function usageOfRollout(text: string): TokenUsage | null {
  let total: Record<string, unknown> | undefined;
  for (const line of text.split('\n')) {
    const count = tokenCountOf(line);
    if (count?.info?.total_token_usage !== undefined) total = count.info.total_token_usage;
  }
  if (total === undefined) return null;
  const fields = new Map(Object.entries(total));
  const n = (key: string): number => {
    const value = fields.get(key);
    return typeof value === 'number' ? value : 0;
  };
  const inputTokens = n('input_tokens');
  const outputTokens = n('output_tokens');
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    cachedInputTokens: n('cached_input_tokens'),
  };
}

interface RolloutLine {
  timestamp?: unknown;
  type?: unknown;
  payload?: {
    turn_id?: unknown;
    model?: unknown;
    response_id?: unknown;
    usage?: Record<string, unknown> | null;
  } | null;
}

const ZONED = /(?:Z|[+-]\d{2}:\d{2})$/i;

function countOf(usage: ReadonlyMap<string, unknown>, key: string): number | null {
  const value = usage.get(key);
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function stringOf(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

// One pass over a rollout's complete lines. The maps hold only what precedes
// the current line, so appending lines never changes an earlier request.
class RequestScan {
  readonly requests: ModelRequest[] = [];
  private readonly models = new Map<string, string | null>();
  private readonly prompts = new Map<string, number>();
  private readonly responses = new Set<string>();
  private slots = 0;

  line(raw: string): void {
    if (raw.trim() === '') return;
    const envelope = envelopeOf(raw);
    if (envelope === null) return;
    const parsed = envelope as RolloutLine;
    if (parsed.type === 'turn_context') this.context(parsed);
    else if (parsed.type === 'token_usage_record') this.record(raw, parsed);
  }

  private context(parsed: RolloutLine): void {
    const turn = stringOf(parsed.payload?.turn_id);
    if (turn === null) return;
    // A newer context of the turn replaces the older, a missing model included.
    this.models.set(turn, stringOf(parsed.payload?.model));
    this.slotOf(turn);
  }

  private record(raw: string, parsed: RolloutLine): void {
    const usage = new Map(Object.entries(parsed.payload?.usage ?? {}));
    const input = countOf(usage, 'input_tokens');
    const cached = countOf(usage, 'cached_input_tokens');
    const output = countOf(usage, 'output_tokens');
    if (input === null || cached === null || output === null || cached > input) {
      skipped(raw, 'invalid_counts');
      return;
    }
    const endedAt = this.instantOf(parsed.timestamp);
    if (endedAt === null) {
      skipped(raw, 'bad_timestamp');
      return;
    }
    const responseId = stringOf(parsed.payload?.response_id);
    if (responseId !== null && this.responses.has(responseId)) {
      skipped(raw, 'repeated_response_id');
      return;
    }
    if (responseId !== null) this.responses.add(responseId);
    const turn = stringOf(parsed.payload?.turn_id);
    this.requests.push({
      index: this.requests.length + 1,
      prompt: turn === null ? ++this.slots : this.slotOf(turn),
      provider: null,
      model: turn === null ? null : (this.models.get(turn) ?? null),
      answeredModel: null,
      responseId,
      stopReason: null,
      uncachedInputTokens: input - cached,
      cachedInputTokens: cached,
      // Reasoning is already inside output.
      outputTokens: output,
      toolCalls: [],
      retries: 0,
      startedAt: null,
      firstTokenAt: null,
      endedAt,
      error: null,
    });
  }

  private slotOf(turn: string): number {
    let slot = this.prompts.get(turn);
    if (slot === undefined) {
      slot = ++this.slots;
      this.prompts.set(turn, slot);
    }
    return slot;
  }

  private instantOf(value: unknown): string | null {
    if (typeof value !== 'string' || !ZONED.test(value)) return null;
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
}

// One request per complete, valid top-level `token_usage_record`, in rollout
// order. The text after the last newline is still being written and is left
// for a later read; a record that does not validate is skipped and takes no
// index, and a repeated response id takes none either.
export function requestsOfRollout(text: string): ModelRequest[] {
  const scan = new RequestScan();
  const complete = text.lastIndexOf('\n');
  if (complete === -1) return scan.requests;
  for (const line of text.slice(0, complete).split('\n')) scan.line(line);
  return scan.requests;
}

// The scripts the model had evaluated: one per complete `response_item` whose payload is a
// `custom_tool_call` named `exec` (the script tool), in rollout order. codex-acp sends no update
// for such a cell, so the rollout is the only record of one that called no tool.
export function scriptCallsOfRollout(text: string): { id: string; script: string }[] {
  const cells: { id: string; script: string }[] = [];
  const complete = text.lastIndexOf('\n');
  if (complete === -1) return cells;
  for (const line of text.slice(0, complete).split('\n')) {
    if (!line.includes('"custom_tool_call"')) continue;
    const envelope = envelopeOf(line);
    const payload = envelope?.['payload'];
    if (envelope?.['type'] !== 'response_item' || !isRecord(payload)) continue;
    if (payload['type'] !== 'custom_tool_call' || payload['name'] !== 'exec') continue;
    const id = payload['call_id'];
    const input = payload['input'];
    cells.push({
      id: typeof id === 'string' && id !== '' ? id : `exec-cell-${String(cells.length + 1)}`,
      script: typeof input === 'string' ? input : JSON.stringify(input ?? ''),
    });
  }
  return cells;
}

export async function readRollout(codexHome: string, threadId: string): Promise<string | null> {
  const file = await rolloutPath(codexHome, threadId);
  if (file === null) return null;
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- found under the state dir above.
  return await readFile(file, 'utf8').catch(
    absentOrWarn(null, { reader: 'codex.rollout', path: file }),
  );
}
