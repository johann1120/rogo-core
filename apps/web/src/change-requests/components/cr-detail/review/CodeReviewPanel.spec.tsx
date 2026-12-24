// @vitest-environment jsdom
// `code_review@1` rendered for whoever has to act on it. The verdict
// sentence names the outcome; each finding's `file:line` is a real button
// that opens the diff at that line; a failed run never renders blank.

import { submitCodeReviewSchema } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { expectFolded } from '../../../../shared/lib/__fixtures__/brief';
import { record } from '../../../../shared/lib/__fixtures__/snapshot';

import { CodeReviewPanel } from './CodeReviewPanel';

const REFUSAL = {
  kind: 'gate' as const,
  issues: [],
  codes: ['attestation_confirm_reason_missing', 'attestation_contradicted_confirm_reason_missing'],
  obligationIds: ['check.e2e-validation#1', 'check.e2e-validation#2'],
};

function finding(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'f1',
    file: 'apps/api/src/core/x.ts',
    line: 42,
    quote: 'const result = compute(input);',
    finding: ['Result is never checked for null before use.'],
    category: 'correctness',
    severity: 'major',
    verification: 'static_confirmed',
    ...over,
  };
}

function payload(
  over: Record<string, unknown> = {},
): ReturnType<typeof submitCodeReviewSchema.parse> {
  return submitCodeReviewSchema.parse({
    verdict: 'approve',
    findings: [],
    summary: ['Clean change, nothing to flag.'],
    ...over,
  });
}

function panel(
  outputData: Record<string, unknown>,
  options: {
    readonly activityType?: string;
    readonly assuranceLevel?: number;
    readonly status?: string;
    readonly errorMessage?: string;
  } = {},
) {
  const inputData =
    options.assuranceLevel === undefined
      ? null
      : { parameters: { assuranceLevel: options.assuranceLevel } };
  return (
    <CodeReviewPanel
      record={record({
        activityType: options.activityType ?? 'code_review_l2',
        outputData,
        inputData,
        ...(options.status !== undefined && { status: options.status }),
        ...(options.errorMessage !== undefined && { errorMessage: options.errorMessage }),
      })}
    />
  );
}

afterEach(cleanup);

