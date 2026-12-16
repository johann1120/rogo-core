// @vitest-environment jsdom
// A review's verdict decides whether the stage runs again. It has to be
// readable on the card as a sentence — one panel covers every reviewer, so
// the prose ones are tested here too.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { expectFolded } from '../../../shared/lib/__fixtures__/brief';
import { record } from '../../../shared/lib/__fixtures__/snapshot';

import { ReviewPanel } from './ReviewPanel';

const payload = {
  verdict: 'revise',
  revisionId: 1,
  conditions: [],
  comments: [
    {
      id: 'c1',
      doc: 'design/design.md',
      sectionId: 'Coverage',
      comment: 'R4 is absent from the Coverage table entirely.',
      kind: 'must_fix',
    },
    {
      id: 'c2',
      doc: 'design/design.md',
      sectionId: 'Components',
      comment: 'Cite the correct range for the LICENSE component.',
      kind: 'must_fix',
    },
    {
      id: 'c3',
      doc: 'design/design.md',
      sectionId: 'Risks',
      comment: 'Consider naming the release checklist.',
      kind: 'suggestion',
    },
  ],
  mustAnswer: [],
};

const REFUSAL = {
  kind: 'gate' as const,
  issues: [],
  codes: ['attestation_confirm_reason_missing', 'attestation_contradicted_confirm_reason_missing'],
  obligationIds: ['check.e2e-validation#1', 'check.e2e-validation#2'],
};

function panel(outputData: Record<string, unknown> | null) {
  return <ReviewPanel record={record({ activityType: 'design_review_l1', outputData })} />;
}

