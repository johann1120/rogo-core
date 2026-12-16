import { deliveryLayoutOf } from '@rogo/api-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import type { DefinitionSnapshot } from '../../../src/change-requests/core/domain/definition-snapshot.js';
import { hashDefinitions } from '../../../src/change-requests/core/domain/definition-snapshot.js';
import { priorOutputsByUpstream } from '../../../src/change-requests/core/domain/prior-output.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import {
  registerRunHistory,
  resetRunHistory,
} from '../../../src/change-requests/core/ports/RunHistory.port.js';
import { captureAcceptedDesignDeliveries } from '../../../src/change-requests/core/review-protocol/capture-design-deliveries.js';
import type { CorrectionDelivery } from '../../../src/change-requests/core/review-protocol/design-correction.js';
import {
  designCorrectionIn,
  exactDesignDelivery,
  exactDesignReviseBase,
  materializeDesignDelivery,
  reviewedDeliveriesIn,
} from '../../../src/change-requests/core/review-protocol/exact-design-delivery.js';
import type { FailedEntry } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import {
  renderCorrectionMemberBrief,
  reviseBaseOf,
} from '../../../src/change-requests/core/review-protocol/revise-run.js';
import { runUpstreamOf } from '../../../src/change-requests/core/review-protocol/upstream-reads.js';
import type { StructuredContract } from '../../../src/change-requests/core/structured-contract/contract.js';
import {
  registerStructuredContract,
  unregisterStructuredContractForTest,
} from '../../../src/change-requests/core/structured-contract/registry.js';
import {
  type ObligationSource,
  obligationDigest,
} from '../../../src/governance/core/obligation-ledger/extract.js';
import {
  ledgerDigestOf,
  obligationLedgerFor,
} from '../../../src/governance/core/obligation-ledger/ledger.js';
import type { ObligationStage } from '../../../src/governance/core/obligation-ledger/stage.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';
import { seedFakeRun } from '../../../src/shared/core/ports/__fakes__/fake-cr-runs.js';
import { storeRuns } from '../../_helpers/store-runs.js';

const schema = z.object({ values: z.array(z.string()) });
const contract: StructuredContract<z.infer<typeof schema>, Record<string, never>> = {
  id: 'exact-design-fixture@1',
  activityType: 'solution_architect',
  serverName: 'exact-fixture',
  submitTool: 'submit_design',
  schema,
  storedSchema: z.object({
    values: z
      .union([z.string(), z.array(z.string())])
      .transform((value) => (typeof value === 'string' ? [value] : value)),
  }),
  buildTools: () => {
    throw new Error('This exact-record reader never builds tools');
  },
  buildGateContext: () => Promise.resolve({}),
  gate: () => null,
  render: () => [],
  scenarios: ['full'],
  nullPayload: () => ({ values: [] }),
  toOutput: (payload) => ({
    shape: 'structured',
    summary: 'fixture',
    contractId: 'exact-design-fixture@1',
    payload,
    documents: [],
  }),
  allowedTools: [],
  disallowedTools: [],
  reviewProtocol: {
    side: 'doer',
    anchorKinds: ['section'],
    contextOf: () => ({
      submittedBy: 'agent',
      run: { activityType: 'solution_architect', memberKey: null },
      round: 1,
    }),
    decisionsOf: () => [],
    whatChanged: () => [],
    partsOf: () => ['values'],
    partsAt: () => ['values'],
    partValue: (payload) => payload.values,
  },
};
// The fixture leaves the shared registry as it found it: the default project runs the files of
// one worker against one module registry.
afterAll(() => {
  unregisterStructuredContractForTest(contract.id);
});

