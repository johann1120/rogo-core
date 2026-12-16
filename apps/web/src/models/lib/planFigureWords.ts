// The words of a plan's month (tokens-and-cost-everywhere 6.5): what a plan delivered against its
// price, and what a model gives per dollar and how much its cache saves. Every $ is API-equivalent
// at list price, marked `~`; a plan value is "at current price", savings "at current rates". A
// figure with nothing behind it says so — never ∞, never a 0 nobody measured.

import type { PlanFigure, PlanSavings } from '@rogo/api-schemas';

import { formatUsd } from '@/shared/lib/formatUsd';

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

/** `2026-11` → "November 2026". */
export function monthWords(month: string): string {
  const [year, number] = month.split('-');
  const name = MONTHS[Number(number) - 1];
  return name === undefined || year === undefined ? month : `${name} ${year}`;
}

/** The plan's price: "$200.00 a month", or "no price set" (none, or 0). */
export function priceWords(price: number | null): string {
  return price === null || price <= 0 ? 'no price set' : `${formatUsd(price)} a month`;
}

/** What the month delivered against the price: "2.4× its price", "at least 0.6× its price". */
export function planValueWords(
  plan: Pick<PlanFigure, 'planValue' | 'planValueLowerBound'>,
): string {
  if (plan.planValue === null) return 'no price set';
  const times = plan.planValue >= 10 ? plan.planValue.toFixed(0) : plan.planValue.toFixed(1);
  return `${plan.planValueLowerBound ? 'at least ' : ''}${times}× its price`;
}

/** "~$2.40 per 1M tokens", or "not priced" when no session behind it was. */
export function perMillionWords(usd: number | null): string {
  return usd === null ? 'not priced' : `~${formatUsd(usd)} per 1M tokens`;
}

/** "62% cached", or "cache unknown" when no session reported it. */
export function cacheHitWords(rate: number | null): string {
  return rate === null ? 'cache unknown' : `${String(Math.round(rate * 100))}% cached`;
}

/** "~$1.90 saved", "savings not known", "rates unavailable". */
export function savingsWords(savings: PlanSavings): string {
  if (savings.status === 'rates_unavailable') return 'rates unavailable';
  if (savings.status === 'not_known' || savings.usd === null) return 'savings not known';
  return `~${formatUsd(savings.usd)} saved`;
}
