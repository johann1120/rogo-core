// @vitest-environment jsdom
// A review's follow-ups under its ledger (design-review-convergence 8.5; kept by
// obligation-list-review-and-scoped-revision decision 5): the CR's work item proposals keyed
// `review/<crId>/<stepId>/<ref>`, the ones that review's type raised at its own gate, on its
// latest delivery — text, reviewer, status and a link to the work item or the proposal.

import type { WorkItemProposalWire } from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchCrFollowUps,
  StaticCrFollowUps,
} from '@/change-requests/features/review-follow-ups/api';
import {
  activityStep,
  definition,
  gateStep,
  phase,
  record,
  snapshot,
} from '@/shared/lib/__fixtures__/snapshot';
import { proposalStatusChip } from '@/shared/lib/status';
import {
  CODE_FOLLOW_UP,
  CODE_L3,
  OPS_FOLLOW_UP,
  PAST_FOLLOW_UPS,
  pastCrSnapshot,
  SECURITY_FOLLOW_UP,
} from './__fixtures__/pastCr';
import { ReviewFollowUpList, ReviewFollowUps } from './ReviewFollowUps';
import {
  followUpKeyOf,
  followUpStepIdOf,
  followUpsOfReview,
  followUpText,
} from './reviewFollowUpsModel';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function recordOf(id: string) {
  const snap = pastCrSnapshot();
  const found = [...snap.crActivityRecords, ...snap.phases.flatMap((p) => p.activityRecords)].find(
    (r) => r.id === id,
  );
  if (found === undefined) throw new Error(`no record ${id}`);
  return found;
}

function titlesOf(id: string): string[] {
  return followUpsOfReview(PAST_FOLLOW_UPS, recordOf(id), pastCrSnapshot()).map((p) =>
    followUpText(p),
  );
}

function labelOf(type: string): string {
  return type === CODE_L3 ? 'Code Review L3' : type;
}

describe('reviewFollowUpsModel', () => {
  it('reads a follow-up key, and no other proposal of the change request', () => {
    const [security, , code, bot] = PAST_FOLLOW_UPS;
    if (security === undefined || code === undefined || bot === undefined)
      throw new Error('fixture');
    expect(followUpKeyOf(security, 'cr-1')).toEqual({ stepId: 'step-design-gate', ref: 'T2' });
    expect(followUpKeyOf(code, 'cr-1')).toEqual({ stepId: 'phase-1--step-code-gate', ref: 'f2' });
    expect(followUpKeyOf(bot, 'cr-1')).toBeNull();
    // Another change request's key.
    expect(followUpKeyOf(security, 'cr-2')).toBeNull();
  });

  it('names a review’s gate step, prefixed with its phase in a phase', () => {
    const snap = pastCrSnapshot();
    expect(followUpStepIdOf(recordOf('rec-security-c3'), snap)).toBe('step-design-gate');
    expect(followUpStepIdOf(recordOf('rec-code-l3-c2'), snap)).toBe('phase-1--step-code-gate');
  });

  it('gives a review what its type raised at its gate, on its latest delivery only', () => {
    expect(titlesOf('rec-security-c3')).toEqual([SECURITY_FOLLOW_UP]);
    expect(titlesOf('rec-ops-c3')).toEqual([OPS_FOLLOW_UP]);
    expect(titlesOf('rec-code-l3-c2')).toEqual([CODE_FOLLOW_UP]);
    // An earlier delivery, and a reviewer that raised none.
    expect(titlesOf('rec-security-c1')).toEqual([]);
    expect(titlesOf('rec-cost-c3')).toEqual([]);
  });
});

// A CR whose final review (`cr_reviewer`) sits on a gate that runs once, after a design gate that
// cycles; and a phase whose code gate cycles and whose final check runs once. A gate that cycles
// files its follow-ups under its own step id; one that runs once under the run's step id, the
// gate's joined to the reviewer's type (the api's `fileFollowUps`).
const FINAL_PHASE_ID = 'phase-final-2';
const FINAL_RECORDS = {
  design: record({ id: 'rec-design-l3', activityType: 'design_review_l3' }),
  final: record({ id: 'rec-final', activityType: 'cr_reviewer' }),
  code: record({ id: 'rec-code', activityType: 'code_review_l1', phaseId: FINAL_PHASE_ID }),
  check: record({ id: 'rec-check', activityType: 'phase_check', phaseId: FINAL_PHASE_ID }),
};

