// @vitest-environment jsdom
// The park banner says what the reviewer said (_plans/reason-lists-headline-
// first.md Phase 3): a review gate that ran out of cycles shows each
// rejecting review's lists on `Brief` — the summary as the line, the rest
// folded — in place of the gate's "N cycles exhausted"; every other park
// keeps its server-written reason. A plain problem object.

import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { expectFolded } from '../../../shared/lib/__fixtures__/brief';
import {
  activityStep,
  snapshot as buildSnapshot,
  definition,
  gateStep,
} from '../../../shared/lib/__fixtures__/snapshot';
import type { CrProblem } from '../../lib/snapshotTypes';
import { isBaseParkReason, ProblemBanner, problemStepLabel } from './ProblemBanner';

afterEach(cleanup);

const EXHAUSTED = 'gate cycle: 1 cycles exhausted with must-fix comments outstanding';

function problem(over: Partial<CrProblem> = {}): CrProblem {
  return {
    kind: 'blocked',
    reason: EXHAUSTED,
    stepIndex: 8,
    phaseId: null,
    activityType: 'cr_reviewer',
    activityRecordId: 'a-review',
    overridable: true,
    at: '2026-10-08T00:54:00Z',
    ...over,
  };
}

const LABELS = new Map([
  ['cr_reviewer', 'Final review'],
  ['design_review_l2', 'Design review (L2)'],
]);
const label = (activityType: string) => LABELS.get(activityType) ?? activityType;

