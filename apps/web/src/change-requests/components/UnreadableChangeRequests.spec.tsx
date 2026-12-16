// @vitest-environment jsdom
// A change request with no state record: named as an error above a page's rows, and its
// chip red with why — never hidden.

import type { ChangeRequestSummary } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChangeRequestRef } from './ChangeRequestRef';
import { UnreadableChangeRequests } from './UnreadableChangeRequests';

const REASON = 'No state record: it was started on an older workflow version.';
const stranded = {
  id: '00000000-0000-4000-8000-0000000000c1',
  number: 7,
  displayNumber: 'CR-7',
  title: 'Stranded work',
  repositoryId: '00000000-0000-4000-8000-0000000000a1',
  repositoryName: 'rogo-mvp',
  reason: REASON,
};

afterEach(() => {
  cleanup();
});

describe('UnreadableChangeRequests', () => {
  it('names each one with its reason', () => {
    render(<UnreadableChangeRequests crs={[stranded]} />);
    expect(screen.getByText('1 change request cannot be read')).toBeTruthy();
    expect(screen.getByText('CR-7')).toBeTruthy();
    expect(screen.getByText('Stranded work')).toBeTruthy();
    expect(screen.getByText(`— ${REASON}`)).toBeTruthy();
  });

  it('restarts one, and says why when the api refuses', async () => {
    const onRestart = vi.fn(() => Promise.reject(new Error('it has no intake result')));
    render(<UnreadableChangeRequests crs={[stranded]} onRestart={onRestart} />);
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    expect(onRestart).toHaveBeenCalledWith(stranded.id);
    await waitFor(() => {
      expect(screen.getByText('it has no intake result')).toBeTruthy();
    });
  });

  it('offers no restart where the page gives no way to', () => {
    render(<UnreadableChangeRequests crs={[stranded]} />);
    expect(screen.queryByRole('button', { name: 'Restart' })).toBeNull();
  });

  it('shows nothing when every change request can be read', () => {
    const { container } = render(<UnreadableChangeRequests crs={[]} />);
    expect(container.innerHTML).toBe('');
  });
});

describe('ChangeRequestRef of an unreadable change request', () => {
  it('is marked, and its title says why', () => {
    const summary: ChangeRequestSummary = {
      ...stranded,
      status: 'blocked',
      state: null,
      waitingForYou: false,
      prUrl: null,
      completedAt: null,
      projection: null,
      unreadable: REASON,
      updatedAt: '2026-10-24T10:00:00.000Z',
    };
    render(<ChangeRequestRef summary={summary} />);
    const chip = screen.getByRole('link');
    expect(chip.dataset['unreadable']).toBe('true');
    expect(chip.getAttribute('title')).toContain(`Cannot be read: ${REASON}`);
  });
});
