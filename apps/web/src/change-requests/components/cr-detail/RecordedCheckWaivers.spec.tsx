// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { RecordedCheckWaivers } from './RecordedCheckWaivers';

afterEach(cleanup);

describe('saved waived check result', () => {
  it('shows waived and the person’s reason', () => {
    render(
      <RecordedCheckWaivers
        output={{
          shape: 'structured',
          contractId: 'developer@1',
          identity: { side: 'doer', levelId: 'developer', recordId: 'r', cycle: 1 },
          payload: {},
          delivered: { documents: [] },
          checks: [
            {
              checkId: 'obligation-ledger',
              describe: 'Checks obligations',
              mode: 'blocking',
              codes: ['doc_unknown_id'],
              findings: [{ code: 'doc_unknown_id' }],
              items: [{ kind: 'obligation', id: 'old#1', outcome: 'waived' }],
              waiver: {
                id: 'w',
                checkId: 'obligation-ledger',
                evidenceId: 'e',
                by: 'Ada',
                reason: 'Accepted this exact candidate.',
                grantedAt: '2026-11-11T12:00:00.000Z',
                consumedAt: null,
              },
            },
          ],
        }}
      />,
    );
    expect(screen.getByRole('region', { name: 'Waived checks' }).textContent).toContain(
      'waived by Ada: Accepted this exact candidate.',
    );
    expect(screen.queryByText(/passed/i)).toBeNull();
  });
  it('has no empty panel for a record without waivers', () => {
    const { container } = render(<RecordedCheckWaivers output={null} />);
    expect(container.textContent).toBe('');
  });
});
