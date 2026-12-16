// The delivery bench's judging (plan-review-on-the-shared-doer-reviewer-base 0.5): level records in,
// one line per level out. The readers and the hand-off are the real ones; only the two contracts are
// fixtures, registered under ids of their own and removed again.

import { deliveryLayoutOf } from '@rogo/api-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  type BenchCr,
  judgeCr,
  RECORD_READERS,
  renderLine,
  renderSummary,
  TODAY_READERS,
} from '../../../scripts/delivery-bench/judge.js';
import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import { hashDefinitions } from '../../../src/change-requests/core/domain/definition-snapshot.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import type { StructuredContract } from '../../../src/change-requests/core/structured-contract/contract.js';
import {
  registerStructuredContract,
  unregisterStructuredContractForTest,
} from '../../../src/change-requests/core/structured-contract/registry.js';
import { obligationDigest } from '../../../src/governance/core/obligation-ledger/extract.js';
import { ledgerDigestOf } from '../../../src/governance/core/obligation-ledger/ledger.js';
import type { ObligationStage } from '../../../src/governance/core/obligation-ledger/stage.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';

const DOER = 'delivery-bench-doer@1';
const REVIEWER = 'delivery-bench-reviewer@1';
const schema = z.object({ values: z.array(z.string()) });
// The stored schema reads a legacy single value as a list, so a stored payload and its read differ.
const storedSchema = z.object({
  values: z
    .union([z.string(), z.array(z.string())])
    .transform((value) => (typeof value === 'string' ? [value] : value)),
});

function fixtureContract(
  id: string,
  activityType: string,
  side: 'doer' | 'reviewer',
): StructuredContract<z.infer<typeof schema>, Record<string, never>> {
  return {
    id,
    activityType,
    serverName: 'delivery-bench-fixture',
    submitTool: 'submit_fixture',
    schema,
    storedSchema,
    buildTools: () => {
      throw new Error('The bench never builds tools');
    },
    buildGateContext: () => Promise.resolve({}),
    gate: () => null,
    render: () => [],
    scenarios: ['full'],
    nullPayload: () => ({ values: [] }),
    toOutput: (payload: z.infer<typeof schema>) => ({
      shape: 'structured',
      summary: 'fixture',
      contractId: id,
      payload,
      documents: [],
    }),
    allowedTools: [],
    disallowedTools: [],
    reviewProtocol: {
      side,
      anchorKinds: ['section'],
      contextOf: () => ({
        submittedBy: 'agent',
        run: { activityType, memberKey: null },
        round: 1,
      }),
      decisionsOf: () => [],
      whatChanged: () => [],
      partsOf: () => ['values'],
      partsAt: () => ['values'],
      partValue: (payload: z.infer<typeof schema>) => payload.values,
    },
  } as unknown as StructuredContract<z.infer<typeof schema>, Record<string, never>>;
}

beforeAll(() => {
  registerStructuredContract(fixtureContract(DOER, 'solution_architect', 'doer'));
  registerStructuredContract(fixtureContract(REVIEWER, 'design_review_l2', 'reviewer'));
});
afterAll(() => {
  unregisterStructuredContractForTest(DOER);
  unregisterStructuredContractForTest(REVIEWER);
});

// A ledger as the ledger module builds it: each item's digest from `obligationDigest`, staged or not.
function ledger(stage: ObligationStage | null = null) {
  const item = {
    id: 'policy#1',
    documentId: 'policy',
    n: 1,
    text: 'Preserve the design.',
    level: 'must' as const,
    evidence: 'cite_file' as const,
    digest: obligationDigest('policy#1', 'must', 'Preserve the design.', false, stage),
  };
  return { digest: ledgerDigestOf([item]), obligations: [item] };
}

const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 12, minute));

function record(
  over: Partial<ActivityRecordRow> & Pick<ActivityRecordRow, 'id'>,
): ActivityRecordRow {
  return {
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'solution_architect',
    agentId: 'agent',
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: { stepKey: 'default-cr-2--solution_architect/cycle-1' },
    outputData: null,
    errorMessage: null,
    correlationId: null,
    runId: 'run-1',
    startedAt: at(0),
    completedAt: at(10),
    createdAt: at(0),
    updatedAt: at(10),
    ...over,
  };
}

const LEGACY_PAYLOAD = { values: 'old' };

