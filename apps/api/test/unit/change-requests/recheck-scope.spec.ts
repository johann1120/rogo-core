// What the reviewer re-checks is a setting (obligation-list-review-and-scoped-revision Phase 4):
// `review-and-ship.recheckScope`, `all` — the whole list every round — or `failed`, the default
// since verified-review-cycle 5.6, where an agent reviewer carries its earlier confirms in its gate
// run and owes a row only for the rest. Only `missingRule` narrows: the list shown, `owedAttestations`, the digest check and the
// verdict rule stay whole (decision 7); a person reviews as today (decision 8).
//
// The hermetic design gate of `_revise-fixture.ts`, its producer given a list of three `must`
// obligations answered `holds` at a file each (`src/a.ts`, `src/b.ts`, `src/c.ts`, on disk in
// the fixture's worktree). Round 1: the Null `dispute` reviewer, run through the real engine,
// disputes `rule.a#1` and confirms the other two — its rows stamped at attest time. The doer
// revises (cycle 2). Round 2: the reviewer's run is prepared, and run, by the same engine; what it
// carries and what it owes is read off its gate context and its output.

/* eslint-disable security/detect-non-literal-fs-filename -- the fixture's temp worktree */

import { mkdirSync, writeFileSync } from 'node:fs';

import type { CompiledDocument, DocumentConformance } from '@rogo/api-schemas';
import { flatLegacyView } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import { unwrapPriorOutput } from '../../../src/change-requests/core/domain/prior-output.js';
import type { GateDelivery } from '../../../src/change-requests/core/review-protocol/deliveries.js';
import type { FailedEntry } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { findingOrigin } from '../../../src/change-requests/core/review-protocol/finding-projection.js';
import {
  carryCandidatesOf,
  gateRunOf,
} from '../../../src/change-requests/core/review-protocol/recheck.js';
import { withRecheckScope } from '../../../src/change-requests/core/structured-contract/for-run.js';
import type { StructuredContract } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  contractForRun,
  createNullHost,
  getStructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { rechecksFailed } from '../../../src/change-requests/core/structured-contract/recheck-run.js';
import type {
  AttestationGateContext,
  CarriedConfirm,
} from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import {
  attestationFindings,
  owedAttestations,
  owedNow,
} from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import { cannedAttestations } from '../../../src/governance/core/obligation-ledger/canned.js';
import { obligationLedgerFor } from '../../../src/governance/core/obligation-ledger/ledger.js';
import { obligationLedgerRule } from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';
import {
  registerCoChangeIndex,
  resetCoChangeIndex,
} from '../../../src/governance/core/ports/CoChangeIndex.port.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { SETTINGS } from '../../../src/platform/core/domain/settings/index.js';
import {
  RECHECK_SCOPE,
  TICK_LAPSE,
} from '../../../src/platform/core/domain/settings/review-and-ship.js';
import { FakeCoChangeIndex } from '../../../src/shared/core/ports/__fakes__/FakeCoChangeIndex.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import type { ReviseWorld } from './_revise-fixture.js';
import {
  BASE,
  BASE_STEP,
  CR,
  REVIEW,
  REVIEW_STEP,
  RUN,
  reviseEngine,
  reviseWorld,
  runContext,
} from './_revise-fixture.js';

// ── the producer's list ─────────────────────────────────────────────────────

function doc(id: string, statement = 'The statement.'): CompiledDocument {
  return {
    id,
    title: id,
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
    evidence: 'cite_file',
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: `_rogo/rules/${id}.md`,
    body: `## Statement\n\n${statement}`,
    bodySections: [],
    statement: '',
    digest: `${id}-digest`,
  };
}

const DOCS = [doc('rule.a'), doc('rule.b'), doc('rule.c')];
const A = 'rule.a#1';
const B = 'rule.b#1';
const C = 'rule.c#1';
const PRODUCER = 'solution_architect';
// `failed`, frozen before design-levels-adoption 2.4: no `review-and-ship.tickLapse` in the
// snapshot, so every tick is bound to its producer's list digest (the rule before 2.4).
const FAILED_SCOPE = { [RECHECK_SCOPE.key]: 'failed' };
// `failed`, frozen since 2.4: each tick bound to its obligation's own digest.
const BOUND_SCOPE = { [RECHECK_SCOPE.key]: 'failed', [TICK_LAPSE.key]: 'obligation' };
// `all`, frozen explicitly: since 5.6 a change request with no frozen value re-checks `failed`.
const ALL_SCOPE = { [RECHECK_SCOPE.key]: 'all' };

