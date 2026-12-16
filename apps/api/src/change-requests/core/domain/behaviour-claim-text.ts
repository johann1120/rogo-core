// What a behaviour claim asserts, as text (verified-review-cycle 11.3): one place for every reader
// that shows a claim's `expected` — the "Current behaviour" table, a panel's claim items.

import type { Claim } from '@rogo/api-schemas';

/**
 * What a behaviour claim (verified-review-cycle 11.3) asserts, in its kind's own words; `mark`
 * writes a name as the caller shows one (in backticks, or as it is).
 */
export function behaviourExpectedText(
  claim: Extract<Claim, { kind: 'can_throw' | 'reachable' | 'failure' | 'retention' }>,
  mark: (text: string) => string,
): string {
  switch (claim.kind) {
    case 'can_throw': {
      return claim.expected ? 'can throw' : 'cannot throw';
    }
    case 'reachable': {
      const { reachable, from } = claim.expected;
      const said = reachable ? 'reached' : 'not reached';
      return from === undefined ? said : `${said} from ${mark(from)}`;
    }
    case 'failure': {
      const { outcome, within } = claim.expected;
      return within === undefined ? mark(outcome) : `${mark(outcome)} in ${mark(within)}`;
    }
    case 'retention': {
      const { retained, after } = claim.expected;
      return `${retained ? 'kept' : 'removed'} after ${after}`;
    }
  }
}
