// The final review's fix request (final-review-sends-fixes-to-developer Phase 1): a rejection's
// issues name their files, each file becomes the anchor of a failed entry, and so the developer's
// revise is bounded by them — the revise scope rule is on. The gate's own functional area findings
// become entries too, with no dispute behind them.
//
// The CR-12 fixture is its round-1 rejection, rebuilt: the final review disputed the solution
// architect's observability obligation — enrichment failures never set ERROR on the
// `review_follow_up.enrich` span — and named `wiring.ts:1998` only in its prose.

import type { DocumentConformance } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { crReviewContract } from '../../../src/change-requests/core/activities/cr-reviewer/contract.js';
import type { CrReviewGateContext } from '../../../src/change-requests/core/activities/cr-reviewer/gate.js';
import { functionalAreaReasons } from '../../../src/change-requests/core/activities/cr-reviewer/gate.js';
import type { SubmitReviewInput } from '../../../src/change-requests/core/activities/cr-reviewer/schema.js';
import { submitReviewSchema } from '../../../src/change-requests/core/activities/cr-reviewer/schema.js';
import { developerProtocol } from '../../../src/change-requests/core/activities/developer/review-protocol.js';
import type { DoerProtocolAdapter } from '../../../src/change-requests/core/review-protocol/adapter.js';
import type { FailedEntry } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import {
  failedEntryIds,
  failedListOfRound,
  reviewerFailedEntries,
} from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { failedBoundsOf } from '../../../src/change-requests/core/review-protocol/revise-run.js';
import type { ReviseScopeContract } from '../../../src/change-requests/core/review-protocol/revise-scope-rule.js';
import {
  reviseScopeFindings,
  reviseScopeOf,
} from '../../../src/change-requests/core/review-protocol/revise-scope-rule.js';
import { outputOf } from '../../../src/change-requests/core/structured-contract/index.js';
import type { ObligationGateContext } from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';

const OBLIGATION = 'arch.observability-framework#3';
const WIRING = 'apps/api/src/infrastructure/wiring.ts';

// CR-12's round 1, with the files its prose named now in `files`.
const CR12_ROUND1: SubmitReviewInput = submitReviewSchema.parse({
  decision: 'rejected',
  comments: ['Enrichment failures never set ERROR on the review_follow_up.enrich span.'],
  issues: [
    {
      severity: 'blocker',
      description: [
        'The enrich catch at wiring.ts:1998 logs and returns without span.setStatus(ERROR).',
      ],
      files: [`${WIRING}:1998`],
      obligationId: OBLIGATION,
      activityType: 'solution_architect',
      toHold: 'The catch sets the span status to ERROR before it returns.',
    },
    {
      severity: 'minor',
      description: ['A log line repeats the message.'],
      files: ['apps/api/src/a.ts'],
    },
  ],
  upstreamConformance: [
    {
      documentId: 'arch.observability-framework',
      obligationId: OBLIGATION,
      activityType: 'solution_architect',
      assessment: 'disputed',
      reason: 'The enrich span ends OK on a failure.',
    },
  ],
});

function cr12Entries(): FailedEntry[] {
  const reviewer = crReviewContract.attestsObligations;
  if (reviewer === undefined) throw new Error('cr_review@1 attests obligations');
  return reviewerFailedEntries({
    reviewer: 'cr_reviewer',
    attestations: reviewer.attestationsOf(CR12_ROUND1),
    findings: reviewer.findingsOf(CR12_ROUND1),
    producers: [{ producer: 'solution_architect', digest: 'd-sa', obligationIds: [OBLIGATION] }],
  });
}

