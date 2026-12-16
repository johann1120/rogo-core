// Rates on the Providers page (CR-14): typed in USD per 1M tokens, stored and sent in USD per
// token. The conversion is an exact six-place shift of the decimal point on the string — never a
// float multiplication, which would turn 0.3 into 2.9999999999999997e-7 — so what is typed is
// what is saved and what is shown again. At most six decimals per 1M (twelve per token, the
// stored scale).

import { canonicalDecimal } from '@rogo/api-schemas';

export const PER_MILLION_SCALE = 6;
const SHIFT = 6;

export type PerTokenRate =
  | { readonly ok: true; readonly value: string | null }
  | { readonly ok: false; readonly reason: string };

function shifted(whole: string, fraction: string): string {
  return canonicalDecimal(`${whole}.${fraction}`) ?? '0';
}

/**
 * A rate typed per 1M tokens, as the canonical per-token string the api takes. Blank is null —
 * no rate (a cache read with none known) — which is not the same as an entered `0`.
 */
export function perTokenOf(typed: string): PerTokenRate {
  const text = typed.trim();
  if (text === '') return { ok: true, value: null };
  const canonical = canonicalDecimal(text.endsWith('.') ? text.slice(0, -1) : text);
  if (canonical === null) return { ok: false, reason: 'a rate is a plain number, like 2 or 0.15' };
  const [whole = '0', fraction = ''] = canonical.split('.');
  if (fraction.length > PER_MILLION_SCALE) {
    return { ok: false, reason: `at most ${String(PER_MILLION_SCALE)} decimals per 1M tokens` };
  }
  const padded = whole.padStart(SHIFT + 1, '0');
  const value = shifted(padded.slice(0, -SHIFT), `${padded.slice(-SHIFT)}${fraction}`);
  if (Number(value) > 1000) return { ok: false, reason: 'at most 1,000,000,000 USD per 1M tokens' };
  return { ok: true, value };
}

/** A per-token rate from the api, per 1M tokens, exactly. */
export function perMillionOf(perToken: string): string {
  const [whole = '0', fraction = ''] = perToken.split('.');
  const padded = fraction.padEnd(SHIFT, '0');
  return shifted(`${whole}${padded.slice(0, SHIFT)}`, padded.slice(SHIFT) || '0');
}