beforeAll(() => {
  registerStructuredContract(contract);
});
function definition(): DefinitionSnapshot {
  return { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };
}
function firstObligation() {
  const item = ledger().obligations[0];
  if (item === undefined) throw new Error('Missing ledger fixture');
  return item;
}
// The doer's document (B-24 DW6): one untagged item and one per stage tag, so every ledger here is
// built by `obligationLedgerFor`, the doer's own extraction — never by hand — and a staged item's
// saved `stage` and digest are what the reviewer compares.
const POLICY: ObligationSource = {
  id: 'policy',
  title: 'Design policy',
  kind: 'checklist',
  status: 'active',
  severity: 'blocking',
  evidence: 'cite_file',
  sourceFile: '_rogo/checklists/policy.md',
  body: [
    '## Items',
    '',
    '1. [must] **Preserve the design.** Every stage answers it.',
    '2. [architect] **Name the harness part.** The architect alone answers it.',
    '3. [design] **Make each write safe to retry.** The detailed design answers it.',
    '4. [code] **Time out the client call.** The code review judges it.',
  ].join('\n'),
};
function ledger(stage?: ObligationStage) {
  return obligationLedgerFor([
    { ...POLICY, ...(stage !== undefined && { obligationStage: stage }) },
  ]);
}
function row(over: Partial<ActivityRecordRow> = {}): ActivityRecordRow {
  const at = new Date('2026-10-23T12:00:00Z');
  return {
    id: 'accepted',
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'solution_architect',
    agentId: 'author',
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: {
      stepKey: 'default-cr-2--solution_architect/cycle-1',
      parameters: { cycle: 1, assuranceLevel: 3 },
    },
    outputData: {
      shape: 'structured',
      contractId: contract.id,
      payload: { values: 'old' },
      obligationLedger: ledger(),
      deliveredTree: 'old-tree',
      toldParameters: { pinned: false },
      validationRecord: { version: 1 },
    },
    errorMessage: null,
    correlationId: null,
    startedAt: at,
    completedAt: at,
    createdAt: at,
    updatedAt: at,
    ...over,
  };
}
function ref(): CorrectionDelivery {
  return {
    stepKey: 'cr/default-cr-2',
    activityType: 'solution_architect',
    recordId: 'accepted',
    payloadDigest: payloadDigest({ values: ['old'] }),
    ledgerDigest: ledger().digest,
  };
}
function input(records = [row()]) {
  return { changeRequestId: 'cr-1', definition: definition(), records };
}
// The accepted record in the delivery layout, carrying a saved payload fingerprint (3.3).
function fingerprinted(saved: string): ActivityRecordRow {
  return row({
    outputData: {
      ...deliveryLayoutOf(row().outputData, { side: 'doer' }).layout,
      delivered: { documents: [], deliveredTree: 'old-tree', payloadDigest: saved },
    },
  });
}
// A legacy input's references as the run's upstream by id, through the one converter.
function legacyReads(refs: CorrectionDelivery[]) {
  const run = runUpstreamOf({ reviewedDeliveries: refs }, input());
  if (run === undefined) throw new Error('the legacy references read nothing');
  return run.reads;
}
const failed: FailedEntry[] = [
  {
    source: 'reviewer',
    reviewer: 'plan_review_l2',
    producer: 'solution_architect',
    obligationId: 'policy#1',
    ledgerDigest: ledger().digest,
    deliveryRecordId: 'accepted',
    reason: 'Fix this design obligation.',
    toHold: 'It holds.',
    anchor: 'design#values',
    findingId: 'f1',
  },
];
const execution = () => ({ operationKey: 'retained-correction', base: ref() });
const run = () => ({
  ...input(),
  activityType: 'solution_architect',
  stepKey: 'default-cr-2--solution_architect/cycle-2',
});