// Each obligation answered `holds` at its own file — or, named in `notApplicable`, not applicable.
function answers(
  locators: Record<string, string> = {},
  docs: readonly CompiledDocument[] = DOCS,
  notApplicable: readonly string[] = [],
): DocumentConformance[] {
  return docs.map((entry) =>
    notApplicable.includes(entry.id)
      ? {
          documentId: entry.id,
          status: 'not_applicable' as const,
          items: [{ n: 1, status: 'not_applicable' as const }],
        }
      : {
          documentId: entry.id,
          status: 'holds' as const,
          items: [
            {
              n: 1,
              status: 'holds' as const,
              locator: locators[entry.id] ?? `src/${entry.id.slice('rule.'.length)}.ts`,
            },
          ],
        },
  );
}

// The reviewer's prior outputs: the design delivery, its list stamped as a doer's is.
function reviewerPriorOutputs(
  world: ReviseWorld,
  over: {
    docs?: CompiledDocument[];
    locators?: Record<string, string>;
    notApplicable?: string[];
    extra?: object;
  } = {},
): Record<string, Record<string, unknown>> {
  const design = unwrapPriorOutput(world.store.activityRecords.get(BASE)?.outputData ?? {});
  const docs = over.docs ?? DOCS;
  return {
    ...world.priorOutputs,
    [PRODUCER]: {
      ...design,
      obligationLedger: obligationLedgerFor(docs),
      documentConformance: answers(over.locators, docs, over.notApplicable),
      ...over.extra,
    },
  };
}

// ── the gate's records ──────────────────────────────────────────────────────

let at = Date.parse('2026-10-17T12:00:00.000Z');

function put(
  world: ReviseWorld,
  id: string,
  activityType: string,
  inputData: Record<string, unknown>,
  outputData: Record<string, unknown> | null,
  status: 'running' | 'success',
): void {
  at += 60_000;
  const row: ActivityRecordRow = {
    id,
    changeRequestId: CR,
    phaseId: null,
    activityType,
    agentId: 'agent-1',
    status,
    attemptNumber: 1,
    maxAttempts: 3,
    inputData,
    outputData,
    errorMessage: null,
    correlationId: null,
    startedAt: new Date(at),
    completedAt: status === 'success' ? new Date(at) : null,
    createdAt: new Date(at),
    updatedAt: new Date(at),
  };
  world.store.activityRecords.set(id, row);
}

const ROLE = 'reviewer' as const;
const REVIEW_2 = 'record-review-2';

function reviewStep(type: string, cycle: number): string {
  return `default-cr-3--${type}/cycle-${String(cycle)}`;
}

async function reviewContract(frozen: Record<string, unknown> | null): Promise<StructuredContract> {
  return await contractForRun('design_review@1', CR, () => Promise.resolve(frozen));
}

// Round 1: the Null `dispute` reviewer disputes `rule.a#1`, confirms the rest; its record written
// as the executor writes it.
async function roundOne(world: ReviseWorld, frozen: Record<string, unknown> | null) {
  put(world, REVIEW, 'design_review_l2', { stepKey: REVIEW_STEP }, null, 'running');
  const outcome = await reviseEngine(world).runActivity(
    { contract: await reviewContract(frozen), activityRole: ROLE },
    createNullHost('dispute'),
    runContext(world, {
      activityRecordId: REVIEW,
      activityType: 'design_review_l2',
      stepKey: REVIEW_STEP,
      priorOutputs: reviewerPriorOutputs(world),
      stepParameters: { cycle: 1, assuranceLevel: 2 },
    }),
  );
  if (!outcome.delivered) throw new Error(`round 1: ${outcome.message}`);
  put(world, REVIEW, 'design_review_l2', { stepKey: REVIEW_STEP }, outcome.output, 'success');
  // As the legacy readers see it: the flat view of the record the engine wrote.
  return flatLegacyView(outcome.output);
}

// The doer's revise (cycle 2), delivered after round 1; `failedList` on its own record.
function revise(world: ReviseWorld, failedList: FailedEntry[]): void {
  const delivered = world.store.activityRecords.get(BASE)?.outputData ?? null;
  put(
    world,
    RUN,
    PRODUCER,
    { stepKey: `default-cr-3--${PRODUCER}/cycle-2`, failedList },
    delivered,
    'success',
  );
}

const REVIEWER_ENTRY: FailedEntry = {
  source: 'reviewer',
  reviewer: 'design_review_l2',
  producer: PRODUCER,
  obligationId: A,
  ledgerDigest: null,
  deliveryRecordId: BASE,
  reason: 'r',
  toHold: 't',
  anchor: 'design#goals',
  findingId: 'c1',
};

interface RoundTwo {
  findingProtocol?: 2;
  type?: string;
  cycle?: number;
  frozen?: Record<string, unknown> | null;
  submittedBy?: 'agent' | 'person';
  priorOutputs?: Record<string, Record<string, unknown>>;
}

