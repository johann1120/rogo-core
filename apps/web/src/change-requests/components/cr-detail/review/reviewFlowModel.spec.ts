import { describe, expect, it } from 'vitest';

import { record } from '@/shared/lib/__fixtures__/snapshot';

import { runTreeReader } from '../../../lib/runTree';
import type { ActivityRecordRow, ReviewTurn } from '../../../lib/snapshotTypes';
import { producerRecordFor } from '../obligationLedgerModel';
import {
  classicSnapshot,
  DESIGN,
  DRAFT_DESIGN,
  draft,
  publication,
  REVISED_DESIGN,
  reviewAndFixSnapshot,
  reviewOne,
  reviewTwo,
} from './__fixtures__/reviewAndFix';
import { compareDesigns } from './designComparison';
import {
  deferredComments,
  flowLabel,
  ownExperimentTurns,
  plainNotes,
  recordFinder,
  reviewFlowPath,
  revisionTurnOf,
  turnAfter,
} from './reviewFlowModel';

const none = () => null;

function turned(over: Partial<ReviewTurn>, more?: Partial<ActivityRecordRow>): ActivityRecordRow {
  const base = reviewOne();
  if (base.reviewTurn === undefined) throw new Error('no review turn');
  return { ...base, ...more, reviewTurn: { ...base.reviewTurn, ...over } };
}

function gateRecords(snap = reviewAndFixSnapshot()): readonly ActivityRecordRow[] {
  return runTreeReader(snap).stepOfRecord('review-1')?.records ?? [];
}

describe('reviewFlowPath', () => {
  it('reads draft, reviewer revision and independent approval', () => {
    const snap = reviewAndFixSnapshot();
    const path = reviewFlowPath(gateRecords(snap), recordFinder(snap));
    expect(path?.flow).toBe('doer-review-and-do');
    expect(flowLabel(path?.flow ?? '')).toBe('Review and fix');
    expect(path?.draft?.id).toBe('draft');
    expect(path?.draft?.agentId).toBe('agent-designer');
    expect(path?.turns.map((t) => [t.turn, t.outcome, t.publication?.id ?? null])).toEqual([
      [1, 'revised', 'publish-1'],
      [2, 'approved', null],
    ]);
    expect(path?.reviewerRevisions).toBe(1);
    expect(path?.designerSendBacks).toBe(0);
    expect(path?.approval?.review.agentId).toBe('agent-second');
    expect(path?.verdict).toBe('approved');
  });

  it('links a revision to the turn that made it and to the turn that reviewed it', () => {
    const path = reviewFlowPath(gateRecords(), none);
    if (path === null) throw new Error('no path');
    const made = revisionTurnOf(path, 'publish-1');
    expect(made?.review.id).toBe('review-1');
    expect(made === null ? null : turnAfter(path, made)?.review.id).toBe('review-2');
  });

  it('returns nothing for records no flow placed', () => {
    const snap = classicSnapshot();
    expect(reviewFlowPath(snap.crActivityRecords, recordFinder(snap))).toBeNull();
    expect(reviewFlowPath([], none)).toBeNull();
  });

  it('waits for an independent review after a revision', () => {
    const path = reviewFlowPath([reviewOne(), publication], none);
    expect(path?.verdict).toBe('awaiting_review');
    expect(path?.approval).toBeNull();
    expect(path?.draftId).toBe('draft');
    expect(path?.draft).toBeNull();
  });

  it('counts a send-back to the designer apart from a reviewer revision', () => {
    const path = reviewFlowPath([turned({ outcome: 'sent_back' })], none);
    expect(path?.designerSendBacks).toBe(1);
    expect(path?.reviewerRevisions).toBe(0);
    expect(path?.verdict).toBe('sent_back');
  });

  it('reads a running review and a failed one', () => {
    const open = turned({ outcome: null }, { status: 'in_progress' });
    expect(reviewFlowPath([open], none)?.verdict).toBe('in_review');
    expect(reviewFlowPath([{ ...open, status: 'failed' }], none)?.verdict).toBe('not_finished');
  });

  it('takes the attempt with a verdict when a turn was tried twice', () => {
    const failed = turned({ outcome: null }, { id: 'review-1a', status: 'failed' });
    const path = reviewFlowPath([failed, reviewOne(), publication], none);
    expect(path?.turns).toHaveLength(1);
    expect(path?.turns[0]?.review.id).toBe('review-1');
  });
});

describe('comments and experiments', () => {
  it('reads a deferred issue from its disposition only, never from prose', () => {
    const second = reviewTwo();
    expect(deferredComments(second).map((c) => c.id)).toEqual(['deferred-1']);
    expect(plainNotes(second).map((c) => c.id)).toEqual(['note-2']);
    const legacy = classicSnapshot().crActivityRecords.find((r) => r.id === 'classic-review-1');
    expect(deferredComments(legacy)).toEqual([]);
    expect(plainNotes(legacy).map((c) => c.id)).toEqual(['legacy-note']);
  });

  it('lists the reviewer’s own experiments from its transcript', () => {
    expect(ownExperimentTurns(reviewOne())).toEqual([2, 4]);
    expect(ownExperimentTurns(record())).toEqual([]);
  });
});

describe('compareDesigns', () => {
  it('compares sections, file plans and verification of two stored designs', () => {
    const comparison = compareDesigns(DRAFT_DESIGN, REVISED_DESIGN);
    expect(comparison?.sections.map((c) => [c.key, c.change])).toEqual([
      ['summary', 'changed'],
      ['narrative', 'changed'],
    ]);
    expect(comparison?.files.map((c) => [c.key, c.change])).toEqual([
      ['src/retry.ts', 'changed'],
      ['src/backoff.ts', 'added'],
    ]);
    expect(comparison?.verification.map((c) => [c.key, c.change])).toEqual([['R1', 'changed']]);
    expect(comparison?.total).toBe(5);
  });

  it('says a removed file plan and equal designs', () => {
    expect(compareDesigns(REVISED_DESIGN, DRAFT_DESIGN)?.files.at(-1)).toMatchObject({
      key: 'src/backoff.ts',
      change: 'removed',
      after: '',
    });
    expect(compareDesigns(DRAFT_DESIGN, DRAFT_DESIGN)?.total).toBe(0);
    expect(compareDesigns(null, DRAFT_DESIGN)).toBeNull();
  });
});

describe('the ledger’s producer for a review turn', () => {
  it('is the delivery that turn reviewed, not the latest design', () => {
    const snap = reviewAndFixSnapshot();
    expect(producerRecordFor(reviewOne(), DESIGN, snap)?.id).toBe(draft.id);
    expect(producerRecordFor(reviewTwo(), DESIGN, snap)?.id).toBe(publication.id);
  });
});
