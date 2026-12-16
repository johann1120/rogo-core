// @vitest-environment jsdom

// The confirmation before something that cannot be taken back. What is
// pinned: it names itself and what it says to assistive tech, focus lands on
// the safe action so Enter never deletes, the buttons are reachable and
// pressable by keyboard as well as pointer, and every other way out is
// `onClose`.

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Button } from './button';
import { type ConfirmAction, ConfirmDialog } from './confirm-dialog';

afterEach(cleanup);

function Harness({
  actions,
  onClose = vi.fn(),
}: {
  readonly actions: readonly ConfirmAction[];
  readonly onClose?: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        onClick={() => {
          setOpen(true);
        }}
      >
        Delete…
      </Button>
      <ConfirmDialog
        open={open}
        onClose={() => {
          setOpen(false);
          onClose();
        }}
        title="Delete RQ-22?"
        actions={actions}
      >
        <p>Reopen the login page is removed for good.</p>
      </ConfirmDialog>
    </>
  );
}

function deleteActions() {
  const cancelInstead = vi.fn();
  const remove = vi.fn();
  const actions: ConfirmAction[] = [
    { label: 'Cancel it instead', variant: 'outline', onClick: cancelInstead },
    { label: 'Delete request', variant: 'destructive', onClick: remove },
  ];
  return { actions, cancelInstead, remove };
}

describe('ConfirmDialog', () => {
  it('is an alert dialog named by its title and described by its body', async () => {
    const user = userEvent.setup();
    render(<Harness actions={deleteActions().actions} />);
    await user.click(screen.getByRole('button', { name: 'Delete…' }));

    const dialog = document.querySelector('dialog');
    expect(dialog?.open).toBe(true);
    expect(dialog?.getAttribute('role')).toBe('alertdialog');
    const byId = (attr: string) =>
      document.querySelector(`[id="${dialog?.getAttribute(attr) ?? ''}"]`)?.textContent;
    expect(byId('aria-labelledby')).toBe('Delete RQ-22?');
    expect(byId('aria-describedby')).toBe('Reopen the login page is removed for good.');
  });

  it('puts focus on the safe action, so Enter does not delete', async () => {
    const user = userEvent.setup();
    const { actions, cancelInstead, remove } = deleteActions();
    render(<Harness actions={actions} />);
    await user.click(screen.getByRole('button', { name: 'Delete…' }));

    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel it instead' }));
    await user.keyboard('{Enter}');
    expect(cancelInstead).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
  });

  it('reaches the destructive action by Tab, and presses it by keyboard or pointer', async () => {
    const user = userEvent.setup();
    const { actions, remove } = deleteActions();
    render(<Harness actions={actions} />);
    await user.click(screen.getByRole('button', { name: 'Delete…' }));

    await user.tab();
    const destructive = screen.getByRole('button', { name: 'Delete request' });
    expect(document.activeElement).toBe(destructive);
    await user.keyboard(' ');
    expect(remove).toHaveBeenCalledTimes(1);
    await user.click(destructive);
    expect(remove).toHaveBeenCalledTimes(2);
  });

  it('gives focus to the action marked autoFocus', async () => {
    const user = userEvent.setup();
    const save = vi.fn();
    render(
      <Harness
        actions={[
          { label: 'Discard changes', variant: 'outline', onClick: vi.fn() },
          { label: 'Save', onClick: save, autoFocus: true },
        ]}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Delete…' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Save' }));
    await user.keyboard('{Enter}');
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('never gives focus to a destructive action, even the only one', async () => {
    const user = userEvent.setup();
    render(
      <Harness actions={[{ label: 'Delete request', variant: 'destructive', onClick: vi.fn() }]} />,
    );
    await user.click(screen.getByRole('button', { name: 'Delete…' }));
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Delete request' }));
  });

  it('reports the header close as onClose, running no action', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { actions, cancelInstead, remove } = deleteActions();
    render(<Harness actions={actions} onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: 'Delete…' }));

    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.querySelector('dialog')?.open).toBe(false);
    expect(cancelInstead).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });
});