function roundTwoContext(world: ReviseWorld, over: RoundTwo) {
  const type = over.type ?? 'design_review_l2';
  const cycle = over.cycle ?? 2;
  put(world, REVIEW_2, type, { stepKey: reviewStep(type, cycle) }, null, 'running');
  return runContext(world, {
    activityRecordId: REVIEW_2,
    activityType: type,
    stepKey: reviewStep(type, cycle),
    priorOutputs: over.priorOutputs ?? reviewerPriorOutputs(world),
    stepParameters: {
      cycle,
      assuranceLevel: 2,
      ...(over.findingProtocol === 2 && { findingProtocol: 2 }),
    },
    ...(over.submittedBy !== undefined && { submittedBy: over.submittedBy }),
  });
}

// What round 2 carries, off the gate context its run is prepared with.
async function carriedInRoundTwo(world: ReviseWorld, over: RoundTwo = {}): Promise<string[]> {
  const prepared = await reviseEngine(world).prepare(
    {
      contract: await reviewContract(over.frozen === undefined ? FAILED_SCOPE : over.frozen),
      activityRole: ROLE,
    },
    createNullHost('dispute'),
    roundTwoContext(world, over),
  );
  const ctx = prepared.gateContext as { attestation: AttestationGateContext };
  return (ctx.attestation.carried ?? []).map((entry) => entry.obligationId);
}

let world: ReviseWorld;

beforeEach(async () => {
  registerDecisionMemory(new FakeDecisionMemory());
  registerCoChangeIndex(new FakeCoChangeIndex());
  world = await reviseWorld();
  mkdirSync(`${world.worktree}/src`, { recursive: true });
  for (const name of ['a', 'b', 'c']) {
    writeFileSync(`${world.worktree}/src/${name}.ts`, `export const ${name} = 1;\n`);
  }
});

afterEach(() => {
  world.cleanup();
  resetDecisionMemory();
  resetCoChangeIndex();
});

// ── 4.1 the setting ─────────────────────────────────────────────────────────

describe('review-and-ship.recheckScope (4.1)', () => {
  it('is an enum of all and failed, failed by default (5.6), frozen per change request at three scopes', () => {
    expect(SETTINGS.find((setting) => setting.key === 'review-and-ship.recheckScope')).toBe(
      RECHECK_SCOPE,
    );
    expect(RECHECK_SCOPE).toMatchObject({
      owner: 'review-and-ship',
      kind: 'enum',
      default: 'failed',
      options: ['all', 'failed'],
      scopes: ['global', 'customer', 'repository'],
      effect: 'change_request',
    });
  });

  it('builds a reviewer for failed unless its change request froze all', async () => {
    const registered = getStructuredContract('design_review@1');
    expect(await reviewContract(ALL_SCOPE)).toBe(registered);
    const failed = await reviewContract(FAILED_SCOPE);
    expect(failed).not.toBe(registered);
    expect(failed.recheckScope).toBe('failed');
    // No frozen value — and a snapshot without the key — reads the default, failed (5.6).
    expect(await reviewContract(null)).toBe(failed);
    expect(await reviewContract({ 'some.other.key': 1 })).toBe(failed);
    // One variant per contract, built once; the registered contract never changes.
    expect(await reviewContract(FAILED_SCOPE)).toBe(failed);
    expect(registered.recheckScope).toBeUndefined();
    // Every reviewer with the capability — design, plan, code, final review.
    for (const id of ['plan_review@1', 'code_review@1', 'cr_review@1']) {
      const built = await contractForRun(id, CR, () => Promise.resolve(FAILED_SCOPE));
      expect(built.recheckScope, id).toBe('failed');
    }
    // A doer takes no re-check scope.
    const doer = getStructuredContract('solution_design@1');
    expect(withRecheckScope(doer, FAILED_SCOPE)).toBe(doer);
  });

  it('keeps all for a person: a person never re-checks only what failed (decision 8)', async () => {
    const failed = await reviewContract(FAILED_SCOPE);
    expect(rechecksFailed(failed, { submittedBy: 'agent' })).toBe(true);
    expect(rechecksFailed(failed, {})).toBe(true);
    expect(rechecksFailed(failed, { submittedBy: 'person' })).toBe(false);
    expect(rechecksFailed(getStructuredContract('design_review@1'), {})).toBe(false);
  });
});

// ── 4.2 all ─────────────────────────────────────────────────────────────────

