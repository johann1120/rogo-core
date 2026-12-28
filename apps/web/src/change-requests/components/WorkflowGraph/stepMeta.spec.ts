// Titles, node ids and the intake stage group — shared by the graph and the
// rail. The file's own header says why: an id that disagrees between the two
// views silently breaks selection, so the id builders are pinned here.

import { describe, expect, it } from 'vitest';

import {
  activityStep,
  branchStep,
  childStep,
  definition,
  gateStep,
  panelConsolidator,
  panelMember,
  phase,
  record,
  snapshot,
  ticket,
} from '../../../shared/lib/__fixtures__/snapshot';
import {
  CODE_REVIEW,
  DEVELOPER,
  fixingReview,
  handoffReview,
  independentApproval,
  publishedFix,
} from '../cr-detail/review/__fixtures__/developerReviewAndFix';
import { deriveStepStatus } from '../WorkflowDiagram/deriveStepStatus';
import {
  ASSESSMENT_STAGES,
  aggregateAssessmentState,
  assessmentGroupId,
  assessmentStageNodeId,
  crStepState,
  deriveAssessmentStages,
  durationFor,
  gateReviewerNodeId,
  isQueuedForPreview,
  isRequestIntakeStep,
  isRunning,
  latestRecordFor,
  nodeHoldsSelection,
  panelConsolidatorNodeId,
  panelGroupsFor,
  panelMemberNodeId,
  panelOwnerNodeId,
  phaseGroupId,
  phaseIdOfNode,
  phaseStepNodeId,
  previewWaitOfActivity,
  primaryActivityType,
  ranActivityTypes,
  renderableSteps,
  snapshotHasRunning,
  stepSubtitle,
  stepTitle,
  summaryFor,
  waitingTypes,
} from './stepMeta';

const intakeStep = childStep({ config: { workflowKind: 'request_intake' } });

describe('stepTitle', () => {
  it('uses the activity type for an activity step', () => {
    expect(stepTitle(activityStep())).toBe('design');
    // the roster's display name wins over the slug
    expect(stepTitle(activityStep(), new Map([['design', 'Solution Design']]))).toBe(
      'Solution Design',
    );
  });

  it('prefers the authored gate label, falling back to the validators', () => {
    // no roster → the slug is humanized, never printed raw
    expect(stepTitle(gateStep())).toBe('design review');
    expect(stepTitle(gateStep({ config: { ...gateStep().config, label: 'Design gate' } }))).toBe(
      'Design gate',
    );
  });

  it('names the two child kinds apart', () => {
    expect(stepTitle(childStep())).toBe('phases');
    expect(stepTitle(intakeStep)).toBe('request intake');
  });
});

describe('stepSubtitle', () => {
  it('names the flow the gate runs, else a gate cycle', () => {
    const { config } = gateStep();
    expect(stepSubtitle(gateStep())).toBe('gate cycle');
    expect(
      stepSubtitle(gateStep({ config: { ...config, doerFlow: { name: 'doer-review-and-do' } } })),
    ).toBe('review and fix');
    expect(stepSubtitle(childStep())).toBe('child workflow');
  });
});