// A developer contract over plain payloads, as the revise scope spec builds it.
type Payload = Record<string, unknown>;
interface Ctx {
  revise?: {
    baseRecordId: string;
    baseDigest: string;
    basePayload: Payload;
    failedList: FailedEntry[];
  };
  documents?: unknown;
}
const developer: ReviseScopeContract<Payload, Ctx> = {
  reviewProtocol: developerProtocol as unknown as DoerProtocolAdapter<Payload, Ctx>,
  answersObligations: {
    answersOf: (payload) => (payload['documentConformance'] ?? []) as DocumentConformance[],
    contextOf: () =>
      ({
        submittedBy: 'agent',
        answers: { profile: null, ledger: null, pathExists: null, acceptedDecisionIds: [] },
        attestation: { producers: [], pathExists: null },
      }) as unknown as ObligationGateContext,
  },
};

function change(filePath: string, reason = 'why'): Payload {
  return { filePath, operation: 'modify', reason };
}

const devBase: Payload = { fileChanges: [change(WIRING), change('apps/api/src/other.ts')] };

describe('a final-review rejection becomes a bounded fix request (1.2)', () => {
  it('CR-12’s round 1 yields an entry anchored to wiring.ts, for the disputed obligation', () => {
    const entries = cr12Entries();
    expect(entries).toEqual([
      {
        source: 'reviewer',
        reviewer: 'cr_reviewer',
        producer: 'solution_architect',
        obligationId: OBLIGATION,
        ledgerDigest: 'd-sa',
        deliveryRecordId: null,
        reason: 'The enrich span ends OK on a failure.',
        toHold: 'The catch sets the span status to ERROR before it returns.',
        anchor: `${WIRING}:1998`,
        findingId: 'i1',
        file: `${WIRING}:1998`,
      },
    ]);
    // The developer's bound is the file itself.
    expect(failedBoundsOf(developerProtocol, entries, devBase as never, []).work).toEqual([WIRING]);
  });

  it('a blocking issue naming two files gives an entry per file, each with its own id', () => {
    const reviewer = crReviewContract.attestsObligations;
    if (reviewer === undefined) throw new Error('cr_review@1 attests obligations');
    const twoFiles = submitReviewSchema.parse({
      ...CR12_ROUND1,
      issues: [{ ...CR12_ROUND1.issues[0], files: [`${WIRING}:1998`, 'apps/api/src/b.ts'] }],
    });
    const entries = reviewerFailedEntries({
      reviewer: 'cr_reviewer',
      attestations: reviewer.attestationsOf(twoFiles),
      findings: reviewer.findingsOf(twoFiles),
      producers: [{ producer: 'solution_architect', digest: null, obligationIds: [OBLIGATION] }],
    });
    expect(entries.map((entry) => (entry.source === 'reviewer' ? entry.anchor : null))).toEqual([
      `${WIRING}:1998`,
      'apps/api/src/b.ts',
    ]);
    expect(failedEntryIds(entries)).toEqual([
      `reviewer:solution_architect:${OBLIGATION}@${WIRING}:1998`,
      `reviewer:solution_architect:${OBLIGATION}@apps/api/src/b.ts`,
    ]);
  });

  it('the revise scope rule is on: an edit to another file is shown to the reviewer, not refused', () => {
    const failedList = cr12Entries();
    const ctx: Ctx = {
      revise: {
        baseRecordId: 'rec-base',
        baseDigest: 'digest-base',
        basePayload: devBase,
        failedList,
      },
    };
    // In bounds: wiring.ts — its edit names the entry it fixes (verified-review-cycle 5.4).
    const fixesWiring = [
      { part: WIRING, entries: failedEntryIds(failedList).slice(0, 1), reason: 'sets ERROR' },
    ];
    expect(
      reviseScopeFindings(
        developer,
        {
          fileChanges: [change(WIRING, 'sets ERROR'), change('apps/api/src/other.ts')],
          fixes: fixesWiring,
        },
        ctx,
      ),
    ).toEqual([]);
    // Outside: other.ts, no fixes row.
    const findings = reviseScopeFindings(
      developer,
      { fileChanges: [change(WIRING), change('apps/api/src/other.ts', 'rewritten')] },
      ctx,
    );
    expect(findings).toEqual([]);
    expect(
      reviseScopeOf(
        developer,
        { fileChanges: [change(WIRING), change('apps/api/src/other.ts', 'rewritten')] },
        ctx,
      )?.accepted.map((part) => part.part),
    ).toEqual(['apps/api/src/other.ts']);
  });

  // Found on the e2e: the base is a phase's delivery, which reported its plan steps; the fix runs
  // with no phase and reports none — that is no change of those steps.
  it('a fix that reports no steps does not change its phase base’s steps', () => {
    const phaseBase = { ...devBase, steps: [{ step: 'S1', status: 'done' }] };
    const ctx: Ctx = {
      revise: {
        baseRecordId: 'rec-base',
        baseDigest: 'digest-base',
        basePayload: phaseBase,
        failedList: cr12Entries(),
      },
    };
    const fix = {
      fileChanges: [change(WIRING, 'sets ERROR'), change('apps/api/src/other.ts')],
      fixes: [
        { part: WIRING, entries: failedEntryIds(cr12Entries()).slice(0, 1), reason: 'sets ERROR' },
      ],
    };
    expect(reviseScopeFindings(developer, { ...fix, steps: [] }, ctx)).toEqual([]);
    expect(reviseScopeFindings(developer, fix, ctx)).toEqual([]);
  });

  it('a person’s rejection naming a file bounds the fix the same way', () => {
    const person = crReviewContract.humanPayload?.({
      outcome: 'rejected',
      comments: `${WIRING}:1998 never sets ERROR`,
    });
    const entries = failedListOfRound([
      {
        validator: 'cr_reviewer',
        recordId: 'rec-p',
        byPerson: true,
        outputData: { structuredVerdict: person, comments: 'Merge blocked' },
      },
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ source: 'person', anchor: WIRING });
    expect(failedBoundsOf(developerProtocol, entries, devBase as never, []).work).toEqual([WIRING]);
  });
});