describe('all (4.2): the reviewer attests the whole list every round', () => {
  it('carries nothing, stamps nothing, and the round-2 reviewer attests all three', async () => {
    const first = await roundOne(world, ALL_SCOPE);
    const rows = first['upstreamConformance'] as Record<string, unknown>[];
    expect(rows.map((row) => row['answerDigest'])).toEqual([undefined, undefined, undefined]);
    revise(world, [REVIEWER_ENTRY]);
    expect(await carriedInRoundTwo(world, { frozen: ALL_SCOPE })).toEqual([]);
    const outcome = await reviseEngine(world).runActivity(
      { contract: await reviewContract(ALL_SCOPE), activityRole: ROLE },
      createNullHost('dispute'),
      roundTwoContext(world, {}),
    );
    expect(outcome.delivered ? 'ok' : outcome.message).toBe('ok');
    if (!outcome.delivered) return;
    const attested = (
      flatLegacyView(outcome.output)['upstreamConformance'] as { obligationId: string }[]
    ).map((row) => row.obligationId);
    expect(attested).toEqual([A, B, C]);
    expect(flatLegacyView(outcome.output)['carriedConfirms']).toBeUndefined();
  });
});

// ── 4.3 failed ──────────────────────────────────────────────────────────────

describe('failed (4.3): a second round owes only the failed obligations', () => {
  it('round 1 stamps each confirm with its answer and its files; a dispute is not stamped', async () => {
    const first = await roundOne(world, FAILED_SCOPE);
    const rows = first['upstreamConformance'] as Record<string, unknown>[];
    expect(rows.map((row) => [row['obligationId'], row['assessment']])).toEqual([
      [A, 'disputed'],
      [B, 'confirmed'],
      [C, 'confirmed'],
    ]);
    expect(rows[0]?.['answerDigest']).toBeUndefined();
    expect(rows[1]).toMatchObject({
      answerDigest: expect.stringMatching(/^[0-9a-f]{16}$/),
      citedFiles: [{ path: 'src/b.ts', digest: expect.stringMatching(/^[0-9a-f]{16}$/) }],
    });
    // Its own failed list is the one dispute; nothing carried in a first round.
    expect(first['failedList']).toMatchObject([{ obligationId: A }]);
    expect(first['carriedConfirms']).toBeUndefined();
  });

  it('round 2 carries the two confirms: the Null reviewer attests only the failed one, stamped carriedConfirms', async () => {
    await roundOne(world, FAILED_SCOPE);
    revise(world, [REVIEWER_ENTRY]);
    expect(await carriedInRoundTwo(world)).toEqual([B, C]);
    const outcome = await reviseEngine(world).runActivity(
      { contract: await reviewContract(FAILED_SCOPE), activityRole: ROLE },
      createNullHost('dispute'),
      roundTwoContext(world, {}),
    );
    expect(outcome.delivered ? 'ok' : outcome.message).toBe('ok');
    if (!outcome.delivered) return;
    expect(flatLegacyView(outcome.output)['decision']).toBe('approved');
    const rows = flatLegacyView(outcome.output)['upstreamConformance'] as Record<string, unknown>[];
    expect(rows.map((row) => [row['obligationId'], row['assessment']])).toEqual([[A, 'confirmed']]);
    expect(flatLegacyView(outcome.output)['carriedConfirms']).toEqual([
      { producer: PRODUCER, obligationId: B, fromRecordId: REVIEW, round: 1 },
      { producer: PRODUCER, obligationId: C, fromRecordId: REVIEW, round: 1 },
    ]);
    // The list attested is the whole list's digest — the shown list stays whole (decision 7).
    expect(flatLegacyView(outcome.output)['attestedLedgers']).toEqual({
      [PRODUCER]: obligationLedgerFor(DOCS).digest,
    });
  });

  it('a third round still carries the round-1 confirms, from their own record', async () => {
    await roundOne(world, FAILED_SCOPE);
    revise(world, [REVIEWER_ENTRY]);
    const second = await reviseEngine(world).runActivity(
      { contract: await reviewContract(FAILED_SCOPE), activityRole: ROLE },
      createNullHost('dispute'),
      roundTwoContext(world, {}),
    );
    if (!second.delivered) throw new Error(second.message);
    put(
      world,
      REVIEW_2,
      'design_review_l2',
      { stepKey: reviewStep('design_review_l2', 2) },
      second.output,
      'success',
    );
    put(
      world,
      'record-design-3',
      PRODUCER,
      { stepKey: `default-cr-3--${PRODUCER}/cycle-3`, failedList: [REVIEWER_ENTRY] },
      world.store.activityRecords.get(BASE)?.outputData ?? null,
      'success',
    );
    const prepared = await reviseEngine(world).prepare(
      { contract: await reviewContract(FAILED_SCOPE), activityRole: ROLE },
      createNullHost('dispute'),
      (() => {
        put(
          world,
          'record-review-3',
          'design_review_l2',
          { stepKey: reviewStep('design_review_l2', 3) },
          null,
          'running',
        );
        return runContext(world, {
          activityRecordId: 'record-review-3',
          activityType: 'design_review_l2',
          stepKey: reviewStep('design_review_l2', 3),
          priorOutputs: reviewerPriorOutputs(world),
          stepParameters: { cycle: 3, assuranceLevel: 2 },
        });
      })(),
    );
    const carried = (prepared.gateContext as { attestation: AttestationGateContext }).attestation
      .carried;
    expect(carried).toEqual([
      { producer: PRODUCER, obligationId: A, fromRecordId: REVIEW_2, round: 2 },
      { producer: PRODUCER, obligationId: B, fromRecordId: REVIEW, round: 1 },
      { producer: PRODUCER, obligationId: C, fromRecordId: REVIEW, round: 1 },
    ]);
  });
});