describe('ProblemBanner', () => {
  it('says what the rejecting reviewer said, summary first, the rest folded', () => {
    render(
      <ProblemBanner
        stepLabel="Final review (merge gate)"
        reviewerLabel={label}
        problem={problem({
          reviews: [
            {
              activityType: 'cr_reviewer',
              activityRecordId: 'a-review',
              lists: [
                [
                  'Merge conflict with a later hand commit to the same picker code — pick which behaviour wins.',
                  'The hand commit on main reorders the picker by recency.',
                ],
              ],
            },
          ],
        })}
      />,
    );
    const banner = screen.getByTestId('cr-problem');
    expect(banner.textContent).toContain('⚠ Blocked at Final review (merge gate).');
    expect(banner.textContent).not.toContain(EXHAUSTED);
    const reviews = screen.getByTestId('cr-problem-reviews');
    expect(within(reviews).getByText('Final review sent it back')).toBeTruthy();
    expectFolded(
      'Merge conflict with a later hand commit to the same picker code — pick which behaviour wins.',
      ['The hand commit on main reorders the picker by recency.'],
      reviews,
    );
    // What to do is the park's offers, never a sentence of the banner's own
    // (_plans/next-actions.md 4.5).
    expect(banner.textContent).not.toMatch(/Resume runs|override it/);
  });

  it('shows each rejecting review, and each of a review’s lists', () => {
    render(
      <ProblemBanner
        stepLabel="Design review"
        reviewerLabel={label}
        problem={problem({
          reviews: [
            {
              activityType: 'design_review_l2',
              activityRecordId: 'a-1',
              lists: [
                ['R4 is not covered.', 'The Coverage table has no row for it.'],
                ['No runbook.'],
              ],
            },
            {
              activityType: 'design_review_ops',
              activityRecordId: 'a-2',
              lists: [['No alerting.']],
            },
          ],
        })}
      />,
    );
    const items = within(screen.getByTestId('cr-problem-reviews')).getAllByRole('listitem');
    expect(items.map((li) => li.querySelector('span')?.textContent)).toEqual([
      'Design review (L2) sent it back',
      'design_review_ops sent it back',
    ]);
    expectFolded('R4 is not covered.', ['The Coverage table has no row for it.']);
    expect(screen.getByText('No runbook.').dataset['slot']).toBe('brief');
    expect(screen.getByText('No alerting.').dataset['slot']).toBe('brief');
  });

  it('keeps the server-written reason for a park with no reviews', () => {
    render(
      <ProblemBanner
        stepLabel={null}
        problem={problem({ reason: 'post-run: push failed', overridable: false, reviews: [] })}
      />,
    );
    const banner = screen.getByTestId('cr-problem');
    expect(banner.textContent).toContain('⚠ Blocked: post-run: push failed');
    expect(screen.queryByTestId('cr-problem-reviews')).toBeNull();
  });

  // A long server reason (a non-converging review's whole revise brief) shows its first
  // line; the rest folds, closed by default, so the banner never takes the page.
  it('shows a multi-line reason headline-first, the rest folded', () => {
    const rest = `## New this round\n${'- a finding with its claim diff\n'.repeat(40)}`;
    render(
      <ProblemBanner
        stepLabel="Detailed design review"
        problem={problem({
          reason: `The detailed_design review is not converging.\n${rest}`,
          overridable: false,
          reviews: [],
        })}
      />,
    );
    const banner = screen.getByTestId('cr-problem');
    expect(banner.querySelector('p')?.textContent).toBe(
      '⚠ Blocked at Detailed design review: The detailed_design review is not converging.',
    );
    const fold = screen.getByTestId('cr-problem-reason');
    expect(fold.hasAttribute('open')).toBe(false);
    expect(screen.getByTestId('cr-problem-reason-text').textContent).toBe(rest.trim());
  });

  it('cuts a one-line reason past 300 characters and folds it whole', () => {
    const long = 'x'.repeat(500);
    render(<ProblemBanner stepLabel={null} problem={problem({ reason: long, reviews: [] })} />);
    const head = screen.getByTestId('cr-problem').querySelector('p')?.textContent ?? '';
    expect(head).toBe(`⚠ Blocked: ${'x'.repeat(300)}…`);
    expect(screen.getByTestId('cr-problem-reason-text').textContent).toBe(long);
  });

  it('shows one short line past the headline as text, not folded (prod nexus-pipeline CR-6)', () => {
    const next = 'The agent cannot settle this itself. Settle it, then redo the step that owns it.';
    render(
      <ProblemBanner
        stepLabel="Code review"
        problem={problem({ reason: `Plan step S5 — readiness was not read\n${next}`, reviews: [] })}
      />,
    );
    expect(screen.getByTestId('cr-problem').querySelector('p')?.textContent).toBe(
      '⚠ Blocked at Code review: Plan step S5 — readiness was not read',
    );
    expect(screen.getByTestId('cr-problem-next').textContent).toBe(next);
    expect(screen.queryByTestId('cr-problem-reason')).toBeNull();
  });

  it('folds nothing for a one-line reason', () => {
    render(
      <ProblemBanner stepLabel={null} problem={problem({ reason: 'post-run: push failed' })} />,
    );
    expect(screen.queryByTestId('cr-problem-reason')).toBeNull();
  });

  // run-logging-and-error-handling 2.11: what the failure was decided on, folded under the
  // reason, whole and as written; nothing when the snapshot carries none.
  it('folds the evidence under the reason, whole, closed by default', () => {
    const reply = `{"call": "supports"\n${'The answer cites the rule. '.repeat(60)}VERDICT: maybe`;
    render(
      <ProblemBanner
        stepLabel="Solution architect"
        problem={problem({
          reason: 'The obligation judge could not judge check.harness-change',
          overridable: false,
          reviews: [],
          evidence: reply,
        })}
        offered={<p>THE OFFERS</p>}
      />,
    );
    const banner = screen.getByTestId('cr-problem');
    const fold = within(banner).getByTestId('cr-problem-evidence');
    expect(fold.tagName).toBe('DETAILS');
    expect(fold.hasAttribute('open')).toBe(false);
    expect(within(fold).getByText('Evidence').tagName).toBe('SUMMARY');
    expect(within(fold).getByTestId('cr-problem-evidence-text').textContent).toBe(reply);
    // Under the reason, before the offers.
    const text = banner.textContent;
    expect(text.indexOf('could not judge')).toBeLessThan(text.indexOf('VERDICT: maybe'));
    expect(text.indexOf('VERDICT: maybe')).toBeLessThan(text.indexOf('THE OFFERS'));
  });

  it('shows no evidence fold when the problem carries none', () => {
    render(<ProblemBanner stepLabel={null} problem={problem({ reviews: [] })} />);
    expect(screen.queryByTestId('cr-problem-evidence')).toBeNull();
    render(
      <ProblemBanner stepLabel={null} problem={problem({ reviews: [], evidence: '  \n ' })} />,
    );
    expect(screen.queryByTestId('cr-problem-evidence')).toBeNull();
  });

  it('keeps the reason for a snapshot that carries no reviews at all', () => {
    render(<ProblemBanner stepLabel="Final review" problem={problem()} />);
    expect(screen.getByTestId('cr-problem').textContent).toContain(
      `⚠ Blocked at Final review: ${EXHAUSTED}`,
    );
  });

  // A failed run says it ended; a park says no next step of its own — it shows the park's offers
  // it is handed (_plans/next-actions.md 4.5), under its reason.
  it('a failed run says it ended; a park shows its offers, and says no advice of its own', () => {
    render(
      <ProblemBanner
        stepLabel={null}
        problem={problem({ kind: 'failed', reason: 'release plan has no phases', stepIndex: null })}
        offered={<p>NEVER SHOWN</p>}
      />,
    );
    const failed = screen.getByTestId('cr-problem').textContent;
    expect(failed).toContain('✗ Failed: release plan has no phases');
    expect(failed).toContain('The run has ended; nothing more runs on it.');
    expect(failed).not.toContain('NEVER SHOWN');
    cleanup();
    render(
      <ProblemBanner
        stepLabel={null}
        problem={problem({
          overridable: false,
          reviews: [],
          reason: 'session capped (1 of 1 used)',
        })}
        offered={<p>Revise again</p>}
      />,
    );
    const parked = screen.getByTestId('cr-problem').textContent;
    expect(parked).toContain('⚠ Blocked: session capped (1 of 1 used)');
    expect(parked).toContain('Revise again');
    expect(parked).not.toMatch(/Resume runs|Raise the step/);
  });
});

