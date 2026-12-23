// The final review with a person (P9-D20; final-review-sends-fixes-to-developer 4.2 / 4.3), on the
// REAL `crWorkflow` and the CR definition a change request froze while the merge gate still ran
// the final review (`_helpers/final-review-gate.ts`), every activity a mock: the person holds
// `cr_reviewer`, so the executor answers its every call with a ticket (`_human.ts`) and the test
// decides it.
//
//   approve → the gate passes → preview, integration review, `cr_closer` → completed
//   reject naming a file → the developer's fix at CR scope (no phase), told the comments →
//     `local_verification` on the fix → a NEW ticket in round 2 → approve → completed
//   reject every round → a fix between rounds → out of rounds: parked `exhausted` on the review
//     budget with the last round's failed list, no `cr_closer`
//   a functional area send-back (final-review-listed-unused): the person's rejection carries the
//     gate's own `functional-area:functional_area_listed_unused` reason → the fix is handed it →
//     round 2 approves → completed
//   a design gate with a person (gate-second-cycle-human): a revise on cycle 1 → the producer
//     revises → cycle 2 asks a NEW ticket, never the cycle-1 verdict → approve → completed
//
// Moved from test/e2e/cr-reviewer-human, final-review-listed-unused and gate-second-cycle-human
// (_plans/e2e-to-integration-tests/inventory.md). What the e2e read from git (the fix's commit
// subject) and from the routes (the ticket resolve, the snapshot's problem) is the adapters' and the
// routes' — integration/ticket-decision, integration/snapshot-routes, unit/change-requests/*.

import type { CrProgressState } from '@rogo/api-schemas';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';

import { functionalAreaReasons } from '../../src/change-requests/core/activities/cr-reviewer/gate.js';
import type {
  WorkflowDefinitionRow,
  WorkflowStepRow,
} from '../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { freezeGateValidatorRoles } from '../../src/change-requests/core/pipeline/freeze-gate-validator-roles.js';
import { reviewerFailedEntries } from '../../src/change-requests/core/review-protocol/failed-list.js';
import type { ExecuteActivityFnInput } from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { finalReviewCrDefinition } from '../_helpers/final-review-gate.js';
import { fixtureValidatorRoles } from '../_helpers/gate-validator-roles.js';
import {
  bundleCr,
  type CrRun,
  crInput,
  decide,
  delivered,
  type Handle,
  runCr,
  stateOf,
  ticketFor,
  typesOf,
  untilState,
  untilTicket,
} from './_human.js';
import { v9Snapshot } from './_v9.js';

const CR_DEFINITION = freezeGateValidatorRoles(finalReviewCrDefinition());
const PHASE_DEFINITION = freezeGateValidatorRoles(buildDefaultDefinition('phase'));

// The final review: the CR gate `cr_reviewer` validates.
function finalReview(): Extract<WorkflowStepRow, { kind: 'gate_cycle' }> {
  const step = CR_DEFINITION.steps.find(
    (row) => row.kind === 'gate_cycle' && row.config.validatorActivityTypes.includes('cr_reviewer'),
  );
  if (step?.kind !== 'gate_cycle') throw new Error('the frozen definition has no final review');
  return step;
}
const GATE = finalReview();
const GATE_KEY = `cr/${GATE.id}`;

// A minimal, level-1 triage; every agent delivers and every agent reviewer approves; the person
// holds the final review. The final fix is the developer called with no phase.
function pipeline(call: ExecuteActivityFnInput) {
  if (call.activityType === 'design_triage')
    return delivered(call, {
      summary: 'Design triage: minimal',
      depth: 'minimal',
      assuranceLevel: 1,
    });
  if (call.activityType === 'cr_reviewer') return ticketFor(call);
  if (call.activityType === 'developer' && call.phaseId === undefined)
    return delivered(call, { summary: 'Final review fix', committed: true, sha: 'f'.repeat(40) });
  return delivered(call);
}

const finalFixes = (run: CrRun) =>
  run.calls.filter((call) => call.activityType === 'developer' && call.phaseId === undefined);
const count = (run: CrRun, type: string) =>
  run.calls.filter((call) => call.activityType === type).length;
const gateOf = (state: CrProgressState) => new Map(Object.entries(state.gates)).get(GATE_KEY);

