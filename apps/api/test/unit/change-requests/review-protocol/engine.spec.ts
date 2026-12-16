// The engine's part of the review protocol (design-review-convergence 8.1, 8.3, 8.5): the gate's
// history is read from the change request's records before the run — the run's round in its gate
// on the gate context — and after an accepted submit a reviewer's out-of-scope findings are filed
// as follow-ups, at every gate (decision 5). No thread is folded, stored, owed a reply or
// escalated any more (obligation-list-review-and-scoped-revision 5.4): a past round's `replies`
// and `closes` still read, and judge nothing. Real contracts (design review, solution design, final
// review) over fakes at every port.

/* eslint-disable security/detect-non-literal-fs-filename -- fixtures under this checkout's test folder */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../../src/change-requests/core/activities/index.js';
import type { ActivityRecordRow } from '../../../../src/change-requests/core/domain/activity-record.js';
import type { DefinitionSnapshot } from '../../../../src/change-requests/core/domain/definition-snapshot.js';
import type { EngineRunContext } from '../../../../src/change-requests/core/structured-contract/index.js';
import {
  createEngine,
  createFinalizeHost,
} from '../../../../src/change-requests/core/structured-contract/index.js';
import { getStructuredContract } from '../../../../src/change-requests/core/structured-contract/registry.js';
import {
  registerCoChangeIndex,
  resetCoChangeIndex,
} from '../../../../src/governance/core/ports/CoChangeIndex.port.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../../src/governance/core/ports/DecisionMemory.port.js';
import { FakeActivityRecordRepository } from '../../../../src/shared/core/ports/__fakes__/FakeActivityRecordRepository.js';
import { FakeArtifactPersister } from '../../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeCoChangeIndex } from '../../../../src/shared/core/ports/__fakes__/FakeCoChangeIndex.js';
import { FakeDecisionMemory } from '../../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakeReviewFollowUps } from '../../../../src/shared/core/ports/__fakes__/FakeReviewFollowUps.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../../src/shared/core/ports/__fakes__/store.js';
import { gateDefinitionFixture } from '../../../_helpers/gate-definition-fixture.js';
import { specRunTools } from '../../../_helpers/run-tools.js';
import { TestStepComments } from '../../../_helpers/store-records.js';
import { must } from './_entries.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures');
const ARCHITECT = JSON.parse(
  readFileSync(path.join(FIXTURES, 'prior-outputs/cr-3/solution_architect.json'), 'utf8'),
) as Record<string, unknown>;
const DESIGN = ARCHITECT['payload'] as Record<string, unknown>;
const priorOutput = (type: string): Record<string, unknown> =>
  JSON.parse(
    readFileSync(path.join(FIXTURES, `prior-outputs/cr-3/${type}.json`), 'utf8'),
  ) as Record<string, unknown>;
const SECTION = 'risks#risk-register';
const CR = 'cr-1';
const RUN = 'record-run';
const L2 = 'design_review_l2';

let store: InMemoryStore;
let followUps: FakeReviewFollowUps;
let at = 0;

beforeAll(() => {
  registerActivityContracts();
});

beforeEach(() => {
  store = createInMemoryStore();
  followUps = new FakeReviewFollowUps();
  at = Date.parse('2026-10-15T10:00:00.000Z');
  registerDecisionMemory(new FakeDecisionMemory());
  registerCoChangeIndex(new FakeCoChangeIndex());
});

afterEach(() => {
  resetDecisionMemory();
  resetCoChangeIndex();
});

function record(
  id: string,
  activityType: string,
  stepKey: string,
  outputData: Record<string, unknown> | null,
  status = 'success',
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
    inputData: { stepKey },
    outputData,
    errorMessage: null,
    correlationId: null,
    startedAt: new Date(at),
    completedAt: status === 'success' ? new Date(at) : null,
    createdAt: new Date(at),
    updatedAt: new Date(at),
  };
  store.activityRecords.set(id, row);
}

function designOutput(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { contractId: 'solution_design@1', payload: { ...DESIGN, ...extra } };
}

function reviewOutput(extra: Record<string, unknown>): Record<string, unknown> {
  return {
    contractId: 'design_review@1',
    payload: { verdict: 'revise', revisionId: 1, comments: [], ...extra },
  };
}

const MUST_FIX = {
  id: 'c1',
  doc: 'risks.md',
  sectionId: SECTION,
  comment: ['The retry writes the row twice.'],
  kind: 'must_fix',
  toHold: 'Name the idempotency key.',
};

