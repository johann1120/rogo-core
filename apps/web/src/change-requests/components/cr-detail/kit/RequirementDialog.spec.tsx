// @vitest-environment jsdom

import type { AssessmentRequirement } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { RequirementAssignment, RequirementDetail } from '@/change-requests/lib/requirements';
import { expectFolded } from '@/shared/lib/__fixtures__/brief';

import { RequirementDialog } from './RequirementDialog';

afterEach(cleanup);

const noop = (): void => {
  // not exercised in this case
};

function requirement(over?: Partial<AssessmentRequirement>): AssessmentRequirement {
  return {
    id: 'R1',
    title: 'Do the thing',
    type: 'functional',
    statement: ['The system shall do the thing.'],
    acceptanceCriteria: [{ id: 'R1-AC1', criterion: 'It does the thing', shape: 'example' }],
    ...over,
  };
}

function assessmentDetail(over?: Partial<AssessmentRequirement>): RequirementDetail {
  return { kind: 'assessment', requirement: requirement(over) };
}

describe('RequirementDialog', () => {
  it('renders the title as the headline, then the id, the type and the statement', () => {
    render(
      <RequirementDialog
        open
        onClose={noop}
        detail={assessmentDetail()}
        assignment={{ kind: 'no-plan' }}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Do the thing' })).toBeTruthy();
    const meta = screen.getByTestId('requirement-meta');
    expect(meta.textContent).toContain('R1');
    expect(meta.textContent).toContain('functional');
    expect(screen.getByText('The system shall do the thing.')).toBeTruthy();
  });

  it('heads a derived requirement with its statement’s summary, the rest folded', () => {
    render(
      <RequirementDialog
        open
        onClose={noop}
        detail={{
          kind: 'derived',
          requirement: {
            id: 'D1',
            statement: ['Amounts round to the nearest cent.', 'Half a cent rounds up.'],
            rationale: 'Money must never carry fractional cents past this boundary.',
            fromDecisionId: 'DEC-1',
          },
        }}
        assignment={{ kind: 'no-plan' }}
      />,
    );
    const brief = expectFolded('Amounts round to the nearest cent.', ['Half a cent rounds up.']);
    expect(screen.getByText('Amounts round to the nearest cent.').className).toContain(
      'font-semibold',
    );
    expect(brief.className).not.toContain('font-semibold');
  });

  it('renders a derived requirement by its id, statement, and the decision that created it', () => {
    render(
      <RequirementDialog
        open
        onClose={noop}
        detail={{
          kind: 'derived',
          requirement: {
            id: 'D1',
            statement: ['Amounts round to the nearest cent.'],
            rationale: 'Money must never carry fractional cents past this boundary.',
            fromDecisionId: 'DEC-1',
          },
        }}
        assignment={{ kind: 'no-plan' }}
      />,
    );
    expect(screen.getByText('D1')).toBeTruthy();
    expect(screen.getByText('Amounts round to the nearest cent.')).toBeTruthy();
    expect(
      screen.getByText(
        'Derived from decision DEC-1 — Money must never carry fractional cents past this boundary.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText('Acceptance criteria')).toBeNull();
  });

  it.each<[RequirementAssignment, string]>([
    [{ kind: 'satisfied', phaseNumber: 2, title: 'Ship it' }, 'Satisfied by phase 2, Ship it'],
    [{ kind: 'unassigned' }, 'Not assigned to a phase yet'],
    [{ kind: 'no-plan' }, 'No plan yet'],
  ])('renders the assignment sentence for %o', (assignment, sentence) => {
    render(
      <RequirementDialog open onClose={noop} detail={assessmentDetail()} assignment={assignment} />,
    );
    expect(screen.getByText(sentence)).toBeTruthy();
  });
});
