// A Grok run's tokens, from the session record grok keeps
// (`$GROK_HOME/sessions/<url-encoded cwd>/<sessionId>/usage.json`, spike
// 2026-10-03) — the run's whole usage, where the ACP prompt result carries it
// only in `_meta`. Grok reports no plan usage there (D7: Grok switches on
// errors only).
//
// Each entry of `turns` is one model request (CR-16): its tokens, and Grok's
// own price for it in `costUsdTicks` (10^10 ticks per USD, `grok usage`'s
// documentation) — on SuperGrok a notional API price, kept as an estimate.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getLogger } from '../../../../../logger.js';
import { roundUsd } from '../../../../../models/core/domain/request-cost.js';
import type { ModelRequest, TokenUsage } from '../../../../core/domain/agent.js';
import type { RecordedSession } from '../acp/launch-profile.js';
import { absentOrWarn } from '../state-read.js';

function numberIn(fields: Map<string, unknown>, ...keys: string[]): number {
  for (const key of keys) {
    const value = fields.get(key);
    if (typeof value === 'number') return value;
  }
  return 0;
}

export function usageOfGrokSession(record: unknown): TokenUsage | null {
  if (typeof record !== 'object' || record === null) return null;
  // `{ sessionId, updatedAt, session: {inputTokens, outputTokens,
  // cachedReadTokens, …}, turns: […] }` — the session's totals.
  const totals: unknown = new Map<string, unknown>(Object.entries(record)).get('session');
  if (typeof totals !== 'object' || totals === null) return null;
  const fields = new Map<string, unknown>(Object.entries(totals));
  const inputTokens = numberIn(fields, 'inputTokens', 'input_tokens');
  const outputTokens = numberIn(fields, 'outputTokens', 'output_tokens');
  if (inputTokens === 0 && outputTokens === 0) return null;
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    cachedInputTokens: numberIn(fields, 'cachedReadTokens', 'cache_read_input_tokens'),
  };
}

// Where Grok keeps a session: `<GROK_HOME>/sessions/<encodeURIComponent(cwd)>/<id>/`.
export function grokSessionDir(grokHome: string, cwd: string, sessionId: string): string {
  return path.join(grokHome, 'sessions', encodeURIComponent(cwd), sessionId);
}

// 10^10 ticks per USD.
const TICKS_PER_USD = 1e10;
// The cost columns are Decimal(14,10): a price must stay below 10^4 USD.
const COST_COLUMN_BOUND_USD = 10_000;

function fieldsOf(value: unknown): Map<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return new Map<string, unknown>(Object.entries(value));
}

function firstOf(fields: Map<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) if (fields.has(key)) return fields.get(key);
  return undefined;
}

