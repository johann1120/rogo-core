// The merge gate's one policy (closer-lands-on-workflow-verdict 1.2): `integrationDecisionOf` over
// every result the workflow actually holds for `integration_review` — a person's verdict as
// `mapVerdict` makes it (settled with `byPerson`), a headless reviewer's output in either layout,
// the Null agent's `auto_approved` — and the cases `integrationApproved` / `declinedVerdict`
// answered off the record (Phase 0.2), each in the shape the workflow sees it: approved →
// `approved`, declined → `declined`, both false → `none`.

import { CR_INTEGRATION_COMMENTS_MAX, crIntegrationDecisionSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { integrationDecisionOf } from '../../../src/change-requests/core/domain/activity-output.js';
import { mapVerdict } from '../../../src/change-requests/infrastructure/temporal/workflows/human-resolver.js';
import type { HumanVerdictMessage } from '../../../src/change-requests/infrastructure/temporal/workflows/workflow-state.js';

// A person's verdict the way the workflow settles it: `mapVerdict`, then `byPerson`.
function person(
  outcome: HumanVerdictMessage['outcome'],
  comments: string | null = null,
  routing?: Record<string, unknown>,
) {
  const message: HumanVerdictMessage = {
    activityType: 'integration_review',
    phaseId: null,
    outcome,
    ...(comments !== null && { comments }),
    ...(routing !== undefined && { routing }),
  };
  const verdict = mapVerdict(message);
  return { outputData: verdict.outputData, byPerson: true as const };
}

const headless = (outputData: Record<string, unknown>) => ({ outputData });

describe('integrationDecisionOf — a person’s verdict', () => {
  it('approve → approved', () => {
    expect(integrationDecisionOf(person('approved'))).toEqual({ kind: 'approved' });
  });

  it('approve with routing facts beside it → approved', () => {
    expect(integrationDecisionOf(person('approved', null, { interactive: true }))).toEqual({
      kind: 'approved',
    });
  });

  it('reject → declined, the person’s reason kept', () => {
    expect(integrationDecisionOf(person('rejected', 'the preview crashes on load'))).toEqual({
      kind: 'declined',
      comments: 'the preview crashes on load',
    });
  });

  it('reject with no reason → declined, no comments', () => {
    expect(integrationDecisionOf(person('rejected'))).toEqual({ kind: 'declined', comments: null });
  });

  it('completed (an interactive close, no decision) → none', () => {
    expect(integrationDecisionOf(person('completed', 'done'))).toEqual({ kind: 'none' });
  });

  it('abandoned (a failed result, no output) → none', () => {
    expect(integrationDecisionOf(person('abandoned'))).toEqual({ kind: 'none' });
  });

  it('a completion park (blocked, no decision) → none', () => {
    expect(
      integrationDecisionOf(
        person('completed', null, { completionPark: { reason: 'x', parkOutcome: {} } }),
      ),
    ).toEqual({ kind: 'none' });
  });

  it('a long reason is bounded to what the step entry keeps', () => {
    const decision = integrationDecisionOf(person('rejected', 'x'.repeat(5000)));
    expect(decision.kind).toBe('declined');
    if (decision.kind !== 'declined') return;
    expect(decision.comments?.length).toBe(CR_INTEGRATION_COMMENTS_MAX);
    expect(crIntegrationDecisionSchema.safeParse(decision).success).toBe(true);
  });
});

describe('integrationDecisionOf — a headless reviewer, the Null agent', () => {
  it('the Null pipeline (auto_approved) → approved — the seat is deliberately unstaffed', () => {
    expect(
      integrationDecisionOf(headless({ shape: 'auto_approved', summary: 'x', reason: 'inactive' })),
    ).toEqual({ kind: 'approved' });
  });

  it('a headless reviewer approving (review_decision) → none — CR-8', () => {
    expect(
      integrationDecisionOf(
        headless({ shape: 'review_decision', decision: 'approved', comments: 'lgtm', issues: [] }),
      ),
    ).toEqual({ kind: 'none' });
  });

  it('a structured reviewer approving → none', () => {
    expect(
      integrationDecisionOf(headless({ shape: 'structured', decision: 'approved', summary: 'x' })),
    ).toEqual({ kind: 'none' });
  });

  it('a headless reviewer rejecting (review_decision) → declined with its comments', () => {
    expect(
      integrationDecisionOf(
        headless({ shape: 'review_decision', decision: 'rejected', comments: 'no', issues: [] }),
      ),
    ).toEqual({ kind: 'declined', comments: 'no' });
  });

  it('a system_result carrying decision: rejected → declined, its summary as the reason', () => {
    expect(
      integrationDecisionOf(
        headless({ shape: 'system_result', summary: 'x', decision: 'rejected' }),
      ),
    ).toEqual({ kind: 'declined', comments: 'x' });
  });

  it('a structured payload carrying decision: rejected → declined', () => {
    expect(
      integrationDecisionOf(
        headless({
          shape: 'structured',
          summary: 'x',
          contractId: 'integration_review@1',
          payload: {},
          documents: [],
          decision: 'rejected',
        }),
      ).kind,
    ).toBe('declined');
  });

  it('an approval that is not a person’s, even with byPerson absent and decision set → none', () => {
    expect(integrationDecisionOf({ outputData: { decision: 'approved' } })).toEqual({
      kind: 'none',
    });
  });

  it('a completed prose verdict (no decision key) → none', () => {
    expect(
      integrationDecisionOf(
        headless({ shape: 'raw', summary: 'completed', rawOutput: 'VERDICT: completed' }),
      ),
    ).toEqual({ kind: 'none' });
  });

  it('an unreadable output → none — the closer fails closed', () => {
    expect(
      integrationDecisionOf(headless({ shape: 'raw', summary: 'approved', rawOutput: 'approved' })),
    ).toEqual({ kind: 'none' });
  });
});

describe('integrationDecisionOf — nothing to decide on', () => {
  it('no output → none', () => {
    expect(integrationDecisionOf({ outputData: null })).toEqual({ kind: 'none' });
  });

  it('no result at all (the step never ran) → none — silence is not consent', () => {
    const neverRan: Parameters<typeof integrationDecisionOf>[0] = undefined;
    expect(integrationDecisionOf(neverRan)).toEqual({ kind: 'none' });
  });

  it('every answer is one the step entry’s schema holds', () => {
    for (const result of [
      person('approved'),
      person('rejected', 'no'),
      person('completed'),
      headless({ shape: 'auto_approved', summary: 'x', reason: 'inactive' }),
      undefined,
    ]) {
      expect(crIntegrationDecisionSchema.safeParse(integrationDecisionOf(result)).success).toBe(
        true,
      );
    }
  });
});