function finalReviewSnapshot() {
  return snapshot({
    workflowDefinition: definition([
      activityStep({ id: 'default-cr-2', stepIndex: 2, activityType: 'solution_architect' }),
      gateStep({
        id: 'default-cr-3',
        stepIndex: 3,
        config: {
          producerActivityType: 'solution_architect',
          validatorActivityTypes: ['design_review_l3'],
          maxCycles: 3,
          approvalPolicy: 'all',
          onBlock: 'notify_human',
        },
      }),
      gateStep({
        id: 'default-cr-8',
        stepIndex: 8,
        config: {
          producerActivityType: 'cr_reviewer',
          validatorActivityTypes: ['cr_reviewer'],
          maxCycles: 1,
          approvalPolicy: 'all',
          onBlock: 'notify_human',
        },
      }),
    ]),
    phaseWorkflowDefinition: definition([
      gateStep({
        id: 'default-phase-1',
        stepIndex: 1,
        config: {
          producerActivityType: 'developer',
          validatorActivityTypes: ['code_review_l1'],
          maxCycles: 3,
          approvalPolicy: 'all',
          onBlock: 'notify_human',
        },
      }),
      gateStep({
        id: 'default-phase-4',
        stepIndex: 4,
        config: {
          producerActivityType: 'phase_check',
          validatorActivityTypes: ['phase_check'],
          maxCycles: 1,
          approvalPolicy: 'all',
          onBlock: 'notify_human',
        },
      }),
    ]),
    crActivityRecords: [FINAL_RECORDS.design, FINAL_RECORDS.final],
    phases: [
      {
        phase: phase({ id: FINAL_PHASE_ID, phaseNumber: 2, phaseName: 'Ship' }),
        activityRecords: [FINAL_RECORDS.code, FINAL_RECORDS.check],
      },
    ],
  });
}

function followUp(n: number, stepId: string, ref: string, by: string): WorkItemProposalWire {
  const [first] = PAST_FOLLOW_UPS;
  if (first === undefined) throw new Error('fixture');
  const at = `2026-10-17T09:0${String(n)}:00.000Z`;
  return {
    ...first,
    id: `00000000-0000-4000-8000-0000000a000${String(n)}`,
    key: `review/cr-1/${stepId}/${ref}`,
    proposedBy: by,
    draft: { title: `Review follow-up: ${stepId}/${ref}`, description: ref },
    createdAt: at,
    updatedAt: at,
  };
}

const FINAL_FOLLOW_UPS: readonly WorkItemProposalWire[] = [
  // The final review's, at its once-run gate.
  followUp(1, 'default-cr-8--cr_reviewer', 'f1', 'cr_reviewer'),
  // The design gate's, at the gate that cycles.
  followUp(2, 'default-cr-3', 'c1', 'design_review_l3'),
  // The phase's code gate (cycles) and its final check (runs once).
  followUp(3, 'phase-2--default-phase-1', 'f2', 'code_review_l1'),
  followUp(4, 'phase-2--default-phase-4--phase_check', 'f3', 'phase_check'),
  // Not theirs: the same reviewer at another step, another phase, a near-miss id, another type.
  followUp(5, 'default-cr-3--cr_reviewer', 'x1', 'cr_reviewer'),
  followUp(6, 'default-cr-80--cr_reviewer', 'x2', 'cr_reviewer'),
  followUp(7, 'phase-1--default-phase-4--phase_check', 'x3', 'phase_check'),
  followUp(8, 'default-cr-8--cr_reviewer', 'x4', 'design_review_l3'),
];

function finalRefsOf(rec: (typeof FINAL_RECORDS)[keyof typeof FINAL_RECORDS]): string[] {
  return followUpsOfReview(FINAL_FOLLOW_UPS, rec, finalReviewSnapshot()).map(
    (p) => followUpKeyOf(p, 'cr-1')?.ref ?? '',
  );
}

describe('reviewFollowUpsModel — a gate that runs once', () => {
  it('reads the final review’s key, the reviewer’s type in its step id', () => {
    const final = FINAL_FOLLOW_UPS[0];
    const check = FINAL_FOLLOW_UPS[3];
    if (final === undefined || check === undefined) throw new Error('fixture');
    expect(followUpKeyOf(final, 'cr-1')).toEqual({
      stepId: 'default-cr-8--cr_reviewer',
      ref: 'f1',
    });
    expect(followUpKeyOf(check, 'cr-1')).toEqual({
      stepId: 'phase-2--default-phase-4--phase_check',
      ref: 'f3',
    });
  });

  it('gives the final review what it filed under its run’s step id, and nothing else', () => {
    expect(followUpStepIdOf(FINAL_RECORDS.final, finalReviewSnapshot())).toBe('default-cr-8');
    expect(finalRefsOf(FINAL_RECORDS.final)).toEqual(['f1']);
  });

  it('still gives a cycling gate’s review what it filed under the gate’s own id', () => {
    expect(finalRefsOf(FINAL_RECORDS.design)).toEqual(['c1']);
    expect(finalRefsOf(FINAL_RECORDS.code)).toEqual(['f2']);
  });

  it('gives a phase’s once-run gate its own phase’s, never another phase’s', () => {
    expect(followUpStepIdOf(FINAL_RECORDS.check, finalReviewSnapshot())).toBe(
      'phase-2--default-phase-4',
    );
    expect(finalRefsOf(FINAL_RECORDS.check)).toEqual(['f3']);
  });
});