// A token count: absent is 0; present, it must be a non-negative integer.
function countIn(fields: Map<string, unknown>, ...keys: string[]): number | null {
  const value = firstOf(fields, ...keys);
  if (value === undefined) return 0;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function textIn(fields: Map<string, unknown>, ...keys: string[]): string | null {
  const value = firstOf(fields, ...keys);
  return typeof value === 'string' && value !== '' ? value : null;
}

// Grok's own price for the turn, as estimated USD — only for a positive integer
// tick count the cost column can hold. Anything else is no price: the pricer
// prices the turn, and it is never read as free.
export function usdOfGrokTicks(ticks: unknown): number | null {
  if (typeof ticks !== 'number' || !Number.isSafeInteger(ticks) || ticks <= 0) return null;
  const usd = roundUsd(ticks / TICKS_PER_USD);
  return usd > 0 && usd < COST_COLUMN_BOUND_USD ? usd : null;
}

type TurnsRead = { requests: ModelRequest[] } | { reason: string };
type TurnRead = { request: ModelRequest } | { reason: string };

// The first-seen ordinal of a turn's native prompt identity, else 1.
function promptOf(fields: Map<string, unknown>, prompts: Map<string, number>): number {
  const key = firstOf(fields, 'promptId', 'prompt_id', 'promptIndex', 'prompt');
  if (typeof key !== 'string' && typeof key !== 'number') return 1;
  const id = String(key);
  if (!prompts.has(id)) prompts.set(id, prompts.size + 1);
  return prompts.get(id) ?? 1;
}

// One turn as a request, or the reason it cannot be one. Timing, response and
// model come only from what the turn holds (dm-15-null-start-timing).
function requestOfTurn(
  turn: unknown,
  index: number,
  runModel: string,
  prompts: Map<string, number>,
): TurnRead {
  const fields = fieldsOf(turn);
  if (fields === null) return { reason: 'turn_not_an_object' };
  const input = countIn(fields, 'inputTokens', 'input_tokens');
  const cached = countIn(fields, 'cachedReadTokens', 'cache_read_input_tokens');
  const output = countIn(fields, 'outputTokens', 'output_tokens');
  if (input === null || cached === null || output === null) return { reason: 'turn_count_invalid' };
  // A turn's input count holds its cached share (the session block's does:
  // `usageOfGrokSession` files it as `TokenUsage.inputTokens`), so a cached
  // count above it is a record this reader does not understand.
  if (cached > input) return { reason: 'turn_cached_above_input' };
  const usd = usdOfGrokTicks(firstOf(fields, 'costUsdTicks', 'cost_usd_ticks'));
  const request: ModelRequest = {
    index,
    prompt: promptOf(fields, prompts),
    provider: null,
    model: textIn(fields, 'model', 'modelId', 'model_id') ?? runModel,
    answeredModel: null,
    responseId: textIn(fields, 'responseId', 'response_id'),
    stopReason: textIn(fields, 'stopReason', 'stop_reason'),
    uncachedInputTokens: input - cached,
    cachedInputTokens: cached,
    outputTokens: output,
    toolCalls: [],
    retries: 0,
    startedAt: textIn(fields, 'startedAt', 'started_at'),
    firstTokenAt: textIn(fields, 'firstTokenAt', 'first_token_at'),
    endedAt: textIn(fields, 'endedAt', 'ended_at', 'completedAt'),
    error: null,
    ...(usd !== null && { costUsd: usd, costSource: 'estimated' as const }),
  };
  return { request };
}

function readTurns(record: unknown, runModel: string): TurnsRead {
  const fields = fieldsOf(record);
  const totals = fieldsOf(fields?.get('session'));
  if (totals === null) return { reason: 'no_session_totals' };
  const turns = fields?.get('turns');
  if (!Array.isArray(turns)) return { reason: 'turns_not_a_list' };
  if (turns.length === 0) {
    // No turns is nothing to itemise only when the session spent nothing either.
    const spent = [
      countIn(totals, 'inputTokens', 'input_tokens'),
      countIn(totals, 'cachedReadTokens', 'cache_read_input_tokens'),
      countIn(totals, 'outputTokens', 'output_tokens'),
    ].some((count) => count !== 0);
    return spent ? { reason: 'turns_empty_with_totals' } : { requests: [] };
  }
  const prompts = new Map<string, number>();
  const requests: ModelRequest[] = [];
  for (const [position, turn] of turns.entries()) {
    const read = requestOfTurn(turn, position + 1, runModel, prompts);
    if ('reason' in read) return read;
    requests.push(read.request);
  }
  const sum = (pick: (r: ModelRequest) => number): number =>
    requests.reduce((total, r) => total + pick(r), 0);
  // Cached input counted once: uncached + cached is the turn's input.
  const reconciles =
    sum((r) => r.uncachedInputTokens + r.cachedInputTokens) ===
      countIn(totals, 'inputTokens', 'input_tokens') &&
    sum((r) => r.cachedInputTokens) ===
      countIn(totals, 'cachedReadTokens', 'cache_read_input_tokens') &&
    sum((r) => r.outputTokens) === countIn(totals, 'outputTokens', 'output_tokens');
  return reconciles ? { requests } : { reason: 'turns_do_not_reconcile' };
}

// One model request per turn, in file order — all or none (CR-16 D8): a turn
// that cannot be read, or turns that do not sum to the session block, give no
// requests, so no partial list is ever summed as the run's bill. The session
// totals stand either way. Never throws.
export function requestsOfGrokSession(record: unknown, runModel: string): ModelRequest[] {
  const read = readTurns(record, runModel);
  if ('requests' in read) return read.requests;
  const sessionId = fieldsOf(record)?.get('sessionId');
  getLogger().warn(
    { reason: read.reason, sessionId: typeof sessionId === 'string' ? sessionId : null },
    'grok.session_usage.turns_unusable',
  );
  return [];
}

// What the record says about the run: its totals and its requests, from one
// read of usage.json. Null when there is no record, it cannot be parsed, or it
// holds no totals.
export async function readGrokSession(
  grokHome: string,
  cwd: string,
  sessionId: string,
  model: string,
): Promise<RecordedSession | null> {
  const file = path.join(grokSessionDir(grokHome, cwd, sessionId), 'usage.json');
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- under the harness's own state dir.
  const raw = await readFile(file, 'utf8').catch(
    absentOrWarn(null, { reader: 'grok.session_usage', path: file }),
  );
  if (raw === null) return null;
  let record: unknown;
  try {
    record = JSON.parse(raw);
  } catch (error: unknown) {
    getLogger().warn({ err: error, path: file }, 'grok.session_usage.malformed');
    return null;
  }
  const usage = usageOfGrokSession(record);
  if (usage === null) return null;
  return { usage, requests: requestsOfGrokSession(record, model) };
}
