// Why a round happened and what changed since the one before (_plans/activity-view-rework/
// implementation-plan.md 1.3): each stored cause of a round (`openedBy`), what ran in between or
// that nothing could, no why-line where nothing says (the fallback), a round placed afterwards
// flagged as such, a failed attempt and its resume as one round — and the same issue recognised
// across rounds however a reviewer rewords it. Where the snapshot serves the round's checkpoint
// (verified-review-cycle 5.9), the round is read as it: found by its records, its concerns sorted
// by the api's closures, never by their words.

import { describe, expect, it } from 'vitest';

import { gateExhaustion, record } from '@/shared/lib/__fixtures__/snapshot';

import type { CrSnapshot, ReviewAsk, StepRoundNode } from '../../../lib/snapshotTypes';
import { CODE_REVIEW, DESIGN_REVIEW, designGateRuns, PHASE } from '../__fixtures__/designGateRuns';
import { withoutRunTree } from '../__fixtures__/finalReviewRuns';
import { REVIEW, redone, retried, retry, twoRounds } from '../__fixtures__/stepCardRounds';
import { concern, designCheckpoints } from './__fixtures__/everyActivity';
import {
  checkpointOfRound,
  closureTitle,
  concernColumns,
  diffSummary,
  issueOfConcern,
  readsConcerns,
} from './checkpoints';
import { stepViewOf } from './model';
import { between, type Issue, issuesOf, type StepRounds, sameIssue, whyRound } from './rounds';

// A stored round of the snapshot changed, wherever it sits in the tree.
function patchRound(snap: CrSnapshot, id: string, patch: Partial<StepRoundNode>): CrSnapshot {
  const visit = (r: StepRoundNode): StepRoundNode => ({
    ...(r.id === id ? { ...r, ...patch } : r),
    childSteps: r.childSteps.map((s) => ({ ...s, rounds: s.rounds.map((r) => visit(r)) })),
  });
  return {
    ...snap,
    runs: (snap.runs ?? []).map((run) => ({
      ...run,
      steps: run.steps.map((s) => ({ ...s, rounds: s.rounds.map((r) => visit(r)) })),
    })),
  };
}

function reviewRounds(snap: CrSnapshot, over?: Partial<StepRounds>): StepRounds {
  const view = stepViewOf(snap, { step: DESIGN_REVIEW, activityType: REVIEW, phaseId: null });
  return {
    rounds: view.rounds,
    activityType: REVIEW,
    phaseId: null,
    gateExhaustions: snap.gateExhaustions,
    ...over,
  };
}

