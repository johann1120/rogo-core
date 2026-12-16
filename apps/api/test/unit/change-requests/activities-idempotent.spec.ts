// architecture-review Phase 5 — "idempotent or bounded".
//
// The system activities run under an unbounded retry policy, so each one
// states its repeat property in its header and proves it here: the activity
// runs TWICE against the fakes and exactly one effect is observed. A new
// system activity copies the header and adds a case below.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getPhaseService } from '../../../src/change-requests/core/ports/PhaseService.port.js';
import { makeCancelOpenTicketsFn } from '../../../src/change-requests/infrastructure/temporal/activities/cancel-open-tickets.js';
import { makeCleanupCrWorktreeFn } from '../../../src/change-requests/infrastructure/temporal/activities/cleanup-cr-worktree.js';
import { makeCrProgressFns } from '../../../src/change-requests/infrastructure/temporal/activities/cr-progress.js';
import { makePublishEventFn } from '../../../src/change-requests/infrastructure/temporal/activities/publish-event.js';
import { makeResolvePanelsFn } from '../../../src/change-requests/infrastructure/temporal/activities/resolve-panels.js';
import { makeSynthesizePhasesFn } from '../../../src/change-requests/infrastructure/temporal/activities/synthesize-phases.js';
import { makeTransitionPhaseStateFn } from '../../../src/change-requests/infrastructure/temporal/activities/transition-phase-state.js';
import type { ChangeRequest } from '../../../src/shared/core/domain/types.js';
import { FakeEventLog } from '../../../src/shared/core/ports/__fakes__/FakeEventLog.js';
import { getGitService } from '../../../src/shared/core/ports/GitService.port.js';
import { workerPortsFromRegistry } from '../../../src/shared/infrastructure/temporal/worker-ports.js';
import { setProjectedControlFixture } from '../../_helpers/cr-state-controls.js';
import { checkpointInput } from '../../_helpers/memory-progress.js';
import { registerReviewsAsNonReviews } from '../../_helpers/reviews-as-non-reviews.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

const CR_ID = '00000000-0000-4000-8000-000000000511';
const CORR = 'corr-idempotent';
const BRANCH = 'feature/cr-511-cr-511';

function seedCr(harness: TestHarness, status: ChangeRequest['status']): void {
  harness.store.changeRequests.set(CR_ID, {
    id: CR_ID,
    repositoryId: TEST_IDS.repositoryId,
    crNumber: 511,
    slug: 'cr-511',
    title: 'idempotent activities',
    description: null,
    status,
    targetBranch: 'develop',
    autoMerge: true,
    featureBranchName: BRANCH,
    worktreePath: '/fake/wt',
    kind: null,
    prUrl: null,
    createdBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    revision: 0,
  });
  setProjectedControlFixture(harness.store, CR_ID, { status });
}

