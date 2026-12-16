// @vitest-environment jsdom
// `cr_review@1` — the merge gate's verdict. The decision sentence names the
// outcome, `Numbers` carries the issue/blocker counts, and the reviewer's
// write-up is its facts under "Agent's note", with the full text one click
// away.

import { submitReviewSchema } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { expectFolded } from '../../../../shared/lib/__fixtures__/brief';
import { record } from '../../../../shared/lib/__fixtures__/snapshot';

import { CrReviewPanel } from './CrReviewPanel';

const REFUSAL = {
  kind: 'gate' as const,
  issues: [],
  codes: ['attestation_confirm_reason_missing', 'attestation_contradicted_confirm_reason_missing'],
  obligationIds: ['check.e2e-validation#1', 'check.e2e-validation#2'],
};

function payload(over: Record<string, unknown> = {}) {
  return submitReviewSchema.parse({
    decision: 'approved',
    comments: ['Looks good overall.'],
    issues: [],
    ...over,
  });
}

function panel(over: Record<string, unknown> = {}) {
  return (
    <CrReviewPanel
      record={record({
        activityType: 'cr_reviewer',
        outputData: { contractId: 'cr_review@1', payload: payload(over) },
      })}
    />
  );
}

afterEach(cleanup);

describe('CrReviewPanel', () => {
  it('renders an approved decision with issues in the open body list', () => {
    render(
      panel({
        decision: 'approved',
        comments: ['Solid change.'],
        issues: [
          { severity: 'minor', description: ['Prefer const over let here.'] },
          { severity: 'note', description: ['Consider a follow-up ticket.'] },
        ],
      }),
    );
    const root = screen.getByTestId('cr-review-panel');
    expect(screen.getByTestId('verdict').textContent).toBe('Approved for merge');
    expect(screen.getByTestId('numbers').textContent).toContain('2');
    const issues = screen.getByTestId('cr-review-issues').textContent;
    expect(issues).toContain('Prefer const over let here.');
    expect(issues).toContain('Consider a follow-up ticket.');
    expect(root.querySelector('[data-testid="cr-review-issues-folded-wrap"]')).toBeNull();
  });

  it('shows the merge-blocked sentence naming the blocker count, folding minor/note away', () => {
    render(
      panel({
        decision: 'rejected',
        comments: ['This cannot merge as written.'],
        issues: [
          { severity: 'note', description: ['Nice test coverage.'] },
          { severity: 'blocker', description: ['SQL injection in the query builder.'] },
          { severity: 'minor', description: ['Rename this variable.'] },
          { severity: 'major', description: ['Missing null check on the response.'] },
        ],
      }),
    );
    const verdict = screen.getByTestId('verdict');
    expect(verdict.textContent).toContain('Merge blocked');
    expect(verdict.textContent).toContain('1 issue');

    const openList = screen.getByTestId('cr-review-issues');
    expect(openList.textContent).toContain('SQL injection in the query builder.');
    expect(openList.textContent).toContain('Missing null check on the response.');
    expect(openList.textContent).not.toContain('Rename this variable.');
    expect(openList.textContent).not.toContain('Nice test coverage.');

    const blockerIndex = openList.textContent.indexOf('SQL injection');
    const majorIndex = openList.textContent.indexOf('Missing null check');
    expect(blockerIndex).toBeGreaterThanOrEqual(0);
    expect(blockerIndex).toBeLessThan(majorIndex);

    const foldedList = screen.getByTestId('cr-review-issues-folded');
    expect(foldedList.textContent).toContain('Nice test coverage.');
    expect(foldedList.textContent).toContain('Rename this variable.');
  });

  it('keeps minor/note issues in the open list when there is no blocker', () => {
    render(
      panel({
        decision: 'approved',
        comments: ['A few nits, nothing blocking.'],
        issues: [
          { severity: 'minor', description: ['Consider extracting this helper.'] },
          { severity: 'note', description: ['Good use of the existing util.'] },
        ],
      }),
    );
    expect(screen.queryByTestId('cr-review-issues-folded-wrap')).toBeNull();
    const openList = screen.getByTestId('cr-review-issues');
    expect(openList.textContent).toContain('Consider extracting this helper.');
    expect(openList.textContent).toContain('Good use of the existing util.');
  });

  it('renders no issue list for zero issues', () => {
    render(panel({ decision: 'approved', comments: ['Nothing to report.'], issues: [] }));
    expect(screen.queryByTestId('cr-review-issues')).toBeNull();
  });

  it('shows the write-up’s summary as the agent note, the rest folded, the full text behind a click', () => {
    render(
      panel({
        decision: 'rejected',
        comments: [
          'The auth flow regresses under concurrent requests.',
          'The race is in session.ts.',
        ],
        issues: [{ severity: 'major', description: ['Session refresh races.'] }],
      }),
    );
    expectFolded(
      'The auth flow regresses under concurrent requests.',
      ['The race is in session.ts.'],
      screen.getByTestId('agent-note'),
    );
    expect(screen.getAllByText(/The race is in session\.ts/)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Read the full review' }));
    expect(screen.getAllByText(/The race is in session\.ts/)).toHaveLength(2);
  });

  it('draws a two-fact issue as severity and its summary, the rest folded', () => {
    render(
      panel({
        decision: 'rejected',
        issues: [
          {
            severity: 'blocker',
            description: ['SQL is built by string concat.', 'The id comes from the request.'],
          },
        ],
      }),
    );
    const issue = expectFolded(
      'SQL is built by string concat.',
      ['The id comes from the request.'],
      screen.getByTestId('cr-review-issues'),
    );
    expect(issue.closest('li')?.textContent).toMatch(/^blocker/);
  });

  // A record written before `comments` and the issue `description` became
  // lists holds strings. Read through the stored schema, each is one fact —
  // never a blank card.
  it('renders a record stored with string comments and descriptions', () => {
    render(
      <CrReviewPanel
        record={record({
          activityType: 'cr_reviewer',
          outputData: {
            contractId: 'cr_review@1',
            payload: {
              decision: 'rejected',
              comments: 'This cannot merge as written.',
              issues: [{ severity: 'blocker', description: 'SQL injection in the builder.' }],
            },
          },
        })}
      />,
    );
    expect(screen.getByTestId('verdict').textContent).toContain('Merge blocked');
    expect(screen.getByTestId('agent-note').textContent).toContain('This cannot merge as written.');
    expect(screen.getByTestId('cr-review-issues').textContent).toContain(
      'SQL injection in the builder.',
    );
  });

  it('returns null when the payload does not parse', () => {
    const { container } = render(
      <CrReviewPanel
        record={record({
          activityType: 'cr_reviewer',
          outputData: { contractId: 'cr_review@1', payload: { decision: 'maybe' } },
        })}
      />,
    );
    expect(container.textContent).toBe('');
  });

  it('renders nothing for a record with no output', () => {
    const { container } = render(<CrReviewPanel record={null} />);
    expect(container.textContent).toBe('');
  });

  it('shows the reviewer’s refused submits on its card, and nothing for a run without any', () => {
    render(
      <CrReviewPanel
        record={record({
          activityType: 'cr_reviewer',
          outputData: { contractId: 'cr_review@1', payload: payload() },
          submitRejections: [REFUSAL],
          lastRejection: 'Give a reason.',
          submitAttempts: 2,
        })}
      />,
    );
    expect(screen.getByTestId('validation-refusal-codes').textContent).toContain(
      'attestation_contradicted_confirm_reason_missing',
    );
    expect(screen.getByTestId('validation-accepted').textContent).toBe('Submit 2 accepted');
    cleanup();
    render(panel());
    expect(screen.queryByTestId('validation-timeline')).toBeNull();
  });
});