describe('functional area findings become failed entries (1.3)', () => {
  const check = {
    phase: [],
    beforePr: [
      {
        rule: 'functional_area_off_list' as const,
        message: 'apps/web/x.tsx lands in web-shell, which the list does not name.',
        items: ['apps/web/x.tsx → web-shell'],
      },
    ],
    lintWarnings: [],
  };
  const ctx: CrReviewGateContext = {
    attestation: { producers: [], pathExists: null },
    adoptedAssumptions: [],
    functionalAreaCheck: check,
    sendBackReasons: functionalAreaReasons(check),
  };

  it('a rejection that has only functional area findings is accepted, with no dispute', () => {
    const payload = submitReviewSchema.parse({
      decision: 'rejected',
      comments: ['The change reaches into web-shell.'],
      issues: [
        {
          severity: 'blocker',
          description: ['apps/web/x.tsx is off the list.'],
          obligationId: 'functional-area:functional_area_off_list',
          toHold: 'List web-shell, or move the code.',
        },
      ],
    });
    expect(crReviewContract.gate(payload, ctx)).toBeNull();
    const failed = outputOf(crReviewContract, payload, ctx).failedList;
    expect(failed).toEqual([
      {
        source: 'reviewer',
        reviewer: 'cr_reviewer',
        producer: 'developer',
        obligationId: 'functional-area:functional_area_off_list',
        ledgerDigest: null,
        deliveryRecordId: null,
        reason:
          'functional_area_off_list: apps/web/x.tsx lands in web-shell, which the list does not name.',
        toHold: 'List web-shell, or move the code.',
        anchor: 'apps/web/x.tsx',
        findingId: 'i1',
        file: 'apps/web/x.tsx',
      },
    ]);
  });

  it('an approval stamps no failed entry for them (it is refused by R3 anyway)', () => {
    const payload = submitReviewSchema.parse({ decision: 'approved', comments: ['ok'] });
    expect(outputOf(crReviewContract, payload, ctx).failedList).toEqual([]);
  });
});
