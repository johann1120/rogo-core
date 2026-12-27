import { describe, expect, it } from 'vitest';

import {
  type ReviewEvidenceSession,
  snapshotCommentOf,
  stepSession,
} from '../../../src/change-requests/core/domain/snapshot.js';
import {
  reviewEvidenceSummaryOf,
  reviewTurnField,
} from '../../../src/change-requests/core/domain/snapshot-review-turn.js';

const SEAT = {
  flow: 'doer-review-and-do',
  turn: 1,
  producer: 'detailed_design',
  reviewer: 'detailed_design_review_l2',
  assignment: 'detailed_design_review_l2',
};
const EVIDENCE = {
  state: 'observed',
  deliveryId: 'design-1',
  source: { head: 'abc', tree: 'def', pins: { api: '123' } },
  evidenceId: 'evidence-1',
  agentSessionId: 'session-evidence',
  experiments: 2,
  summary: 'The retry runs twice.',
};
const SESSION = { agentId: 'verifier', model: 'claude-opus-5-5' } as ReviewEvidenceSession;

function none(): ReviewEvidenceSession | null {
  return null;
}

function review(outputData: Record<string, unknown> | null, status = 'success') {
  return { status, inputData: { flowTurn: { ...SEAT, role: 'review' } }, outputData };
}

function outcome(output: Record<string, unknown> | null, status?: string) {
  return reviewTurnField(review(output, status), none).reviewTurn?.outcome;
}

describe('the review turn of a snapshot record', () => {
  it('is absent on a record no flow placed', () => {
    expect(reviewTurnField({ status: 'success', inputData: {}, outputData: null }, none)).toEqual(
      {},
    );
    expect(
      reviewTurnField(
        { status: 'success', inputData: null, outputData: { decision: 'approved' } },
        none,
      ),
    ).toEqual({});
  });

  it('says a review approved, revised the design itself or sent it back', () => {
    expect(outcome({ shape: 'structured', decision: 'approved', comments: '' })).toBe('approved');
    expect(outcome({ shape: 'structured', decision: 'rejected', comments: '' })).toBe('sent_back');
    expect(outcome({ shape: 'structured', reviewAndDo: true, payload: {} })).toBe('revised');
    expect(outcome(null, 'in_progress')).toBeNull();
    expect(outcome({ shape: 'structured', reviewAndDo: true, payload: {} }, 'failed')).toBeNull();
  });

  it('links a publication to the review whose revision it publishes', () => {
    const { reviewTurn } = reviewTurnField(
      {
        status: 'success',
        inputData: { flowTurn: { ...SEAT, role: 'publish', revisionId: 'review-1' } },
        outputData: { shape: 'structured', payload: {} },
      },
      none,
    );
    expect(reviewTurn).toEqual({
      flow: 'doer-review-and-do',
      turn: 1,
      role: 'publish',
      producer: 'detailed_design',
      reviewer: 'detailed_design_review_l2',
      outcome: null,
      revisionOf: 'review-1',
      evidence: null,
    });
  });

  it('carries the independent check’s summary with the session that ran it, and no experiment body', () => {
    const asked: string[] = [];
    const { reviewTurn } = reviewTurnField(
      {
        status: 'success',
        inputData: {
          flowTurn: { ...SEAT, role: 'review', evidence: true },
          reviewEvidence: { ...EVIDENCE, calls: [{ input: 'never shown' }] },
        },
        outputData: { shape: 'structured', decision: 'approved', comments: '' },
      },
      (id) => {
        asked.push(id);
        return SESSION;
      },
    );
    expect(asked).toEqual(['session-evidence']);
    expect(reviewTurn?.evidence).toEqual({ ...EVIDENCE, session: SESSION });
  });

  it('reads a check that could not run with no session and no source', () => {
    expect(
      reviewEvidenceSummaryOf({
        reviewEvidence: { state: 'unavailable', deliveryId: 'design-1', summary: 'No verifier.' },
      }),
    ).toEqual({
      state: 'unavailable',
      deliveryId: 'design-1',
      source: null,
      evidenceId: null,
      agentSessionId: null,
      experiments: 0,
      summary: 'No verifier.',
    });
    expect(reviewEvidenceSummaryOf({ reviewEvidence: { state: 'made up' } })).toBeNull();
    expect(reviewEvidenceSummaryOf({})).toBeNull();
  });
});

describe('the step session beside an evidence session', () => {
  it('is the reviewer’s own, running or ended, never the independent check’s', () => {
    const own = { id: 'own', metadata: {} };
    const evidence = { id: 'evidence', metadata: { purpose: 'review_evidence' } };
    expect(stepSession([own, evidence])?.id).toBe('own');
    expect(stepSession([evidence, own])?.id).toBe('own');
    expect(stepSession([evidence])).toBeUndefined();
  });
});

describe('a snapshot comment', () => {
  const stored = {
    id: 'c1',
    activityRecordId: 'review-1',
    authorType: 'agent',
    authorId: 'agent-1',
    commentText: 'The migration order is left for planning.',
    isResolved: false,
    createdAt: '2026-12-26T10:00:00.000Z',
  };

  it('keeps a deferred issue’s link to the delivery, and a plain note as a note', () => {
    expect(
      snapshotCommentOf({ ...stored, disposition: { kind: 'deferred', deliveryId: 'design-1' } }),
    ).toMatchObject({ disposition: { kind: 'deferred', deliveryId: 'design-1' } });
    expect(snapshotCommentOf(stored)).not.toHaveProperty('disposition');
  });
});
