// @vitest-environment jsdom

import type { AssessmentRequirement, SubmitAssessmentInput } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { record, snapshot } from '@/shared/lib/__fixtures__/snapshot';

import { RequirementRow } from './RequirementRow';

afterEach(cleanup);

function requirement(over?: Partial<AssessmentRequirement>): AssessmentRequirement {
  return {
    id: 'R1',
    title: 'Record the payment',
    type: 'functional',
    statement: ['The system shall record the payment.', 'The system shall emit a receipt.'],
    acceptanceCriteria: [
      { id: 'R1-AC1', criterion: 'A paid invoice shows the payment', shape: 'example' },
    ],
    currentBehavior: { description: 'Payments are logged to stdout.', citation: 'src/pay.ts:12' },
    ...over,
  };
}

function intakePayload(): SubmitAssessmentInput {
  return {
    request: { restated: ['Record payments'], kind: 'feature' },
    verdict: { outcome: 'proceed', reason: ['Clear ask'] },
    requirements: [requirement()],
    smells: [],
    decisions: [],
    scope: { in: ['src/pay.ts'], out: [] },
    areas: [{ area: 'unmapped', role: 'primary', reason: 'no map yet' }],
    constraints: [],
    openQuestions: [],
  };
}

function snapshotWithIntake() {
  return snapshot({
    crActivityRecords: [
      record({ activityType: 'request_intake', outputData: { payload: intakePayload() } }),
    ],
  });
}

describe('RequirementRow', () => {
  it('puts the id, the title and the type pill on the summary line', () => {
    render(<RequirementRow requirement={requirement()} />);
    const summary = screen.getByTestId('requirement-summary');
    expect(summary.closest('summary')).not.toBeNull();
    expect(summary.textContent).toContain('R1');
    expect(summary.textContent).toContain('Record the payment');
    expect(summary.textContent).toContain('functional');
  });

  it('is collapsed by default, with the body underneath', () => {
    const { container } = render(<RequirementRow requirement={requirement()} />);
    const details = container.querySelector('details');
    expect(details).not.toBeNull();
    expect(details?.hasAttribute('open')).toBe(false);
    // The body is rendered inside the disclosure, not on the summary line.
    const body = screen.getByTestId('requirement-body');
    expect(body.closest('details')).toBe(details);
    expect(body.closest('summary')).toBeNull();
    expect(screen.getByText('The system shall emit a receipt.')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 4, name: 'Acceptance criteria' })).toBeTruthy();
  });

  it('renders the id as inert text without a snapshot, and as a chip that opens the dialog with one', () => {
    render(<RequirementRow requirement={requirement()} />);
    expect(screen.queryByRole('button', { name: 'R1' })).toBeNull();
    expect(screen.getByText('R1')).toBeTruthy();

    cleanup();
    render(<RequirementRow requirement={requirement()} snapshot={snapshotWithIntake()} />);
    fireEvent.click(screen.getByRole('button', { name: 'R1' }));
    expect(screen.getByRole('heading', { name: 'Record the payment' })).toBeTruthy();
    expect(screen.getByText('No plan yet')).toBeTruthy();
  });
});
