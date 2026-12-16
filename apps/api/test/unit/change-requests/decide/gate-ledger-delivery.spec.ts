// The ledger's delivery and plan (_plans/jev/jev-pilots-implementation.md 5.1, 5.5): the
// producer's current delivery read per gate kind — the design and plan gates' payload and
// documents, the phase gate's payload, uncommitted files and cited diffs — through the trail of
// rounds 1..N, so a folder left from an earlier run of the gate is none; a reviewer's plan from
// round 2 (never the producer's, never round 1); the subjects; the questions as sent.

import { beforeAll, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../../src/change-requests/core/activities/index.js';
import {
  deliveryOf,
  deliveryState,
  NO_READS,
} from '../../../../src/change-requests/core/decide/gate-ledger/delivery.js';
import {
  ledgerPlan,
  ledgerPlanFromTrail,
  ledgerSubjects,
} from '../../../../src/change-requests/core/decide/gate-ledger/ledger.js';
import {
  ADDRESSED,
  addressedQuestion,
  itemState,
} from '../../../../src/change-requests/core/decide/gate-ledger/questions.js';
import {
  ledgerGateOf,
  ledgerSubject,
} from '../../../../src/change-requests/core/decide/gate-ledger/subject.js';
import { questionProblems } from '../../../../src/change-requests/core/decide/types.js';
import {
  type GatePosition,
  gatePositionOf,
} from '../../../../src/change-requests/core/gate-history/gate.js';
import { buildGateTrail } from '../../../../src/change-requests/core/gate-history/trail.js';
import {
  codeReview,
  DESIGN_GATE,
  DESIGN_OPENING,
  design,
  designReview,
  developer,
  file,
  foldersOf,
  must,
  PHASE_GATE,
  PHASE_OPENING,
  PLAN_GATE,
  PLAN_OPENING,
  planReview,
  resultJson,
  shaAt,
} from '../../../_helpers/gate-trail.js';

beforeAll(() => {
  registerActivityContracts();
});

function position(stepKey: string, activityType: string): GatePosition {
  const p = gatePositionOf(stepKey, activityType);
  if (p === null) throw new Error(`no position for ${stepKey}`);
  return p;
}

const DESIGN_REVIEWER_2 = position(`${DESIGN_GATE}--design_review_l2/cycle-2`, 'design_review_l2');

const REVISE = designReview('revise', [
  { id: 'c1', sectionId: 'design#approach', comment: ['Name the bound.'], kind: 'must_fix' },
]);

const DESIGN_TRAIL = [
  file(
    DESIGN_OPENING,
    1,
    'result.json',
    resultJson(design(['Retry with backoff.'], 'Sender')),
    100,
  ),
  file(`${DESIGN_GATE}--design_review_l2`, 1, 'result.json', resultJson(REVISE), 110),
  file(
    `${DESIGN_GATE}--design_review_ops`,
    1,
    'result.json',
    resultJson(designReview('approve')),
    111,
  ),
  file(
    `${DESIGN_GATE}--solution_architect`,
    2,
    'result.json',
    resultJson(design(['Retry at most three times.'], 'Sender')),
    120,
  ),
];

describe('the delivery', () => {
  it('a design gate: the revise turn of the round in flight, its commit its identity', () => {
    const plan = ledgerPlan(DESIGN_REVIEWER_2, foldersOf(DESIGN_TRAIL));
    expect(plan?.round).toBe(2);
    expect(plan?.gate).toEqual({ stepIndex: 3, policy: 'all' });
    expect(plan?.delivery.commit).toBe(shaAt(120));
    expect(plan?.delivery.entry.activityType).toBe('solution_architect');
    expect(plan?.items.map((i) => i.text)).toEqual(['Name the bound.']);

    const state = deliveryState(DESIGN_REVIEWER_2, must(plan).delivery, {
      ...NO_READS,
      docsNow: { sinceCycle: 1, documents: [{ path: 'design/design.md', changed: true }] },
    });
    expect(Object.keys(state)).toEqual(['gate', 'delivery', 'delivery_documents']);
    expect(state['gate']).toBe(
      'Design review, cycle 2: solution_architect revised its work after the reviewers of the ' +
        'earlier cycles rejected it, and its reviewers are reviewing the revision now.',
    );
    expect(state['delivery']).toContain(
      'What solution_architect delivered for cycle 2:\n{"depth":"minimal"',
    );
    expect(state['delivery']).toContain('Retry at most three times.');
    expect(state['delivery_documents']).toContain('changed    design/design.md');
  });

  it('a plan gate: the planner’s revised plan', () => {
    const reviewer = position(`${PLAN_GATE}--plan_review_l2/cycle-2`, 'plan_review_l2');
    const plan = ledgerPlan(
      reviewer,
      foldersOf([
        file(PLAN_OPENING, 1, 'result.json', '{"phases":[]}', 100),
        file(
          `${PLAN_GATE}--plan_review_l2`,
          1,
          'result.json',
          resultJson(
            planReview('revise', [{ id: 'p1', phaseId: 'P1', comment: ['Split phase one.'] }]),
          ),
          110,
        ),
        file(`${PLAN_GATE}--release_planner`, 2, 'result.json', '{"phases":[1,2]}', 120),
      ]),
    );
    expect(plan?.gate).toEqual({ stepIndex: 7, policy: 'all' });
    expect(plan?.items.map((i) => [i.at, i.text])).toEqual([['P1', 'Split phase one.']]);
    expect(deliveryState(reviewer, must(plan).delivery, NO_READS)['delivery']).toContain(
      '{"phases":[1,2]}',
    );
  });

  it('a phase gate: the developer’s revise turn, its uncommitted files and the cited diffs', () => {
    const reviewer = position(`${PHASE_GATE}--code_review_l2/cycle-2`, 'code_review_l2');
    const plan = ledgerPlan(
      reviewer,
      foldersOf([
        file(
          PHASE_OPENING,
          1,
          'result.json',
          resultJson(developer(['Bounded it.'], [['src/retry.ts', false]])),
          100,
        ),
        file(`${PHASE_GATE}--local_verification`, 1, 'result.md', 'RESULT: passed\n', 105),
        file(
          `${PHASE_GATE}--code_review_l2`,
          1,
          'result.json',
          resultJson(
            codeReview('revise', [
              {
                id: 'f1',
                file: 'src/retry.ts',
                line: 14,
                finding: ['Stop at `i < max`.'],
                severity: 'blocking',
              },
            ]),
          ),
          110,
        ),
        file(
          `${PHASE_GATE}--developer`,
          2,
          'result.json',
          resultJson(developer(['Stopped at three.'], [['src/retry.ts', false]])),
          120,
        ),
        // This round's verification, delivered before the reviewer: no part of the delivery.
        file(`${PHASE_GATE}--local_verification`, 2, 'result.md', 'RESULT: passed\n', 130),
      ]),
    );
    expect(plan?.gate).toEqual({ stepIndex: 2, policy: 'all' });
    expect(plan?.items.map((i) => [i.at, i.file])).toEqual([['src/retry.ts:14', 'src/retry.ts']]);
    const state = deliveryState(reviewer, must(plan).delivery, {
      docsNow: null,
      now: {
        files: [{ path: 'src/retry.ts', op: 'M', additions: 4, deletions: 2 }],
        agentEditedRecords: [],
      },
      diffs: [{ path: 'src/retry.ts', diff: '-  i <= max\n+  i < max' }],
    });
    expect(Object.keys(state)).toEqual(['gate', 'delivery', 'delivery_changes']);
    expect(state['delivery']).toContain('Stopped at three.');
    expect(state['delivery_changes']).toBe(
      '### Now — uncommitted in this phase (from git, not from any report)\n' +
        '  M src/retry.ts  +4 −2\n\n' +
        '### Diff now: src/retry.ts\n-  i <= max\n+  i < max',
    );
  });

  it('a cited diff is cut to its share', () => {
    const plan = ledgerPlan(DESIGN_REVIEWER_2, foldersOf(DESIGN_TRAIL));
    const state = deliveryState(DESIGN_REVIEWER_2, must(plan).delivery, {
      ...NO_READS,
      diffs: [{ path: 'src/a.ts', diff: 'x'.repeat(10_000) }],
    });
    expect(state['delivery_changes']?.length).toBeLessThan(4100);
    expect(state['delivery_changes']).toContain('characters cut');
  });

  it('no delivery: not delivered yet, older than the round it would answer, or never committed', () => {
    // The round's revise turn has not delivered: the reviewer is not running yet, or the folder
    // is gone — nothing to judge.
    expect(ledgerPlan(DESIGN_REVIEWER_2, foldersOf(DESIGN_TRAIL.slice(0, 3)))).toBeNull();
    // A revise turn dated before round 1's reviews is left over from an earlier run of the gate.
    const stale = [...DESIGN_TRAIL.slice(0, 3), { ...must(DESIGN_TRAIL[3]), at: 50 }];
    expect(ledgerPlan(DESIGN_REVIEWER_2, foldersOf(stale))).toBeNull();
    // Never committed: no identity.
    const trail = buildGateTrail(
      { ...DESIGN_REVIEWER_2, cycle: 3 },
      foldersOf([...DESIGN_TRAIL.slice(0, 3), { ...must(DESIGN_TRAIL[3]), at: null }]),
    );
    expect(deliveryOf(trail, 2)).toBeNull();
  });

  it('only a reviewer from round 2 on; nothing to ask without an earlier rejection', () => {
    const folders = foldersOf(DESIGN_TRAIL);
    expect(
      ledgerPlan(position(`${DESIGN_GATE}--design_review_l2/cycle-1`, 'design_review_l2'), folders),
    ).toBeNull();
    expect(
      ledgerPlan(
        position(`${DESIGN_GATE}--solution_architect/cycle-2`, 'solution_architect'),
        folders,
      ),
    ).toBeNull();
    const approvedOnly = DESIGN_TRAIL.filter((f) => !f.rel.includes('design_review_l2'));
    expect(ledgerPlan(DESIGN_REVIEWER_2, foldersOf(approvedOnly))).toBeNull();
    const trail = buildGateTrail({ ...DESIGN_REVIEWER_2, cycle: 3 }, foldersOf(DESIGN_TRAIL));
    expect(ledgerPlanFromTrail(DESIGN_REVIEWER_2, trail, 1)).toBeNull();
  });
});

import { gateDefinitionFixture } from '../../../_helpers/gate-definition-fixture.js';

describe('subjects and questions', () => {
  it('keeps the recorded subject index and approval policy after a table change', async () => {
    const definition = await gateDefinitionFixture();
    const gate = definition.cr.steps.find((step) => step.id === 'default-cr-3');
    if (gate?.kind !== 'gate_cycle') throw new Error('missing gate');
    gate.id = 'recorded-review';
    gate.stepIndex = 41;
    gate.config.approvalPolicy = 'majority';
    const frozen = must(
      gatePositionOf('recorded-review--design_review_l2/cycle-2', 'design_review_l2', definition),
    );
    expect(ledgerGateOf(frozen)).toEqual({ stepIndex: 41, policy: 'majority' });
  });

  it('one subject per (item, delivery): change request, gate step, phase, round, commit, key', () => {
    const plan = must(ledgerPlan(DESIGN_REVIEWER_2, foldersOf(DESIGN_TRAIL)));
    const [only] = ledgerSubjects({ changeRequestId: 'cr-7', phaseId: null }, plan);
    expect(only?.subject).toEqual({
      kind: 'ledger',
      key: `cr-7:3:cr:2:${shaAt(120).slice(0, 12)}:${must(plan.items[0]).key}`,
    });
    expect(
      ledgerSubject(
        {
          changeRequestId: 'cr-7',
          gateStepIndex: 2,
          phaseId: 'ph-1',
          round: 3,
          commit: 'abcdef1234567890',
        },
        'k',
      ).key,
    ).toBe('cr-7:2:ph-1:3:abcdef123456:k');
    expect(
      ledgerGateOf(position(`${PHASE_GATE}--code_review_l2/cycle-2`, 'code_review_l2')),
    ).toEqual({
      stepIndex: 2,
      policy: 'all',
    });
  });

  it('the Noul names its item’s own fields, and is valid as sent', () => {
    const plan = must(ledgerPlan(DESIGN_REVIEWER_2, foldersOf(DESIGN_TRAIL)));
    const item = { ...must(plan.items[0]), evidence: 'condition cond-1: three attempts.' };
    const question = addressedQuestion(item);
    expect(question.id).toBe(ADDRESSED);
    expect(question.instructions).toContain(`\`item_${item.key}\``);
    expect(question.instructions).toContain(`\`evidence_${item.key}\``);
    expect(question.criteria?.no).toContain('not enough evidence is no');
    expect(questionProblems([question])).toEqual([]);
    expect(itemState(item)).toEqual({
      [`item_${item.key}`]:
        '[must_fix] design#approach — Name the bound. (raised by design_review_l2 in cycle 1)',
      [`evidence_${item.key}`]: 'condition cond-1: three attempts.',
    });
    expect(
      itemState({ ...item, weight: null, at: null, evidence: null, raisedIn: [1, 2] }),
    ).toEqual({
      [`item_${item.key}`]: 'Name the bound. (raised by design_review_l2 in cycles 1, 2)',
    });
  });
});
