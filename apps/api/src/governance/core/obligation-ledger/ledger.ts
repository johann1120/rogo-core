// The obligation ledger (design-review-convergence Phase 7, 7.2) — which obligations a step owes.
// Computed ONCE, for the doer, from the documents it was delivered (its profile entries, all three
// levels, each through its kind's extractor), and handed to every reviewer of that doer verbatim:
// same ids, text and order, same digest. A reviewer's list is never re-derived from its own
// profile. Nothing here branches on an activity type.

import { type Obligation, type ObligationLedger, obligationLedgerSchema } from '@rogo/api-schemas';
import { shortDigest } from '../../../shared/core/domain/content-digest.js';
import { type ObligationSource, obligationsOf } from './extract.js';

/** sha256 of the ordered `${id}:${digest}` lines joined by '\n', first 16 hex. */
export function ledgerDigestOf(obligations: readonly Pick<Obligation, 'id' | 'digest'>[]): string {
  return shortDigest(obligations.map((item) => `${item.id}:${item.digest}`).join('\n'), 16);
}

/**
 * The ledger a doer owes: its delivered profile entries, in the profile's order, each document's
 * obligations in n order — on each, the items of the stage it was delivered at (`obligationStage`,
 * design-levels-adoption 3.4).
 */
export function obligationLedgerFor(entries: readonly ObligationSource[]): ObligationLedger {
  const obligations = entries.flatMap((entry) => obligationsOf(entry));
  return { digest: ledgerDigestOf(obligations), obligations };
}

/**
 * Whether two ledgers are the same list: same digest, each digest true to its own obligations,
 * and the same ids and item digests in the same order.
 */
export function sameLedger(a: ObligationLedger, b: ObligationLedger): boolean {
  if (a.digest !== b.digest || a.obligations.length !== b.obligations.length) return false;
  if (ledgerDigestOf(a.obligations) !== a.digest || ledgerDigestOf(b.obligations) !== b.digest) {
    return false;
  }
  return a.obligations.every((item, index) => {
    const other = b.obligations.at(index);
    return other?.id === item.id && other.digest === item.digest;
  });
}

// What `verifyLedger` found: the ledger as saved, or why it is not the accepted one. `missing` and
// `malformed` stay apart from a ledger that parses and `changed`.
export type LedgerCheck =
  | { readonly ok: true; readonly ledger: ObligationLedger | null }
  | { readonly ok: false; readonly problem: 'missing' | 'malformed' | 'changed' };

/**
 * Whether a saved ledger is the accepted one (B-24): it parses, its saved digest is `expected`, and
 * the digest over its saved item digests is its digest. Saved compared with saved — no obligation's
 * digest is ever rebuilt from its text here or by a caller: how one is computed (its stage
 * included) is `extract.ts`'s, once, at extraction. Absent is `missing` only where one is expected;
 * with `expected` null, an absent ledger is fine (`ledger: null`).
 */
export function verifyLedger(value: unknown, expected: string | null): LedgerCheck {
  if (value === undefined || value === null) {
    return expected === null ? { ok: true, ledger: null } : { ok: false, problem: 'missing' };
  }
  const parsed = obligationLedgerSchema.safeParse(value);
  if (!parsed.success) return { ok: false, problem: 'malformed' };
  const ledger = parsed.data;
  if (ledger.digest !== expected || ledgerDigestOf(ledger.obligations) !== ledger.digest) {
    return { ok: false, problem: 'changed' };
  }
  return { ok: true, ledger };
}