describe('failed (4.3): what owes the whole list again', () => {
  beforeEach(async () => {
    await roundOne(world, FAILED_SCOPE);
  });

  it('a level change: another reviewer type holds no confirm of its own', async () => {
    revise(world, [REVIEWER_ENTRY]);
    expect(await carriedInRoundTwo(world, { type: 'design_review_l3' })).toEqual([]);
  });

  it('a park resume: the gate restarts at cycle 1, a new gate run', async () => {
    expect(await carriedInRoundTwo(world, { cycle: 1 })).toEqual([]);
  });

  it('a verify-only round: the revise after a failed verification owes the whole list', async () => {
    revise(world, [
      {
        source: 'verifier',
        reviewer: 'local_verification',
        recordId: 'v1',
        output: 'fail',
        files: [],
      },
    ]);
    expect(await carriedInRoundTwo(world)).toEqual([]);
  });

  it('rechecks open findings and moved dependencies after a check-only round; full scope carries none', async () => {
    revise(world, [
      { ...REVIEWER_ENTRY, origin: findingOrigin(REVIEW, 'c1') },
      {
        source: 'verifier',
        reviewer: 'local_verification',
        recordId: 'v1',
        output: 'fail',
        files: ['src/b.ts'],
      },
    ]);
    expect(await carriedInRoundTwo(world, { findingProtocol: 2 })).toEqual([B, C]);
    writeFileSync(`${world.worktree}/src/b.ts`, 'export const b = 2;\n');
    expect(await carriedInRoundTwo(world, { findingProtocol: 2 })).toEqual([C]);
    expect(await carriedInRoundTwo(world, { findingProtocol: 2, frozen: ALL_SCOPE })).toEqual([]);
  });

  it('an outstanding origin prevents an earlier confirm from hiding the affected obligation', async () => {
    revise(world, [{ ...REVIEWER_ENTRY, obligationId: B, origin: findingOrigin(REVIEW, 'c1') }]);
    expect(await carriedInRoundTwo(world)).toEqual([C]);
  });

  it('a cited file changed: the obligation citing it is owed again, the others carry', async () => {
    revise(world, [REVIEWER_ENTRY]);
    writeFileSync(`${world.worktree}/src/b.ts`, 'export const b = 2;\n');
    expect(await carriedInRoundTwo(world)).toEqual([C]);
  });

  it('a changed answer: an obligation answered at another file is owed again', async () => {
    revise(world, [REVIEWER_ENTRY]);
    const priorOutputs = reviewerPriorOutputs(world, { locators: { 'rule.c': 'src/a.ts' } });
    expect(await carriedInRoundTwo(world, { priorOutputs })).toEqual([B]);
  });

  it("a part outside the failed bounds: the obligations citing it are owed again (3.4's hook)", async () => {
    revise(world, [REVIEWER_ENTRY]);
    const priorOutputs = reviewerPriorOutputs(world, {
      extra: {
        outOfBounds: [{ part: 'scope', entries: [], reason: 'also fixed', reowes: [B] }],
      },
    });
    expect(await carriedInRoundTwo(world, { priorOutputs })).toEqual([C]);
  });

  // The plan gate's twist (formerly gate-dispute-failed-list.e2e, under `failed`): a reviewer's
  // finding on an upstream delivery reopens that delivery's owner, and the producer under review
  // is delivered again at cycle 1, handed no failed list — a fresh delivery run. Its reviewer's
  // round 2 carries no confirm from round 1 and re-attests the whole list.
  it('a producer delivered again at cycle 1 (regenerated, not revised): nothing carried, all re-attested', async () => {
    const delivered = world.store.activityRecords.get(BASE)?.outputData ?? null;
    put(world, 'record-design-again', PRODUCER, { stepKey: BASE_STEP }, delivered, 'success');
    expect(await carriedInRoundTwo(world)).toEqual([]);
    const outcome = await reviseEngine(world).runActivity(
      { contract: await reviewContract(FAILED_SCOPE), activityRole: ROLE },
      createNullHost('dispute'),
      roundTwoContext(world, {}),
    );
    expect(outcome.delivered ? 'ok' : outcome.message).toBe('ok');
    if (!outcome.delivered) return;
    const rows = flatLegacyView(outcome.output)['upstreamConformance'] as Record<string, unknown>[];
    expect(rows.map((row) => [row['obligationId'], row['assessment']])).toEqual([
      [A, 'confirmed'],
      [B, 'confirmed'],
      [C, 'confirmed'],
    ]);
    expect(flatLegacyView(outcome.output)['carriedConfirms'] ?? []).toEqual([]);
  });

  it('a person owes as today: nothing carried, the whole list shown', async () => {
    revise(world, [REVIEWER_ENTRY]);
    expect(await carriedInRoundTwo(world, { submittedBy: 'person' })).toEqual([]);
  });
});