describe('system activities are idempotent (called twice → one effect)', () => {
  let harness: TestHarness;

  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('publishEventFn — same eventId twice → one published event, one archived row', async () => {
    const publish = makePublishEventFn(workerPortsFromRegistry());
    const input = {
      eventId: 'wf-1:7',
      type: 'cr.state.changed' as const,
      correlationId: CORR,
      changeRequestId: CR_ID,
      data: { fromStatus: 'design', toStatus: 'design_review' },
    };

    await publish(input);
    await publish(input);

    const published = harness.store.publishedEvents.filter((e) => e.eventId === 'wf-1:7');
    expect(published).toHaveLength(1);

    // Durable append also deduplicates the workflow identity before transport.
    const log = new FakeEventLog();
    const [event] = published;
    if (!event) throw new Error('missing published event');
    const draft = {
      eventId: input.eventId,
      eventType: event.type,
      changeRequestId: CR_ID,
      correlationId: CORR,
      occurredAt: new Date(event.occurredAt),
      entityType: 'change_request',
      entityId: CR_ID,
      eventData: event.data,
    };
    await log.append(`cr/${CR_ID}`, draft);
    await log.append(`cr/${CR_ID}`, draft);
    expect(await log.read(`cr/${CR_ID}`, 0, 100)).toHaveLength(1);

    // A different id is a different event.
    await publish({ ...input, eventId: 'wf-1:8' });
    expect(harness.store.publishedEvents.filter((e) => e.changeRequestId === CR_ID)).toHaveLength(
      2,
    );
  });

  it('synthesizePhasesFn — twice → same rows, same count; a partial set is completed, not duplicated', async () => {
    seedCr(harness, 'planning');
    const synthesize = makeSynthesizePhasesFn(workerPortsFromRegistry());
    const input = {
      correlationId: CORR,
      changeRequestId: CR_ID,
      producerOutput: { phases: [{ name: 'first' }, { name: 'second' }, { name: 'third' }] },
    };

    const first = await synthesize(input);
    const second = await synthesize(input);

    expect(first.map((p) => p.phaseNumber)).toEqual([1, 2, 3]);
    expect(second).toEqual(first);
    expect(await getPhaseService().findByCrId(CR_ID)).toHaveLength(3);

    // A crash between two creates: phase 2 gone missing, phases 1 and 3 kept.
    const middle = first[1];
    if (!middle) throw new Error('missing phase 2');
    harness.store.implementationPhases.delete(middle.id);
    const repaired = await synthesize(input);
    expect(repaired.map((p) => p.phaseNumber)).toEqual([1, 2, 3]);
    expect(repaired[0]).toEqual(first[0]);
    expect(repaired[2]).toEqual(first[2]);
    expect(repaired[1]?.phaseName).toBe('second');
    expect(await getPhaseService().findByCrId(CR_ID)).toHaveLength(3);
  });

  it('cleanupCrWorktreeFn — twice → worktree gone after the first, second is a no-op', async () => {
    seedCr(harness, 'completed');
    await getGitService().createWorktree(TEST_IDS.repositoryId, CR_ID, BRANCH, 'develop');
    const key = `${TEST_IDS.repositoryId}/${CR_ID}`;
    expect(harness.store.worktrees.has(key)).toBe(true);

    const cleanup = makeCleanupCrWorktreeFn(workerPortsFromRegistry());
    const input = { correlationId: CORR, changeRequestId: CR_ID };

    await cleanup(input);
    expect(harness.store.worktrees.has(key)).toBe(false);
    await expect(cleanup(input)).resolves.toBeUndefined();
    expect(harness.store.worktrees.has(key)).toBe(false);
  });

  it('transitionPhaseStateFn — pending→in_progress twice → second is { changed: false }', async () => {
    seedCr(harness, 'implementation');
    const phase = await getPhaseService().create({
      changeRequestId: CR_ID,
      phaseNumber: 1,
      phaseName: 'only',
    });
    const transition = makeTransitionPhaseStateFn(workerPortsFromRegistry());
    const input = {
      correlationId: CORR,
      phaseId: phase.id,
      expectedFrom: 'pending' as const,
      toStatus: 'in_progress' as const,
    };

    await expect(transition(input)).resolves.toEqual({ changed: true });
    await expect(transition(input)).resolves.toEqual({ changed: false });
    expect((await getPhaseService().findById(phase.id))?.status).toBe('in_progress');
  });

  it('applyCrChangesFn — repeated checkpoint commits once and safely repeats notification', async () => {
    seedCr(harness, 'design');
    const prior = harness.store.crProjections.get(CR_ID);
    const definition = harness.store.crDefinitions.get(CR_ID);
    if (prior === undefined || definition === undefined)
      throw new Error('missing checkpoint fixture');
    const target = definition.cr.steps.find((row) => row.config.statusOnEntry === 'design_review');
    if (target === undefined) throw new Error('missing review step');
    const state = structuredClone(prior.state);
    state.seq += 1;
    state.position = {
      ...state.position,
      crStepKey: `cr/${target.id}`,
      crStepIndex: target.stepIndex,
      activityType: null,
      cycle: 1,
    };
    const step = new Map(Object.entries(state.steps)).get(`cr/${target.id}`);
    if (step === undefined) throw new Error('missing projected review step');
    step.status = 'running';
    step.cycle = 1;
    const progress = makeCrProgressFns(workerPortsFromRegistry());
    const input = checkpointInput(prior.state, state, { correlationId: CORR });
    const first = await progress.applyCrChangesFn(input);
    expect(await progress.applyCrChangesFn(input)).toEqual(first);
    expect(harness.store.crProjections.get(CR_ID)?.state).toEqual(state);
    expect(
      harness.store.eventLog.filter((row) => row.eventType === 'cr.state.changed'),
    ).toHaveLength(1);
    expect(
      harness.store.publishedEvents.filter((event) => event.type === 'cr.state.changed'),
    ).toHaveLength(1);
    expect(harness.store.crStateTransitions).toEqual([]);
    expect(harness.store.changeRequests.get(CR_ID)?.status).toBe('design_review');
    // The committed projection is idempotent; a retried activity may notify refetches again.
    expect(harness.store.changeRequests.get(CR_ID)?.revision).toBe(2);
  });

  it('cancelOpenTicketsFn — twice → the pending ticket is cancelled once, second cancels 0', async () => {
    seedCr(harness, 'blocked');
    const ticketId = '00000000-0000-4000-8000-0000000005aa';
    harness.store.interactiveTickets.set(ticketId, {
      id: ticketId,
      changeRequestId: CR_ID,
      phaseId: null,
      activityType: 'design_review_l1',
      activityRecordId: '00000000-0000-4000-8000-0000000005ab',
      kind: 'human',
      status: 'pending',
      outcome: null,
      comments: null,
      crNumber: 511,
      crSlug: 'cr-511',
      repositoryId: TEST_IDS.repositoryId,
      worktreePath: '/fake/wt',
      branch: BRANCH,
      stepKey: 's3/cycle-1',
      promptSeed: null,
      priorComments: [],
      assigneeUserId: null,
      correlationId: CORR,
      createdAt: new Date(),
      resolvedAt: null,
      resolvedByUserId: null,
    });
    const cancel = makeCancelOpenTicketsFn(workerPortsFromRegistry());
    const input = {
      correlationId: CORR,
      changeRequestId: CR_ID,
      scope: 'all' as const,
      reason: 'superseded by operator redo to step 2',
    };

    await expect(cancel(input)).resolves.toEqual({ cancelled: 1 });
    await expect(cancel(input)).resolves.toEqual({ cancelled: 0 });
    expect(harness.store.interactiveTickets.get(ticketId)?.status).toBe('cancelled');
    expect(harness.store.interactiveTickets.get(ticketId)?.comments).toBe(input.reason);
  });

  it('resolvePanelsFn — twice → the same resolutions, nothing written (read-only)', async () => {
    seedCr(harness, 'design_review');
    // A review resolves single whatever its row carries (obligation-list-review 1.4); the panel
    // path this pins is the dormant machinery's, so the review contracts lose their reviewer
    // capabilities here.
    registerReviewsAsNonReviews();
    // A panel on the global design_review_l2 row: the Null agent consolidates two members.
    const model = harness.store.agents.get('00000000-0000-4000-8000-000000000030');
    if (!model) throw new Error('missing seeded model agent');
    const members = [
      '00000000-0000-4000-8000-0000000005c1',
      '00000000-0000-4000-8000-0000000005c2',
    ];
    for (const [i, id] of members.entries()) {
      harness.store.agents.set(id, {
        ...model,
        id,
        name: `member-${String(i + 1)}`,
        mode: 'headless',
        family: i === 0 ? 'anthropic' : 'openai',
      });
    }
    const row = [...harness.store.activityAgents.values()].find(
      (r) => r.activityType === 'design_review_l2' && r.scopeLevel === 'global',
    );
    if (!row) throw new Error('missing global design_review_l2 row');
    harness.store.activityAgents.set(row.id, { ...row, panelMemberIds: members });
    const before = structuredClone([...harness.store.activityAgents.entries()]);

    const resolve = makeResolvePanelsFn(workerPortsFromRegistry());
    const input = {
      correlationId: CORR,
      changeRequestId: CR_ID,
      activityTypes: ['design_review_l2', 'design_review_l1'],
      level: 2 as const,
    };

    const first = await resolve(input);
    const second = await resolve(input);

    expect(first).toEqual({
      design_review_l2: {
        kind: 'panel',
        panel: {
          assignmentId: row.id,
          consolidatorAgentId: TEST_IDS.nullAgentId,
          members: [
            { key: 'm1', agentId: members[0], family: 'anthropic' },
            { key: 'm2', agentId: members[1], family: 'openai' },
          ],
          reviseBy: 'panel',
        },
      },
      design_review_l1: { kind: 'single' },
    });
    expect(second).toEqual(first);
    expect([...harness.store.activityAgents.entries()]).toEqual(before);
  });
});