function architect(ledgerValue: unknown = ledger(), payload: unknown = LEGACY_PAYLOAD) {
  return record({
    id: 'arch-1',
    outputData: { shape: 'structured', contractId: DOER, payload, obligationLedger: ledgerValue },
  });
}

// A design reviewer that attested `digest` of the architect's list and sent back on its delivery.
function designReviewer(digest: string) {
  return record({
    id: 'dr-1',
    activityType: 'design_review_l2',
    inputData: { stepKey: 'default-cr-3--design_review_l2/cycle-1' },
    outputData: {
      shape: 'structured',
      contractId: REVIEWER,
      payload: { values: ['approve'] },
      attestedLedgers: { solution_architect: digest },
      failedList: [
        {
          source: 'reviewer',
          reviewer: 'design_review_l2',
          producer: 'solution_architect',
          obligationId: 'policy#1',
          ledgerDigest: digest,
          deliveryRecordId: 'arch-1',
          reason: 'Fix it.',
          toHold: null,
          anchor: null,
          findingId: null,
        },
      ],
    },
    startedAt: at(20),
    completedAt: at(30),
    createdAt: at(20),
  });
}

// A plan reviewer handed the architect's delivery by exact reference, its payload digest given.
function planReviewer(digest: string) {
  return record({
    id: 'pr-1',
    activityType: 'plan_review_l2',
    inputData: {
      stepKey: 'default-cr-7--plan_review_l2/cycle-1',
      reviewedDeliveries: [
        {
          stepKey: 'cr/default-cr-2',
          activityType: 'solution_architect',
          recordId: 'arch-1',
          payloadDigest: digest,
          ledgerDigest: ledger().digest,
        },
      ],
    },
    outputData: {
      shape: 'structured',
      contractId: REVIEWER,
      payload: { values: ['approve'] },
      attestedLedgers: { solution_architect: ledger().digest },
    },
    startedAt: at(40),
    completedAt: at(50),
    createdAt: at(40),
  });
}

function cr(records: ActivityRecordRow[]): BenchCr {
  const snapshot = { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };
  return {
    label: 'CR-1',
    id: 'cr-1',
    definition: { ...snapshot, hash: hashDefinitions(snapshot) },
    currentRunId: 'run-1',
    hasRuns: true,
    steps: {
      'cr/default-cr-2': {
        status: 'success',
        deliveryRecordRef: { kind: 'activity_record', id: 'arch-1' },
      },
    },
    records,
  };
}

// The record moved into the delivery layout, part by part, as the contract reader moves it.
function inDeliveryLayout(row: ActivityRecordRow, side: 'doer' | 'reviewer'): ActivityRecordRow {
  return { ...row, outputData: deliveryLayoutOf(row.outputData, { side }).layout };
}

// The first line with no CR state: only the reviewer's read by recency hands off.
function recency(records: ActivityRecordRow[]): string | undefined {
  return judgeCr({ ...cr(records), steps: null }).map((line) => renderLine(line))[0];
}

const lines = (records: ActivityRecordRow[]) =>
  judgeCr(cr(records)).map((line) => renderLine(line));
const readPayloadDigest = payloadDigest({ values: ['old'] });