// ── design-levels-adoption 2.1–2.4: one tick state, bound to its obligation ──

describe('review-and-ship.tickLapse (2.4): frozen per change request, list before it', () => {
  it('is an enum of list and obligation, obligation by default, frozen per change request', () => {
    expect(SETTINGS.find((setting) => setting.key === 'review-and-ship.tickLapse')).toBe(
      TICK_LAPSE,
    );
    expect(TICK_LAPSE).toMatchObject({
      owner: 'review-and-ship',
      kind: 'enum',
      default: 'obligation',
      options: ['list', 'obligation'],
      scopes: ['global', 'customer', 'repository'],
      effect: 'change_request',
    });
  });

  it('binds a reviewer’s ticks to the obligation only when its change request froze obligation', async () => {
    const registered = getStructuredContract('design_review@1');
    const bound = await reviewContract(BOUND_SCOPE);
    expect(bound.recheckScope).toBe('failed');
    expect(bound.tickLapse).toBe('obligation');
    // One variant per contract and binding, built once.
    expect(await reviewContract(BOUND_SCOPE)).toBe(bound);
    // A snapshot without the key — taken before 2.4 — and no snapshot at all keep the list digest.
    for (const frozen of [FAILED_SCOPE, null, { 'some.other.key': 1 }]) {
      const built = await reviewContract(frozen);
      expect(built.recheckScope).toBe('failed');
      expect(built.tickLapse).toBeUndefined();
    }
    expect((await reviewContract({ ...FAILED_SCOPE, [TICK_LAPSE.key]: 'list' })).tickLapse).toBe(
      undefined,
    );
    // Under `all` nothing is carried, so nothing is bound.
    expect(await reviewContract({ ...ALL_SCOPE, [TICK_LAPSE.key]: 'obligation' })).toBe(registered);
    expect(registered.tickLapse).toBeUndefined();
  });
});

// What round 2 carries, its change request frozen since 2.4.
function ticked(over: RoundTwo = {}): Promise<string[]> {
  return carriedInRoundTwo(world, { frozen: BOUND_SCOPE, ...over });
}

describe('a tick bound to its obligation (2.1–2.4)', () => {
  beforeEach(async () => {
    await roundOne(world, BOUND_SCOPE);
    revise(world, [REVIEWER_ENTRY]);
  });

  it('round 1 stamps each confirm with its obligation’s own digest (2.1)', () => {
    const rows = flatLegacyView(world.store.activityRecords.get(REVIEW)?.outputData ?? {})[
      'upstreamConformance'
    ] as Record<string, unknown>[] | undefined;
    const own = new Map(
      obligationLedgerFor(DOCS).obligations.map((item) => [item.id, item.digest]),
    );
    expect(rows?.map((row) => [row['obligationId'], row['obligationDigest']])).toEqual([
      [A, undefined],
      [B, own.get(B)],
      [C, own.get(C)],
    ]);
  });

  it('adding one obligation leaves the others ticked: only the added one and the failed one are owed (2.2)', async () => {
    writeFileSync(`${world.worktree}/src/d.ts`, 'export const d = 1;\n');
    const docs = [...DOCS, doc('rule.d')];
    const priorOutputs = reviewerPriorOutputs(world, { docs });
    expect(await ticked({ priorOutputs })).toEqual([B, C]);
    const outcome = await reviseEngine(world).runActivity(
      { contract: await reviewContract(BOUND_SCOPE), activityRole: ROLE },
      createNullHost('dispute'),
      roundTwoContext(world, { priorOutputs }),
    );
    expect(outcome.delivered ? 'ok' : outcome.message).toBe('ok');
    if (!outcome.delivered) return;
    const attested = (
      flatLegacyView(outcome.output)['upstreamConformance'] as { obligationId: string }[]
    ).map((row) => row.obligationId);
    expect(attested).toEqual([A, 'rule.d#1']);
    expect(
      (flatLegacyView(outcome.output)['carriedConfirms'] as CarriedConfirm[]).map(
        (entry) => entry.obligationId,
      ),
    ).toEqual([B, C]);
  });

  it('lapses when its obligation’s text changed, its cited file unchanged; the others stay ticked', async () => {
    const docs = DOCS.map((entry) =>
      entry.id === 'rule.b' ? doc('rule.b', 'Another statement.') : entry,
    );
    expect(await ticked({ priorOutputs: reviewerPriorOutputs(world, { docs }) })).toEqual([C]);
  });

  it('lapses when its answer’s status changed, its cited file unchanged', async () => {
    const priorOutputs = reviewerPriorOutputs(world, { notApplicable: ['rule.c'] });
    expect(await ticked({ priorOutputs })).toEqual([B]);
  });

  it('lapses when its answer’s locator changed, its cited file unchanged', async () => {
    const priorOutputs = reviewerPriorOutputs(world, { locators: { 'rule.c': 'src/c.ts:1' } });
    expect(await ticked({ priorOutputs })).toEqual([B]);
  });

  it('lapses when its cited file changed; the others stay ticked', async () => {
    writeFileSync(`${world.worktree}/src/b.ts`, 'export const b = 2;\n');
    expect(await ticked()).toEqual([C]);
  });

  it('keeps its provenance: another reviewer type, a gate restart and a verify-only round tick nothing', async () => {
    // An L3 reviewer of the same gate holds no tick of the L2's.
    expect(await ticked({ type: 'design_review_l3' })).toEqual([]);
    // A park resume restarts the gate at cycle 1.
    expect(await ticked({ cycle: 1 })).toEqual([]);
    // A person reviews the whole list.
    expect(await ticked({ submittedBy: 'person' })).toEqual([]);
    revise(world, [
      {
        source: 'verifier',
        reviewer: 'local_verification',
        recordId: 'v1',
        output: 'fail',
        files: [],
      },
    ]);
    expect(await ticked()).toEqual([]);
  });
});

