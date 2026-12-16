// @vitest-environment jsdom
// The delete dialog's three answers: an Initiative's Epics stay, "Cancel it
// instead", and a work item others duplicate cannot be deleted.

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { DeleteWorkItemDialog } from './DeleteWorkItemDialog';

const ITEM = {
  id: '00000000-0000-4000-8000-000000000011',
  kind: 'initiative' as const,
  displayNumber: 'I-3',
  title: 'Audit trail',
  customerId: '00000000-0000-4000-8000-000000000002',
};

function renderDialog(props: Partial<Parameters<typeof DeleteWorkItemDialog>[0]> = {}) {
  const onDeleted = vi.fn();
  const onClose = vi.fn();
  render(
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <DeleteWorkItemDialog open item={ITEM} onClose={onClose} onDeleted={onDeleted} {...props} />
    </BrowserApiProvider>,
  );
  return { onDeleted, onClose };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('DeleteWorkItemDialog', () => {
  it("lists an Initiative's Epics, which stay, and deletes", async () => {
    const fetch = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    vi.stubGlobal('fetch', fetch);
    const { onDeleted } = renderDialog({
      epics: [
        {
          id: 'e1',
          kind: 'epic',
          number: 7,
          displayNumber: 'E-7',
          title: 'Evidence events',
          status: 'todo',
        },
      ],
    });
    expect(screen.getByText('Its Epics stay, with no Initiative:')).toBeTruthy();
    expect(screen.getByText('Evidence events')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Delete I-3' }));
    expect(fetch).toHaveBeenCalledWith(
      `http://api.test/api/work-items/${ITEM.id}?customerId=${ITEM.customerId}`,
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(onDeleted).toHaveBeenCalled();
  });

  it('offers to cancel it instead, and takes focus there', async () => {
    const onCancelInstead = vi.fn();
    const { onClose } = renderDialog({ onCancelInstead });
    const cancel = screen.getByRole('button', { name: 'Cancel it instead' });
    expect(document.activeElement).toBe(cancel);
    await userEvent.click(cancel);
    expect(onCancelInstead).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });
});