describe('primaryActivityType', () => {
  it('selects the validator for a gate, not the producer', () => {
    // The producer has its own node; selecting it from the gate was the bug.
    expect(primaryActivityType(gateStep())).toBe('design_review');
  });

  it('is the activity type for an activity and nothing for a child', () => {
    expect(primaryActivityType(activityStep())).toBe('design');
    expect(primaryActivityType(childStep())).toBeNull();
  });

  it('picks the validator that actually ran, not always the first', () => {
    // A gate can run any one of several assurance levels
    // (`validators_by_level`, resolved at runtime); the static definition
    // alone cannot say which. code_review_l1 never ran here — code_review_l2
    // did — so the click target must be l2, or its card reads "not started"
    // while the step chain shows it done.
    const step = gateStep({
      config: {
        producerActivityType: 'developer',
        validatorActivityTypes: ['code_review_l1', 'code_review_l2', 'code_review_l3'],
        maxCycles: 3,
        approvalPolicy: 'all',
        onBlock: 'notify_human',
      },
    });
    const ran = ranActivityTypes([record({ activityType: 'code_review_l2' })]);
    expect(primaryActivityType(step, ran)).toBe('code_review_l2');
  });

  it('falls back to the first validator when none has run yet', () => {
    const step = gateStep({
      config: {
        producerActivityType: 'developer',
        validatorActivityTypes: ['code_review_l1', 'code_review_l2'],
        maxCycles: 3,
        approvalPolicy: 'all',
        onBlock: 'notify_human',
      },
    });
    expect(primaryActivityType(step, ranActivityTypes([]))).toBe('code_review_l1');
    expect(primaryActivityType(step)).toBe('code_review_l1');
  });
});

describe('ranActivityTypes', () => {
  it('is the set of activity types with at least one record', () => {
    const ran = ranActivityTypes([
      record({ activityType: 'design_review_cost' }),
      record({ activityType: 'design_review_cost' }),
      record({ activityType: 'design_review_l2' }),
    ]);
    expect(ran).toEqual(new Set(['design_review_cost', 'design_review_l2']));
  });
});

describe('node ids', () => {
  it('nests the step id inside its group id', () => {
    expect(phaseGroupId('p1')).toBe('phase-p1');
    expect(phaseStepNodeId('p1', 's2')).toBe('phase-p1-s2');
    expect(assessmentGroupId('s1')).toBe('assessment-s1');
    expect(assessmentStageNodeId('s1', 'facts')).toBe('assessment-s1-facts');
  });

  it('gives every stage a distinct node id', () => {
    const ids = ASSESSMENT_STAGES.map((s) => assessmentStageNodeId('s1', s.key));
    expect(new Set(ids).size).toBe(ASSESSMENT_STAGES.length);
  });
});

describe('waitingTypes', () => {
  it('scopes tickets to their phase', () => {
    const tickets = [ticket(), ticket({ id: 't2', phaseId: 'p1', activityType: 'design' })];
    expect([...waitingTypes(tickets, null)]).toEqual(['request_intake']);
    expect([...waitingTypes(tickets, 'p1')]).toEqual(['design']);
    expect([...waitingTypes(tickets, 'p2')]).toEqual([]);
  });
});

describe('isRequestIntakeStep', () => {
  it('is true only for the intake child', () => {
    expect(isRequestIntakeStep(intakeStep)).toBe(true);
    expect(isRequestIntakeStep(childStep())).toBe(false);
    expect(isRequestIntakeStep(activityStep())).toBe(false);
  });
});

const intakeRecord = (over?: Record<string, unknown>) =>
  record({ activityType: 'request_intake', outputData: over ?? null });

describe('deriveAssessmentStages', () => {
  it('is all pending before the activity runs', () => {
    const stages = deriveAssessmentStages([], []);
    expect(stages).toEqual({
      facts: 'pending',
      conversation: 'pending',
      confirm: 'pending',
      persist: 'pending',
    });
  });

  it('marks facts done and the conversation active once the record exists', () => {
    const stages = deriveAssessmentStages([intakeRecord()], []);
    expect(stages.facts).toBe('success');
    expect(stages.conversation).toBe('active');
  });

  it('waits on the conversation while the ticket is open', () => {
    expect(deriveAssessmentStages([intakeRecord()], [ticket()]).conversation).toBe('waiting');
  });

  it('moves the wait to confirm once a draft is submitted', () => {
    const stages = deriveAssessmentStages([intakeRecord({ submitted: {} })], [ticket()]);
    expect(stages.conversation).toBe('success');
    expect(stages.confirm).toBe('waiting');
    expect(stages.persist).toBe('pending');
  });

  it('completes every stage once persisted', () => {
    const stages = deriveAssessmentStages([intakeRecord({ shape: 'assessment' })], []);
    expect(Object.values(stages).every((v) => v === 'success')).toBe(true);
  });

  it('CR-10-shaped: a rejected intake deliverable reads invalid even while its ticket is still open', () => {
    const rejected = intakeRecord({
      deliverable: { state: 'invalid', reasons: ['missing a required field'] },
    });
    expect(deriveAssessmentStages([rejected], [ticket()]).conversation).toBe('invalid');
  });
});

