// @vitest-environment jsdom
import type { IntakeView, LinkedWorkItem, ProposalVersionView } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { briefOf, CrAbout } from './CrAbout';

const T0 = '2026-12-21T10:00:00.000Z';
const CUSTOMER = '00000000-0000-4000-8000-000000000002';
const INTAKE_ID = '00000000-0000-4000-8000-0000000000d1';

const WORK_ITEM: LinkedWorkItem = {
  id: '00000000-0000-4000-8000-000000000001',
  customerId: CUSTOMER,
  kind: 'request',
  number: 1,
  displayNumber: 'RQ-1',
  title: 'Intake 1',
  status: 'in_progress',
};

const INTAKE = {
  id: INTAKE_ID,
  customerId: CUSTOMER,
  workItemId: WORK_ITEM.id,
  workItemRef: 'RQ-1',
  number: 1,
} as IntakeView;

const PROPOSAL: ProposalVersionView = {
  intakeId: INTAKE_ID,
  version: 2,
  proposal: {
    understood: ['The mapper reads card summaries at run time.', 'Compare fields come along.'],
    changeRequests: [
      {
        key: 'C1',
        title: 'Mapper takes card summary',
        requirements: [
          {
            id: 'R1',
            title: 'Card summary at run time',
            statement: ['The mapper reads the card summary from the bundle at run time.'],
          },
        ],
        scope: { in: ['The mapper'], out: ['The bundle format'] },
      },
      {
        key: 'C2',
        title: 'Another',
        requirements: [{ id: 'R1', title: 'Not this one', statement: ['x'] }],
        scope: { in: ['Elsewhere'], out: [] },
      },
    ],
  } as unknown as ProposalVersionView['proposal'],
  changed: [],
  submitted: true,
  createdAt: T0,
};

afterEach(cleanup);

describe('briefOf', () => {
  it('takes what was understood and this change request’s own entry by its key', () => {
    expect(briefOf(PROPOSAL, 'C1')).toEqual({
      understood: ['The mapper reads card summaries at run time.', 'Compare fields come along.'],
      requirements: [
        {
          id: 'R1',
          title: 'Card summary at run time',
          statement: ['The mapper reads the card summary from the bundle at run time.'],
        },
      ],
      scopeIn: ['The mapper'],
      scopeOut: ['The bundle format'],
    });
  });

  it('keeps what was understood when the key is unknown, and is empty without a proposal', () => {
    expect(briefOf(PROPOSAL, null).requirements).toEqual([]);
    expect(briefOf(PROPOSAL, 'C9').understood).toHaveLength(2);
    expect(briefOf(null, 'C1')).toEqual({
      understood: [],
      requirements: [],
      scopeIn: [],
      scopeOut: [],
    });
  });
});

describe('CrAbout', () => {
  it('shows what was asked, what this change request delivers and its scope', () => {
    render(
      <CrAbout
        origin={{ intake: INTAKE, proposal: PROPOSAL }}
        originKey="C1"
        workItem={WORK_ITEM}
      />,
    );
    expect(screen.getByTestId('overview-about-understood').querySelectorAll('li')).toHaveLength(2);
    expect(screen.getByTestId('overview-about-requirements').textContent).toBe(
      'Card summary at run time — The mapper reads the card summary from the bundle at run time.',
    );
    expect(screen.getByTestId('overview-about-in').textContent).toBe('The mapper');
    expect(screen.getByTestId('overview-about-out').textContent).toBe('The bundle format');
    expect(screen.queryByText('Not this one')).toBeNull();
    expect(screen.getByRole('link', { name: 'intake 1' }).getAttribute('href')).toBe(
      '/work-items/RQ-1/intake/1',
    );
  });

  it('says so when no intake made the change request', () => {
    render(<CrAbout origin={null} originKey={null} workItem={WORK_ITEM} />);
    expect(screen.getByTestId('overview-about-none').textContent).toBe(
      'No intake made this change request, so there is no description of it here.',
    );
  });
});