describe('a change request frozen before 2.4 keeps the list digest', () => {
  beforeEach(async () => {
    await roundOne(world, FAILED_SCOPE);
    revise(world, [REVIEWER_ENTRY]);
  });

  it('stamps no obligation digest', () => {
    const rows = flatLegacyView(world.store.activityRecords.get(REVIEW)?.outputData ?? {})[
      'upstreamConformance'
    ] as Record<string, unknown>[] | undefined;
    expect(rows?.map((row) => row['obligationDigest'])).toEqual([undefined, undefined, undefined]);
  });

  it('added obligations: the producer list the confirms were made on is not the list now', async () => {
    const docs = [...DOCS, doc('rule.d')];
    const priorOutputs = reviewerPriorOutputs(world, { docs });
    expect(await carriedInRoundTwo(world, { priorOutputs })).toEqual([]);
    // A change request with no snapshot at all is one started before 2.4 too.
    expect(await carriedInRoundTwo(world, { frozen: null, priorOutputs })).toEqual([]);
  });
});

// ── only missingRule narrows (decision 7) ───────────────────────────────────

describe('only missingRule narrows (4.3, decision 7)', () => {
  const producers = [
    {
      activityType: PRODUCER,
      rows: answers(),
      ledger: obligationLedgerFor(DOCS),
    },
  ];
  const carried: CarriedConfirm[] = [B, C].map((obligationId) => ({
    producer: PRODUCER,
    obligationId,
    fromRecordId: REVIEW,
    round: 1,
  }));
  const whole: AttestationGateContext = { producers, pathExists: () => true };
  const narrowed: AttestationGateContext = { ...whole, carried };
  const onlyA = [
    {
      activityType: PRODUCER,
      documentId: 'rule.a',
      obligationId: A,
      assessment: 'confirmed' as const,
      reason: 'checked',
      locator: 'src/a.ts',
    },
  ];

  it('owedAttestations stays whole; owedNow and missingRule leave the carried out', () => {
    expect(owedAttestations(narrowed).map((item) => item.id)).toEqual([A, B, C]);
    expect(owedNow(narrowed).map((item) => item.id)).toEqual([A]);
    expect(attestationFindings(onlyA, narrowed, true).map((f) => f.rule)).toEqual([]);
    expect(attestationFindings(onlyA, whole, true)).toMatchObject([
      { rule: 'attestation_missing', owed: [{ id: B }, { id: C }] },
    ]);
  });

  it('a canned reviewer attests only what it owes now', () => {
    const ctx = {
      submittedBy: 'agent' as const,
      answers: { profile: null, pathExists: null, acceptedDecisionIds: [] },
      attestation: narrowed,
    };
    expect(cannedAttestations(ctx).map((row) => row.obligationId)).toEqual([A]);
  });

  it('an empty owed set does not switch the verdict rule off', () => {
    const allCarried: AttestationGateContext = {
      ...whole,
      carried: [A, B, C].map((obligationId) => ({
        producer: PRODUCER,
        obligationId,
        fromRecordId: REVIEW,
        round: 1,
      })),
    };
    expect(owedNow(allCarried)).toEqual([]);
    const findings = obligationLedgerRule({
      context: {
        submittedBy: 'agent',
        answers: { profile: null, pathExists: null, acceptedDecisionIds: [] },
        attestation: allCarried,
      },
      reviewer: {
        attestations: [],
        findings: [],
        verdict: 'revise',
        policy: { approving: ['approve'], sendBack: ['revise'] },
      },
    });
    expect(findings.map((finding) => finding.rule)).toEqual(['verdict_without_dispute']);
  });
});

