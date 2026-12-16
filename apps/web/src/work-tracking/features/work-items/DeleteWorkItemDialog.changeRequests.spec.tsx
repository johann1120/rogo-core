// @vitest-environment jsdom
// Deleting a work item with change requests (stage 2, chunk 4d): known up
// front, the dialog says at once that it cannot be deleted and names them;
// otherwise the api's 409 HAS_CHANGE_REQUESTS does. Either way it offers Keep
// it, or Cancel it instead (not once it is closed), and change request
// intake's open intakes have their place beside the CRs.

import type { ChangeRequestSummary } from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { DeleteWorkItemDialog } from './DeleteWorkItemDialog';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ITEM = {
  id: '00000000-0000-4000-8000-000000000022',
  kind: 'request' as const,
  displayNumber: 'RQ-22',
  title: 'Reopen a closed change request',
  customerId: '00000000-0000-4000-8000-000000000002',
};

const CR51: ChangeRequestSummary = {
  id: '00000000-0000-4000-8000-000000000051',
  number: 51,
  displayNumber: 'CR-51',
  repositoryId: '00000000-0000-4000-8000-0000000000b1',
  repositoryName: 'rogo-mvp',
  title: 'Reopen from the CR page',
  status: 'design',
  state: 'moving',
  waitingForYou: false,
  prUrl: null,
  completedAt: null,
  projection: { generation: 0, seq: 1, updatedAt: '2026-09-27T10:00:00.000Z' },
  unreadable: null,
  updatedAt: '2026-09-27T10:00:00.000Z',
};

function renderDialog(props: Partial<Parameters<typeof DeleteWorkItemDialog>[0]> = {}) {
  const handlers = { onClose: vi.fn(), onDeleted: vi.fn(), onCancelInstead: vi.fn() };
  render(
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <DeleteWorkItemDialog open item={ITEM} {...handlers} {...props} />
    </BrowserApiProvider>,
  );
  return handlers;
}

describe('DeleteWorkItemDialog with change requests', () => {
  it('says at once that it cannot be deleted, names its CRs, and offers to cancel it', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { onCancelInstead, onClose } = renderDialog({
      changeRequests: [CR51],
      openIntakes: <p>Intake 2 is open too.</p>,
    });
    const dialog = screen.getByRole('alertdialog', { name: 'RQ-22 cannot be deleted' });
    expect(dialog.textContent).toContain('RQ-22 has a change request, so its record stays');
    expect(within(dialog).getByText('Reopen from the CR page')).toBeTruthy();
    expect(within(dialog).getByText('Design')).toBeTruthy();
    expect(within(dialog).getByText('Intake 2 is open too.')).toBeTruthy();
    expect(dialog.textContent).toContain('Canceling RQ-22 does not stop its change requests.');
    expect(within(dialog).queryByRole('button', { name: /^Delete/ })).toBeNull();
    const cancel = within(dialog).getByRole('button', { name: 'Cancel it instead' });
    expect(document.activeElement).toBe(cancel);
    await userEvent.click(cancel);
    expect(onCancelInstead).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('turns the api’s 409 HAS_CHANGE_REQUESTS into the same answer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          Response.json(
            {
              error: {
                code: 'HAS_CHANGE_REQUESTS',
                message: 'It has a change request: CR-51.',
                details: { changeRequests: [CR51] },
              },
            },
            { status: 409 },
          ),
        ),
      ),
    );
    const { onDeleted } = renderDialog();
    await userEvent.click(screen.getByRole('button', { name: 'Delete RQ-22' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'RQ-22 cannot be deleted' });
    expect(within(dialog).getByText('CR-51')).toBeTruthy();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it('offers only to keep a closed work item', () => {
    renderDialog({ item: { ...ITEM, status: 'done' }, changeRequests: [CR51] });
    const dialog = screen.getByRole('alertdialog', { name: 'RQ-22 cannot be deleted' });
    expect(within(dialog).queryByRole('button', { name: 'Cancel it instead' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Keep RQ-22' })).toBeTruthy();
  });
});
