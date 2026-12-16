// `claims-deterministic` (verified-review-cycle 2.4): the deterministic claim checks, as the submit
// gate runs them, on a design's claims at its base SHA.
//
// Nothing re-implemented: the facts are resolved by the gate's own resolver (`resolveClaimFacts`,
// `structured-contract/claim-facts.ts`) through a submit reader on the base-SHA worktree under the
// claims' cap (`MAX_CLAIM_FILES`), the code map compiled from that worktree; each claim is checked
// and disposed of as the gate's claim rule does (`checkClaims`, `claim-rule.ts`). Run once per
// claim source: the labelled claims of 0.2, and the claims the doer wrote (none yet — the runner
// reports that mode skipped).
//
// Items: one per claim. Flagged: refuted (the rule's `claim_refuted`). Clear: holds. Not checked:
// everything else — `call` says which (`unsupported:<why>`, the gate asks the doer to restate it;
// `for_reading:<why>`, Phase 3's; `not_checked:<why>`, the facts were not there; `unreadable:<why>`
// / `read_cap`, a read that failed). Notes count what the gate would refuse beyond the refuted.

import type { Claim } from '@rogo/api-schemas';
import { oneLine } from '@rogo/api-schemas/primitives';
import { resolveClaimFacts } from '../../../src/change-requests/core/structured-contract/claim-facts.js';
import type { CheckedClaim } from '../../../src/change-requests/core/structured-contract/claim-rule.js';
import {
  checkClaims,
  claimFindings,
} from '../../../src/change-requests/core/structured-contract/claim-rule.js';
import {
  createSubmitReader,
  MAX_CLAIM_FILES,
} from '../../../src/change-requests/core/structured-contract/worktree-read.js';
import { compileAreaIndex } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import type { BenchCheck, CheckedItem, DesignCheckResult, DesignInput } from '../check.js';
import { stateless } from '../check.js';

export const claimsDeterministicCheck: BenchCheck = {
  name: 'claims-deterministic',
  description:
    "The submit gate's deterministic claim checks (resolveClaimFacts + checkClaims) on each design's claims at its base SHA",
  targets: 'claims',
  open: () => Promise.resolve(stateless(runClaimsDeterministic)),
};

const DETAIL_MAX = 400;

async function runClaimsDeterministic(input: DesignInput): Promise<DesignCheckResult> {
  // A bench claim is the wire claim's shape (`corpus.ts` `claimSchema`); its `expected` is checked
  // against its kind by the checks themselves, as a doer's is.
  const claims = input.claims as unknown as readonly Claim[];
  if (claims.length === 0) {
    return { items: [], refusals: [], usage: null, notes: ['no claims in this mode'] };
  }
  const facts = await resolveClaimFacts(claims, {
    reader: createSubmitReader(input.worktree).budget(MAX_CLAIM_FILES),
    areaIndex: () => compileAreaIndex(input.worktree).catch(() => null),
  });
  const checked = checkClaims(claims, facts, 'review-bench');
  return {
    items: checked.map((one) => itemOf(one)),
    refusals: claimFindings(checked)
      .filter((finding) => finding.code !== 'claim_refuted')
      .map((finding) => ({ code: finding.code, reason: oneLine(finding.reason, DETAIL_MAX) })),
    usage: null,
    notes: [dispositionNote(checked), `${String(readCount(facts.needs))} claim file read(s)`],
  };
}

function itemOf(one: CheckedClaim): CheckedItem {
  const { check, disposition, claim } = one;
  const base = { kind: 'claim' as const, id: claim.id };
  switch (check.outcome) {
    case 'holds': {
      return { ...base, verdict: 'clear', call: 'holds' };
    }
    case 'refuted': {
      const { evidence } = check;
      const place =
        evidence.line === undefined ? evidence.path : `${evidence.path}:${String(evidence.line)}`;
      return {
        ...base,
        verdict: 'flagged',
        call: 'refuted',
        detail: oneLine(`${place} — ${evidence.found}`, DETAIL_MAX),
      };
    }
    case 'unreadable': {
      return {
        ...base,
        verdict: 'not_checked',
        call: `${disposition}:${check.why}`,
        detail: check.path,
      };
    }
    case 'undeterminable': {
      return {
        ...base,
        verdict: 'not_checked',
        call: `${disposition}:${check.why}`,
        detail: oneLine(check.reason, DETAIL_MAX),
      };
    }
  }
}

function dispositionNote(checked: readonly CheckedClaim[]): string {
  const counts = new Map<string, number>();
  for (const one of checked) counts.set(one.disposition, (counts.get(one.disposition) ?? 0) + 1);
  const parts = [...counts].map(([name, n]) => `${name} ${String(n)}`);
  return `dispositions: ${parts.join(', ')}`;
}

function readCount(needs: ReadonlyMap<string, readonly string[]>): number {
  return new Set([...needs.values()].flat()).size;
}