describe('whyRound — each stored cause', () => {
  it('first: no why-line, it says nothing the round number does not', () => {
    expect(whyRound(reviewRounds(twoRounds()), 0)).toBeNull();
  });

  it('send_back with nothing in between, on a step a producer fixes', () => {
    const why = whyRound(reviewRounds(twoRounds()), 1);
    expect(why?.text).toBe(
      'Round 1 sent it back and it was reviewed again with nothing changed in between.',
    );
    expect(why?.tone).toBe('warn');
  });

  it('send_back on a self-gated step: nothing could fix it', () => {
    const snap = twoRounds({
      gateExhaustions: [gateExhaustion({ producer: REVIEW, validators: [REVIEW] })],
    });
    const why = whyRound(reviewRounds(snap), 1);
    expect(why?.text).toMatch(
      /^Round 1 sent it back, but nothing could fix it: .*reviewed its own work/,
    );
    expect(why?.tone).toBe('warn');
  });

  it('a gate exhaustion of another producer, or another phase, is no self-gate', () => {
    for (const g of [
      gateExhaustion({ producer: 'solution_architect', validators: [REVIEW] }),
      gateExhaustion({ producer: REVIEW, validators: [REVIEW], phaseId: 'another-phase' }),
    ]) {
      const why = whyRound(reviewRounds(twoRounds({ gateExhaustions: [g] })), 1);
      expect(why?.text).toMatch(/nothing changed in between/);
    }
  });

  it('send_back with the producer’s revise in between: the usual loop, no why-line', () => {
    expect(whyRound(reviewRounds(designGateRuns()), 1)).toBeNull();
  });

  it('send_back fixed in between: the usual loop, no why-line', () => {
    const snap = designGateRuns();
    const view = stepViewOf(snap, {
      step: CODE_REVIEW,
      activityType: 'code_review_l2',
      phaseId: PHASE,
    });
    const why = whyRound(
      { rounds: view.rounds, activityType: 'code_review_l2', phaseId: PHASE, gateExhaustions: [] },
      1,
    );
    expect(why).toBeNull();
  });

  it('redo with a request: the person who asked, else "A person’s redo"', () => {
    const rounds = reviewRounds(redone());
    expect(whyRound(rounds, 2)?.text).toBe("A person's redo ran this step again.");
    const named = whyRound(
      { ...rounds, redoRequests: new Map([['redo-1', { requestedBy: { name: 'Ada' } }]]) },
      2,
    );
    expect(named?.text).toBe("Ada's redo ran this step again.");
  });

  it('redo with none: Rogo went back on its own (a recovery or a design correction)', () => {
    const snap = patchRound(redone(), 'r-dr-3', { redoRequestId: null });
    const why = whyRound(reviewRounds(snap), 2);
    expect(why?.text).toMatch(/^Rogo went back to this step: .*recovery or a design correction/);
    expect(why?.tone).toBe('warn');
  });

  it('openedBy null (the fallback grouped the rounds): no why-line', () => {
    const rounds = reviewRounds(withoutRunTree(twoRounds()));
    expect(rounds.rounds.length).toBeGreaterThan(1);
    rounds.rounds.forEach((round, i) => {
      expect(round.openedBy).toBeNull();
      expect(whyRound(rounds, i)).toBeNull();
    });
    expect(whyRound(rounds, 9)).toBeNull();
  });

  it('a round placed afterwards (inferred, backfill) says so; the workflow’s does not', () => {
    for (const source of ['inferred', 'backfill'] as const) {
      const snap = patchRound(twoRounds(), 'r-dr-2', { source });
      expect(whyRound(reviewRounds(snap), 1)?.workedOutAfterwards).toBe(true);
    }
    expect(whyRound(reviewRounds(twoRounds()), 1)?.workedOutAfterwards).toBe(false);
  });

  it('a failed attempt and its resume are one round, and the failure is no cause', () => {
    const rounds = reviewRounds(retried());
    expect(rounds.rounds).toHaveLength(2);
    expect(rounds.rounds[1]?.records.map((s) => s.record.id)).toEqual(['dr-2a', 'dr-2b']);
    const why = whyRound(rounds, 1);
    expect(why?.text).toBe(
      'Round 1 sent it back and it was reviewed again with nothing changed in between.',
    );
    expect(why?.text).not.toMatch(/did not finish/);
    // The round's verdict is the attempt that stood.
    expect(retry.id).toBe('dr-2b');
  });
});

describe('between — what ran between two rounds, in the run tree’s order', () => {
  it('the other seats between the two records, the type shown left out', () => {
    const view = stepViewOf(designGateRuns(), {
      step: CODE_REVIEW,
      activityType: 'code_review_l2',
      phaseId: PHASE,
    });
    const [first, second] = view.records;
    if (first === undefined || second === undefined) throw new Error('two reviews expected');
    expect(between(view.rounds, first, second).map((r) => r.id)).toEqual(['dev-2', 'lv-2']);
    expect(between(view.rounds, second, first)).toEqual([]);
  });

  it('a record no round holds: nothing', () => {
    const view = stepViewOf(twoRounds(), {
      step: DESIGN_REVIEW,
      activityType: REVIEW,
      phaseId: null,
    });
    const stray = record({ id: 'stray', activityType: REVIEW });
    expect(between(view.rounds, stray, view.records[0] ?? stray)).toEqual([]);
  });
});

const issue = (what: string, toHold: string | null = null, files: string[] = []): Issue => ({
  key: what,
  severity: 'major',
  what,
  more: [],
  toHold,
  at: null,
  files,
});

describe('sameIssue', () => {
  it('a reworded issue is the same issue', () => {
    expect(
      sameIssue(
        issue('The export endpoint does not handle an empty table and throws.'),
        issue('Exporting an empty table still throws in the export endpoint.'),
      ),
    ).toBe(true);
  });

  it('a shared code identifier names the issue, whatever else is said', () => {
    expect(
      sameIssue(
        issue('Area functional_area_off_list is used.'),
        issue('Still writes outside: functional_area_off_list.'),
      ),
    ).toBe(true);
  });

  it('distinct issues are not the same', () => {
    expect(
      sameIssue(
        issue('The export endpoint does not handle an empty table.'),
        issue('The button label is not translated into German.'),
      ),
    ).toBe(false);
  });
});

const ask = (over: Partial<ReviewAsk>): ReviewAsk => ({
  at: null,
  anchor: null,
  file: null,
  weight: 'blocking',
  id: null,
  rank: 'blocker',
  facts: [],
  evidence: [],
  ...over,
});