const all = (state: string) =>
  Object.fromEntries(ASSESSMENT_STAGES.map((s) => [s.key, state])) as Parameters<
    typeof aggregateAssessmentState
  >[0];

describe('aggregateAssessmentState', () => {
  it('succeeds only when every stage did', () => {
    expect(aggregateAssessmentState(all('success'))).toBe('success');
    expect(aggregateAssessmentState(all('pending'))).toBe('pending');
  });

  it('ranks invalid above waiting — a rejected stage outranks a stale wait elsewhere', () => {
    expect(aggregateAssessmentState({ ...all('waiting'), conversation: 'invalid' })).toBe(
      'invalid',
    );
  });

  it('ranks waiting above active, and any progress reads as active', () => {
    expect(aggregateAssessmentState({ ...all('active'), confirm: 'waiting' })).toBe('waiting');
    expect(aggregateAssessmentState({ ...all('pending'), facts: 'active' })).toBe('active');
    expect(aggregateAssessmentState({ ...all('pending'), facts: 'success' })).toBe('active');
    expect(aggregateAssessmentState({ ...all('pending'), facts: 'failed' })).toBe('failed');
  });
});

describe('latestRecordFor', () => {
  it('is nothing without an activity type or a record', () => {
    expect(latestRecordFor(null, [record()])).toBeUndefined();
    expect(latestRecordFor('design', [])).toBeUndefined();
    expect(latestRecordFor('design', [record({ activityType: 'developer' })])).toBeUndefined();
  });

  it('picks the last record of that type — a redo shows the latest cycle', () => {
    const rows = [
      record({ id: 'a' }),
      record({ id: 'b', activityType: 'developer' }),
      record({ id: 'c' }),
    ];
    expect(latestRecordFor('design', rows)?.id).toBe('c');
    expect(latestRecordFor('developer', rows)?.id).toBe('b');
  });
});

describe('isRunning', () => {
  it('is true only for a started, unfinished record', () => {
    expect(isRunning(record({ completedAt: null }))).toBe(true);
    expect(isRunning(record())).toBe(false);
    expect(isRunning(record({ startedAt: null, completedAt: null }))).toBe(false);
  });

  it('reads a node whose record is absent as not running', () => {
    expect(isRunning({})).toBe(false);
    expect(isRunning({ startedAt: undefined, completedAt: undefined })).toBe(false);
  });
});

describe('snapshotHasRunning', () => {
  it('is false when every record has finished', () => {
    expect(snapshotHasRunning(snapshot())).toBe(false);
    expect(
      snapshotHasRunning(
        snapshot({
          crActivityRecords: [record()],
          phases: [{ phase: phase(), activityRecords: [record({ id: 'p' })] }],
        }),
      ),
    ).toBe(false);
  });

  it('ticks only while the checkpoint has a running step', () => {
    const s = snapshot({ workflowDefinition: definition([activityStep()]) });
    s.projection.state.lifecycle = { kind: 'active' };
    Object.assign(s.projection.state.steps, {
      'cr/step-1': {
        stepIndex: 0,
        kind: 'activity',
        statusOnEntry: 'design',
        activityType: 'design',
        status: 'running',
        cycle: 1,
        recordIds: [],
      },
    });
    expect(snapshotHasRunning(s)).toBe(true);
    s.projection.state.control.paused = true;
    expect(snapshotHasRunning(s)).toBe(false);
    s.projection.state.control.paused = false;
    Object.values(s.projection.state.steps).forEach((step) => {
      step.status = 'success';
    });
    s.crActivityRecords.push(record({ completedAt: null, status: 'in_progress' }));
    expect(snapshotHasRunning(s)).toBe(false);
  });
});