describe('exact accepted correction delivery', () => {
  it('uses the exact accepted consolidator despite misleading newer/member/failed records', () => {
    const accepted = row({
      inputData: {
        stepKey: 'default-cr-2--solution_architect/cycle-1',
        panel: { role: 'consolidator', memberRecordIds: ['member-1', 'member-2'] },
      },
    });
    const newer = row({
      id: 'newer',
      completedAt: new Date('2026-10-23T13:00:00Z'),
      outputData: { ...accepted.outputData, payload: { values: ['wrong latest'] } },
    });
    const member = row({
      id: 'member',
      inputData: {
        stepKey: 'default-cr-2--solution_architect~m1/cycle-1',
        panel: { role: 'member' },
      },
    });
    const result = exactDesignDelivery(
      ref(),
      input([accepted, newer, member, row({ id: 'failed', status: 'failed' })]),
    );
    expect(result.record.id).toBe('accepted');
    expect(result.payload).toEqual({ values: ['old'] });
  });
  // Reads through the stored schema; a legacy record's payload identity is the digest of the
  // payload as read or as stored (3.3 follow-up: the stored bytes are what a capture saved), and a
  // digest of anything else is refused.
  it('reads through the stored schema before checking the payload digest', () => {
    expect(exactDesignDelivery(ref(), input()).payload).toEqual({ values: ['old'] });
    expect(
      exactDesignDelivery({ ...ref(), payloadDigest: payloadDigest({ values: 'old' }) }, input())
        .payload,
    ).toEqual({ values: ['old'] });
    expect(() =>
      exactDesignDelivery({ ...ref(), payloadDigest: payloadDigest({ values: 'older' }) }, input()),
    ).toThrow(/payload/);
  });
  it('accepts an exact later in-gate producer revision under the same frozen opening owner', () => {
    const accepted = row({ inputData: { stepKey: 'default-cr-3--solution_architect/cycle-2' } });
    expect(exactDesignDelivery(ref(), input([accepted])).record.id).toBe('accepted');
  });
  it('derives custom frozen owner keys rather than default indexes or type recency', () => {
    const snapshot = definition();
    for (const step of snapshot.cr.steps) {
      if (step.id === 'default-cr-2') step.id = 'custom-author';
      if (step.id === 'default-cr-3') step.id = 'custom-review';
    }
    const reference = { ...ref(), stepKey: 'cr/custom-author' };
    const accepted = row({ inputData: { stepKey: 'custom-review--solution_architect/cycle-2' } });
    expect(
      exactDesignDelivery(reference, { ...input([accepted]), definition: snapshot }).record.id,
    ).toBe('accepted');
    expect(() =>
      exactDesignDelivery(ref(), { ...input([accepted]), definition: snapshot }),
    ).toThrow(/frozen producer/);
  });
  it('uses the explicit frozen opening even when another activity separates it from its review gate', () => {
    const snapshot = definition();
    const author = snapshot.cr.steps.find((step) => step.id === 'default-cr-2');
    if (author?.kind !== 'activity') throw new Error('Missing frozen author');
    for (const step of snapshot.cr.steps) if (step.stepIndex >= 3) step.stepIndex += 1;
    snapshot.cr.steps.push({
      ...author,
      id: 'intervening',
      activityType: 'other_activity',
      stepIndex: 3,
    });
    const accepted = row({ inputData: { stepKey: 'default-cr-3--solution_architect/cycle-2' } });
    expect(
      exactDesignDelivery(ref(), { ...input([accepted]), definition: snapshot }).record.id,
    ).toBe('accepted');
  });
  it.each([
    ['missing', () => []],
    ['duplicate', () => [row(), row()]],
    ['foreign CR', () => [row({ changeRequestId: 'other' })]],
    ['foreign phase', () => [row({ phaseId: 'phase-other' })]],
    ['foreign producer', () => [row({ activityType: 'detailed_design' })]],
    ['failed', () => [row({ status: 'failed' })]],
    ['unfinished', () => [row({ completedAt: null })]],
    ['post-run failed', () => [row({ deliveryError: 'retention failed' })]],
    [
      'member metadata',
      () => [
        row({
          inputData: {
            stepKey: 'default-cr-2--solution_architect/cycle-1',
            panel: { role: 'member' },
          },
        }),
      ],
    ],
    [
      'member folder',
      () => [row({ inputData: { stepKey: 'default-cr-2--solution_architect~m1/cycle-1' } })],
    ],
    [
      'foreign owner',
      () => [row({ inputData: { stepKey: 'default-cr-4--solution_architect/cycle-1' } })],
    ],
    [
      'contradictory input CR',
      () => [
        row({
          inputData: {
            stepKey: 'default-cr-2--solution_architect/cycle-1',
            changeRequestId: 'other',
          },
        }),
      ],
    ],
  ] as const)('refuses %s without selecting another available delivery', (_name, records) => {
    expect(() =>
      exactDesignDelivery(ref(), input([...records(), row({ id: 'tempting-latest' })])),
    ).toThrow(/Design correction unavailable/);
  });
  it('refuses missing or corrupt frozen definitions', () => {
    expect(() => exactDesignDelivery(ref(), { ...input(), definition: null })).toThrow(
      /frozen owner/,
    );
    expect(() => exactDesignDelivery({ ...ref(), stepKey: 'cr/unknown' }, input())).toThrow(
      /frozen producer/,
    );
  });
  it('refuses a malformed stored payload, changed payload and a foreign contract', () => {
    for (const outputData of [
      { ...row().outputData, payload: { values: 42 } },
      { ...row().outputData, payload: { values: ['changed'] } },
      { ...row().outputData, shape: 'document' },
      { ...row().outputData, contractId: 'not-registered' },
    ])
      expect(() => exactDesignDelivery(ref(), input([row({ outputData })]))).toThrow();
  });
  // Phase 3 (3.3): a record that carries the writer's payload fingerprint is identified by it,
  // saved compared with saved; a record written before it is identified as before.
  it('compares a saved payload fingerprint with the saved reference; a legacy record by its payload', () => {
    // The captured digest today's read no longer reproduces holds where the record saved it…
    const captured = { ...ref(), payloadDigest: payloadDigest({ values: 'old' }) };
    expect(
      exactDesignDelivery(captured, input([fingerprinted(captured.payloadDigest)])).record.id,
    ).toBe('accepted');
    // …and on the legacy record, which has none, it holds as the digest of the payload as stored;
    // a digest of neither its stored nor its read payload is refused, naming the record.
    expect(exactDesignDelivery(captured, input()).record.id).toBe('accepted');
    expect(() =>
      exactDesignDelivery({ ...ref(), payloadDigest: payloadDigest({ values: 'x' }) }, input()),
    ).toThrow(/exact delivery payload is missing, malformed, or has changed \(record accepted\)/);
    // A saved fingerprint other than the reference's is refused, though the payload reads the same.
    expect(() =>
      exactDesignDelivery(ref(), input([fingerprinted(payloadDigest({ values: ['other'] }))])),
    ).toThrow(/has changed \(record accepted\)/);
    // The capture takes the saved fingerprint, and the computed digest on a legacy record.
    const identity = {
      stepKey: ref().stepKey,
      activityType: ref().activityType,
      recordId: 'accepted',
    };
    expect(
      materializeDesignDelivery(identity, input([fingerprinted('saved-fingerprint')]))
        .payloadDigest,
    ).toBe('saved-fingerprint');
    expect(materializeDesignDelivery(identity, input()).payloadDigest).toBe(ref().payloadDigest);
  });
  // The copy of prod's legacy plan reviews (3.3 follow-up): the capture digested the payload as
  // stored, and the stored payload carries a field the stored schema drops — the stored bytes are
  // what was saved, so a match on them holds; the read payload's digest holds too; nothing else.
  it('a legacy record matches a reference on the digest of its payload as stored or as read, never anything looser', () => {
    const stored = { values: ['old'], judgeReply: 'dropped by the stored schema' };
    const legacy = row({ outputData: { ...row().outputData, payload: stored } });
    const asStored = { ...ref(), payloadDigest: payloadDigest(stored) };
    expect(payloadDigest(stored)).not.toBe(ref().payloadDigest);
    expect(exactDesignDelivery(asStored, input([legacy])).payload).toEqual({ values: ['old'] });
    expect(exactDesignDelivery(ref(), input([legacy])).record.id).toBe('accepted');
    for (const other of [{ values: ['old'], judgeReply: 'another' }, { values: [] }, stored.values])
      expect(() =>
        exactDesignDelivery({ ...ref(), payloadDigest: payloadDigest(other) }, input([legacy])),
      ).toThrow(/has changed \(record accepted\)/);
    // A record that saved its fingerprint is matched on it alone, not on its stored bytes.
    expect(() =>
      exactDesignDelivery(
        { ...ref(), payloadDigest: payloadDigest(row().outputData?.['payload']) },
        input([fingerprinted('saved-fingerprint')]),
      ),
    ).toThrow(/has changed \(record accepted\)/);
  });
  it('checks the full ledger over its saved item digests, independently of payload identity', () => {
    const tampered = ledger();
    const first = tampered.obligations[0];
    if (first === undefined) throw new Error('Missing ledger fixture');
    tampered.obligations[0] = { ...first, digest: 'eeeeeeee' };
    for (const value of [
      undefined,
      { ...ledger(), digest: 'f'.repeat(16) },
      tampered,
      { nonsense: true },
    ]) {
      expect(() =>
        exactDesignDelivery(
          ref(),
          input([row({ outputData: { ...row().outputData, obligationLedger: value } })]),
        ),
      ).toThrow(/ledger/);
    }
    expect(() => exactDesignDelivery({ ...ref(), ledgerDigest: null }, input())).toThrow(/ledger/);
  });
  // C5 — CR-16: a staged obligation's saved digest includes its stage; the reviewer compares
  // saved with saved and never rebuilds it.
  it('C5: accepts a design ledger whose obligations are staged', () => {
    const staged = ledger('design');
    expect(staged.obligations.map((item) => [item.id, item.stage])).toEqual([
      ['policy#1', undefined],
      ['policy#3', 'design'],
    ]);
    const outputData = { ...row().outputData, obligationLedger: staged };
    expect(
      exactDesignDelivery({ ...ref(), ledgerDigest: staged.digest }, input([row({ outputData })]))
        .record.id,
    ).toBe('accepted');
  });
  // B-24 DW6 — every tag on one list: the whole list (a step with no stage) saves each staged
  // item's stage beside its digest, and is accepted as saved.
  it('accepts the whole list with an [architect], a [design] and a [code] item, each stage saved', () => {
    const whole = ledger();
    expect(whole.obligations.map((item) => [item.id, item.stage])).toEqual([
      ['policy#1', undefined],
      ['policy#2', 'architect'],
      ['policy#3', 'design'],
      ['policy#4', 'code'],
    ]);
    for (const item of whole.obligations) {
      expect(item.digest).toBe(
        obligationDigest(item.id, item.level, item.text, false, item.stage ?? null),
      );
    }
    const outputData = { ...row().outputData, obligationLedger: whole };
    expect(
      exactDesignDelivery({ ...ref(), ledgerDigest: whole.digest }, input([row({ outputData })]))
        .record.id,
    ).toBe('accepted');
  });
  // C6 — a record saved before a digest formula change keeps the digests it was saved with.
  it('C6: accepts a ledger saved before a digest change (saved compared with saved)', () => {
    const item = { ...firstObligation(), digest: 'a1b2c3d4' };
    const old = { digest: ledgerDigestOf([item]), obligations: [item] };
    const outputData = { ...row().outputData, obligationLedger: old };
    expect(
      exactDesignDelivery({ ...ref(), ledgerDigest: old.digest }, input([row({ outputData })]))
        .record.id,
    ).toBe('accepted');
  });
  it('builds the same base metadata for ordinary and required standalone revises', () => {
    const reference = execution();
    const exact = exactDesignReviseBase(reference, failed, run());
    const accepted = row();
    const ordinary = reviseBaseOf({
      activityType: 'solution_architect',
      activityRecordId: null,
      failedList: failed,
      records: [],
      deliveries: [
        {
          record: accepted,
          payload: { values: ['old'] },
          entry: { side: 'doer', author: { activityType: 'solution_architect', memberKey: null } },
        },
      ],
    });
    expect(exact).toEqual(ordinary);
    expect(exact).toMatchObject({
      baseRecordId: 'accepted',
      baseTree: 'old-tree',
      baseParameters: { assuranceLevel: 3, pinned: false },
      failedList: failed,
    });
  });
  it('required standalone bases fail closed for missing subset, foreign target or missing record', () => {
    expect(() => exactDesignReviseBase(execution(), [], run())).toThrow(/failed subset/);
    expect(() =>
      exactDesignReviseBase(execution(), failed, { ...run(), activityType: 'detailed_design' }),
    ).toThrow(/another producer/);
    expect(() =>
      exactDesignReviseBase(execution(), failed, {
        ...run(),
        stepKey: 'default-cr-4--solution_architect/cycle-1',
      }),
    ).toThrow(/another frozen step/);
    expect(() => exactDesignReviseBase(execution(), failed, { ...run(), records: [] })).toThrow(
      /missing/,
    );
  });
  it('members receive correction context but never become the accepted consolidated base', () => {
    const base = exactDesignReviseBase(execution(), failed, {
      ...run(),
      stepKey: 'default-cr-2--solution_architect~m1/cycle-2',
      panelRole: 'member',
    });
    const adapter = contract.reviewProtocol;
    if (adapter?.side !== 'doer') throw new Error('Missing doer adapter');
    const text = renderCorrectionMemberBrief({
      revise: base,
      adapter,
      submitTool: contract.submitTool,
      documents: [],
    });
    expect(text).toContain('normal member contract');
    expect(text).toContain('accepted');
    expect(text).not.toContain('Submit the revise as');
  });
  // Through the one legacy converter (plan-review-on-the-shared-doer-reviewer-base 3.2): the
  // reviewed identities become the run's upstream by id, and a level doer's prior output is it.
  it('reviewed identities replace a newer prior output with parsed exact payloads and reject ambiguous references', () => {
    const prior = {
      solution_architect: { payload: { values: ['latest wrong'] } },
      unrelated: { keep: true },
    };
    const output = priorOutputsByUpstream(prior, legacyReads([ref()]));
    expect(output['solution_architect']?.['payload']).toEqual({ values: ['old'] });
    expect(output['unrelated']).toEqual({ keep: true });
    expect(() => priorOutputsByUpstream(prior, legacyReads([ref(), ref()]))).toThrow(/ambiguous/);
    expect(prior.solution_architect.payload.values).toEqual(['latest wrong']);
  });
  // B-24 DW5: a design whose obligations are staged passes plan review — the plan reviewer's read of
  // the accepted design (its upstream by id, through the one converter) holds the saved staged
  // ledger, and its prior output is that delivery.
  it('DW5: a plan review reads a design whose obligations are staged', () => {
    const staged = ledger('architect');
    expect(staged.obligations.some((item) => item.stage === 'architect')).toBe(true);
    const accepted = row({ outputData: { ...row().outputData, obligationLedger: staged } });
    const reference = { ...ref(), ledgerDigest: staged.digest };
    const run = runUpstreamOf({ reviewedDeliveries: [reference] }, input([accepted]));
    if (run === undefined) throw new Error('the plan review read nothing');
    const output = priorOutputsByUpstream({}, run.reads);
    expect(output['solution_architect']?.['payload']).toEqual({ values: ['old'] });
    expect(() =>
      runUpstreamOf(
        { reviewedDeliveries: [{ ...reference, ledgerDigest: ledger().digest }] },
        input([accepted]),
      ),
    ).toThrow(/malformed or has changed/);
  });
  it('retains absence for old inputs but rejects malformed explicit persisted references', () => {
    expect(designCorrectionIn()).toBeUndefined();
    expect(reviewedDeliveriesIn()).toBeUndefined();
    expect(designCorrectionIn(execution())).toEqual(execution());
    expect(reviewedDeliveriesIn([ref()])).toEqual([ref()]);
    for (const bad of [null, {}, { operationKey: 'op', base: {} }])
      expect(() => designCorrectionIn(bad)).toThrow(/malformed/);
    expect(() => reviewedDeliveriesIn([null])).toThrow(/malformed/);
  });
});