const developerGate = (id: string, stepIndex: number, label: string) =>
  gateStep({
    id,
    stepIndex,
    config: {
      producerActivityType: 'developer',
      validatorActivityTypes: ['code_review_l3'],
      maxCycles: 10,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
      label,
    },
  });

// The step a park is named by: a review gate by its gate, whatever record
// the api found for it; anything else by its activity.
describe('problemStepLabel', () => {
  const FINAL = gateStep({
    id: 'step-final',
    stepIndex: 8,
    config: {
      producerActivityType: 'cr_reviewer',
      validatorActivityTypes: ['cr_reviewer'],
      maxCycles: 1,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
      label: 'Final review (merge gate)',
    },
  });
  const DESIGN = gateStep({
    id: 'step-design',
    stepIndex: 3,
    config: {
      producerActivityType: 'solution_architect',
      validatorActivityTypes: ['design_review_l1'],
      maxCycles: 3,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
      label: 'Design review',
    },
  });
  const state = (problemOver: Partial<CrProblem>, over = {}) =>
    buildSnapshot({
      activities: [
        { activityType: 'cr_reviewer', displayName: 'CR Reviewer' },
        { activityType: 'developer', displayName: 'Developer' },
      ],
      workflowDefinition: definition([DESIGN, FINAL]),
      phaseWorkflowDefinition: definition([
        activityStep({ stepIndex: 1, activityType: 'developer' }),
      ]),
      problem: problem(problemOver),
      ...over,
    });

  it('names a base park by the base check, not by the step that was running (prod CR-3)', () => {
    const red =
      'The base `44ce4c5f13ab` fails `npm run test`:\n- a.test.ts > adds\n\nFix this on `develop`, then restart this change request.';
    expect(problemStepLabel(state({ activityType: 'developer', reason: red }))).toBe(
      'Base Verification',
    );
    expect(isBaseParkReason('install broke\n\nResume to run the base checks again.')).toBe(true);
    expect(isBaseParkReason('The developer timed out')).toBe(false);
    expect(isBaseParkReason(null)).toBe(false);
  });

  it('names the merge gate’s park by the gate, not by its reviewer’s record', () => {
    expect(problemStepLabel(state({ stepIndex: 8, activityType: 'cr_reviewer' }))).toBe(
      'Final review (merge gate)',
    );
  });

  it('names any park of a gate step by the gate — a post-run failure on its reviewer too', () => {
    expect(
      problemStepLabel(
        state({
          stepIndex: 3,
          activityType: 'design_review_l1',
          reason: 'post-run: push failed',
          overridable: false,
        }),
      ),
    ).toBe('Design review');
  });

  it('names a park of an activity step by its activity', () => {
    expect(
      problemStepLabel(
        state({ stepIndex: 1, phaseId: 'phase-1', activityType: 'developer', overridable: false }),
      ),
    ).toBe('Developer');
  });

  it('falls back to the gate the park named when the definition does not hold the step', () => {
    expect(
      problemStepLabel(
        state(
          { stepIndex: 12, activityType: 'cr_reviewer' },
          {
            parkedGate: { stepIndex: 12, phaseId: null, producer: 'cr_reviewer', reason: null },
          },
        ),
      ),
    ).toBe('Final review (merge gate)');
  });

  it('names a phase gate’s park by that gate when its producer also owns the merge gate (prod nexus-pipeline CR-6)', () => {
    const snapshot = buildSnapshot({
      activities: [{ activityType: 'developer', displayName: 'Developer' }],
      workflowDefinition: definition([developerGate('merge', 8, 'Final review (merge gate)')]),
      phaseWorkflowDefinition: definition([developerGate('code', 2, 'Code review')]),
      problem: problem({ stepIndex: 2, phaseId: 'phase-4', activityType: 'code_review_l3' }),
    });
    expect(problemStepLabel(snapshot)).toBe('Code review');
  });

  it('names nothing for a failed run', () => {
    expect(
      problemStepLabel(state({ kind: 'failed', stepIndex: null, activityType: null })),
    ).toBeNull();
  });
});