// A past CR's gate in its third round: the doer disagreed twice on T1 and the reviewer kept it open
// once — replies and closes as the review threads had them, which now read and judge nothing.
function seedDisagreement(): void {
  record('r1', 'solution_architect', 'default-cr-2--solution_architect/cycle-1', designOutput());
  record(
    'r2',
    L2,
    'default-cr-3--design_review_l2/cycle-1',
    reviewOutput({ comments: [MUST_FIX] }),
  );
  record(
    'r3',
    'solution_architect',
    'default-cr-3--solution_architect/cycle-2',
    designOutput({ replies: [{ threadId: 'T1', kind: 'disagree', reason: 'Keyed already.' }] }),
  );
  record(
    'r4',
    L2,
    'default-cr-3--design_review_l2/cycle-2',
    reviewOutput({
      revisionId: 2,
      closes: [{ threadId: 'T1', outcome: 'still_open', why: 'Not by a key.' }],
    }),
  );
  record(
    'r5',
    'solution_architect',
    'default-cr-3--solution_architect/cycle-3',
    designOutput({ replies: [{ threadId: 'T1', kind: 'disagree', reason: 'It is the row id.' }] }),
  );
  // A failed attempt and a panel member's record never count.
  record('r6', L2, 'default-cr-3--design_review_l2/cycle-3', reviewOutput({}), 'failed');
  store.activityRecords.set('r7', {
    ...must(store.activityRecords.get('r2')),
    id: 'r7',
    inputData: { stepKey: 'default-cr-3--design_review_l2~m1/cycle-3', panel: { role: 'member' } },
  });
  record(RUN, L2, 'default-cr-3--design_review_l2/cycle-3', null, 'running');
}

function context(over: Partial<EngineRunContext> = {}): EngineRunContext {
  return {
    activityRecordId: RUN,
    changeRequestId: CR,
    phaseId: null,
    planPhaseId: null,
    activityType: L2,
    crNumber: 3,
    crSlug: 'payments',
    crTitle: 'Payments',
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-3-payments',
    stepKey: 'default-cr-3--design_review_l2/cycle-3',
    priorOutputs: { solution_architect: { ...ARCHITECT, documentConformance: [] } },
    stepParameters: { cycle: 3 },
    documents: null,
    today: '2026-10-15',
    agentId: 'agent-1',
    ...over,
  };
}

function engine(definitionOf?: (crId: string) => Promise<DefinitionSnapshot | null>) {
  return createEngine({
    ...specRunTools(),
    persister: new FakeArtifactPersister(store),
    comments: new TestStepComments(store),
    audit: new FakeAuditEmitter(),
    reviewProtocol: {
      history: new FakeActivityRecordRepository(store),
      ...(definitionOf !== undefined && { definitionOf }),
      followUps,
    },
  });
}

const designReview = () => getStructuredContract('design_review@1');

const OUT_OF_SCOPE = {
  id: 'c2',
  doc: 'risks.md',
  sectionId: SECTION,
  comment: ['The audit log has no retention.'],
  kind: 'suggestion',
  outOfScope: true,
};

