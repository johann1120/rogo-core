// @vitest-environment jsdom
import type { CrViewMergeOrder } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MergeOrderNote } from './MergeOrderNote';

const order: CrViewMergeOrder = {
  pairKey: 'left:right',
  leftChangeRequestId: 'left',
  leftRef: 'CR-16',
  rightChangeRequestId: 'right',
  rightRef: 'CR-21',
  degree: 3,
  reason: 'shared dependency',
  evidenceDigest: 'evidence-1',
  scoredAt: '2026-11-10T12:00:00.000Z',
  recordedAt: '2026-11-10T12:01:00.000Z',
  firstChangeRequestId: null,
  decidedAt: null,
};
afterEach(cleanup);
describe('merge priority on a change request', () => {
  it('shows the pending first-to-review policy and both CR links', () => {
    render(<MergeOrderNote orders={[order]} />);
    expect(screen.getByLabelText('Merge order').textContent).toContain(
      'the first to reach the final checks merges first',
    );
    expect(screen.getByRole('link', { name: 'CR-16' }).getAttribute('href')).toBe(
      '/delivery?cr=left',
    );
    expect(screen.getByRole('link', { name: 'CR-21' }).getAttribute('href')).toBe(
      '/delivery?cr=right',
    );
  });
  it('shows the fixed order and the second branch update', () => {
    render(
      <MergeOrderNote
        orders={[
          { ...order, firstChangeRequestId: 'right', decidedAt: '2026-11-10T12:02:00.000Z' },
        ]}
      />,
    );
    expect(screen.getByLabelText('Merge order').textContent).toContain('Merge CR-21 before CR-16');
    expect(screen.getByLabelText('Merge order').textContent).toContain(
      'Bring the second branch up to date and rerun its checks',
    );
    expect(screen.getByLabelText('Merge order').textContent).toContain(
      'Overlap degree 3: shared dependency',
    );
  });
  it('renders nothing without a recorded pair', () => {
    const { container } = render(<MergeOrderNote orders={[]} />);
    expect(container.innerHTML).toBe('');
  });
});