let bundle: WorkflowBundleWithSourceMap;
beforeAll(async () => {
  bundle = await bundleCr();
}, 120_000);

describe('the final review with a person (sim)', () => {
  it('the frozen final review: the developer fixes, the checks then the person read it, four rounds, cr_closer after', () => {
    expect(GATE.config.producerActivityType).toBe('developer');
    expect(GATE.config.validatorActivityTypes).toEqual(['local_verification', 'cr_reviewer']);
    expect(GATE.config.retryProducer).toBeUndefined();
    expect(GATE.config.maxCycles).toBe(4);
    const closer = CR_DEFINITION.steps.find((row) => row.activityType === 'cr_closer');
    expect(closer?.stepIndex ?? -1).toBeGreaterThan(GATE.stepIndex);
  });

  it('approve → gate success → CR advances to completed', async () => {
    const run = await runCr(bundle, {
      input: crInput('crh-approve', CR_DEFINITION, PHASE_DEFINITION),
      execute: pipeline,
      drive: async (handle) => {
        const { state, ticketId } = await untilTicket(handle, 'cr_reviewer');
        expect(state.position.crStepKey).toBe(GATE_KEY);
        expect(state.park).toMatchObject({
          kind: 'verdict_wait',
          stepKey: GATE_KEY,
          sourceRef: { kind: 'ticket', id: ticketId },
        });
        await decide(handle, 'cr_reviewer', 'approved');
      },
    });
    expect(run.error).toBeNull();
    expect(run.result?.finalStatus).toBe('completed');
    // Verify first, then the person; on approval, the steps after the gate, the closer last.
    expect(typesOf(run.calls).slice(-5)).toEqual([
      'local_verification',
      'cr_reviewer',
      'preview_deploy',
      'integration_review',
      'cr_closer',
    ]);
    expect(finalFixes(run)).toEqual([]);
  });

  it('reject naming a file → the developer fixes it → verified → approve → completed', async () => {
    const comments = 'src/final-fix.ts:1 must handle the empty case';
    const run = await runCr(bundle, {
      input: crInput('crh-fix', CR_DEFINITION, PHASE_DEFINITION),
      execute: pipeline,
      drive: async (handle, live) => {
        const first = await untilTicket(handle, 'cr_reviewer');
        const verifiedBefore = count(live, 'local_verification');
        expect(verifiedBefore).toBeGreaterThan(0);
        await decide(handle, 'cr_reviewer', 'rejected', { comments });

        // The fix runs at CR scope, the checks run again, the person is asked again — anew.
        const second = await untilTicket(handle, 'cr_reviewer', { after: first.ticketId });
        expect(second.ticketId).not.toBe(first.ticketId);
        const fixes = finalFixes(live);
        expect(fixes).toHaveLength(1);
        const [fix] = fixes;
        expect(fix?.stepId).toBe(GATE.id);
        expect(fix?.priorComments?.join('\n')).toContain(comments);
        expect(fix?.failedList).toEqual([
          expect.objectContaining({ source: 'person', reviewer: 'cr_reviewer', comment: comments }),
        ]);
        expect(count(live, 'local_verification')).toBe(verifiedBefore + 1);
        // Verify-first in round 2 too: the fix, its checks, then the person.
        expect(typesOf(live.calls).slice(-3)).toEqual([
          'developer',
          'local_verification',
          'cr_reviewer',
        ]);
        expect(gateOf(second.state)).toMatchObject({ reviewRounds: 2 });
        // The fix is the gate's accepted revise, read by placement (one-cr-store 8.4).
        const snapshot = v9Snapshot(live.env.nativeConnection, second.state, {
          cr: CR_DEFINITION,
          phase: PHASE_DEFINITION,
        });
        expect(new Map(Object.entries(snapshot.gates)).get(GATE_KEY)?.reviseRecordIds).toEqual([
          fix?.recordId,
        ]);
        expect(second.state.generation).toBe(first.state.generation);
        await decide(handle, 'cr_reviewer', 'approved');
      },
    });
    expect(run.error).toBeNull();
    expect(run.result?.finalStatus).toBe('completed');
    expect(count(run, 'cr_reviewer')).toBe(2);
    expect(count(run, 'cr_closer')).toBe(1);
  });

  it('reject every round → a fix between rounds → exhausted → parks blocked, no merge', async () => {
    const allowance = GATE.config.maxCycles;
    const run = await runCr(bundle, {
      input: crInput('crh-exhaust', CR_DEFINITION, PHASE_DEFINITION),
      execute: pipeline,
      awaitResult: false,
      drive: async (handle, live) => {
        const rejected = new Set<string>();
        let after: string | undefined;
        let generation: number | undefined;
        for (let round = 1; round <= allowance; round += 1) {
          const { state, ticketId } = await untilTicket(handle, 'cr_reviewer', {
            ...(after !== undefined && { after }),
          });
          generation ??= state.generation;
          expect(state.generation).toBe(generation);
          expect(state.park).toMatchObject({
            kind: 'verdict_wait',
            stepKey: GATE_KEY,
            sourceRef: { kind: 'ticket', id: ticketId },
          });
          expect(gateOf(state)).toMatchObject({ reviewRounds: round, roundAllowance: allowance });
          // A fix ran between every two rounds.
          expect(finalFixes(live)).toHaveLength(round - 1);
          expect(rejected.has(ticketId)).toBe(false);
          rejected.add(ticketId);
          await decide(handle, 'cr_reviewer', 'rejected', {
            comments: `src/round-${String(round)}.ts:1 is still wrong`,
          });
          after = ticketId;
        }
        const exhausted = await untilState(handle, (state) => state.park?.kind === 'exhausted');
        expect(exhausted.generation).toBe(generation);
        expect(rejected.size).toBe(allowance);
        return exhausted;
      },
    });
    const exhausted = run.driven;
    expect(exhausted.park).toMatchObject({
      kind: 'exhausted',
      stepKey: GATE_KEY,
      exhaustedBudget: 'review',
      allowedInputs: ['grant_rounds', 'override', 'redo'],
    });
    expect(gateOf(exhausted)).toMatchObject({
      reviewRounds: allowance,
      roundAllowance: allowance,
      at: 'exhausted',
      exhaustedBudget: 'review',
      failedListRef: { kind: 'failed_list' },
    });
    // The fourth round's failed list is what it parks with; no fix ran after it.
    expect(finalFixes(run)).toHaveLength(allowance - 1);
    expect(count(run, 'cr_reviewer')).toBe(allowance);
    expect(run.events.filter((event) => event.type === 'cr.gate.max_cycles')).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({
          producer: 'developer',
          passed: false,
          exhaustedBudget: 'review',
        }) as unknown,
      }),
    ]);
    // No merge: nothing after the gate ran.
    for (const type of ['preview_deploy', 'integration_review', 'cr_closer'])
      expect(count(run, type)).toBe(0);
  });

  it('a functional area send-back: listed_unused → rejected → the developer settles it → approved in round 2 → completed', async () => {
    const LISTED_UNUSED = 'functional-area:functional_area_listed_unused';
    // The gate's own send-back reasons for the phase commit's check, as the person's rejection
    // carries them (`gateFailedList`): one entry, owed by the developer.
    const gateFailedList = reviewerFailedEntries({
      reviewer: 'cr_reviewer',
      attestations: [],
      findings: [],
      producers: [],
      sendBackReasons: functionalAreaReasons({
        beforePr: [
          {
            rule: 'functional_area_listed_unused',
            message: 'reliability is listed, and no changed file lands in it.',
            items: ['reliability'],
          },
        ],
      }),
    });
    expect(
      gateFailedList.map((entry) => entry.source === 'reviewer' && entry.obligationId),
    ).toEqual([LISTED_UNUSED]);
    const run = await runCr(bundle, {
      input: crInput('crh-areas', CR_DEFINITION, PHASE_DEFINITION),
      execute: pipeline,
      drive: async (handle, live) => {
        const first = await untilTicket(handle, 'cr_reviewer');
        await decide(handle, 'cr_reviewer', 'rejected', {
          comments: 'The list keeps reliability, which no code of this change lands in.',
          routing: { gateFailedList },
        });
        const second = await untilTicket(handle, 'cr_reviewer', { after: first.ticketId });
        const [fix, ...more] = finalFixes(live);
        expect(more).toEqual([]);
        // The fix is told the send-back: the person's entry, then the gate's own reason.
        expect(fix?.phaseId).toBeUndefined();
        expect(fix?.failedList).toEqual([
          expect.objectContaining({ source: 'person', reviewer: 'cr_reviewer' }),
          expect.objectContaining({
            source: 'reviewer',
            producer: 'developer',
            obligationId: LISTED_UNUSED,
          }),
        ]);
        expect(gateOf(second.state)).toMatchObject({ reviewRounds: 2 });
        // The fix is the gate's accepted revise, read by placement (one-cr-store 8.4).
        const snapshot = v9Snapshot(live.env.nativeConnection, second.state, {
          cr: CR_DEFINITION,
          phase: PHASE_DEFINITION,
        });
        expect(new Map(Object.entries(snapshot.gates)).get(GATE_KEY)?.reviseRecordIds).toEqual([
          fix?.recordId,
        ]);
        await decide(handle, 'cr_reviewer', 'approved');
      },
    });
    expect(run.error).toBeNull();
    expect(run.result?.finalStatus).toBe('completed');
    expect(count(run, 'cr_closer')).toBe(1);
  });
});

