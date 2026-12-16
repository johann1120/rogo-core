// Whether a fact still stands on its own source (verified-review-cycle 10.3): the fact's quote,
// checked at its source document by the same deterministic `doc_fact` check a doer's claim is
// checked by (`checkDocFact`, `shared/core/domain/citation/claim-checks.ts`) — the line it was
// read at, else its section, else anywhere in the document. A source that no longer holds the
// quote contradicts the fact: it is flagged for retirement, and stops being delivered. A source
// that could not be read settles nothing.

import type { KnownFactRetirement } from '@rogo/api-schemas';

import type { ClaimFileRead } from '../../../shared/core/domain/citation/index.js';
import { checkClaim } from '../../../shared/core/domain/citation/index.js';

import type { KnownFactRecord } from './fact.js';

export type FactStanding =
  | { standing: 'holds' }
  | { standing: 'contradicted'; evidence: KnownFactRetirement['evidence']; reason: string }
  | { standing: 'unknown'; reason: string };

/** The fact's quote at its source, as `read` gives the source's text. */
export function standingOf(
  fact: Pick<KnownFactRecord, 'source'>,
  read?: ClaimFileRead,
): FactStanding {
  if (read === undefined) return { standing: 'unknown', reason: 'its source was not read' };
  const { source } = fact;
  const check = checkClaim(
    {
      kind: 'doc_fact',
      subject: {
        path: source.path,
        ...(source.section !== undefined && { symbol: source.section }),
      },
      // The line it was read at is a hint, not a pin: a source edited above the fact moves it.
      locators: [],
      expected: source.quote,
    },
    { files: new Map([[source.path, read]]) },
  );
  switch (check.outcome) {
    case 'holds': {
      return { standing: 'holds' };
    }
    case 'refuted': {
      return {
        standing: 'contradicted',
        evidence: {
          path: check.evidence.path,
          ...(check.evidence.line !== undefined && { line: check.evidence.line }),
          ...(check.evidence.read !== undefined && { read: check.evidence.read.slice(0, 500) }),
          found: check.evidence.found.slice(0, 500),
        },
        reason: `its source no longer says it: ${check.evidence.found}`.slice(0, 500),
      };
    }
    case 'undeterminable': {
      return { standing: 'unknown', reason: check.reason };
    }
    case 'unreadable': {
      return { standing: 'unknown', reason: `its source could not be read (${check.why})` };
    }
    default: {
      return check satisfies never;
    }
  }
}
