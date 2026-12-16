// @vitest-environment jsdom

import type { AssessmentRequirement } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { RequirementsList } from './RequirementsList';

afterEach(cleanup);

const REQUIREMENTS: readonly AssessmentRequirement[] = [
  {
    id: 'R1',
    title: 'Record the payment',
    type: 'functional',
    statement: ['The system shall record the payment.'],
    acceptanceCriteria: [
      { id: 'R1-AC1', criterion: 'A paid invoice shows the payment', shape: 'example' },
    ],
  },
  {
    id: 'R2',
    title: 'Ledger stays consistent',
    type: 'nonfunctional',
    nfrCategory: 'reliability',
    statement: ['The ledger shall never lose a payment.', 'A failed write shall be retried.'],
    acceptanceCriteria: [
      { id: 'R2-AC1', criterion: 'Every payment has a ledger row', shape: 'invariant' },
    ],
  },
];

describe('RequirementsList', () => {
  it('renders nothing for an empty array', () => {
    const { container } = render(<RequirementsList requirements={[]} />);
    expect(container.innerHTML).toBe('');
  });

  it('renders one collapsed row per requirement, titled', () => {
    render(<RequirementsList requirements={REQUIREMENTS} />);
    const list = screen.getByTestId('requirements-list');
    expect(list.tagName).toBe('UL');
    const rows = list.querySelectorAll(':scope > li');
    expect(rows).toHaveLength(2);
    const summaries = screen.getAllByTestId('requirement-summary');
    expect(summaries[0]?.textContent).toContain('Record the payment');
    expect(summaries[1]?.textContent).toContain('Ledger stays consistent');
    expect(summaries[1]?.textContent).toContain('nonfunctional · reliability');
    for (const details of list.querySelectorAll('details')) {
      expect(details.hasAttribute('open')).toBe(false);
    }
  });
});