describe('after an accepted submit', () => {
  it('reads revisions through the owning recorded gate IDs and limits', async () => {
    const definition = await gateDefinitionFixture();
    const opening = must(definition.cr.steps.find((step) => step.id === 'default-cr-2'));
    const gate = must(definition.cr.steps.find((step) => step.id === 'default-cr-3'));
    if (gate.kind !== 'gate_cycle') throw new Error('missing design gate');
    opening.id = 'recorded-design';
    gate.id = 'recorded-review';
    gate.config.maxCycles = 8;
    gate.config.l1MaxCycles = 4;
    record(
      'r1',
      'solution_architect',
      'recorded-design--solution_architect/cycle-1',
      designOutput(),
    );
    record(
      'r2',
      L2,
      'recorded-review--design_review_l2/cycle-1',
      reviewOutput({ comments: [MUST_FIX] }),
    );
    record(
      RUN,
      'solution_architect',
      'recorded-review--solution_architect/cycle-2',
      null,
      'running',
    );
    let requested: string | null = null;
    const prepared = await engine((crId) => {
      requested = crId;
      return Promise.resolve(definition);
    }).prepare(
      { contract: getStructuredContract('solution_design@1'), activityRole: 'producer' },
      createFinalizeHost(DESIGN),
      context({
        activityType: 'solution_architect',
        stepKey: 'recorded-review--solution_architect/cycle-2',
        priorOutputs: {
          design_triage: priorOutput('design_triage'),
          request_intake: priorOutput('request_intake'),
        },
        stepParameters: { cycle: 2 },
      }),
    );
    expect(requested).toBe(CR);
    expect(prepared.definition).toEqual(definition);
    expect(prepared.protocol?.position).toMatchObject({
      gateStepId: 'recorded-review',
      openingStepId: 'recorded-design--solution_architect',
      maxCycles: 8,
      l1MaxCycles: 4,
    });
    expect(prepared.protocol?.gate.round).toBe(2);
    expect(prepared.protocol?.deliveries.map((delivery) => delivery.record.id)).toEqual([
      'r1',
      'r2',
    ]);
  });

  it.each([
    'missing',
    'unavailable',
  ])('does not reconstruct a current gate when its recorded definition is %s', async (kind) => {
    seedDisagreement();
    const prepared = await engine(() =>
      kind === 'missing'
        ? Promise.resolve(null)
        : Promise.reject(new Error('definition store down')),
    ).prepare(
      { contract: designReview(), activityRole: 'reviewer' },
      createFinalizeHost({ verdict: 'approve', revisionId: 3, comments: [] }),
      context(),
    );
    expect(prepared.protocol?.position).toBeNull();
    expect(prepared.protocol?.deliveries).toEqual([]);
  });

  it("a cycling gate's out-of-scope finding is a follow-up, under the gate step and its round", async () => {
    seedDisagreement();
    const outcome = await engine().runActivity(
      { contract: designReview(), activityRole: 'reviewer' },
      createFinalizeHost({
        verdict: 'revise',
        revisionId: 3,
        // A past verdict's shape: a close of the retired thread still parses, and judges nothing.
        closes: [{ threadId: 'T1', outcome: 'still_open', why: 'Still not keyed.' }],
        comments: [OUT_OF_SCOPE],
      }),
      context(),
    );
    expect(outcome.delivered).toBe(true);
    if (!outcome.delivered) return;
    // Nothing escalates by thread: a gate that does not converge goes to a person on its
    // `max_cycles` (`gate-review-escalation.spec.ts`).
    expect(outcome.output).not.toHaveProperty('escalate');
    expect(followUps.filed).toEqual([
      expect.objectContaining({
        changeRequestId: CR,
        stepId: 'default-cr-3',
        ref: 'c2.r3',
        raisedBy: L2,
        text: 'The audit log has no retention.',
      }),
    ]);
  });

  it('a concern an earlier round of the gate already raised out of scope is filed once', async () => {
    seedDisagreement();
    // Round 2's verdict raised it already (filed then).
    const r4 = must(store.activityRecords.get('r4'));
    r4.outputData = reviewOutput({ revisionId: 2, comments: [{ ...OUT_OF_SCOPE, id: 'c9' }] });
    const outcome = await engine().runActivity(
      { contract: designReview(), activityRole: 'reviewer' },
      createFinalizeHost({
        verdict: 'revise',
        revisionId: 3,
        comments: [
          { ...OUT_OF_SCOPE, comment: ['The audit log has  no retention!'] },
          { ...OUT_OF_SCOPE, id: 'c3', comment: ['The export has no rate limit.'] },
        ],
      }),
      context(),
    );
    expect(outcome.delivered).toBe(true);
    expect(followUps.filed.map((f) => [f.ref, f.text])).toEqual([
      ['c3.r3', 'The export has no rate limit.'],
    ]);
  });

  it("a verdict that neither closes nor continues a past round's thread is accepted", async () => {
    seedDisagreement();
    const outcome = await engine().runActivity(
      { contract: designReview(), activityRole: 'reviewer' },
      createFinalizeHost({ verdict: 'revise', revisionId: 3, comments: [OUT_OF_SCOPE] }),
      context(),
    );
    expect(outcome.delivered).toBe(true);
    expect(followUps.filed.map((f) => f.ref)).toEqual(['c2.r3']);
  });

  it('the doer revising owes no reply: its gate context carries only its place in the gate', async () => {
    record('r1', 'solution_architect', 'default-cr-2--solution_architect/cycle-1', designOutput());
    record(
      'r2',
      L2,
      'default-cr-3--design_review_l2/cycle-1',
      reviewOutput({ comments: [MUST_FIX] }),
    );
    record(RUN, 'solution_architect', 'default-cr-3--solution_architect/cycle-2', null, 'running');
    const architect = getStructuredContract('solution_design@1');
    const prepared = await engine().prepare(
      { contract: architect, activityRole: 'producer' },
      createFinalizeHost(DESIGN),
      context({
        activityType: 'solution_architect',
        stepKey: 'default-cr-3--solution_architect/cycle-2',
        priorOutputs: {
          design_triage: priorOutput('design_triage'),
          request_intake: priorOutput('request_intake'),
        },
        stepParameters: { cycle: 2 },
      }),
    );
    expect(prepared.protocol?.gate).toEqual({
      submittedBy: 'agent',
      run: { activityType: 'solution_architect', memberKey: null },
      round: 2,
    });
    expect(prepared.protocol?.deliveries.map((d) => d.record.id)).toEqual(['r1', 'r2']);
    const gate = (prepared.gateContext as { reviewProtocol?: unknown }).reviewProtocol;
    expect(gate).toBe(prepared.protocol?.gate);
  });

  it('a gate that runs once files its out-of-scope findings as it always did', async () => {
    record(RUN, 'cr_reviewer', 'default-cr-8--cr_reviewer/cycle-1', null, 'running');
    const outcome = await engine().runActivity(
      {
        contract: getStructuredContract('cr_review@1'),
        activityRole: 'reviewer',
      },
      createFinalizeHost({
        decision: 'approved',
        comments: ['Ships.'],
        issues: [{ severity: 'minor', description: ['Rename later.'], outOfScope: true }],
      }),
      context({
        activityType: 'cr_reviewer',
        stepKey: 'default-cr-8--cr_reviewer/cycle-1',
        priorOutputs: {},
        stepParameters: {},
      }),
    );
    expect(outcome.delivered).toBe(true);
    expect(followUps.filed.map((f) => [f.stepId, f.ref, f.text])).toEqual([
      ['default-cr-8--cr_reviewer', 'i1', 'Rename later.'],
    ]);
  });
});