describe('CodeReviewPanel', () => {
  it('renders nothing for a record with no output that has not failed', () => {
    const { container } = render(panel({}));
    expect(container.textContent).toBe('');
  });

  it('renders the failure reason for a failed run, never a blank card', () => {
    render(panel({}, { status: 'failed', errorMessage: 'Session timed out.' }));
    expect(screen.getByTestId('code-review-panel').textContent).toContain('Session timed out.');
  });

  it('approves with no findings', () => {
    render(panel({ payload: payload({ findings: [] }) }));
    expect(screen.getByTestId('verdict').textContent).toContain('Approved');
    expect(screen.getByTestId('numbers').textContent).toContain('0');
  });

  it('needs revision, naming the blocking and major counts', () => {
    render(
      panel({
        payload: payload({
          verdict: 'revise',
          findings: [
            finding({ id: 'f1', severity: 'blocking', finding: ['SQL built via string concat.'] }),
            finding({ id: 'f2', severity: 'major' }),
          ],
        }),
      }),
    );
    const verdict = screen.getByTestId('verdict');
    expect(verdict.textContent).toContain('Needs revision');
    expect(verdict.textContent).toContain('1 blocking');
    expect(verdict.textContent).toContain('1 major');
    expect(screen.getByText('SQL built via string concat.')).toBeTruthy();
  });

  // No submit carries `split_required` since Phase 1 (cr-throughput-review-and-verification),
  // so the record is raw — as an old review stored it.
  it('reads too large to review in one pass, naming the line count', () => {
    render(
      panel({
        payload: { verdict: 'split_required', changedLoc: 940, summary: ['Past the window.'] },
      }),
    );
    expect(screen.getByTestId('verdict').textContent).toContain('940 lines changed');
  });

  // Phase 1: no review window, so a large diff carries no flag and a new review no line count.
  it('flags nothing about the size of the batch', () => {
    render(panel({ payload: payload({ verdict: 'approve' }) }));
    const panelText = screen.getByTestId('code-review-panel').textContent;
    expect(panelText).not.toContain('over the review window');
    expect(panelText).not.toContain('lines reviewed');
  });

  it('opens the diff at the finding’s line when the file button is clicked', () => {
    render(
      panel({
        payload: payload({
          verdict: 'revise',
          findings: [finding()],
        }),
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: /apps\/api\/src\/core\/x\.ts/ }));
    expect(screen.getByText('No changes captured for this file.')).toBeTruthy();
  });

  it('folds minor/nit findings away once a blocking or major finding is present', () => {
    render(
      panel({
        payload: payload({
          verdict: 'revise',
          findings: [
            finding({ id: 'f1', severity: 'blocking', finding: ['Blocking issue.'] }),
            finding({ id: 'f2', severity: 'minor', finding: ['Minor issue.'] }),
            finding({ id: 'f3', severity: 'nit', finding: ['Nit issue.'] }),
          ],
        }),
      }),
    );
    expect(screen.getByText('Blocking issue.')).toBeTruthy();
    expect(screen.getByTestId('code-review-folded-findings')).toBeTruthy();
  });

  it('shows the dropped-finding count only when it is nonzero', () => {
    render(panel({ payload: payload(), droppedFindingCount: 2 }));
    expect(screen.getByTestId('numbers').textContent).toContain('2');
    expect(screen.getByTestId('numbers').textContent).toContain('dropped');
  });

  it('shows the reviewer’s note as an agent note', () => {
    render(panel({ payload: payload({ summary: ['Clean, nothing to flag.'] }) }));
    expect(screen.getByTestId('agent-note').textContent).toContain('Clean, nothing to flag.');
  });

  // Each list's first entry is its summary. The note and the evidence show
  // it as the line with the rest folded; a finding row is a fold already, so
  // its summary is on the row's line beside the severity and the rest is in
  // the row's body.
  it('draws two or more facts summary first — the note, a finding and its evidence', () => {
    render(
      panel({
        payload: payload({
          verdict: 'revise',
          summary: ['Needs one fix.', 'Everything else holds.'],
          findings: [
            finding({
              finding: ['The result is used unchecked.', 'compute() returns null on empty input.'],
              evidence: ['vitest run x.spec.ts fails', 'TypeError at x.ts:42'],
            }),
          ],
        }),
      }),
    );
    expectFolded('Needs one fix.', ['Everything else holds.'], screen.getByTestId('agent-note'));
    const findings = screen.getByTestId('code-review-findings');
    const summary = screen.getByTestId('finding-summary');
    expect(summary.textContent).toBe('The result is used unchecked.');
    const row = summary.closest('summary');
    expect(row?.textContent).toContain('major');
    const rest = screen.getByText('compute() returns null on empty input.');
    expect(rest.closest('summary')).toBeNull();
    expect(rest.closest('details')).toBe(row?.closest('details'));
    expectFolded('vitest run x.spec.ts fails', ['TypeError at x.ts:42'], findings);
  });

  // A record written before `summary`, `finding` and `evidence` became lists
  // holds strings. Read through the stored schema, each is one fact — never
  // a blank card.
  it('renders a record stored with string summary, finding and evidence', () => {
    render(
      panel({
        payload: {
          verdict: 'revise',
          changedLoc: 40,
          summary: 'One major finding.',
          findings: [finding({ finding: 'Result is used unchecked.', evidence: 'the spec fails' })],
        },
      }),
    );
    expect(screen.getByTestId('verdict').textContent).toContain('Needs revision');
    expect(screen.getByTestId('agent-note').textContent).toContain('One major finding.');
    const findings = screen.getByTestId('code-review-findings');
    expect(findings.textContent).toContain('Result is used unchecked.');
    expect(findings.textContent).toContain('the spec fails');
  });

  it('shows the suppressed-nit count of a record stored with one, and none otherwise', () => {
    const payload = { verdict: 'approve', summary: ['Clean change.'], findings: [] };
    const stored = render(
      panel({
        contractId: 'code_review@1',
        decision: 'approved',
        payload: { ...payload, suppressedNitCount: 4 },
      }),
    );
    expect(screen.getByTestId('code-review-panel').textContent).toContain('nits suppressed');
    stored.unmount();
    render(panel({ contractId: 'code_review@1', decision: 'approved', payload }));
    expect(screen.getByTestId('code-review-panel').textContent).not.toContain('nits suppressed');
  });

  // A record stored with the review window's verdict and the reviewer's line count
  // (cr-throughput-review-and-verification, Phase 0.2). The submit loses both in Phase 1; the
  // record is raw here, never built through the submit schema, so the case survives that.
  // The panel's "over the review window" flag goes in Phase 1 on purpose and is not pinned.
  it('renders a record stored with split_required and changedLoc', () => {
    render(
      panel({
        contractId: 'code_review@1',
        decision: 'rejected',
        payload: {
          verdict: 'split_required',
          changedLoc: 1900,
          suppressedNitCount: 0,
          summary: ['1900 changed lines is past the review window.'],
          findings: [finding({ finding: ['The height is read before the container mounts.'] })],
        },
      }),
    );
    expect(screen.getByTestId('code-review-panel')).toBeTruthy();
    const verdict = screen.getByTestId('verdict');
    expect(verdict.textContent).toContain('Too large to review in one pass');
    expect(verdict.textContent).toContain('1900 lines changed');
    expect(verdict.querySelector('.text-destructive')?.textContent).toBe(
      'Too large to review in one pass',
    );
    expect(screen.getByTestId('code-review-findings').textContent).toContain(
      'The height is read before the container mounts.',
    );
    expect(screen.getByTestId('agent-note').textContent).toContain(
      '1900 changed lines is past the review window.',
    );
  });

  it('sorts findings blocking, then major, then minor, then nit', () => {
    render(
      panel({
        payload: payload({
          verdict: 'revise',
          findings: [
            finding({ id: 'f1', severity: 'nit', finding: ['Nit finding.'] }),
            finding({ id: 'f2', severity: 'blocking', finding: ['Blocking finding.'] }),
            finding({ id: 'f3', severity: 'major', finding: ['Major finding.'] }),
          ],
        }),
      }),
    );
    const texts = screen.getAllByText(/finding\.$/).map((el) => el.textContent);
    expect(texts.indexOf('Blocking finding.')).toBeLessThan(texts.indexOf('Major finding.'));
  });

  it('shows the reviewer’s refused submits on its card, on a verdict and on a failed run', () => {
    const refused = { submitRejections: [REFUSAL], lastRejection: 'Give a reason.' };
    render(
      <CodeReviewPanel
        record={record({
          activityType: 'code_review_l1',
          outputData: { contractId: 'code_review@1', payload: payload() },
          ...refused,
          submitAttempts: 2,
        })}
      />,
    );
    expect(screen.getByTestId('validation-refusal-codes').textContent).toContain(
      'attestation_confirm_reason_missing',
    );
    expect(screen.getByTestId('validation-accepted').textContent).toBe('Submit 2 accepted');
    cleanup();
    render(
      <CodeReviewPanel
        record={record({
          activityType: 'code_review_l1',
          status: 'failed',
          outputData: null,
          ...refused,
        })}
      />,
    );
    expect(screen.getByTestId('validation-timeline')).toBeTruthy();
    expect(screen.queryByTestId('validation-accepted')).toBeNull();
    cleanup();
    render(panel({ contractId: 'code_review@1', payload: payload() }));
    expect(screen.queryByTestId('validation-timeline')).toBeNull();
  });
});
