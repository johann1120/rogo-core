// Dollars and tokens in one line (CR-17, D8), and a plain-text tooltip that says how the line was
// arrived at. The one wording of a usage figure: what was charged where a key route billed, an
// API-equivalent estimate at list price where the work ran on a plan — marked `~` whenever any
// part of the amount is an estimate, however small — a lower bound `≥` when some records are not
// priced, "not priced" when nothing is known, and " so far" while a record is still running.
// Never $0 for something unpriced; never 0 for a cache nobody reported.
//
// Two wordings: `compact` (default) for a line beside a step — "$1.24 · 412k tokens (38k out)" —
// and `facts`, the overview's sentences ("not priced, at least ~$1.24 so far"). Only the labels
// round; the tooltip carries the exact counts.

import type { UsageSummary, UsageSummaryTokens } from '@rogo/api-schemas';

import { formatUsd } from './formatUsd';

// The input is the wire's one usage shape (tokens-and-cost-everywhere 5.0): every surface that
// shows $ hands in the `usage` the api built beside it, never a split of its own.
export type UsageInput = UsageSummary;
export type UsageTokens = UsageSummaryTokens;

export type UsageWording = 'compact' | 'facts';

export interface FormattedUsage {
  readonly text: string;
  readonly tooltip: string;
}

/** A token count's label: exact under 1 000, then k and M with one decimal, `.0` dropped. */
export function formatTokens(count: number): string {
  if (count < 1000) return String(count);
  const thousands = Math.round(count / 100) / 10;
  // A count that rounds to 1 000k is 1M.
  if (thousands < 1000) return `${String(thousands)}k`;
  return `${String(Math.round(count / 100_000) / 10)}M`;
}

const exact = (count: number): string => count.toLocaleString('en-US');

// The amount and whether an estimate is in it, from what is known.
function amountOf(input: UsageInput): { usd: number; estimated: boolean } {
  const bound = input.unpricedRecords > 0 ? input.lowerBound : null;
  return {
    usd: input.chargedUsd + input.estimatedUsd + (bound?.usd ?? 0),
    estimated: input.estimatedUsd > 0 || (bound?.estimatedUsd ?? 0) > 0,
  };
}

function moneyText(input: UsageInput, wording: UsageWording): string {
  const { usd, estimated } = amountOf(input);
  const amount = `${estimated ? '~' : ''}${formatUsd(usd)}`;
  if (input.unpricedRecords === 0) return amount;
  if (wording === 'facts') return usd > 0 ? `not priced, at least ${amount}` : 'not priced';
  return usd > 0 ? `≥ ${amount}` : 'not priced';
}

function tokensText(tokens: UsageTokens | null): string {
  if (tokens === null) return '';
  const total = `${formatTokens(tokens.in + tokens.out)} tokens`;
  return tokens.out > 0 ? ` · ${total} (${formatTokens(tokens.out)} out)` : ` · ${total}`;
}

// The split of everything known: charged where billed, estimated where the work ran on a plan.
function splitLine(input: UsageInput): string {
  const bound = input.unpricedRecords > 0 ? input.lowerBound : null;
  const estimated = input.estimatedUsd + (bound?.estimatedUsd ?? 0);
  const charged = input.chargedUsd + (bound === null ? 0 : bound.usd - bound.estimatedUsd);
  if (estimated <= 0) return `charged ${formatUsd(charged)}`;
  return `charged ${formatUsd(charged)} · estimated ~${formatUsd(estimated)} (API-equivalent, list price)`;
}

function unpricedLine(input: UsageInput): string {
  const known = (input.lowerBound?.usd ?? 0) > 0;
  const bound = known ? ': the amount is what is known, a lower bound' : '';
  return `${String(input.unpricedRecords)} of ${String(input.records)} records not priced${bound}`;
}

// Exact counts: in (its cached share, or the sessions whose cache is unknown) and out.
function tokensLine(tokens: UsageTokens, unknownSessions: number): string {
  const plural = unknownSessions === 1 ? '' : 's';
  const unknown =
    unknownSessions > 0 ? `cache unknown for ${String(unknownSessions)} session${plural}` : null;
  const parts =
    tokens.cached === null
      ? [unknown ?? 'cache unknown']
      : [`${exact(tokens.cached)} cached`, unknown];
  const cached = parts.filter((p) => p !== null).join('; ');
  return `${exact(tokens.in)} in (${cached}) · ${exact(tokens.out)} out`;
}

function tooltipOf(input: UsageInput): string {
  const lines = [splitLine(input)];
  if (input.unpricedRecords > 0) lines.push(unpricedLine(input));
  if (input.tokens !== null) lines.push(tokensLine(input.tokens, input.unknownCachedSessions));
  if (input.running) lines.push('still running: so far');
  return lines.join('\n');
}

/** One usage figure as a line and its tooltip. */
export function formatUsage(
  input: UsageInput,
  options: { readonly wording?: UsageWording } = {},
): FormattedUsage {
  const wording = options.wording ?? 'compact';
  const soFar = input.running ? ' so far' : '';
  return {
    text: `${moneyText(input, wording)}${soFar}${tokensText(input.tokens)}`,
    tooltip: tooltipOf(input),
  };
}

// What a legacy figure's tooltip says: recorded before its tokens and split travelled with it, so
// neither is known — never read as charged, never as 0 tokens.
export const LEGACY_USAGE_TOOLTIP =
  'Recorded before tokens and the ~ mark were carried with the amount: its tokens, and whether any of it is an estimate, are not known.';

/**
 * One usage figure from an optional `usage` (`dm-18-cr18-legacy-usage-not-recorded`) — the one
 * place a stored payload that may predate it becomes words. With `usage`, `formatUsage`. Without
 * it, the amount it was recorded with and "tokens not recorded": no `~`, no claim that it was
 * charged, never 0 tokens; a null amount stays "not priced".
 */
export function formatUsageOrLegacy(
  usage: UsageInput | null | undefined,
  amountUsd: number | null,
  options: { readonly wording?: UsageWording } = {},
): FormattedUsage {
  if (usage != null) return formatUsage(usage, options);
  const amount = amountUsd === null ? 'not priced' : formatUsd(amountUsd);
  return { text: `${amount} · tokens not recorded`, tooltip: LEGACY_USAGE_TOOLTIP };
}
