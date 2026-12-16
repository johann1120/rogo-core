// The doer/reviewer circumstances a workflow reaches (_plans/design-review-rework/plan-review-on-the-
// shared-doer-reviewer-base.md, step 0.3): the matrix rows C11, C13, C14, C15, C16, C29, C33, C37
// and C38, on the real v9 CR workflow under @temporalio/testing's local server, every workflow task
// restored from server history, mock activities (`_doer-reviewer.ts`), and every execution replayed
// at the end. C33 replays the recorded corpus instead.
//
// A row today's code does not hold is an expected failure (`it.fails`) naming the phase that fixes
// it; that phase turns it into a plain `it`. Each such case asserts what holds today first, so it
// fails on the absent behaviour alone: the activity input naming the accepted upstream deliveries by
// id (`upstreamOf`), which no input carries today. The plan names it the delivery's `upstream` part,
// `{ level, recordId }` (Phase 3, 3.1–3.2); if Phase 3 names the input field otherwise, `upstreamOf`
// is the one place to change.
//
// The matrix marks C33 and C38 with Phase 3: both hold today and must keep holding on its patched
// path, so they are plain cases.
//
// Phase 3 (3.1): a definition whose gate rows carry their level (`levelled`, as the step tables
// write every row since) hands upstream by id; one frozen without them — the scenarios' default
// input, `designInput()` — keeps the captured bundle, so C11, C13–C16 run the legacy path as every
// change request frozen before does, and C29 and C38 run the new one.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CrProgressState } from '@rogo/api-schemas';
import { ApplicationFailure } from '@temporalio/common';
import { Worker, type WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';
import { WORK_COMPLETION } from '../../src/change-requests/core/doer-reviewer/completion-sources.js';
import { hashDefinitions } from '../../src/change-requests/core/domain/definition-snapshot.js';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type { WorkflowStepRow } from '../../src/change-requests/core/domain/workflow.js';
import { generationOfArg } from '../../src/change-requests/core/domain/workflow-generation.js';
import { LEVELS } from '../../src/change-requests/core/levels/levels.js';
import type { EscapedDesignEntry } from '../../src/change-requests/core/review-protocol/design-correction.js';
import type { ExecuteActivityFnInput } from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import {
  decodeHistoryFixtureWithMetadata,
  LEGACY_REPLAY_WORKFLOW_ID,
} from '../../src/change-requests/infrastructure/temporal/history-fixture.js';
import {
  approved,
  bundleDesignWorkflow,
  DESIGN,
  DETAIL,
  designInput,
  PLAN,
  rejection,
} from './_design-correction.js';
import {
  acceptedDeliveryOf,
  ancestorsOf,
  authors,
  type DoerReviewerWorld,
  doerReviewerWorld,
  heldUntilAborted,
  inputWith,
  levelled,
  levelOfDoer,
  parkedAt,
  recordIdOf,
  renumbered,
} from './_doer-reviewer.js';
import { redoFrom } from './_redo.js';
import { signalV9 } from './_v9.js';

const PLAN_REVIEW = 'plan_review_l2';
const PLAN_GATE = `cr/review-${PLAN}`;
// What parked CR-16 in prod at Plan review: the reviewer's context refused the exact design delivery.
const CR16_REFUSAL = 'exact delivery obligation ledger is malformed or has changed';

interface UpstreamRef {
  level: string;
  recordId: string;
}
// The accepted ancestor deliveries an activity was handed by id (Phase 3, 3.1); absent today.
function upstreamOf(call: ExecuteActivityFnInput | undefined): UpstreamRef[] | undefined {
  const value: unknown = call === undefined ? undefined : Reflect.get(call, 'upstream');
  return Array.isArray(value) ? (value as UpstreamRef[]) : undefined;
}

// The record ids a plan reviewer was handed, by producer: the captured bundle's references, or —
// handed upstream by id (3.1) — each level's id, its upstream and the delivery it reviews.
function reviewed(call: ExecuteActivityFnInput | undefined): Record<string, string> {
  if (call?.reviewedDeliveries !== undefined)
    return Object.fromEntries(
      call.reviewedDeliveries.map((delivery) => [delivery.activityType, delivery.recordId]),
    );
  const handed = [
    ...(call?.upstream ?? []),
    ...(call?.reviewed === undefined ? [] : [call.reviewed]),
  ];
  return Object.fromEntries(
    handed.map((ref) => [
      LEVELS.find((level) => level.id === ref.level)?.doer ?? ref.level,
      ref.recordId,
    ]),
  );
}
function handedTo(world: DoerReviewerWorld, ...producers: string[]): Record<string, string> {
  return Object.fromEntries(
    producers.map((producer) => [producer, recordIdOf(authors(world, producer).at(-1))]),
  );
}
// The first plan review refuses as CR-16's did; every later one runs (the cause fixed).
function refusedOnce(call: ExecuteActivityFnInput, world: DoerReviewerWorld): undefined {
  if (call.activityType === PLAN_REVIEW && authors(world, PLAN_REVIEW).length === 1)
    throw ApplicationFailure.nonRetryable(CR16_REFUSAL);
}
function jsonOf(data: Uint8Array | null | undefined): Record<string, unknown> {
  if (data == null) throw new Error('history payload missing');
  return JSON.parse(Buffer.from(data).toString('utf8')) as Record<string, unknown>;
}
// Each phase gate's verdicts, as a state holds them.
function phaseGates(state: CrProgressState | undefined): [string, unknown][] {
  return Object.entries(state?.gates ?? {})
    .filter(([key]) => key.startsWith('phase:'))
    .map(([key, entry]) => [key, entry.decisions]);
}
// The developer deliveries a final reviewer was handed by id.
function developerIds(call: ExecuteActivityFnInput | undefined): string[] | undefined {
  return upstreamOf(call)
    ?.filter((ref) => ref.level === 'developer')
    .map((ref) => ref.recordId);
}
function row(id: string, activityType: string): Extract<WorkflowStepRow, { kind: 'activity' }> {
  return { id, stepIndex: 0, nextStepIndex: null, kind: 'activity', activityType, config: {} };
}
function gate(
  id: string,
  producer: string,
  validators: [string, ...string[]],
): Extract<WorkflowStepRow, { kind: 'gate_cycle' }> {
  return {
    id,
    stepIndex: 0,
    nextStepIndex: null,
    kind: 'gate_cycle',
    activityType: null,
    config: {
      producerActivityType: producer,
      validatorActivityTypes: validators,
      validatorRoles: Object.fromEntries(
        validators.map((validator) => [
          validator,
          validator === 'local_verification' ? 'local_check' : 'reviewer',
        ]),
      ),
      maxCycles: 5,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
      onExhausted: 'block',
    },
  };
}
const IMPLEMENTATION: WorkflowStepRow = {
  id: 'implementation',
  stepIndex: 0,
  nextStepIndex: null,
  kind: 'child_workflow',
  activityType: null,
  config: { workflowKind: 'phase' },
};
const finalStatusOf = (world: DoerReviewerWorld) => world.states.at(-1)?.lifecycle;

// The input with its change-request-scope gate rows carrying no level, as the step tables build the
// final-review row (`step-tables.ts`: no `level_id`, it is not the level's gate); its definition
// hash taken again.
function finalReviewNotALevelGate(base: CrWorkflowInput): CrWorkflowInput {
  const definition = {
    ...base.definition,
    steps: base.definition.steps.map((step): WorkflowStepRow => {
      if (step.kind !== 'gate_cycle') return step;
      const config = { ...step.config };
      delete config.levelId;
      delete config.levelParent;
      delete config.levelParentWhenSkipped;
      return { ...step, config };
    }),
  };
  return {
    ...base,
    definition,
    definitionHash: hashDefinitions({ cr: definition, phase: base.phaseDefinition }),
  };
}

describe('doer/reviewer circumstances on the real workflow (natural Temporal)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleDesignWorkflow();
  }, 120_000);

  // Both paths: a definition frozen before 3.1 (the captured bundle) and one whose rows carry their
  // level (upstream by id, the rejected round's evidence read off its reviewer's record).
  it.each([
    ['frozen before upstream by id', () => designInput()],
    ['upstream by id', () => levelled()],
  ])(
    'C11 (%s): a plan reviewer disputes a detailed-design item; the re-review reads the corrected record, and the design that did not move keeps its record',
    async (path, inputOf) => {
      const world = await doerReviewerWorld(bundle, {
        input: inputOf(),
        execute: (call, current) =>
          call.activityType === PLAN_REVIEW && authors(current, PLAN_REVIEW).length === 1
            ? rejection(call, [DETAIL])
            : undefined,
      });
      const [original, corrected] = authors(world, DETAIL);
      expect(corrected?.designCorrection?.base.recordId).toBe(recordIdOf(original));
      // The architect's design did not move: not authored again, not judged again.
      expect(authors(world, DESIGN)).toHaveLength(1);
      expect(authors(world, 'design_review_l2')).toHaveLength(1);
      const [first, again] = authors(world, PLAN_REVIEW);
      expect(reviewed(first)).toEqual({
        [DESIGN]: recordIdOf(authors(world, DESIGN)[0]),
        [DETAIL]: recordIdOf(original),
        [PLAN]: recordIdOf(authors(world, PLAN)[0]),
      });
      // The re-review: the corrected detailed design's new record, the architect's unchanged one.
      expect(reviewed(again)).toEqual({
        [DESIGN]: recordIdOf(authors(world, DESIGN)[0]),
        [DETAIL]: recordIdOf(corrected),
        [PLAN]: recordIdOf(authors(world, PLAN)[1]),
      });
      expect(
        world.states.at(-1)?.designCorrection?.progress?.[`cr/opening-${DETAIL}`],
      ).toMatchObject({ stage: 'resolved', deliveryRef: { id: recordIdOf(corrected) } });
      expect(finalStatusOf(world)).toMatchObject({ kind: 'terminal', outcome: 'completed' });
      // Which path decided the correction: the bundle captured before each review, or the evidence
      // read off the round's reviewer record — the rejecting one's, then the approving re-review's
      // (an approved round reads it for escapes still owed a correction, 7.2).
      if (path === 'upstream by id') {
        expect(world.captures).toEqual([]);
        expect(world.evidence).toEqual([
          { gateStepKey: PLAN_GATE, cycle: 1, reviewRecordIds: [recordIdOf(first)] },
          { gateStepKey: PLAN_GATE, cycle: again?.cycle, reviewRecordIds: [recordIdOf(again)] },
        ]);
      } else {
        expect(world.captures).toHaveLength(2);
        expect(world.evidence).toEqual([]);
      }
    },
    180_000,
  );

  it('C13: a definition frozen before this change (and before the detailed-design split) runs as today', async () => {
    // Its rows carry no level declaration fields (Phase 5's upstream producers and flags), and no
    // detailed-design pair: a definition frozen before the design levels' split.
    const steps = designInput().definition.steps.filter(
      (step) => step.id !== `opening-${DETAIL}` && step.id !== `review-${DETAIL}`,
    );
    const world = await doerReviewerWorld(bundle, { input: inputWith(renumbered(steps)) });
    expect(world.calls.map((call) => call.activityType)).toEqual([
      DESIGN,
      'design_review_l2',
      PLAN,
      PLAN_REVIEW,
      'developer',
      'developer',
    ]);
    // The plan reviewer is handed exactly the accepted architect and planner deliveries.
    expect(reviewed(authors(world, PLAN_REVIEW)[0])).toEqual(handedTo(world, DESIGN, PLAN));
    expect(world.captures).toHaveLength(1);
    expect(world.states.at(-1)?.phases.every((phase) => phase.status === 'completed')).toBe(true);
    expect(finalStatusOf(world)).toMatchObject({ kind: 'terminal', outcome: 'completed' });
  }, 180_000);

  it('C14: a worker restarted mid-review replays, and the review resumed on the new worker is handed the same upstream ids', async () => {
    const world = await doerReviewerWorld(bundle, {
      // The first plan review is held until its worker shuts down under it.
      execute: (call, current, signal) =>
        call.activityType === PLAN_REVIEW && authors(current, PLAN_REVIEW).length === 1
          ? heldUntilAborted(signal)
          : undefined,
      restartWorkerWhen: (current) => authors(current, PLAN_REVIEW).length === 1,
      run: async (current, handle) => {
        const parked = await parkedAt(current, handle, PLAN_GATE);
        expect(parked.park?.cause.code).toBe('worker_shutdown');
        await signalV9(handle, 'resume');
        expect(await handle.result()).toMatchObject({ finalStatus: 'completed' });
      },
    });
    const [interrupted, resumed] = authors(world, PLAN_REVIEW);
    expect(authors(world, PLAN_REVIEW)).toHaveLength(2);
    expect(resumed?.cycle).toBe(interrupted?.cycle);
    // The same accepted records, from the bundle saved before the restart: no second capture.
    expect(reviewed(interrupted)).toEqual(handedTo(world, DESIGN, DETAIL, PLAN));
    expect(reviewed(resumed)).toEqual(reviewed(interrupted));
    expect(world.captures).toHaveLength(1);
    for (const producer of [DESIGN, DETAIL, PLAN]) expect(authors(world, producer)).toHaveLength(1);
    expect(authors(world, 'developer')).toHaveLength(2);
  }, 180_000);

  it('C15: redo_from_step design triage after CR-16’s refusal — the new run’s plan review reads the new run’s records only', async () => {
    const steps = renumbered([
      row('design_triage', 'design_triage'),
      ...designInput().definition.steps,
    ]);
    const input = inputWith(steps);
    const world = await doerReviewerWorld(bundle, {
      input,
      execute: refusedOnce,
      run: async (current, handle) => {
        const parked = await parkedAt(current, handle, PLAN_GATE);
        const redo = await redoFrom(current.env, handle, input, parked, 'cr/design_triage', {
          taskQueue: current.taskQueue,
        });
        current.extraRuns.push({
          workflowId: redo.handle.workflowId,
          runId: redo.handle.firstExecutionRunId,
        });
        expect(await redo.handle.result()).toMatchObject({ finalStatus: 'completed' });
      },
    });
    const ofGeneration = (generation: number) =>
      world.calls.filter((call) => (generationOfArg(call) ?? 0) === generation);
    const before = new Set(ofGeneration(0).map((call) => recordIdOf(call)));
    const after = ofGeneration(1);
    expect(after.map((call) => call.activityType)).toEqual([
      'design_triage',
      DESIGN,
      'design_review_l2',
      DETAIL,
      'detailed_review_l2',
      PLAN,
      PLAN_REVIEW,
      'developer',
      'developer',
    ]);
    const review = after.find((call) => call.activityType === PLAN_REVIEW);
    const handed = reviewed(review);
    expect(handed).toEqual(
      Object.fromEntries(
        [DESIGN, DETAIL, PLAN].map((producer) => [
          producer,
          recordIdOf(after.find((call) => call.activityType === producer)),
        ]),
      ),
    );
    expect(Object.values(handed).filter((id) => before.has(id))).toEqual([]);
    expect(world.states.at(-1)).toMatchObject({
      generation: 1,
      lifecycle: { kind: 'terminal', outcome: 'completed' },
    });
  }, 180_000);

  it('C16: retry_step on a parked plan review proceeds once the cause is fixed, on the same accepted upstream', async () => {
    const world = await doerReviewerWorld(bundle, {
      execute: refusedOnce,
      run: async (current, handle) => {
        const parked = await parkedAt(current, handle, PLAN_GATE);
        // `retry_step` on the reviewer: a redo of the step hosting it, its gate.
        const retry = await redoFrom(current.env, handle, current.input, parked, PLAN_GATE, {
          taskQueue: current.taskQueue,
        });
        current.extraRuns.push({
          workflowId: retry.handle.workflowId,
          runId: retry.handle.firstExecutionRunId,
        });
        expect(await retry.handle.result()).toMatchObject({ finalStatus: 'completed' });
      },
    });
    const [refused, retried] = authors(world, PLAN_REVIEW);
    expect(authors(world, PLAN_REVIEW)).toHaveLength(2);
    expect(generationOfArg(retried)).toBe(1);
    // Nothing upstream ran again; the retry is handed the same accepted records.
    for (const producer of [DESIGN, DETAIL, PLAN]) expect(authors(world, producer)).toHaveLength(1);
    expect(reviewed(refused)).toEqual(handedTo(world, DESIGN, DETAIL, PLAN));
    expect(reviewed(retried)).toEqual(reviewed(refused));
    expect(authors(world, 'developer')).toHaveLength(2);
    expect(world.states.at(-1)).toMatchObject({
      generation: 1,
      lifecycle: { kind: 'terminal', outcome: 'completed' },
    });
  }, 180_000);

  // Phase 3 (3.1): every level is handed its ancestors' accepted records by id, on a definition
  // whose rows carry their level; the correction the plan review's rejection routes is decided on
  // the evidence read off the round's reviewer records (3.3), not a captured bundle.
  it('C29: after a design correction, each later level is handed the accepted record of every ancestor level, by id', async () => {
    const world = await doerReviewerWorld(bundle, {
      input: levelled(),
      execute: (call, current) =>
        call.activityType === PLAN_REVIEW && authors(current, PLAN_REVIEW).length === 1
          ? rejection(call, [DESIGN])
          : undefined,
    });
    // What holds today: the correction reopened the architect's design and ran every later level.
    expect(authors(world, DESIGN)).toHaveLength(2);
    expect(authors(world, DETAIL)).toHaveLength(2);
    expect(authors(world, PLAN)).toHaveLength(2);
    expect(authors(world, 'developer')).toHaveLength(2);
    const later = world.calls.flatMap((call) => {
      const level = levelOfDoer(call.activityType);
      const on = world.dispatchedOn.get(recordIdOf(call));
      if (level === undefined || on === undefined) return [];
      const ancestors = ancestorsOf(level, (id) => acceptedDeliveryOf(on, id) !== undefined);
      if (ancestors.length === 0) return [];
      const expected = ancestors.map((id) => ({ level: id, recordId: acceptedDeliveryOf(on, id) }));
      return [{ activityType: call.activityType, recordId: recordIdOf(call), expected }];
    });
    expect(later.map((entry) => entry.activityType)).toEqual([
      DETAIL,
      PLAN,
      DETAIL,
      PLAN,
      'developer',
      'developer',
    ]);
    // The corrected design's id reaches the corrected later levels.
    expect(later[2]?.expected[0]?.recordId).toBe(recordIdOf(authors(world, DESIGN)[1]));
    // Phase 3: each is handed its ancestors' accepted records.
    expect(
      later.map((entry) => ({
        activityType: entry.activityType,
        upstream: upstreamOf(world.calls.find((call) => call.recordId === entry.recordId)),
      })),
    ).toEqual(
      later.map((entry) => ({ activityType: entry.activityType, upstream: entry.expected })),
    );
    // The upstream-by-id path: no capture, the rejected round's evidence read off its reviewer.
    expect(world.captures).toEqual([]);
    expect(world.evidence[0]).toEqual({
      gateStepKey: PLAN_GATE,
      cycle: 1,
      reviewRecordIds: [recordIdOf(authors(world, PLAN_REVIEW)[0])],
    });
  }, 180_000);

  it('C33: histories recorded with the reviewed-deliveries bundle replay on the old path', async () => {
    const directory = fileURLToPath(new URL('../fixtures/histories/', import.meta.url));
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- Constant repository corpus directory.
    const histories = readdirSync(directory)
      .filter((name) => name.endsWith('.json'))
      .toSorted((a, b) => a.localeCompare(b))
      .flatMap((name) => {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- Filename from the fixed corpus directory.
        const text = readFileSync(path.join(directory, name), 'utf8');
        if (!text.includes('captureAcceptedDesignDeliveriesFn')) return [];
        const decoded = decodeHistoryFixtureWithMetadata(text);
        return [
          {
            fixtureName: name.slice(0, -5),
            workflowId: decoded.workflowId ?? LEGACY_REPLAY_WORKFLOW_ID,
            history: decoded.history,
          },
        ];
      });
    expect(histories.length).toBeGreaterThan(0);
    for (const { fixtureName, history } of histories) {
      const scheduled = (history.events ?? []).flatMap(
        (event) => event.activityTaskScheduledEventAttributes ?? [],
      );
      const names = scheduled.map((activity) => activity.activityType?.name);
      // The old path: the accepted deliveries captured, saved as the bundle, handed to the plan
      // reviewer as `reviewedDeliveries`; no upstream-by-id marker (3.1) in the history.
      expect(names, fixtureName).toContain('captureAcceptedDesignDeliveriesFn');
      const handed = scheduled.filter(
        (activity) =>
          activity.activityType?.name === 'executeActivityFn' &&
          Array.isArray(jsonOf(activity.input?.payloads?.[0]?.data)['reviewedDeliveries']),
      );
      expect(handed.length, fixtureName).toBeGreaterThan(0);
      const markers = (history.events ?? []).flatMap((event) => {
        const marker = event.markerRecordedEventAttributes;
        const data = marker?.details?.['patch-data']?.payloads?.[0]?.data;
        return marker?.markerName === 'core_patch' && data != null ? [jsonOf(data)['id']] : [];
      });
      expect(markers, fixtureName).not.toContain('doer-reviewer-upstream');
    }
    const failures: string[] = [];
    let index = 0;
    for await (const result of Worker.runReplayHistories({ workflowBundle: bundle }, histories)) {
      const fixture = histories[index++];
      if (result.error)
        failures.push(`${fixture?.fixtureName ?? result.workflowId}: ${result.error.message}`);
    }
    expect(failures, failures.join('\n')).toEqual([]);
    expect(index).toBe(histories.length);
  }, 300_000);

  // Phase 5 (5.5): final review on its aggregate adapter — its reviewer is handed every phase's
  // developer delivery by id on the first round, and those and the CR-scope fix after it. The
  // definition is the step tables' shape: the phase's code review carries the developer's level;
  // the final-review row, built by hand, is no level's own gate (no `levelId`).
  it('completion inputs survive workflow history and name accepted work for system validation and closure', async () => {
    const validation = gate('code-review', 'developer', ['code_review_l2', 'local_verification']);
    validation.config.completionInput = {
      level: 'developer',
      aggregate: false,
      consumers: ['local_verification'],
    };
    validation.config.completionPolicy = WORK_COMPLETION;
    const closer = row('close', 'phase_closer');
    closer.config.completionInput = { level: 'developer', aggregate: false };
    closer.config.completionPolicy = WORK_COMPLETION;
    const input = levelled(
      inputWith(
        renumbered([row(`opening-${PLAN}`, PLAN), IMPLEMENTATION]),
        renumbered([row('work', 'developer'), validation, closer]),
      ),
    );
    const world = await doerReviewerWorld(bundle, { input });
    for (const phaseId of world.phases) {
      const developer = authors(world, 'developer').find((call) => call.phaseId === phaseId);
      for (const consumer of ['local_verification', 'phase_closer']) {
        const call = authors(world, consumer).find((candidate) => candidate.phaseId === phaseId);
        expect(call?.reviewed).toEqual({ level: 'developer', recordId: recordIdOf(developer) });
        expect(call?.completionGeneration).toBe(0);
        expect(call?.completionPolicy).toEqual(WORK_COMPLETION);
      }
    }
    expect(finalStatusOf(world)).toMatchObject({ kind: 'terminal', outcome: 'completed' });
  }, 180_000);

  it('C37: final review over two phases — first round, send-back, fix — reads every phase delivery and the fix by id; the phase attestations unchanged', async () => {
    const input = finalReviewNotALevelGate(
      levelled(
        inputWith(
          renumbered([
            row(`opening-${PLAN}`, PLAN),
            IMPLEMENTATION,
            gate('final-review', 'developer', ['local_verification', 'cr_reviewer']),
          ]),
          renumbered([
            row('work', 'developer'),
            gate('code-review', 'developer', ['code_review_l2']),
          ]),
        ),
      ),
    );
    const world = await doerReviewerWorld(bundle, {
      input,
      execute: (call, current) =>
        call.activityType === 'cr_reviewer' && authors(current, 'cr_reviewer').length === 1
          ? approved(call, {
              decision: 'rejected',
              comments: 'phase two misses the retry',
              payload: { verdict: 'revise' },
            })
          : undefined,
    });
    // What holds today: the send-back reached the developer at CR scope; no phase ran again.
    const developers = authors(world, 'developer');
    expect(developers.map((call) => call.phaseId)).toEqual([...world.phases, undefined]);
    expect(developers[2]?.priorComments?.join('\n')).toContain('phase two misses the retry');
    expect(authors(world, 'code_review_l2')).toHaveLength(2);
    const [firstRound, secondRound] = authors(world, 'cr_reviewer');
    expect(authors(world, 'cr_reviewer')).toHaveLength(2);
    const atFirstRound = world.dispatchedOn.get(recordIdOf(firstRound));
    expect(phaseGates(world.states.at(-1))).toEqual(phaseGates(atFirstRound));
    expect(phaseGates(atFirstRound)).toHaveLength(2);
    expect(finalStatusOf(world)).toMatchObject({ kind: 'terminal', outcome: 'completed' });
    const phaseDeliveries = world.phases.map((phaseId) => {
      const work = atFirstRound?.steps[`phase:${phaseId}/work`]?.deliveryRecordRef;
      if (work?.kind !== 'activity_record') throw new Error(`phase ${phaseId} has no delivery`);
      return work.id;
    });
    expect(phaseDeliveries).toEqual(developers.slice(0, 2).map((call) => recordIdOf(call)));
    // Phase 5: each phase's delivery by id on the first round; those and the fix after it.
    expect(developerIds(firstRound)).toEqual(phaseDeliveries);
    expect(developerIds(secondRound)).toEqual([...phaseDeliveries, recordIdOf(developers[2])]);
  }, 180_000);

  it('C38: an approved plan review with an outstanding architect-design escape routes it to its correction', async () => {
    let recorded: EscapedDesignEntry | undefined;
    const world = await doerReviewerWorld(bundle, {
      // Upstream by id (3.3): the escapes come from the evidence read off the approved round's
      // reviewer records, not from a bundle captured before the review.
      input: levelled(),
      // The first plan round's evidence read finds the escape the design review recorded.
      escapesAt: (capture, current) => {
        if (capture !== 0) return;
        const review = authors(current, 'design_review_l2')[0];
        recorded = {
          reviewRecordId: recordIdOf(review),
          entry: {
            source: 'reviewer',
            reviewer: 'design_review_l2',
            producer: DESIGN,
            obligationId: `${DESIGN}#1`,
            ledgerDigest: 'e'.repeat(64),
            deliveryRecordId: recordIdOf(authors(current, DESIGN)[0]),
            reason: 'The retry budget is never bounded.',
            toHold: 'Bound it in `claim:k1`.',
            anchor: 'overview',
            findingId: 'e1',
            target: 'overview retries',
          },
        };
        return [recorded];
      },
    });
    const [first, corrected] = authors(world, DESIGN);
    expect(corrected?.designCorrection?.base.recordId).toBe(recordIdOf(first));
    expect(corrected?.failedList).toEqual([
      { ...recorded?.entry, deliveryRecordId: recordIdOf(first), ledgerDigest: 'b'.repeat(64) },
    ]);
    // No reviewer found it again: every round approved.
    expect(
      world.states.every((state) =>
        Object.values(state.gates).every((entry) =>
          Object.values(entry.decisions).every((decision) => decision.verdict !== 'rejected'),
        ),
      ),
    ).toBe(true);
    expect(world.states.at(-1)?.designCorrection?.progress?.[`cr/opening-${DESIGN}`]).toMatchObject(
      { stage: 'resolved', deliveryRef: { id: recordIdOf(corrected) } },
    );
    // The plan is reviewed again on the corrected design before any phase runs.
    expect(reviewed(authors(world, PLAN_REVIEW).at(-1))).toMatchObject({
      [DESIGN]: recordIdOf(corrected),
    });
    expect(world.calls.findIndex((call) => call.activityType === 'developer')).toBeGreaterThan(
      world.calls.findLastIndex((call) => call.activityType === PLAN_REVIEW),
    );
    expect(finalStatusOf(world)).toMatchObject({ kind: 'terminal', outcome: 'completed' });
    // No capture: the first approved plan round read its evidence off its own reviewer's record.
    expect(world.captures).toEqual([]);
    expect(world.evidence[0]).toEqual({
      gateStepKey: PLAN_GATE,
      cycle: 1,
      reviewRecordIds: [recordIdOf(authors(world, PLAN_REVIEW)[0])],
    });
  }, 180_000);
});