describe('durationFor / summaryFor', () => {
  it('say nothing without an activity type or a record', () => {
    expect(durationFor(null, [], null)).toBeUndefined();
    expect(durationFor('design', [], null)).toBeUndefined();
    expect(summaryFor(null, [])).toBeUndefined();
    expect(summaryFor('design', [])).toBeUndefined();
  });

  it('read the latest record', () => {
    const rows = [
      record({ id: 'a', completedAt: '2026-01-01T00:00:05Z', outputData: { summary: 'first' } }),
      record({ id: 'b', completedAt: '2026-01-01T00:02:00Z', outputData: { summary: 'latest' } }),
    ];
    expect(durationFor('design', rows, null)).toBe('2m');
    expect(summaryFor('design', rows)).toBe('latest');
  });

  it('ticks a running step against the clock it is handed', () => {
    const rows = [record({ completedAt: null })];
    expect(durationFor('design', rows, null)).toBeUndefined();
    expect(durationFor('design', rows, Date.parse('2026-01-01T00:00:09Z'))).toBe('9s');
    expect(durationFor('design', rows, Date.parse('2026-01-01T00:00:10Z'))).toBe('10s');
  });

  it('treat an empty or non-string summary as absent', () => {
    expect(summaryFor('design', [record({ outputData: { summary: '' } })])).toBeUndefined();
    expect(summaryFor('design', [record({ outputData: { summary: 42 } })])).toBeUndefined();
  });
});

describe('renderableSteps', () => {
  it('drops branch steps — flow control is not work', () => {
    const steps = [activityStep(), branchStep(), gateStep()];
    expect(renderableSteps(steps).map((s) => s.kind)).toEqual(['activity', 'gate_cycle']);
  });
});

// `preview_deploy` in line for a preview slot (_plans/rogo-preview-cap-and-build.md,
// 4.5): the one helper the rail, the graph and the plan strip read says `queued`.
describe('crStepState — queued for a preview slot', () => {
  const deploy = activityStep({ id: 's9', stepIndex: 9, activityType: 'preview_deploy' });
  const wait = {
    holders: [{ changeRequestId: 'cr-12', repositoryName: 'rogo-mvp', number: 12 }],
    max: 1,
    since: '2026-10-14T09:00:00Z',
  };

  it('is queued while the snapshot carries a wait', () => {
    expect(
      crStepState(
        deploy,
        snapshot({ workflowDefinition: definition([deploy]), previewWait: wait }),
      ),
    ).toBe('queued');
    expect(
      isQueuedForPreview(
        deploy,
        snapshot({ workflowDefinition: definition([deploy]), previewWait: wait }),
      ),
    ).toBe(true);
  });

  it('outranks an earlier deploy run — a redo is in line again, not done', () => {
    const s = snapshot({
      workflowDefinition: definition([deploy]),
      previewWait: wait,
      crActivityRecords: [record({ activityType: 'preview_deploy', status: 'success' })],
    });
    expect(crStepState(deploy, s)).toBe('queued');
  });

  it('is the ordinary state once the wait is gone (null or absent on the wire)', () => {
    expect(crStepState(deploy, snapshot({ previewWait: null }))).toBe('pending');
    const older = snapshot();
    delete older.previewWait;
    expect(crStepState(deploy, older)).toBe('pending');
  });

  it('only preview_deploy queues — no other step reads the wait', () => {
    const other = activityStep({ activityType: 'cr_closer' });
    expect(
      crStepState(other, snapshot({ workflowDefinition: definition([other]), previewWait: wait })),
    ).toBe('pending');
    expect(
      previewWaitOfActivity(
        'cr_closer',
        snapshot({ workflowDefinition: definition([deploy]), previewWait: wait }),
      ),
    ).toBeNull();
    expect(
      previewWaitOfActivity(
        'preview_deploy',
        snapshot({ workflowDefinition: definition([deploy]), previewWait: wait }),
      ),
    ).toEqual(wait);
  });
});

