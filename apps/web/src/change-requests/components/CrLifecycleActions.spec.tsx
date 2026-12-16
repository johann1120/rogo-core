// @vitest-environment jsdom

// The way out of a change request. Two things must hold: Cancel is offered
// only where a signal can land (a started, unclosed workflow), and Delete
// never fires on one click — it takes a worktree and a run with it.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CrStatus } from '@/change-requests/lib/snapshotTypes';

import { CrLifecycleActions, canCancelCr } from './CrLifecycleActions';

const sendControl = vi.hoisted(() => vi.fn<() => Promise<void>>());
const deleteCr = vi.hoisted(() => vi.fn<() => Promise<void>>());

vi.mock('@/change-requests/lib/crControlClient', () => ({ sendControl, deleteCr }));

afterEach(cleanup);
beforeEach(() => {
  sendControl.mockReset().mockResolvedValue();
  deleteCr.mockReset().mockResolvedValue();
});

function renderActions(over?: Partial<Parameters<typeof CrLifecycleActions>[0]>) {
  const props = {
    crId: 'cr-1',
    status: 'design' as CrStatus,
    apiUrl: 'https://api.test',
    accessToken: 'token',
    onDeleted: vi.fn(),
    ...over,
  };
  render(<CrLifecycleActions {...props} />);
  return props;
}

describe('canCancelCr', () => {
  it('offers cancel only for a live run', () => {
    for (const status of [
      'requirements',
      'design',
      'implementation',
      'blocked',
      'paused',
    ] as const) {
      expect(canCancelCr(status)).toBe(true);
    }
    // A draft never started a workflow; the rest have closed one.
    for (const status of ['draft', 'completed', 'failed', 'cancelled'] as const) {
      expect(canCancelCr(status)).toBe(false);
    }
  });
});

describe('CrLifecycleActions', () => {
  it('sends the cancel signal', () => {
    renderActions();
    fireEvent.click(screen.getByTestId('cr-cancel'));
    expect(sendControl).toHaveBeenCalledWith('https://api.test', 'token', 'cr-1', 'cancel');
  });

  it('hides cancel for a draft but still offers delete', () => {
    renderActions({ status: 'draft' });
    expect(screen.queryByTestId('cr-cancel')).toBeNull();
    expect(screen.getByTestId('cr-delete')).toBeTruthy();
  });

  it('hides cancel when the caller renders its own', () => {
    renderActions({ showCancel: false });
    expect(screen.queryByTestId('cr-cancel')).toBeNull();
  });

  it('needs a second click to delete, and Keep backs out', () => {
    renderActions();
    fireEvent.click(screen.getByTestId('cr-delete'));
    expect(deleteCr).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('Keep'));
    expect(screen.getByTestId('cr-delete')).toBeTruthy();
    expect(deleteCr).not.toHaveBeenCalled();
  });

  it('deletes on confirm and hands control back to the caller', async () => {
    const props = renderActions();
    fireEvent.click(screen.getByTestId('cr-delete'));
    fireEvent.click(screen.getByTestId('cr-delete-confirm'));
    await vi.waitFor(() => {
      expect(deleteCr).toHaveBeenCalledWith('https://api.test', 'token', 'cr-1');
    });
    await vi.waitFor(() => {
      expect(props.onDeleted).toHaveBeenCalled();
    });
  });

  it('surfaces a failed delete and returns to the unconfirmed state', async () => {
    deleteCr.mockRejectedValue(new Error('boom'));
    const props = renderActions();
    fireEvent.click(screen.getByTestId('cr-delete'));
    fireEvent.click(screen.getByTestId('cr-delete-confirm'));
    await vi.waitFor(() => {
      expect(screen.getByText('boom')).toBeTruthy();
    });
    expect(props.onDeleted).not.toHaveBeenCalled();
    expect(screen.getByTestId('cr-delete')).toBeTruthy();
  });

  it('surfaces a failed cancel', async () => {
    sendControl.mockRejectedValue(new Error('cancel failed (409)'));
    renderActions();
    fireEvent.click(screen.getByTestId('cr-cancel'));
    await vi.waitFor(() => {
      expect(screen.getByText('cancel failed (409)')).toBeTruthy();
    });
  });
});
