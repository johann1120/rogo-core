// The leftover reaper's one eligibility rule (box-disk-maintenance 5.9): completed,
// failed or cancelled strictly past the grace period, force-killed — and nothing else.
// A cancelled CR keeps its worktree for the failed grace (one-redo-always-available 1.5).

import type { CrStatus } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  DAY_MS,
  type EligibilityPolicy,
  eligibility,
  wantsWorkflowState,
} from '../../../src/change-requests/core/cleanup/eligibility.js';

const NOW = new Date('2026-10-14T12:00:00.000Z');
const policy = (over: Partial<EligibilityPolicy> = {}): EligibilityPolicy => ({
  now: NOW,
  failedGraceDays: 7,
  reconcileForceKilled: true,
  ...over,
});
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);
const cr = (status: CrStatus, failedAt: Date | null = null, cancelledAt: Date | null = null) => ({
  status,
  failedAt,
  cancelledAt,
});

const cancelled = (at: Date | null) => cr('cancelled', null, at);

describe('leftover eligibility', () => {
  it('a completed CR is eligible at once, whatever the workflow says', () => {
    expect(eligibility(cr('completed'), policy(), null)).toEqual({
      eligible: true,
      reason: 'ended',
    });
    expect(wantsWorkflowState(cr('completed'), policy())).toBe(false);
  });

  it('a cancelled CR is kept for the grace, then eligible; Temporal is never asked', () => {
    expect(eligibility(cancelled(ago(0)), policy(), null)).toEqual({
      eligible: false,
      reason: 'cancelled_within_grace',
    });
    // At exactly the grace it is still kept; strictly past it, it goes.
    expect(eligibility(cancelled(ago(7 * DAY_MS)), policy(), null)).toEqual({
      eligible: false,
      reason: 'cancelled_within_grace',
    });
    expect(eligibility(cancelled(ago(7 * DAY_MS + 1)), policy(), null)).toEqual({
      eligible: true,
      reason: 'cancelled_past_grace',
    });
    expect(wantsWorkflowState(cancelled(ago(0)), policy())).toBe(false);
  });

  it('a cancelled CR whose cancel time is unknown, or under a grace of 0, is never eligible', () => {
    expect(eligibility(cr('cancelled'), policy(), 'closed')).toEqual({
      eligible: false,
      reason: 'cancel_time_unknown',
    });
    expect(
      eligibility(cr('cancelled', null, ago(900 * DAY_MS)), policy({ failedGraceDays: 0 }), null),
    ).toEqual({ eligible: false, reason: 'cancelled_rule_off' });
  });

  it('a cancelled CR counts from its cancel, never from a failure time it carries', () => {
    // Only the outcome the CR is in now has a time: a stale failedAt is not an input.
    expect(eligibility(cr('cancelled', ago(30 * DAY_MS), ago(DAY_MS)), policy(), null)).toEqual({
      eligible: false,
      reason: 'cancelled_within_grace',
    });
  });

  it('counts from the failure, not from a later edit of the row', () => {
    // The row's updatedAt is not an input at all: a failure 8 days ago edited yesterday goes.
    const failed = {
      status: 'failed' as const,
      failedAt: ago(8 * DAY_MS),
      cancelledAt: null,
      updatedAt: ago(DAY_MS),
    };
    expect(eligibility(failed, policy(), null).eligible).toBe(true);
  });

  it('a failed CR whose failure time is unknown is never eligible', () => {
    expect(eligibility(cr('failed', null), policy(), null)).toEqual({
      eligible: false,
      reason: 'failure_time_unknown',
    });
  });

  it('with the reconcile off, an active CR is never eligible and Temporal is not asked', () => {
    const off = policy({ reconcileForceKilled: false });
    for (const status of ['requirements', 'paused', 'blocked', 'final_review'] as const) {
      expect(wantsWorkflowState(cr(status), off)).toBe(false);
      expect(eligibility(cr(status), off, 'closed')).toEqual({ eligible: false, reason: 'active' });
    }
  });

  it('a draft is never eligible and never asks Temporal', () => {
    expect(wantsWorkflowState(cr('draft'), policy())).toBe(false);
    expect(eligibility(cr('draft'), policy(), 'closed')).toEqual({
      eligible: false,
      reason: 'draft',
    });
  });
});