// in-session-doer-validation 11.2 — a panel step's members and consolidator,
// as both views list them. The step's own node and state are unchanged: the
// group hangs off it, it adds no step.
function reviewed(verdict: string) {
  return { outputData: { contractId: 'design_review@1', payload: { verdict } } };
}

describe('panelGroupsFor', () => {
  it('lists an activity panel: members by key, family and verdict, then the consolidator', () => {
    const step = activityStep({ id: 's3', activityType: 'design_review' });
    const m2 = panelMember('m2', 1, reviewed('revise'));
    const m1 = panelMember('m1', 1, reviewed('approve'));
    const consolidator = panelConsolidator([m1, m2], 1, reviewed('revise'));
    const [group, ...rest] = panelGroupsFor(step, 's3', [m2, m1, consolidator], new Map());
    expect(rest).toEqual([]);
    expect(group?.ownerNodeId).toBe('s3');
    expect(group?.shape).toBe('2 + 1');
    expect(group?.members.map((m) => [m.key, m.family, m.verdict])).toEqual([
      ['m1', 'anthropic', 'approve'],
      ['m2', 'openai', 'revise'],
    ]);
    expect(group?.members[0]?.selection).toEqual({
      activityType: 'design_review',
      phaseId: null,
      memberRecordId: m1.id,
    });
    expect(group?.members[0]?.nodeId).toBe(panelMemberNodeId('s3', m1.id));
    expect(group?.consolidator?.verdict).toBe('revise');
    expect(group?.consolidator?.nodeId).toBe(panelConsolidatorNodeId('s3'));
    expect(group?.pendingNote).toBeNull();
  });

  it('is empty for a step no panel ran', () => {
    const step = activityStep({ id: 's3', activityType: 'design_review' });
    expect(panelGroupsFor(step, 's3', [record({ activityType: 'design_review' })])).toEqual([]);
    expect(panelGroupsFor(childStep(), 'step-child', [panelMember('m1', 1)])).toEqual([]);
  });

  it('still lists the members of a panel with no consolidator yet, and says why', () => {
    const step = activityStep({ id: 's3', activityType: 'design_review' });
    const running = { status: 'in_progress', completedAt: null } as const;
    const [group] = panelGroupsFor(step, 's3', [
      panelMember('m1', 1, running),
      panelMember('m2', 1),
    ]);
    expect(group?.members.map((m) => m.key)).toEqual(['m1', 'm2']);
    expect(group?.members.map((m) => m.state)).toEqual(['active', 'success']);
    expect(group?.consolidator).toBeNull();
    expect(group?.pendingNote).toBe('runs once every member has delivered');

    const [stopped] = panelGroupsFor(step, 's3', [
      panelMember('m1', 1, { status: 'failed' }),
      panelMember('m2', 1),
    ]);
    expect(stopped?.pendingNote).toBe('did not run: a member did not deliver');
  });

  it("lists the latest round's members, the one the step's state is read from", () => {
    const step = activityStep({ id: 's3', activityType: 'design_review' });
    const r1 = [panelMember('m1', 1), panelMember('m2', 1)];
    const r2 = [
      panelMember('m1', 2, reviewed('approve')),
      panelMember('m2', 2, reviewed('approve')),
    ];
    const rows = [...r1, panelConsolidator(r1, 1), ...r2, panelConsolidator(r2, 2)];
    const [group] = panelGroupsFor(step, 's3', rows);
    expect(group?.members.map((m) => m.selection.memberRecordId)).toEqual(r2.map((m) => m.id));
  });

  it("hangs a gate's panel off the gate's node, or off its reviewer's when it lists reviewers", () => {
    const m1 = panelMember('m1', 1, { activityType: 'design_review' });
    const m2 = panelMember('m2', 1, { activityType: 'design_review' });
    const rows = [m1, m2, panelConsolidator([m1, m2], 1)];
    const single = gateStep({ id: 'g' });
    expect(panelGroupsFor(single, 'g', rows).map((g) => g.ownerNodeId)).toEqual(['g']);
    const many = gateStep({
      id: 'g',
      config: { ...gateStep().config, validatorActivityTypes: ['design_review', 'security'] },
    });
    expect(panelGroupsFor(many, 'g', rows).map((g) => g.ownerNodeId)).toEqual([
      gateReviewerNodeId('g', 'design_review'),
    ]);
  });

  it("leaves the step's state the consolidator's, whatever a member delivered", () => {
    const step = activityStep({ id: 's3', activityType: 'design_review' });
    const m1 = panelMember('m1', 1, { status: 'failed' });
    const m2 = panelMember('m2', 1);
    const consolidator = panelConsolidator([m1, m2], 1, reviewed('approve'));
    expect(deriveStepStatus(step, [m1, m2, consolidator], [])).toBe('success');
    expect(panelGroupsFor(step, 's3', [m1, m2, consolidator])[0]?.members[0]?.state).toBe('failed');
  });
});