describe('ReviewPanel', () => {
  afterEach(cleanup);

  it('says nothing was produced when there is no verdict', () => {
    render(panel(null));
    expect(screen.queryByTestId('review-panel')).toBeNull();
    expect(screen.getByText(/hasn.t produced one/)).toBeTruthy();
  });

  it('names the outcome and the comment count in the verdict sentence', () => {
    render(panel({ payload }));
    const verdict = screen.getByTestId('verdict');
    expect(verdict.textContent).toBe('Needs revision: 2 comments');
    expect(screen.getByText('revision 1')).toBeTruthy();
  });

  it('renders each must-fix comment as prose under its anchor', () => {
    render(panel({ payload }));
    expect(screen.getByText('Must fix (2)')).toBeTruthy();
    expect(screen.getByText('R4 is absent from the Coverage table entirely.')).toBeTruthy();
    expect(screen.getByText('design/design.md § Coverage')).toBeTruthy();
    expect(screen.getByText('Suggestions (1)')).toBeTruthy();
  });

  // A comment is a list since 2026-09-24, its first entry the summary: a
  // must-fix comment shows its summary under its anchor with the rest folded,
  // and a suggestion the same inside the Suggestions fold.
  it('draws a two-fact must-fix comment and suggestion as summary lines, the rest folded', () => {
    render(
      panel({
        payload: {
          ...payload,
          comments: [
            {
              id: 'c1',
              doc: 'design/design.md',
              sectionId: 'Coverage',
              comment: ['R4 is not covered.', 'The Coverage table has no row for it.'],
              kind: 'must_fix',
            },
            {
              id: 'c2',
              doc: 'design/design.md',
              sectionId: 'Risks',
              comment: ['Name the release checklist.', 'It is the rollback plan.'],
              kind: 'suggestion',
            },
          ],
        },
      }),
    );
    const mustFix = expectFolded('R4 is not covered.', ['The Coverage table has no row for it.']);
    expect(mustFix.parentElement?.closest('details')).toBeNull();
    const suggestion = expectFolded('Name the release checklist.', ['It is the rollback plan.']);
    expect(
      suggestion.parentElement?.closest('details')?.querySelector('summary')?.textContent,
    ).toBe('Suggestions (1)');
  });

  it('reads a human reviewer’s verdict from structuredVerdict', () => {
    render(panel({ structuredVerdict: { ...payload, verdict: 'approve', comments: [] } }));
    expect(screen.getByTestId('verdict').textContent).toBe('Approved');
  });

  // An answer is a list since 2026-09-25; a verdict stored before holds a
  // string. Both render — one fact as a line, two as the summary with the
  // other folded.
  it('renders must-answer answers stored as a string and as a list', () => {
    render(
      panel({
        structuredVerdict: {
          ...payload,
          verdict: 'approve',
          comments: [],
          mustAnswer: [
            { questionId: 'dq-1', answer: 'One hour is fine.' },
            { questionId: 'dq-2', answer: ['Keep the v1 route.', 'Retire it in Q3.'] },
          ],
        },
      }),
    );
    expect(screen.getByText('Open questions answered (2)')).toBeTruthy();
    expect(screen.getByText('One hour is fine.')).toBeTruthy();
    expect(screen.getByText('One hour is fine.').dataset['slot']).toBe('brief');
    expectFolded('Keep the v1 route.', ['Retire it in Q3.']);
  });

  it('approves with nothing to say — the verdict sentence and nothing else', () => {
    render(panel({ structuredVerdict: { verdict: 'approve', comments: [], conditions: [] } }));
    const root = screen.getByTestId('review-panel');
    expect(screen.getByTestId('verdict').textContent).toBe('Approved');
    expect(root.querySelector('section')).toBeNull();
  });

  it('renders a plan review’s phase anchors and out-of-scope acceptances', () => {
    render(
      panel({
        payload: {
          verdict: 'revise',
          comments: [
            { id: 'c1', phaseId: 'P2', comment: 'Phase 2 has no rollback.' },
            { id: 'c2', phaseId: 'P1', stepId: 'S3', comment: 'The step has no test.' },
          ],
          acceptedOutOfScope: [{ id: 'R7', reason: 'Deferred to the follow-up CR.' }],
        },
      }),
    );
    expect(screen.getByText('P2')).toBeTruthy();
    // One step of a phase (design-review-convergence 8.2).
    expect(screen.getByText('P1.S3')).toBeTruthy();
    expect(screen.getByText('Phase 2 has no rollback.')).toBeTruthy();
    expect(screen.getByText('Accepted as out of scope (1)')).toBeTruthy();
    expect(screen.getByText('Deferred to the follow-up CR.')).toBeTruthy();
  });

  // A prose reviewer has no contract — `decision` plus a markdown blob. It
  // gets the same verdict sentence, because a reader should not have to know
  // which kind of reviewer ran to know where the change request stands.
  it('renders a prose reviewer’s decision and comments', () => {
    render(
      panel({
        shape: 'review_decision',
        decision: 'rejected',
        comments: '## Findings\n\nThe migration is not reversible.',
      }),
    );
    expect(screen.getByTestId('verdict').textContent).toBe('Needs revision');
    expect(screen.getByText('The migration is not reversible.')).toBeTruthy();
  });

  it('reads the merge gate’s contract verdict as the reviewer it is', () => {
    render(
      panel({
        shape: 'structured',
        decision: 'rejected',
        comments:
          'Merge blocked — 1 issue(s).\n\nPhase 2 never landed the migration.\n\n[blocker] The migration in phase 2 is missing.',
        payload: {
          decision: 'rejected',
          comments: 'Phase 2 never landed the migration.',
          issues: [{ severity: 'blocker', description: 'The migration in phase 2 is missing.' }],
        },
      }),
    );
    expect(screen.getByTestId('verdict').textContent).toBe('Needs revision');
    expect(screen.getByText(/Phase 2 never landed the migration\./)).toBeTruthy();
  });

  it('shows conditions with the checkpoint that discharges them', () => {
    render(
      panel({
        payload: {
          verdict: 'approve_with_conditions',
          revisionId: 2,
          comments: [],
          conditions: [{ id: 'cond-1', condition: 'Add a rollback note', checkAt: 'planning' }],
          mustAnswer: [],
        },
      }),
    );
    expect(screen.getByTestId('verdict').textContent).toBe('Approved with 1 condition');
    expect(screen.getByText('checked in planning')).toBeTruthy();
    expect(screen.getByText('Add a rollback note')).toBeTruthy();
  });

  it('shows the assurance level the gate told this validator, and nothing when untold', () => {
    render(
      <ReviewPanel
        record={record({
          activityType: 'design_review_l2',
          inputData: { parameters: { assuranceLevel: 2 } },
          outputData: { payload },
        })}
      />,
    );
    expect(screen.getByText('L2')).toBeTruthy();

    cleanup();
    render(panel({ payload }));
    expect(screen.queryByText(/^L[123]$/)).toBeNull();
  });

  it('shows a concern chip for a single-concern validator, derived from the activity type', () => {
    render(
      <ReviewPanel
        record={record({ activityType: 'design_review_security', outputData: { payload } })}
      />,
    );
    expect(screen.getByText('security')).toBeTruthy();

    cleanup();
    render(panel({ payload }));
    expect(screen.queryByText('security')).toBeNull();
  });

  // Plan review widens the verdict set past design review's three: `defer`
  // (L2, Stage-Gate's "recycle"), `hold` and `kill` (L3) — each reads as
  // "<Label>: <its meaning>", and `kill` is the only destructive tone.
  it.each([
    ['defer', 'Deferred: The plan is fine'],
    ['hold', 'On hold: The plan cannot be judged yet'],
    ['kill', 'Killed: The plan should not be built'],
  ])('renders the plan-review verdict %s with its meaning', (verdict, expectedPrefix) => {
    render(
      panel({
        payload: {
          verdict,
          comments: [{ id: 'c1', phaseId: 'P1', comment: 'Reason for the call.' }],
          acceptedOutOfScope: [],
        },
      }),
    );
    expect(screen.getByTestId('verdict').textContent).toContain(expectedPrefix);
  });

  it('gives kill a destructive tone, distinct from revise', () => {
    render(
      panel({
        payload: {
          verdict: 'kill',
          comments: [{ id: 'c1', phaseId: 'P1', comment: 'This should not be built.' }],
          acceptedOutOfScope: [],
        },
      }),
    );
    expect(screen.getByTestId('verdict').querySelector('span')?.className).toContain('destructive');
  });

  it('shows a count for requirements accepted as out of scope', () => {
    render(
      panel({
        payload: {
          verdict: 'revise',
          comments: [{ id: 'c1', phaseId: 'P1', comment: 'Still missing R4.' }],
          acceptedOutOfScope: [{ id: 'R7', reason: 'Deferred to the follow-up CR.' }],
        },
      }),
    );
    expect(screen.getByText('Accepted as out of scope (1)')).toBeTruthy();
  });

  // The real contract's fields are `documentId` / `status` / `reason` /
  // `locator`, and its statuses are `holds` / `not_applicable` / `waived`.
  // The old test invented `path` + `missing_section`, so it passed while the
  // panel read a field that never arrives and filtered on an `ok` that does
  // not exist — six PASSING rows rendered as blank orange "— holds" lines
  // under a heading that called them misses. A review's own rows predate the
  // obligation ledger; they show through its per-document fallback.
  it('lists a document the review did not hold the work to, with its reason', () => {
    render(
      panel({
        payload: {
          verdict: 'approve',
          comments: [],
          conditions: [],
          documentConformance: [
            {
              documentId: 'rule.api-change-has-test',
              status: 'holds',
              locator: 'server/getting-paid.test.ts',
              reason: 'Supertest cases named beside each changed route.',
            },
            {
              documentId: 'arch.layering',
              status: 'not_applicable',
              reason: 'No module boundary is crossed by this change.',
            },
          ],
        },
      }),
    );
    const text = screen.getByTestId('obligation-ledger').textContent;
    expect(text).toContain('Documents not held to');
    expect(text).toContain('arch.layering');
    expect(text).toContain('not applicable');
    expect(text).toContain('No module boundary is crossed by this change.');
    // `holds` is the rule SATISFIED — never listed as an exception.
    expect(text).not.toContain('rule.api-change-has-test');
  });

  it('renders no conformance section when every document holds', () => {
    render(
      panel({
        payload: {
          verdict: 'approve',
          comments: [],
          conditions: [],
          documentConformance: [
            { documentId: 'arch.layering', status: 'holds', locator: 'server/db.ts' },
          ],
        },
      }),
    );
    expect(screen.queryByText(/Documents not held to/)).toBeNull();
  });

  // A reviewer's own refused submits show on its card (in-session-doer-validation 11.4).
  it('shows the reviewer’s refused submits and its accepted one, and no section without them', () => {
    render(
      <ReviewPanel
        record={record({
          activityType: 'design_review_l1',
          outputData: {
            contractId: 'design_review@1',
            payload: { ...payload, verdict: 'approve' },
          },
          submitRejections: [REFUSAL],
          lastRejection: 'upstreamConformance confirms #1 but gives no reason.',
          submitAttempts: 2,
        })}
      />,
    );
    const timeline = screen.getByTestId('validation-timeline');
    expect(timeline.textContent).toContain('Checks before it delivered');
    expect(screen.getByTestId('validation-refusal-codes').textContent).toBe(
      'attestation_confirm_reason_missing, attestation_contradicted_confirm_reason_missing',
    );
    expect(screen.getByTestId('validation-accepted').textContent).toBe('Submit 2 accepted');
    cleanup();
    render(panel({ structuredVerdict: { verdict: 'approve', comments: [], conditions: [] } }));
    expect(screen.queryByTestId('validation-timeline')).toBeNull();
  });
});
