// @vitest-environment jsdom

import type { AssessmentRequirement } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { expectFolded } from '@/shared/lib/__fixtures__/brief';

import { RequirementBody, RequirementTypePill } from './RequirementBody';

afterEach(cleanup);

function requirement(over?: Partial<AssessmentRequirement>): AssessmentRequirement {
  return {
    id: 'R1',
    title: 'Record the payment',
    type: 'functional',
    statement: ['The system shall record the payment.'],
    acceptanceCriteria: [
      { id: 'R1-AC1', criterion: 'A paid invoice shows the payment', shape: 'example' },
      { id: 'R1-AC2', criterion: 'The ledger never loses a payment', shape: 'invariant' },
    ],
    ...over,
  };
}

describe('RequirementBody', () => {
  it('renders one statement entry inline, and two or more as the summary with the rest folded', () => {
    render(<RequirementBody requirement={requirement()} />);
    expect(screen.getByTestId('brief').tagName).toBe('SPAN');
    expect(screen.getByText('The system shall record the payment.')).toBeTruthy();

    cleanup();
    render(
      <RequirementBody
        requirement={requirement({
          statement: ['The system shall record the payment.', 'The system shall emit a receipt.'],
        })}
      />,
    );
    expectFolded('The system shall record the payment.', ['The system shall emit a receipt.']);
  });

  it('draws Today / After as a definition list with the citation as a suffix', () => {
    render(
      <RequirementBody
        requirement={requirement({
          currentBehavior: {
            description: 'Payments are logged to stdout.',
            citation: 'src/pay.ts:12',
          },
          proposedBehavior: {
            description: 'Payments are written to the ledger.',
            citation: 'src/ledger.ts',
          },
        })}
      />,
    );
    const grid = screen.getByTestId('requirement-behavior');
    expect(grid.tagName).toBe('DL');
    const terms = [...grid.querySelectorAll('dt')].map((dt) => dt.textContent);
    expect(terms).toEqual(['Today', 'After']);
    const details = [...grid.querySelectorAll('dd')].map((dd) => dd.textContent);
    expect(details[0]).toContain('Payments are logged to stdout.');
    expect(details[0]).toContain('src/pay.ts:12');
    expect(details[1]).toContain('Payments are written to the ledger.');
    expect(details[1]).toContain('src/ledger.ts');
    const citations = screen.getAllByTestId('claim-citation');
    expect(citations.map((c) => c.textContent)).toEqual(['src/pay.ts:12', 'src/ledger.ts']);
    expect(citations[0]?.className).toContain('font-mono');
    expect(citations[0]?.className).toContain('text-muted-foreground');
  });

  it('draws only the side that is present', () => {
    render(
      <RequirementBody
        requirement={requirement({
          proposedBehavior: { description: 'A ledger row per payment.', citation: 'src/ledger.ts' },
        })}
      />,
    );
    const terms = [...screen.getByTestId('requirement-behavior').querySelectorAll('dt')];
    expect(terms.map((dt) => dt.textContent)).toEqual(['After']);
  });

  it('draws no definition list when neither behaviour claim is present', () => {
    render(<RequirementBody requirement={requirement()} />);
    expect(screen.queryByTestId('requirement-behavior')).toBeNull();
  });

  it('shows the acceptance criteria under their heading, one row per criterion, with no disclosure', () => {
    const { container } = render(<RequirementBody requirement={requirement()} />);
    expect(screen.getByRole('heading', { level: 4, name: 'Acceptance criteria' })).toBeTruthy();
    const rows = screen.getByTestId('requirement-criteria').querySelectorAll('li');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('R1-AC1');
    expect(rows[0]?.textContent).toContain('example');
    expect(rows[0]?.textContent).toContain('A paid invoice shows the payment');
    expect(rows[1]?.textContent).toContain('R1-AC2');
    expect(rows[1]?.textContent).toContain('invariant');
    expect(rows[1]?.textContent).toContain('The ledger never loses a payment');
    expect(container.querySelector('details')).toBeNull();
  });

  it('omits the acceptance-criteria section for an empty array', () => {
    render(<RequirementBody requirement={requirement({ acceptanceCriteria: [] })} />);
    expect(screen.queryByText('Acceptance criteria')).toBeNull();
  });
});

describe('RequirementTypePill', () => {
  it.each<[Pick<AssessmentRequirement, 'type' | 'nfrCategory'>, string]>([
    [{ type: 'functional' }, 'functional'],
    [{ type: 'nonfunctional', nfrCategory: 'usability' }, 'nonfunctional · usability'],
    [{ type: 'constraint' }, 'constraint'],
  ])('labels %o as "%s"', (requirement_, label) => {
    render(<RequirementTypePill requirement={requirement_} />);
    expect(screen.getByText(label)).toBeTruthy();
  });
});
