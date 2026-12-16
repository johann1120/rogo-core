// The Null `dispute` scenario (obligation-list-review-and-scoped-revision 2.3): the design, plan and
// code review's canned payloads dispute ONE owed `must` obligation in their gate's first cycle —
// a send-back with the blocking finding that names it, says what would make it hold and where —
// and approve from the second with every owed obligation confirmed. Each payload is judged by its
// own contract's schema and the one gate the submit tool and the engine use (`judgeGate`: the
// contract's gate, the obligation-ledger rule and the review-protocol rule).

import type { CompiledDocument, UpstreamConformance } from '@rogo/api-schemas';
import { storedFileChangesSchema, storedReleasePlanSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { nullFileChangesPayload } from '../../../src/change-requests/core/activities/developer/null-payload.js';
import { nullDeveloperRevise } from '../../../src/change-requests/core/activities/developer/null-revise.js';
import { developerProtocol } from '../../../src/change-requests/core/activities/developer/review-protocol.js';
import { DEVELOPER_CONTRACT_ID } from '../../../src/change-requests/core/activities/developer/tools.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { nullReleasePlanPayload } from '../../../src/change-requests/core/activities/release-plan/null-payload.js';
import { releasePlanProtocol } from '../../../src/change-requests/core/activities/release-plan/review-protocol.js';
import { nullDesignPayload } from '../../../src/change-requests/core/activities/solution-design/null-payload.js';
import { nullDesignRevise } from '../../../src/change-requests/core/activities/solution-design/null-revise.js';
import { solutionDesignProtocol } from '../../../src/change-requests/core/activities/solution-design/review-protocol.js';
import { storedSubmitDesignSchema } from '../../../src/change-requests/core/activities/solution-design/schema.js';
import { SOLUTION_DESIGN_CONTRACT_ID } from '../../../src/change-requests/core/activities/solution-design/tools.js';
import type { ReviewProtocolGateContext } from '../../../src/change-requests/core/review-protocol/adapter.js';
import { fileOfAnchor } from '../../../src/change-requests/core/review-protocol/adapter.js';
import { owedClosedRowsOf } from '../../../src/change-requests/core/review-protocol/closed-rows.js';
import { concernKeyOfEntry } from '../../../src/change-requests/core/review-protocol/concern-key.js';
import type { GateDelivery } from '../../../src/change-requests/core/review-protocol/deliveries.js';
import type { FailedEntry } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import type { ReviseBase } from '../../../src/change-requests/core/review-protocol/revise-base.js';
import { reviseScopeOf } from '../../../src/change-requests/core/review-protocol/revise-scope-rule.js';
import type {
  ContractScenario,
  StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  judgeGate,
  outputOf,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { getStructuredContract } from '../../../src/change-requests/core/structured-contract/registry.js';
import { mergeRevise } from '../../../src/change-requests/core/structured-contract/revise-merge.js';
import { attestationContextFor } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import { cannedObligationAnswers } from '../../../src/governance/core/obligation-ledger/canned.js';
import { obligationLedgerFor } from '../../../src/governance/core/obligation-ledger/ledger.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';

registerActivityContracts();

// ── the world: producers that stamped a list of one `explain` and one `must` ──

function doc(overrides: Partial<CompiledDocument>): CompiledDocument {
  return {
    id: 'rule.sample',
    title: 'A sample document',
    description: 'A test document.',
    kind: 'rule',
    status: 'active',
    concerns: ['process'],
    activities: {},
    excludeActivities: [],
    functionalAreas: [],
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'blocking',
    evidence: 'none',
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: '_rogo/rules/sample.md',
    body: '## Statement\n\nThe statement.',
    bodySections: [],
    statement: '',
    digest: '0123abcd',
    ...overrides,
  };
}

// The advisory standard first, so the dispute has to pick the `must`, not the first row.
const STD = doc({
  id: 'std.naming',
  kind: 'standard',
  severity: 'advisory',
  body: '## Conventions\n\n1. Kebab files.',
});
const RULE = doc({ id: 'rule.logger-only' });
const MUST_ID = 'rule.logger-only#1';

const EXISTS = new Set(['README.md', 'package.json', 'src/a.ts']);
const pathExists = (relPath: string): boolean => EXISTS.has(relPath);

// A producer's output as its reviewer is shown it: the stamped list, answered as the canned doer
// answers it.
function producerOutput(entries: CompiledDocument[]): Record<string, unknown> {
  const ledger = obligationLedgerFor(entries);
  return {
    obligationLedger: ledger,
    documentConformance: cannedObligationAnswers({
      submittedBy: 'agent',
      answers: {
        profile: {
          schemaVersion: 1,
          profileDigest: 'p',
          warnings: [],
          entries: entries.map((entry) => ({ ...entry, matchedBy: ['x'] })),
        },
        pathExists,
        acceptedDecisionIds: [],
      },
      attestation: { producers: [], pathExists },
    }),
  };
}

function priorOutputs(
  producers: readonly string[],
  entries: CompiledDocument[] = [STD, RULE],
): Record<string, Record<string, unknown>> {
  return Object.fromEntries(producers.map((type) => [type, producerOutput(entries)]));
}

function protocol(activityType: string, round: number): ReviewProtocolGateContext {
  return {
    submittedBy: 'agent',
    run: { activityType, memberKey: null },
    round,
  };
}

const documents = { profile: null, pathExists, acceptedDecisionIds: [] };

// ── the three reviewers ──────────────────────────────────────────────────────

interface Reviewer {
  id: string;
  producers: string[];
  context(cycle: number, entries?: CompiledDocument[], exists?: typeof pathExists): unknown;
  // The one blocking finding's anchor, as its review-protocol adapter reads it.
  anchor: string;
}

const REVIEWERS: Reviewer[] = [
  {
    id: 'design_review@1',
    producers: ['solution_architect'],
    anchor: 'design#approach',
    context: (cycle, entries) => ({
      revisionId: cycle,
      assuranceLevel: 2,
      knownSections: ['design#approach', 'design#components'],
      mustAnswerQuestionIds: ['tq-PR1'],
      adoptedQuestionIds: [],
      documents,
      attestation: attestationContextFor(
        priorOutputs(['solution_architect'], entries),
        null,
        pathExists,
      ),
      submittedBy: 'agent',
      reviewProtocol: protocol('design_review_l2', cycle),
    }),
  },
  {
    id: 'plan_review@1',
    producers: ['release_planner'],
    anchor: 'P1',
    context: (cycle, entries) => ({
      cycle,
      assuranceLevel: 2,
      uncoveredRequirementIds: [],
      requirementIds: [],
      phaseIds: ['P1', 'P2'],
      stepIds: [],
      documents,
      attestation: attestationContextFor(
        priorOutputs(['release_planner'], entries),
        null,
        pathExists,
      ),
      submittedBy: 'agent',
      reviewProtocol: protocol('plan_review_l2', cycle),
    }),
  },
  {
    // A code review attests the design's, the plan's and the developer's lists: the same id on
    // three lists, so its finding names the producer.
    id: 'code_review@1',
    producers: ['solution_architect', 'release_planner', 'developer'],
    anchor: 'README.md:1',
    context: (cycle, entries, exists = pathExists) => ({
      cycle,
      assuranceLevel: 2,
      pathExists: exists,
      documents,
      attestation: attestationContextFor(
        priorOutputs(['solution_architect', 'release_planner', 'developer'], entries),
        null,
        exists,
        { codeExists: true },
      ),
      submittedBy: 'agent',
      reviewProtocol: protocol('code_review_l2', cycle),
    }),
  },
];

interface Canned {
  verdict: string;
  upstreamConformance: UpstreamConformance[];
}

// The canned payload, parsed as the Null host's is and as an agent's submit is, then judged.
function judged(
  subject: StructuredContract,
  scenario: ContractScenario,
  ctx: unknown,
): { payload: Canned; refusal: ReturnType<typeof judgeGate>; decision: unknown } {
  const raw = subject.nullPayload(scenario, ctx);
  const submitted = subject.schema.safeParse(raw);
  expect(submitted.success, JSON.stringify(submitted.error?.issues)).toBe(true);
  const stored = (subject.storedSchema ?? subject.schema).parse(raw);
  return {
    payload: stored as Canned,
    refusal: judgeGate(subject, stored, ctx),
    decision: subject.toOutput(stored, ctx).decision,
  };
}

describe.each(REVIEWERS)('$id under the `dispute` scenario', (reviewer) => {
  const subject: StructuredContract = getStructuredContract(reviewer.id);

  it('declares the scenario', () => {
    expect(subject.scenarios).toContain('dispute');
  });

  it('cycle 1: disputes the first owed must, sends back with its blocking finding, passes the gate', () => {
    const ctx = reviewer.context(1);
    const { payload, refusal, decision } = judged(subject, 'dispute', ctx);
    expect(refusal).toBeNull();
    expect(payload.verdict).toBe('revise');
    expect(decision).toBe('rejected');

    const [producer] = reviewer.producers;
    const disputed = payload.upstreamConformance.filter((row) => row.assessment === 'disputed');
    expect(disputed).toEqual([
      expect.objectContaining({
        obligationId: MUST_ID,
        activityType: producer,
        reason: expect.stringMatching(/\S/),
      }),
    ]);
    // Every other owed obligation is still attested, confirmed.
    expect(payload.upstreamConformance).toHaveLength(2 * reviewer.producers.length);
    expect(
      payload.upstreamConformance.filter((row) => row.assessment === 'confirmed'),
    ).toHaveLength(2 * reviewer.producers.length - 1);

    const findings =
      subject.reviewProtocol?.side === 'reviewer' ? subject.reviewProtocol.findingsOf(payload) : [];
    expect(findings).toEqual([
      expect.objectContaining({
        blocking: true,
        obligationId: MUST_ID,
        activityType: producer,
        toHold: expect.stringMatching(/\S/),
        anchor: reviewer.anchor,
      }),
    ]);
  });

  it('cycle 2: approves with every owed obligation confirmed, passes the gate', () => {
    const ctx = reviewer.context(2);
    const { payload, refusal, decision } = judged(subject, 'dispute', ctx);
    expect(refusal).toBeNull();
    expect(payload.verdict).toBe('approve');
    expect(decision).toBe('approved');
    expect(payload.upstreamConformance).toHaveLength(2 * reviewer.producers.length);
    expect(payload.upstreamConformance.every((row) => row.assessment === 'confirmed')).toBe(true);
  });

  it('cycle 1 with no must owed: nothing to send back on, so it approves', () => {
    const { payload, refusal } = judged(subject, 'dispute', reviewer.context(1, [STD]));
    expect(refusal).toBeNull();
    expect(payload.verdict).toBe('approve');
  });

  it('`full` still approves in cycle 1', () => {
    const { payload, refusal } = judged(subject, 'full', reviewer.context(1));
    expect(refusal).toBeNull();
    expect(payload.verdict).toBe('approve');
  });
});

const onlyPackageJson = (relPath: string): boolean => relPath === 'package.json';

describe('code_review@1 dispute: the finding cites a file the worktree holds', () => {
  const subject: StructuredContract = getStructuredContract('code_review@1');
  const reviewer = REVIEWERS[2];

  it('package.json where there is no README.md', () => {
    const ctx = reviewer?.context(1, undefined, onlyPackageJson);
    const { refusal } = judged(subject, 'dispute', ctx);
    expect(refusal).toBeNull();
    const raw = subject.nullPayload('dispute', ctx) as { findings: { file: string }[] };
    expect(raw.findings.map((finding) => finding.file)).toEqual(['package.json']);
  });
});

// ── the producers on the dispute (formerly gate-dispute-failed-list.e2e) ─────────────────────
//
// What the all-Null `dispute` run's producers deliver after their gate's cycle-1 dispute, on the
// canned payloads: the designer and the developer revise on the failed list the dispute stamped —
// one part changed, plus the `fixes` row naming its entry — and a planner regenerated after an
// upstream design correction (a fresh delivery, no failed list) delivers the same plan again.

// The failed list a cycle-1 dispute stamps on its own output, as the gate reads it.
function disputedList(subject: StructuredContract, ctx: unknown): FailedEntry[] {
  const { payload } = judged(subject, 'dispute', ctx);
  const failed = outputOf(subject, payload as never, ctx as never).failedList as FailedEntry[];
  expect(failed).toHaveLength(1);
  return failed;
}

function reviseOn(basePayload: unknown, failedList: FailedEntry[]): ReviseBase {
  return {
    baseRecordId: 'record-cycle-1',
    baseDigest: payloadDigest(basePayload),
    basePayload,
    failedList,
  };
}

describe('the designer’s revise on the design review’s dispute', () => {
  it('changes one authored part of the previous design, and its `fixes` row names the entry', () => {
    const review = REVIEWERS[0];
    if (review === undefined) throw new Error('no design reviewer');
    const failed = disputedList(getStructuredContract('design_review@1'), review.context(1));
    expect(failed[0]).toMatchObject({ producer: 'solution_architect', obligationId: MUST_ID });

    const designer = getStructuredContract(SOLUTION_DESIGN_CONTRACT_ID);
    const base = storedSubmitDesignSchema.parse(nullDesignPayload('full', ['R1', 'R2']));
    const revise = reviseOn(base, failed);
    const envelope = nullDesignRevise({ revise });
    const merge = mergeRevise(designer, { revise }, envelope);
    if (merge.kind !== 'merged') throw new Error(JSON.stringify(merge));
    const next = storedSubmitDesignSchema.parse(merge.payload);

    const changed = solutionDesignProtocol.whatChanged(base, next);
    const parts = changed.filter((part) => part !== 'fixes');
    expect(parts, JSON.stringify(changed)).toHaveLength(1);
    expect(changed).toContain('fixes');
    expect(next.fixes).toEqual([
      {
        part: parts[0],
        entries: [`reviewer:solution_architect:${MUST_ID}`],
        reason: expect.stringMatching(/\S/),
      },
    ]);
    expect(reviseScopeOf(designer, next, { revise })?.outside).toEqual([]);
  });
});

describe('the developer’s revise on the code review’s dispute', () => {
  it('touches only the file the failed entry cites, with its `fixes` row, nothing out of bounds', () => {
    const review = REVIEWERS[2];
    if (review === undefined) throw new Error('no code reviewer');
    // The fixture owes the `must` to the developer alone (`rule.logger-only#1`).
    const ctx = {
      ...(review.context(1) as Record<string, unknown>),
      attestation: attestationContextFor(priorOutputs(['developer']), null, pathExists, {
        codeExists: true,
      }),
    };
    const failed = disputedList(getStructuredContract('code_review@1'), ctx);
    const entry = failed[0];
    if (entry?.source !== 'reviewer') throw new Error('no reviewer entry');
    expect(entry).toMatchObject({ producer: 'developer', obligationId: MUST_ID });
    const cited = fileOfAnchor(entry.anchor ?? '');
    expect(cited).toBe('README.md');

    const developer = getStructuredContract(DEVELOPER_CONTRACT_ID);
    const base = storedFileChangesSchema.parse(nullFileChangesPayload('full'));
    const revise = reviseOn(base, failed);
    const envelope = nullDeveloperRevise({ revise, pathExists });
    const merge = mergeRevise(developer, { revise }, envelope);
    if (merge.kind !== 'merged') throw new Error(JSON.stringify(merge));
    const next = storedFileChangesSchema.parse(merge.payload);

    expect(developerProtocol.whatChanged(base, next)).toEqual([cited]);
    expect(next.fixes).toEqual([
      {
        part: cited,
        entries: [`reviewer:developer:${MUST_ID}`],
        reason: expect.stringMatching(/\S/),
      },
    ]);
    expect(reviseScopeOf(developer, next, { revise })?.outside).toEqual([]);
  });
});

describe('the planner regenerated after the design correction', () => {
  it('delivers the same plan again: no part changed, the same answers, no `fixes`', () => {
    const ctx = {
      requirementIds: ['R1', 'R2'],
      designFiles: [
        { path: 'src/P1.ts', status: 'new' as const },
        { path: 'src/P1.spec.ts', status: 'new' as const },
      ],
      beyondCodeList: [],
      planningConditions: [],
    } as unknown as Parameters<typeof nullReleasePlanPayload>[1];
    const before = storedReleasePlanSchema.parse(nullReleasePlanPayload('full', ctx));
    const after = storedReleasePlanSchema.parse(nullReleasePlanPayload('full', ctx));
    expect(releasePlanProtocol.whatChanged(before, after)).toEqual([]);
    expect(after.documentConformance).toEqual(before.documentConformance);
    expect(after.fixes).toBeUndefined();
  });
});

// ── the closed rows (verified-review-cycle 5.5) ───────────────────────────────────────────────

// The gate as the reviewer's round 2 reads it: the cycle-1 delivery, the reviewer's dispute, and
// the revise that was handed `handed` — only the fields the owed-row reader reads.
function gateDeliveries(reviewerType: string, producer: string, handed: unknown[]): GateDelivery[] {
  const delivery = (id: string, side: 'doer' | 'reviewer', activityType: string, inputData = {}) =>
    ({
      record: { id, inputData },
      entry: { side, author: { activityType, memberKey: null } },
    }) as unknown as GateDelivery;
  return [
    delivery('doer-1', 'doer', producer),
    delivery('review-1', 'reviewer', reviewerType),
    delivery('doer-2', 'doer', producer, { failedList: handed }),
  ];
}

describe.each([
  { reviewer: REVIEWERS[0], type: 'design_review_l2', producer: 'solution_architect' },
  { reviewer: REVIEWERS[2], type: 'code_review_l2', producer: 'solution_architect' },
])('$reviewer.id: the cycle-2 reviewer closes what it sent back', ({
  reviewer,
  type,
  producer,
}) => {
  if (reviewer === undefined) throw new Error('no reviewer');
  const subject = getStructuredContract(reviewer.id);

  it('one row per concern it sent back, each closed at the place its finding named', () => {
    const failed = disputedList(subject, reviewer.context(1)).map((entry) => ({
      ...entry,
      reviewer: type,
    }));
    // The same entry handed twice (two revises before the reviewer ran again) is one row.
    const owed = owedClosedRowsOf(
      gateDeliveries(type, producer, [...failed, ...failed]),
      {
        activityType: type,
        memberKey: null,
      },
      2,
    );
    const entry = failed[0];
    if (entry?.source !== 'reviewer') throw new Error('no reviewer entry');
    expect(owed?.map((row) => row.id)).toEqual([concernKeyOfEntry(entry)]);

    const base = reviewer.context(2) as Record<string, unknown>;
    const ctx = {
      ...base,
      reviewProtocol: { ...(base['reviewProtocol'] as object), owedRows: owed },
    };
    const { payload, refusal, decision } = judged(subject, 'dispute', ctx);
    expect(refusal).toBeNull();
    expect(decision).toBe('approved');
    const closed = (
      payload as unknown as { closedRows?: { id: string; status: string; evidence: string[] }[] }
    ).closedRows;
    expect(closed?.map((row) => row.id)).toEqual(owed?.map((row) => row.id));
    for (const row of closed ?? []) {
      expect(row.status).toBe('closed');
      expect(row.evidence).toEqual([entry.target ?? entry.file ?? entry.anchor]);
    }
  });

  it('owes and writes none when nothing it sent back reached a revise', () => {
    // Round 1 owes nothing; a revise handed no failed list (a regenerated delivery) lapses them.
    expect(
      owedClosedRowsOf(
        gateDeliveries(type, producer, []),
        { activityType: type, memberKey: null },
        1,
      ),
    ).toBeNull();
    expect(
      owedClosedRowsOf(
        gateDeliveries(type, producer, []),
        { activityType: type, memberKey: null },
        2,
      ),
    ).toEqual([]);
    const base = reviewer.context(2) as Record<string, unknown>;
    const ctx = {
      ...base,
      reviewProtocol: { ...(base['reviewProtocol'] as object), owedRows: [] },
    };
    const { payload, refusal } = judged(subject, 'dispute', ctx);
    expect(refusal).toBeNull();
    expect((payload as unknown as { closedRows?: unknown }).closedRows).toBeUndefined();
  });
});