// gate-second-cycle-human: a design gate whose reviewer is a person.
function designGate(): WorkflowDefinitionRow {
  const reviewers: [string] = ['design_reviewer'];
  return {
    id: 'second-cycle',
    name: 'second-cycle',
    kind: 'cr',
    version: 1,
    scopeLevel: 'global',
    scopeId: null,
    steps: [
      {
        id: 'design',
        stepIndex: 0,
        nextStepIndex: null,
        kind: 'activity',
        activityType: 'solution_architect',
        config: { statusOnEntry: 'design' },
      },
      {
        id: 'design-review',
        stepIndex: 1,
        nextStepIndex: null,
        kind: 'gate_cycle',
        activityType: null,
        config: {
          statusOnEntry: 'design_review',
          producerActivityType: 'solution_architect',
          validatorActivityTypes: reviewers,
          validatorRoles: fixtureValidatorRoles(reviewers),
          maxCycles: 3,
          approvalPolicy: 'all',
          onBlock: 'notify_human',
          onExhausted: 'block',
        },
      },
      {
        id: 'after',
        stepIndex: 2,
        nextStepIndex: null,
        kind: 'activity',
        activityType: 'release_planner',
        config: { statusOnEntry: 'planning' },
      },
    ],
  };
}

describe('a design gate with a person, second cycle (sim)', () => {
  it('revise on cycle 1 → producer revises → a NEW ticket on cycle 2 → approve → completed', async () => {
    const run = await runCr(bundle, {
      input: crInput('second-cycle', designGate()),
      execute: (call) =>
        call.activityType === 'design_reviewer' ? ticketFor(call) : delivered(call),
      drive: async (handle: Handle, live) => {
        const first = await untilTicket(handle, 'design_reviewer');
        expect(first.state.position.cycle).toBe(1);
        await decide(handle, 'design_reviewer', 'rejected', { comments: 'Revise the design.' });

        const second = await untilTicket(handle, 'design_reviewer', { after: first.ticketId });
        expect(second.ticketId).not.toBe(first.ticketId);
        expect(second.state.position.cycle).toBe(2);
        // The producer revised, told the person's comments.
        const revise = live.calls.filter((call) => call.activityType === 'solution_architect');
        expect(revise).toHaveLength(2);
        expect(revise[1]?.priorComments?.join('\n')).toContain('Revise the design.');
        // Cycle 2 waits on its own ticket: the cycle-1 verdict was consumed, not carried.
        expect(second.state.park).toMatchObject({
          kind: 'verdict_wait',
          sourceRef: { kind: 'ticket', id: second.ticketId },
        });
        expect(second.state.inputs.filter((input) => input.kind === 'verdict')).toEqual([]);
        expect(typesOf(live.calls)).not.toContain('release_planner');
        // Nothing but a person answers the new ticket.
        expect((await stateOf(handle)).park?.sourceRef?.id).toBe(second.ticketId);
        await decide(handle, 'design_reviewer', 'approved');
      },
    });
    expect(run.error).toBeNull();
    expect(run.result?.finalStatus).toBe('completed');
    expect(typesOf(run.calls)).toEqual([
      'solution_architect',
      'design_reviewer',
      'solution_architect',
      'design_reviewer',
      'release_planner',
    ]);
  });
});
