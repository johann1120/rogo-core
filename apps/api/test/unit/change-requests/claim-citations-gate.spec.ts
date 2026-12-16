// verified-review-cycle 1.4 at the submit gate: a doer's `answeredInWork` checklist answered by a
// claim. The claims reach the ledger as data — the doer's own through its adapter's `claimsOf`
// (`withEvidenceContents`), its upstream deliveries' from its prior outputs through their
// contracts' adapters (`withUpstreamClaims`) — and the one judgement (`judgeGate`) refuses an
// unknown claim, accepts its own, and resolves an upstream one only with its producer.

import type { DocumentConformance } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { ReviewProtocolAdapter } from '../../../src/change-requests/core/review-protocol/adapter.js';
import type { SubmitGateContract } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  judgedGateContext,
  judgeGate,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { withUpstreamClaims } from '../../../src/change-requests/core/structured-contract/obligations.js';
import { documentDigest } from '../../../src/governance/core/document-driven-governance/compile.js';
import type {
  DocumentProfile,
  DocumentProfileEntry,
} from '../../../src/governance/core/document-driven-governance/profile.js';
import type { LedgerGateFields } from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';
import { ledgerContextOf } from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';
import { CLAIMS_SECTION } from '../../../src/shared/core/domain/citation/index.js';

const DESIGN = '_rogo/changes/cr-7/design/detailed-design.md';
const DESIGN_CONTENT = `# CR-7\n\n## Approach\n\nText.\n\n## ${CLAIMS_SECTION}\n\n| k1 | retry stops |\n`;
const PLAN = '_rogo/changes/cr-7/plan/plan.md';
const CHECKLIST = 'check.side-effects';

const schema = z.object({
  rows: z.array(z.unknown()),
  claims: z.array(z.unknown()).optional(),
});
type Payload = z.infer<typeof schema>;

const CLAIM_K1 = {
  id: 'k1',
  kind: 'exists',
  statement: 'retry stops after three turns',
  subject: { path: 'src/retry.ts' },
  locators: [],
  expected: true,
};

// A doer adapter that states claims and nothing else the gate reads here (no protocol context,
// no revise).
const adapter = {
  side: 'doer',
  anchorKinds: [],
  claimsOf: (payload: Payload) => (payload.claims ?? []) as never[],
} as unknown as ReviewProtocolAdapter<Payload, LedgerGateFields>;

function doer(
  activityType: string,
  written: { path: string; content: string },
): SubmitGateContract<Payload, LedgerGateFields> & { activityType: string } {
  return {
    id: `${activityType}@1`,
    activityType,
    submitTool: `submit_${activityType}`,
    schema,
    gate: () => null,
    answersObligations: {
      answersOf: (payload) => payload.rows as DocumentConformance[],
      citablePaths: () => [written],
      contextOf: ledgerContextOf,
    },
    reviewProtocol: adapter,
  };
}

const DESIGNER = doer('detailed_design', { path: DESIGN, content: DESIGN_CONTENT });
const PLANNER = doer('release_plan', { path: PLAN, content: '# Plan\n\n## P1\n\nStep.\n' });

// The stored contracts the prior outputs name: the detailed design's, read through its adapter.
const lookup = (contractId: string) =>
  contractId === 'detailed_design@1'
    ? { readPayload: (payload: unknown) => payload, reviewProtocol: adapter as never }
    : null;

// The detailed design as a downstream step's prior output holds it.
const PRIOR_OUTPUTS = {
  detailed_design: {
    contractId: 'detailed_design@1',
    payload: { rows: [], claims: [CLAIM_K1] },
    documents: [DESIGN],
    renderedDocuments: { 'detailed-design.md': `## ${CLAIMS_SECTION}\n\n| k1 | retry stops |\n` },
  },
};

function checklist(answeredInWork: boolean): DocumentProfileEntry {
  const items = '## Items\n\n1. **Effects.** Every side effect the change has.\n';
  return {
    id: CHECKLIST,
    title: 'Side effects',
    description: 'A test checklist.',
    kind: 'checklist',
    status: 'active',
    concerns: ['architecture'],
    activities: { designer: 'Answer each item in the design.' },
    excludeActivities: [],
    functionalAreas: [],
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'blocking',
    evidence: 'cite_file',
    answeredInWork,
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: `_rogo/checklists/${CHECKLIST}.md`,
    body: items,
    bodySections: [{ heading: 'Items', content: items }],
    statement: items,
    digest: documentDigest(CHECKLIST, items, 'blocking', ''),
    matchedBy: ['detailed_design', 'release_plan'],
  };
}

function built(answeredInWork = true): LedgerGateFields {
  const profile: DocumentProfile = {
    schemaVersion: 1,
    profileDigest: 'abcd1234abcd1234',
    warnings: [],
    entries: [checklist(answeredInWork)],
  };
  return { documents: { profile, pathExists: () => false, acceptedDecisionIds: [] } };
}

function payload(locator: string, claims: unknown[] = []): Payload {
  return {
    rows: [{ documentId: CHECKLIST, status: 'holds', items: [{ n: 1, status: 'holds', locator }] }],
    claims,
  };
}

// The submit gate's judgement, as the engine makes it: the context built once with the upstream
// claims, then the submission's evidence (no worktree here), then the one judgement.
async function codes(
  contract: SubmitGateContract<Payload, LedgerGateFields> & { activityType: string },
  submitted: Payload,
  ctx: LedgerGateFields,
): Promise<string[]> {
  const prepared = withUpstreamClaims(contract, ctx, PRIOR_OUTPUTS, lookup);
  const judged = await judgedGateContext(contract, submitted, prepared);
  return judgeGate(contract, submitted, judged)?.codes ?? [];
}

describe('the submit gate — an answeredInWork checklist answered by a claim', () => {
  it("the doer's own claim passes", async () => {
    expect(await codes(DESIGNER, payload('claim:k1', [CLAIM_K1]), built())).toEqual([]);
  });

  it('an unknown claim is refused', async () => {
    const refused = await codes(DESIGNER, payload('claim:k9', [CLAIM_K1]), built());
    expect(refused).toEqual(
      expect.arrayContaining(['obligation_citation_missing', 'obligation_not_cited_in_work']),
    );
    // A doer that states no claims: any claim it cites is unknown.
    expect(await codes(DESIGNER, payload('claim:k1'), built())).toEqual(
      expect.arrayContaining(['obligation_citation_missing']),
    );
  });

  it("an earlier delivery of the doer's own producer does not answer for this one", async () => {
    // The prior output is the detailed design's own: its k1 is replaced by this delivery's claims.
    expect(await codes(DESIGNER, payload('claim:detailed_design/k1'), built())).toEqual(
      expect.arrayContaining(['obligation_citation_missing']),
    );
  });

  it('an upstream claim resolves with its producer, and is refused without it', async () => {
    // On a cite_file obligation not answered in the work: a citation of what exists.
    expect(await codes(PLANNER, payload('claim:detailed_design/k1'), built(false))).toEqual([]);
    expect(await codes(PLANNER, payload('claim:k1'), built(false))).toEqual([
      'obligation_citation_missing',
    ]);
  });

  it("an upstream claim does not answer the planner's work-answered obligation", async () => {
    expect(await codes(PLANNER, payload('claim:detailed_design/k1'), built())).toEqual([
      'obligation_not_cited_in_work',
    ]);
  });
});