function capturePorts(records = [row()]) {
  const snapshot = definition();
  return {
    changeRequests: {
      readDefinition: () => Promise.resolve({ ...snapshot, hash: hashDefinitions(snapshot) }),
    },
    activityRecords: { listForChangeRequest: () => Promise.resolve(records) },
  };
}
const request = () => ({
  changeRequestId: 'cr-1',
  definitionHash: hashDefinitions(definition()),
  deliveries: [
    { stepKey: ref().stepKey, activityType: ref().activityType, recordId: ref().recordId },
  ],
});

function crRun(id: string) {
  return {
    id,
    changeRequestId: 'cr-1',
    number: id === 'run-1' ? 1 : 2,
    reason: id === 'run-1' ? ('start' as const) : ('restart' as const),
    redoRequestId: null,
    startedAt: new Date(0),
    startedBy: null,
    endedAt: null,
    endReason: null,
    source: 'workflow' as const,
  };
}

describe('workflow-safe exact accepted delivery header capture', () => {
  it('materializes payload/ledger digests only for the exact supplied accepted identity', async () => {
    expect(
      await captureAcceptedDesignDeliveries(request(), capturePorts([row(), row({ id: 'newer' })])),
    ).toEqual({ ok: true, deliveries: [ref()] });
  });
  it('returns explicit authority refusal for missing, foreign or member accepted identities', async () => {
    for (const records of [
      [],
      [row({ changeRequestId: 'other' })],
      [
        row({
          inputData: {
            stepKey: 'default-cr-2--solution_architect~m1/cycle-1',
            panel: { role: 'member' },
          },
        }),
      ],
    ]) {
      expect(await captureAcceptedDesignDeliveries(request(), capturePorts(records))).toMatchObject(
        { ok: false, reason: expect.any(String) },
      );
    }
  });
  it('refuses a mismatched workflow hash, corrupt stored definition and duplicate owner headers', async () => {
    expect(
      await captureAcceptedDesignDeliveries(
        { ...request(), definitionHash: 'foreign' },
        capturePorts(),
      ),
    ).toMatchObject({ ok: false });
    const ports = capturePorts();
    ports.changeRequests.readDefinition = () =>
      Promise.resolve({ ...definition(), hash: 'corrupt' });
    expect(await captureAcceptedDesignDeliveries(request(), ports)).toMatchObject({ ok: false });
    const duplicate = request();
    duplicate.deliveries.push({
      stepKey: ref().stepKey,
      activityType: ref().activityType,
      recordId: ref().recordId,
    });
    expect(await captureAcceptedDesignDeliveries(duplicate, capturePorts())).toMatchObject({
      ok: false,
      reason: expect.stringContaining('duplicated'),
    });
  });
  it('preserves transport exceptions for retry instead of converting them into authority refusals', async () => {
    const failure = new Error('temporary database failure');
    const ports = capturePorts();
    ports.activityRecords.listForChangeRequest = () => Promise.reject(failure);
    await expect(captureAcceptedDesignDeliveries(request(), ports)).rejects.toBe(failure);
  });

  // Current run (_plans/activity-data-model.md 5.1): the captured identities pick; run history
  // only constrains them to the change request's current run.
  describe('current run', () => {
    const runs = storeRuns();
    afterAll(() => {
      resetRunHistory();
    });
    beforeAll(() => {
      seedFakeRun(runs.memory, { ...crRun('run-1'), endedAt: new Date(0), endReason: 'restarted' });
      seedFakeRun(runs.memory, crRun('run-2'), { current: true });
      registerRunHistory(runs.history);
    });

    it('two runs: an accepted identity an earlier run placed is refused', async () => {
      expect(
        await captureAcceptedDesignDeliveries(request(), capturePorts([row({ runId: 'run-1' })])),
      ).toMatchObject({ ok: false, reason: expect.any(String) });
      expect(
        await captureAcceptedDesignDeliveries(request(), capturePorts([row({ runId: 'run-2' })])),
      ).toEqual({ ok: true, deliveries: [ref()] });
    });

    it('same run, redone: the accepted identity answers beside a newer unaccepted record', async () => {
      const newer = row({
        id: 'newer',
        runId: 'run-2',
        completedAt: new Date('2026-10-24T12:00:00Z'),
        outputData: { ...row().outputData, payload: { values: 'newer' } },
      });
      expect(
        await captureAcceptedDesignDeliveries(
          request(),
          capturePorts([row({ runId: 'run-2' }), newer]),
        ),
      ).toEqual({ ok: true, deliveries: [ref()] });
    });

    it('legacy-tolerant: an unplaced record still answers', async () => {
      expect(
        await captureAcceptedDesignDeliveries(request(), capturePorts([row({ runId: null })])),
      ).toEqual({ ok: true, deliveries: [ref()] });
    });
  });
});