describe('ReviewFollowUpList', () => {
  it('lists each with its status, its text, its reviewer and a link', () => {
    render(<ReviewFollowUpList followUps={PAST_FOLLOW_UPS.slice(0, 3)} labelOf={labelOf} />);
    expect(screen.getByText('Follow-ups (3)')).toBeTruthy();
    expect(screen.getByText(/1 waiting on a person on the Work items page/)).toBeTruthy();
    const rows = screen.getAllByTestId('review-follow-up');
    expect(rows.map((row) => row.dataset['status'])).toEqual(['pending', 'declined', 'accepted']);

    const [pending, , filed] = rows;
    if (pending === undefined || filed === undefined) throw new Error('rows');
    expect(pending.textContent).toContain(SECURITY_FOLLOW_UP);
    expect(pending.textContent).not.toContain('Review follow-up:');
    expect(pending.textContent).toContain('design_review_security');
    expect(within(pending).getByText('proposed').className).toContain(
      proposalStatusChip('pending'),
    );
    expect(within(pending).getByTestId('review-follow-up-link').getAttribute('href')).toBe(
      '/work-item-proposals/00000000-0000-4000-8000-0000000f0001',
    );

    expect(filed.textContent).toContain('Code Review L3');
    const link = within(filed).getByTestId('review-follow-up-link');
    expect(link.textContent).toBe('TD-12');
    expect(link.getAttribute('href')).toBe('/work-items?item=TD-12');
  });

  it('renders nothing without a follow-up', () => {
    const { container } = render(<ReviewFollowUpList followUps={[]} labelOf={labelOf} />);
    expect(container.firstChild).toBeNull();
  });
});

describe('ReviewFollowUps', () => {
  it('shows the page’s follow-ups of that review, named by the roster', () => {
    render(
      <StaticCrFollowUps proposals={PAST_FOLLOW_UPS}>
        <ReviewFollowUps record={recordOf('rec-code-l3-c2')} snapshot={pastCrSnapshot()} />
      </StaticCrFollowUps>,
    );
    const row = screen.getByTestId('review-follow-up');
    expect(row.textContent).toContain(CODE_FOLLOW_UP);
    expect(row.textContent).toContain('Code Review L3');
  });

  it('shows the final review’s follow-ups under its card', () => {
    render(
      <StaticCrFollowUps proposals={FINAL_FOLLOW_UPS}>
        <ReviewFollowUps record={FINAL_RECORDS.final} snapshot={finalReviewSnapshot()} />
      </StaticCrFollowUps>,
    );
    const rows = screen.getAllByTestId('review-follow-up');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain('default-cr-8--cr_reviewer/f1');
  });

  it('shows nothing outside the page’s read', () => {
    const { container } = render(
      <ReviewFollowUps record={recordOf('rec-code-l3-c2')} snapshot={pastCrSnapshot()} />,
    );
    expect(container.firstChild).toBeNull();
  });
});

describe('fetchCrFollowUps', () => {
  it('reads the change request’s proposals from the work item proposals API', async () => {
    // On the wire a change request id is a uuid; the snapshot fixture's is not.
    const wire = PAST_FOLLOW_UPS.map((p) => ({
      ...p,
      changeRequestId: '00000000-0000-4000-8000-000000000c01',
    }));
    const fetchMock = vi.fn((_input: string | URL, _init?: RequestInit) =>
      Promise.resolve(Response.json({ data: wire }, { status: 200 })),
    );
    vi.stubGlobal('fetch', fetchMock);
    const data = await fetchCrFollowUps('http://api.test', 't', 'cr-1');
    expect(data.map((p) => p.id)).toEqual(PAST_FOLLOW_UPS.map((p) => p.id));
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      'http://api.test/api/work-item-proposals?changeRequestId=cr-1',
    );
  });

  it('says why when the read fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('no', { status: 400 }))),
    );
    await expect(fetchCrFollowUps('http://api.test', 't', 'cr-1')).rejects.toThrow(
      'review follow-ups failed (400): no',
    );
  });
});