// ── the gate run ────────────────────────────────────────────────────────────

// One gate delivery, as the reader hands it over.
function delivery(id: string, type: string, stepKey: string): Pick<GateDelivery, 'record'> {
  return {
    record: {
      id,
      activityType: type,
      status: 'success',
      inputData: { stepKey },
      outputData: null,
      completedAt: null,
      createdAt: new Date(0),
    },
  };
}

function ids(run: Pick<GateDelivery, 'record'>[]): string[] {
  return run.map((entry) => entry.record.id);
}

// A stored attestation row of rule.a#1, with or without its stamps.
function row(assessment: string, stamped: boolean): object {
  return {
    activityType: PRODUCER,
    documentId: 'rule.a',
    obligationId: A,
    assessment,
    reason: 'r',
    ...(stamped && { answerDigest: 'd', citedFiles: [] }),
  };
}

// A reviewer's delivery of `rows` in `cycle`.
function reviewed(id: string, cycle: number, rows: object[]) {
  return {
    record: {
      ...delivery(id, 'design_review_l2', reviewStep('design_review_l2', cycle)).record,
      outputData: { upstreamConformance: rows, attestedLedgers: { [PRODUCER]: 'L' } },
    },
    entry: {
      side: 'reviewer' as const,
      author: { activityType: 'design_review_l2', memberKey: null },
      findings: [],
      closes: [],
      attestations: [],
    },
  };
}

// The records the candidates of a round-3 run come from, given rounds 1 and 2's rows.
function candidates(rows1: object[], rows2: object[] | null): string[] {
  return carryCandidatesOf({
    activityType: 'design_review_l2',
    stepKey: reviewStep('design_review_l2', 3),
    deliveries: [reviewed('r1', 1, rows1), ...(rows2 === null ? [] : [reviewed('r2', 2, rows2)])],
  }).map((entry) => entry.fromRecordId);
}

describe('the gate run (4.3)', () => {
  const P1 = delivery('p1', PRODUCER, `default-cr-2--${PRODUCER}/cycle-1`);
  const R1 = delivery('r1', 'design_review_l2', reviewStep('design_review_l2', 1));
  const P2 = delivery('p2', PRODUCER, `default-cr-3--${PRODUCER}/cycle-2`);
  const R2 = delivery('r2', 'design_review_l2', reviewStep('design_review_l2', 2));

  it('holds every delivery of a gate that never restarted', () => {
    const deliveries = [P1, R1, P2, R2];
    expect(
      ids(
        gateRunOf({
          activityType: 'design_review_l2',
          stepKey: reviewStep('design_review_l2', 3),
          deliveries,
        }),
      ),
    ).toEqual(['p1', 'r1', 'p2', 'r2']);
  });

  it('restarts on a falling cycle, a repeated cycle of one type, and a redo', () => {
    // A park resume after cycle 2: the reviewer runs cycle 1 again.
    expect(
      ids(
        gateRunOf({
          activityType: 'design_review_l2',
          stepKey: reviewStep('design_review_l2', 1),
          deliveries: [P1, R1, P2, R2],
        }),
      ),
    ).toEqual([]);
    // A park resume in cycle 1, delivered: the run after it starts at its delivery.
    const R1b = delivery('r1b', 'design_review_l2', reviewStep('design_review_l2', 1));
    expect(
      ids(
        gateRunOf({
          activityType: 'design_review_l2',
          stepKey: reviewStep('design_review_l2', 2),
          deliveries: [P1, R1, R1b, P2],
        }),
      ),
    ).toEqual(['r1b', 'p2']);
    // A redo: the opening delivery again.
    const P1b = delivery('p1b', PRODUCER, `default-cr-2--${PRODUCER}/cycle-1`);
    expect(
      ids(
        gateRunOf({
          activityType: 'design_review_l2',
          stepKey: reviewStep('design_review_l2', 1),
          deliveries: [P1, R1, P1b],
        }),
      ),
    ).toEqual(['p1b']);
  });

  it('takes no unstamped row, and a later dispute ends an earlier confirm', () => {
    expect(candidates([row('confirmed', true)], null)).toEqual(['r1']);
    expect(candidates([row('confirmed', false)], null)).toEqual([]);
    expect(candidates([row('confirmed', true)], [row('disputed', false)])).toEqual([]);
    expect(candidates([row('disputed', false)], [row('confirmed', true)])).toEqual(['r2']);
  });
});
