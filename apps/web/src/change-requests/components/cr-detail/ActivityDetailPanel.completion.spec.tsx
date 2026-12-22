// @vitest-environment jsdom
import { type CompletionAssessment, submitReviewSchema } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CrProvider } from '@/change-requests/components/CrContext';
import { record, snapshot } from '../../../shared/lib/__fixtures__/snapshot';
import { ActivityDetailPanel } from './ActivityDetailPanel';

function receipt(id: string, eligible: boolean): CompletionAssessment {
  const binding = {
    generation: 0,
    deliveries: [],
    planRevision: null,
    conditionSetRevision: 'v1',
    tree: null,
    treeExclusion: null,
    verificationProfile: 'managed',
    verificationFingerprint: 'private-fingerprint',
    settings: null,
    commands: [],
    environment: null,
  };
  const owner = {
    level: 'developer',
    recordId: 'developer',
    capability: 'environment_recovery' as const,
  };
  const evidence = {
    conditionId: 'verification.command',
    sourceRecordId: 'managed',
    receiptId: null,
    state: eligible ? ('proved' as const) : ('unavailable' as const),
    attribution: 'none' as const,
    reason: eligible ? 'The managed checks passed' : 'The environment did not finish verification',
    binding,
  };
  return {
    transition: 'approve_delivery',
    targetAttempt: 'managed',
    binding,
    inputDigest: id,
    eligible,
    conditions: [
      {
        id: evidence.conditionId,
        source: { kind: 'verification', id: 'checks', revision: 'private-source-revision' },
        owner,
        transitions: ['approve_delivery'],
        proof: 'execution',
        enforcement: 'mandatory',
        admission: 'existing',
        unknown: 'block',
        permittedWork: [],
      },
    ],
    evidence: [evidence],
    unresolved: eligible
      ? []
      : [
          {
            reasonId: 'verification.unavailable',
            conditionId: evidence.conditionId,
            owner,
            permittedWork: [],
            evidence,
          },
        ],
    advisory: [],
    authorizations: [],
  };
}
const reviewPayload = {
  verdict: 'approve',
  findings: [],
  suppressedNitCount: 0,
  summary: ['Historical review approved.'],
};
function show(
  output: Record<string, unknown>,
  other: ReturnType<typeof record>[] = [],
  activityType = 'code_review_l2',
) {
  const current = record({ id: 'shown', activityType, status: 'blocked', outputData: output });
  const view = snapshot({
    activities: [{ activityType, displayName: 'Selected work' }],
    crActivityRecords: [...other, current],
  });
  return render(
    <CrProvider crId="cr-1" apiUrl="http://api.test" accessToken="t">
      <ActivityDetailPanel
        snapshot={view}
        activityType={activityType}
        apiUrl="http://api.test"
        accessToken="t"
      />
    </CrProvider>,
  );
}
function review(completion: unknown, shape = 'structured') {
  return {
    shape,
    contractId: 'code_review@1',
    identity: { side: 'reviewer' },
    decision: 'approved',
    payload: reviewPayload,
    completion,
  };
}
beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(Response.json({ data: { dir: 'x', files: [] } }))),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('saved completion in the actual activity card', () => {
  it('separates historical accepted submission, approved review and completion blockage on every tab', () => {
    const saved = receipt('blocked-receipt', false);
    show(review({ assessments: [saved], current: saved.inputDigest }));
    const panel = screen.getByRole('region', { name: 'Completion' });
    expect(panel.textContent).toContain('Submission accepted.');
    expect(panel.textContent).toContain('Review approved.');
    expect(panel.textContent).toContain('Completion blocked for delivery approval.');
    expect(panel.textContent).toContain('Recover the environment or finish diagnosis');
    expect(panel.textContent).toContain('Verification checks (Developer)');
    fireEvent.click(screen.getByTestId('step-tab-detail'));
    expect(screen.getByRole('region', { name: 'Completion' }).textContent).toContain(
      'Completion blocked',
    );
    expect(panel.textContent).not.toContain('private-fingerprint');
  });
  it('shows unavailable modern completion and does not call a draft accepted', () => {
    show(review({ malformed: true }, 'structured_draft'));
    const panel = screen.getByRole('region', { name: 'Completion' });
    expect(panel.textContent).toContain('Draft submission.');
    expect(panel.textContent).not.toContain('Submission accepted.');
    expect(panel.textContent).not.toContain('Review approved.');
    expect(panel.textContent).toContain('Saved completion details are unavailable.');
  });
  it('uses the recovered current pointer and ignores an unpointed later failed receipt', () => {
    const passed = receipt('recovered', true);
    show(
      review({ assessments: [passed, receipt('old-failure', false)], current: passed.inputDigest }),
    );
    const panel = screen.getByRole('region', { name: 'Completion' });
    expect(panel.textContent).toContain('Completion eligible for delivery approval.');
    expect(panel.textContent).not.toContain('did not finish');
    expect(panel.textContent).not.toContain('Completion blocked');
  });
  it('resolves the exact managed reference from the snapshot and keeps missing references unavailable', () => {
    const saved = receipt('managed-result', true);
    const producer = {
      shape: 'structured',
      contractId: 'developer@1',
      identity: { side: 'doer' },
      payload: { summary: ['Done'], fileChanges: [] },
      completion: {
        assessments: [],
        externalSourceAssessments: [
          { source: 'verification', recordId: 'managed-record', inputDigest: saved.inputDigest },
        ],
      },
    };
    const managed = record({
      id: 'managed-record',
      activityType: 'local_verification',
      outputData: {
        shape: 'system_result',
        completion: {
          assessments: [saved],
          sourceAssessments: [{ source: 'verification', inputDigest: saved.inputDigest }],
        },
      },
    });
    const rendered = show(producer, [managed], 'developer');
    expect(screen.getByRole('region', { name: 'Completion' }).textContent).toContain(
      'The managed checks passed',
    );
    rendered.unmount();
    show(producer, [{ ...managed, id: 'newest-but-unrelated' }], 'developer');
    expect(screen.getByRole('region', { name: 'Completion' }).textContent).toContain(
      'Verification proof is unavailable',
    );
    expect(screen.getByRole('region', { name: 'Completion' }).textContent).not.toContain(
      'eligible',
    );
  });
  it('shows a blocked closer receipt without requiring a structured contract panel', () => {
    const saved = { ...receipt('closure', false), transition: 'close_phase' as const };
    show(
      {
        shape: 'system_result',
        summary: 'Phase needs attention',
        completion: { assessments: [saved], current: saved.inputDigest },
      },
      [],
      'phase_closer',
    );
    const panel = screen.getByRole('region', { name: 'Completion' });
    expect(within(panel).getByRole('heading', { name: 'Completion' })).toBeTruthy();
    expect(panel.textContent).toContain('Completion blocked for phase closure.');
  });
  it('shows a final review that carries no completion part by its verdict alone', () => {
    show(
      {
        shape: 'structured',
        contractId: 'cr_review@1',
        identity: { side: 'reviewer' },
        decision: 'rejected',
        payload: submitReviewSchema.parse({
          decision: 'rejected',
          comments: ['The timer is never cleared.'],
          issues: [{ severity: 'blocker', description: ['The timer outlives the request.'] }],
        }),
      },
      [],
      'cr_reviewer',
    );
    expect(screen.getByTestId('summary-outcome').textContent).toContain('Sent back');
    expect(screen.queryByRole('region', { name: 'Completion' })).toBeNull();
    fireEvent.click(screen.getByTestId('step-tab-detail'));
    const verdict = screen.getByTestId('cr-review-panel');
    expect(within(verdict).getByTestId('verdict').textContent).toContain('Merge blocked');
    expect(verdict.textContent).toContain('The timer outlives the request.');
    expect(screen.queryByRole('region', { name: 'Completion' })).toBeNull();
  });
});