describe('panel row node ids', () => {
  it('hang off their owner, and keep its phase', () => {
    const owner = phaseStepNodeId('p1', 's3');
    const member = panelMemberNodeId(owner, 'rec-9');
    expect(panelOwnerNodeId(member)).toBe(owner);
    expect(panelOwnerNodeId(panelConsolidatorNodeId(owner))).toBe(owner);
    expect(panelOwnerNodeId(owner)).toBe(owner);
    expect(phaseIdOfNode(member, ['p1', 'p2'])).toBe('p1');
  });

  it("a node holds the selection of a panel row under it, or under its gate's reviewer", () => {
    const member = panelMemberNodeId(gateReviewerNodeId('g', 'design_review_l3'), 'rec-9');
    expect(nodeHoldsSelection('g', member)).toBe(true);
    expect(nodeHoldsSelection('g', panelMemberNodeId('g', 'rec-9'))).toBe(true);
    expect(nodeHoldsSelection('g', 'g')).toBe(true);
    expect(nodeHoldsSelection('g', null)).toBe(false);
    expect(nodeHoldsSelection('g', 'g2')).toBe(false);
    // A reviewer row itself is not a panel row: the gate node is not lit by it.
    expect(nodeHoldsSelection('g', gateReviewerNodeId('g', 'design_review_l3'))).toBe(false);
    expect(nodeHoldsSelection('s3', panelMemberNodeId('g', 'rec-9'))).toBe(false);
  });
});

describe('a review and its fix on the graph', () => {
  it.each([
    ['a fix', CODE_REVIEW, fixingReview(), 'Corrected by the reviewer'],
    ['a published fix', DEVELOPER, publishedFix(), 'Reviewer revision'],
    ['an independent approval', CODE_REVIEW, independentApproval(), 'approve'],
    ['a handoff verdict', CODE_REVIEW, handoffReview(), 'revise'],
  ])('the node says %s', (_name, activityType, row, summary) => {
    expect(summaryFor(activityType, [row])).toBe(summary);
  });

  it('a panel run that fixed the work says so where it shows a verdict', () => {
    const step = activityStep({ id: 'p2', activityType: CODE_REVIEW });
    const member = panelMember('m1', 1, { activityType: CODE_REVIEW });
    const consolidator = panelConsolidator([member], 1, { activityType: CODE_REVIEW });
    const [group] = panelGroupsFor(step, 'p2', [
      member,
      { ...fixingReview({ id: consolidator.id }), inputData: consolidator.inputData },
    ]);
    expect(group?.consolidator?.verdict).toBe('corrected by the reviewer');
  });
});
