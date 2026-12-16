// @vitest-environment jsdom

import type { SubmitAssessmentInput } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { record, snapshot } from '@/shared/lib/__fixtures__/snapshot';

import { RequirementChip } from './RequirementChip';

afterEach(cleanup);

function intakePayload(): SubmitAssessmentInput {
  return {
    request: { restated: ['Do the thing'], kind: 'feature' },
    verdict: { outcome: 'proceed', reason: ['Clear ask'] },
    requirements: [
      {
        id: 'R1',
        title: 'Do the thing',
        type: 'functional',
        statement: ['The system shall do the thing.'],
        acceptanceCriteria: [{ id: 'R1-AC1', criterion: 'It does the thing', shape: 'example' }],
      },
    ],
    smells: [],
    decisions: [],
    scope: { in: ['the thing'], out: [] },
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

describe('RequirementChip', () => {
  it('opens the dialog with the requirement title and statement when the R1 chip is clicked', () => {
    render(<RequirementChip id="R1" snapshot={snapshotWithIntake()} />);
    fireEvent.click(screen.getByRole('button', { name: 'R1' }));
    expect(screen.getByText('Do the thing')).toBeTruthy();
    expect(screen.getByText('The system shall do the thing.')).toBeTruthy();
  });

  it('renders an unknown id as plain non-interactive text', () => {
    render(<RequirementChip id="R99" snapshot={snapshotWithIntake()} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('R99')).toBeTruthy();
  });

  it('renders a known id as plain non-interactive text when there is no snapshot to resolve it', () => {
    render(<RequirementChip id="R1" />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('R1')).toBeTruthy();
  });
});