describe('delivery bench', () => {
  it('prints one ok line per level: the doer, its reviewer and the plan review capture hand off', () => {
    expect(lines([architect(), designReviewer(ledger().digest)])).toEqual([
      'CR-1 architect ok (doer 1, reviewer 1, hand-off 2)',
      'CR-1 detailed_design ok (no records)',
      'CR-1 planner ok (no records)',
      'CR-1 developer ok (no records)',
    ]);
  });

  // C5 — CR-16: a staged item's saved digest includes its stage. The capture compares saved with
  // saved since Phase 1.1; before it, `validateLedger` rebuilt each item digest without the stage
  // and refused with "exact delivery obligation ledger is malformed or has changed".
  it('C5: hands off a ledger whose obligations are staged', () => {
    const staged = ledger('architect');
    expect(staged.obligations[0]?.digest).not.toBe(
      obligationDigest('policy#1', 'must', 'Preserve the design.'),
    );
    expect(lines([architect(staged), designReviewer(staged.digest)])[0]).toBe(
      'CR-1 architect ok (doer 1, reviewer 1, hand-off 2)',
    );
  });

  it('refuses a ledger whose saved digest is not the digest of its saved items, at read and hand-off', () => {
    const tampered = { ...ledger(), digest: 'f'.repeat(16) };
    expect(lines([architect(tampered)])[0]).toBe(
      'CR-1 architect refused doer read: obligation ledger digest is not the digest of its saved items [record arch-1]; ' +
        'hand-off solution_architect: exact delivery obligation ledger is malformed or has changed (record arch-1) [record arch-1]',
    );
  });

  it('refuses a payload that does not read through its stored schema', () => {
    expect(lines([architect(ledger(), { values: 42 })])[0]).toBe(
      "CR-1 architect refused doer read: payload does not read through delivery-bench-doer@1's stored schema [record arch-1]; " +
        'hand-off solution_architect: explicit accepted delivery has no readable stored payload (record arch-1) [record arch-1]',
    );
  });

  it('refuses a reviewer whose attested ledger and failed list are not what it reads', () => {
    const newer = record({
      ...architect(),
      id: 'arch-2',
      outputData: { ...architect().outputData, payload: { values: ['newer'] } },
      completedAt: at(15),
    });
    expect(lines([architect(), newer, designReviewer('0'.repeat(16))])[0]).toBe(
      'CR-1 architect refused hand-off saved vs read: attested solution_architect ledger 0000000000000000 but reads ' +
        `${ledger().digest} (record arch-2) [record dr-1]; ` +
        'hand-off saved vs read: failed list names solution_architect delivery arch-1 but reads arch-2 [record dr-1]',
    );
  });

  it('reads a reviewer’s upstream as of its start, never a record that completed after it', () => {
    const later = record({ ...architect(), id: 'arch-9', completedAt: at(45) });
    expect(lines([architect(), designReviewer(ledger().digest), later])[0]).toBe(
      'CR-1 architect ok (doer 2, reviewer 1, hand-off 2)',
    );
  });

  it('refuses a reviewer that reads no delivery it requires', () => {
    const [line] = judgeCr({ ...cr([designReviewer(ledger().digest)]), steps: null });
    expect(line === undefined ? '' : renderLine(line)).toBe(
      'CR-1 architect refused hand-off reviewer read: reads no solution_architect delivery it requires [record dr-1]; ' +
        `hand-off saved vs read: attested solution_architect ledger ${ledger().digest} but reads none [record dr-1]; ` +
        'hand-off saved vs read: failed list names solution_architect delivery arch-1 but reads none [record dr-1]',
    );
  });

  it('a plan reviewer reads its saved reviewed deliveries: ok when the saved digest is today’s read', () => {
    expect(lines([architect(), planReviewer(readPayloadDigest)])[2]).toBe(
      'CR-1 planner ok (doer 0, reviewer 1, hand-off 1)',
    );
  });

  // What the copy of prod showed for every saved plan review: its captured payload digest is the
  // digest of the payload as stored, which today's stored schema reads differently. Phase 3 (3.3):
  // that is saved compared with saved — the legacy record's payload as stored is what was captured
  // — so it holds; a digest of neither the stored nor the read payload is refused.
  it('a plan reviewer whose saved payload digest is the stored payload’s, not today’s read: ok', () => {
    expect(lines([architect(), planReviewer(payloadDigest({ values: 'old' }))])[2]).toBe(
      'CR-1 planner ok (doer 0, reviewer 1, hand-off 1)',
    );
  });

  it('a plan reviewer whose saved payload digest is neither the stored nor the read payload’s is refused', () => {
    expect(lines([architect(), planReviewer(payloadDigest({ values: ['other'] }))])[2]).toBe(
      'CR-1 planner refused hand-off reviewer read: exact delivery payload is missing, malformed, or has changed (record arch-1) [record pr-1]',
    );
  });

  // Phase 3 (3.3): a delivery that carries the writer's payload fingerprint is identified by it,
  // and only by it — saved compared with saved.
  it('a plan reviewer handed a delivery that saved its payload fingerprint: ok on it, refused on any other digest', () => {
    const captured = payloadDigest({ values: 'old' });
    const saved = inDeliveryLayout(architect(), 'doer');
    const output = saved.outputData ?? {};
    const fingerprinted = {
      ...saved,
      outputData: {
        ...output,
        delivered: { ...(output['delivered'] as object), payloadDigest: captured },
      },
    };
    expect(lines([fingerprinted, planReviewer(captured)])[2]).toBe(
      'CR-1 planner ok (doer 0, reviewer 1, hand-off 1)',
    );
    // The read payload's digest is no longer accepted beside the saved fingerprint.
    expect(lines([fingerprinted, planReviewer(readPayloadDigest)])[2]).toBe(
      'CR-1 planner refused hand-off reviewer read: exact delivery payload is missing, malformed, or has changed (record arch-1) [record pr-1]',
    );
  });

  // Phase 3 (3.2): a reviewer told its upstream by id reads exactly those records, as stored.
  it('a reviewer told its upstream by id reads the saved record', () => {
    const reviewer = planReviewer(readPayloadDigest);
    const byId = {
      ...reviewer,
      inputData: {
        stepKey: reviewer.inputData?.['stepKey'],
        upstream: [{ level: 'architect', recordId: 'arch-1' }],
      },
    };
    expect(lines([architect(), byId])[2]).toBe('CR-1 planner ok (doer 0, reviewer 1, hand-off 1)');
    // A missing record is refused, named.
    expect(
      lines([
        architect(),
        {
          ...byId,
          inputData: { ...byId.inputData, upstream: [{ level: 'architect', recordId: 'gone' }] },
        },
      ])[2],
    ).toBe(
      'CR-1 planner refused hand-off reviewer read: upstream architect delivery (record gone) is missing, foreign, or unsuccessful [record pr-1]',
    );
  });

  it('runs today’s readers and the contract reader, and a reader added to the list is one more refusal', () => {
    expect(RECORD_READERS.map((reader) => reader.name)).toEqual([
      ...TODAY_READERS.map((reader) => reader.name),
      'contract reader',
    ]);
    const extra = { name: 'extra', read: () => 'extra refuses' };
    const [line] = judgeCr(cr([architect()]), [...TODAY_READERS, extra]);
    expect(line === undefined ? '' : renderLine(line)).toBe(
      'CR-1 architect refused doer read: extra refuses [record arch-1]',
    );
  });

  it('the contract reader names a part it cannot read, in either layout', () => {
    const malformed = architect({ nonsense: true });
    const contractRefusal =
      "the contract reader cannot read its obligations as a doer's [record arch-1]";
    expect(lines([malformed])[0]).toContain(`doer read: ${contractRefusal}`);
    expect(lines([inDeliveryLayout(malformed, 'doer')])[0]).toContain(
      `doer read: ${contractRefusal}`,
    );
  });

  // The hand-off's saved parts — the reviewer's attested ledgers and failed list, the upstream's
  // ledger — read through the contract reader: the same lines off a legacy record and off one in
  // the delivery layout. No CR state, so only the reviewer's read by recency hands off.
  it('reads a reviewer’s saved attestations and failed list the same in either layout', () => {
    const legacy = [architect(), designReviewer(ledger().digest)];
    const delivery = [
      inDeliveryLayout(architect(), 'doer'),
      inDeliveryLayout(designReviewer(ledger().digest), 'reviewer'),
    ];
    expect(delivery[1]?.outputData).toMatchObject({
      identity: { side: 'reviewer' },
      attestations: { attestedLedgers: { solution_architect: ledger().digest } },
    });
    expect(recency(legacy)).toBe('CR-1 architect ok (doer 1, reviewer 1, hand-off 1)');
    expect(recency(delivery)).toBe(recency(legacy));

    const stale = (layout: boolean) => {
      const newer = record({
        ...architect(),
        id: 'arch-2',
        outputData: { ...architect().outputData, payload: { values: ['newer'] } },
        completedAt: at(15),
      });
      const reviewer = designReviewer('0'.repeat(16));
      return layout
        ? [
            inDeliveryLayout(architect(), 'doer'),
            inDeliveryLayout(newer, 'doer'),
            inDeliveryLayout(reviewer, 'reviewer'),
          ]
        : [architect(), newer, reviewer];
    };
    expect(recency(stale(false))).toBe(
      'CR-1 architect refused hand-off saved vs read: attested solution_architect ledger 0000000000000000 but reads ' +
        `${ledger().digest} (record arch-2) [record dr-1]; ` +
        'hand-off saved vs read: failed list names solution_architect delivery arch-1 but reads arch-2 [record dr-1]',
    );
    expect(recency(stale(true))).toBe(recency(stale(false)));
  });

  it('counts the lines and the refusals', () => {
    const judged = judgeCr(cr([architect({ nonsense: true })]));
    expect(renderSummary(judged)).toBe('delivery-bench: 4 lines, ok 3, refused 1');
  });
});