describe('issuesOf', () => {
  it('a review’s served asks, in its own words; checks that failed; nothing empty', () => {
    const review = record({
      id: 'r',
      activityType: 'code_review_l3',
      reviewAsks: [
        ask({
          at: 'src/a.ts:3',
          file: 'src/a.ts',
          id: 'F1',
          facts: ['Leaks memory.', 'On big tables.'],
        }),
        ask({ weight: 'question', rank: 'major', facts: ['Why no index?'] }),
        ask({ facts: [] }),
      ],
    });
    expect(issuesOf(review).map((i) => [i.what, i.more, i.at, i.key])).toEqual([
      ['Leaks memory.', ['On big tables.'], 'src/a.ts:3', 'file:src/a.ts'],
      ['Why no index?', [], null, 'text:why no index?'],
    ]);
    // A review served none (an old CR's): its legacy review threads, here none.
    expect(issuesOf(record({ id: 'o', activityType: 'code_review_l3' }))).toEqual([]);
    const checks = record({
      id: 'c',
      activityType: 'local_verification',
      outputData: {
        checks: [
          { name: 'lint', ok: true },
          { name: 'test', ok: false },
        ],
      },
    });
    expect(issuesOf(checks).map((i) => i.what)).toEqual(['test failed']);
  });
});

describe('a round as a checkpoint (checkpoints.ts — 5.9)', () => {
  const gate = designCheckpoints(['arch-1', 'arch-2'], [['dr-1'], ['dr-2']]);

  it('is found by the round’s record — the doer delivery or a review of it — else another of the round’s', () => {
    expect(checkpointOfRound([gate], ['dr-2'])?.round).toBe(2);
    expect(checkpointOfRound([gate], ['arch-1'])?.round).toBe(1);
    // A review still running names none; the revise in its round does.
    expect(checkpointOfRound([gate], ['dr-running', 'arch-2'])?.round).toBe(2);
    expect(checkpointOfRound([gate], ['elsewhere'])).toBeNull();
    expect(checkpointOfRound(undefined, ['dr-2'])).toBeNull();
  });

  it('sorts the round before’s concerns by the api’s closures, and what is new', () => {
    const two = gate.checkpoints[1];
    if (two === undefined) throw new Error('no second checkpoint');
    const columns = concernColumns(two);
    expect(columns.closed.map((c) => [c.finding.obligationId, c.source])).toEqual([
      ['risk#1', 'reviewer'],
    ]);
    // Still open: shown in this round's own wording when it raised it again.
    expect(columns.open.map((o) => [o.closure.finding.obligationId, o.now?.isNew])).toEqual([
      ['scope#2', false],
    ]);
    expect(columns.added.map((f) => f.obligationId)).toEqual(['flag#3']);
    expect(columns.pending).toBe(false);
    expect(closureTitle(columns.closed[0] ?? must())).toBe('design_review answered this concern');
    expect(closureTitle(columns.open[0]?.closure ?? must())).toMatch(/^Derived: .*raised it again/);
  });

  it('a round with no review yet: every concern awaiting it', () => {
    const pending = designCheckpoints(['arch-1', 'arch-2'], [['dr-1'], []]).checkpoints[1];
    if (pending === undefined) throw new Error('no second checkpoint');
    const columns = concernColumns(pending);
    expect(columns.pending).toBe(true);
    expect(columns.closed).toEqual([]);
    expect(columns.open.map((o) => o.closure.status)).toEqual(['pending', 'pending']);
  });

  it('reads concerns only where every review stamped its failed list', () => {
    expect(readsConcerns(gate.checkpoints[1] ?? null)).toBe(true);
    const old = { ...(gate.checkpoints[1] ?? must()), findingsRead: false };
    expect(readsConcerns(old)).toBe(false);
    expect(readsConcerns(null)).toBe(false);
  });

  it('a diff says its counts; a concern reads as an issue card with its target', () => {
    const diff = gate.checkpoints[1]?.diff ?? must();
    expect(diffSummary(diff)).toBe('1 changed · 1 added · 1 removed · 1 unchanged');
    expect(diffSummary({ ...diff, changed: [], added: [], removed: [] })).toBe('1 unchanged');
    expect(issueOfConcern(concern('risk#1', 'risks'))).toEqual({
      key: 'solution_architect:risk%231@risks',
      severity: 'blocking',
      what: 'The risks part misses risk#1.',
      more: ['risk#1 does not hold'],
      toHold: 'Name what makes risk#1 hold.',
      at: 'risks',
      files: [],
    });
    expect(issueOfConcern(concern('x#1', 'summary', { text: null })).what).toBe(
      'x#1 does not hold',
    );
  });
});

function must(): never {
  throw new Error('missing');
}
