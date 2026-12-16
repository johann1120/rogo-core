// @vitest-environment jsdom

// The one overlay primitive. `showModal`/`close` are polyfilled for jsdom in
// `vitest.setup.ts` — the first assertion below is that the polyfill actually
// ran, so a dropped `setupFiles` entry fails loudly here instead of every
// dialog spec failing with a cryptic "not a function".

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Dialog } from './dialog';

afterEach(cleanup);

function Harness({
  initialOpen = true,
  onClosed,
}: {
  readonly initialOpen?: boolean;
  readonly onClosed?: () => void;
}) {
  const [open, setOpen] = useState(initialOpen);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
        }}
      >
        open
      </button>
      <Dialog
        open={open}
        onClose={() => {
          onClosed?.();
          setOpen(false);
        }}
        title="A dialog"
      >
        <p>body content</p>
      </Dialog>
    </>
  );
}

describe('the jsdom polyfill', () => {
  it('gives HTMLDialogElement a showModal and close', () => {
    const dialog = document.createElement('dialog');
    expect(typeof dialog.showModal).toBe('function');
    expect(typeof dialog.close).toBe('function');
    dialog.showModal();
    expect(dialog.open).toBe(true);
    dialog.close();
    expect(dialog.open).toBe(false);
  });
});

describe('Dialog', () => {
  it('opens via showModal and renders its title and body', () => {
    render(<Harness />);
    const dialog = document.querySelector('dialog');
    expect(dialog?.open).toBe(true);
    expect(screen.getByText('A dialog')).toBeTruthy();
    expect(screen.getByText('body content')).toBeTruthy();
  });

  it('reports a close the browser makes (Esc) once through onClose, and returns focus', () => {
    const onClosed = vi.fn();
    render(<Harness initialOpen={false} onClosed={onClosed} />);
    const opener = screen.getByText('open');
    opener.focus();
    fireEvent.click(opener);
    const dialog = document.querySelector('dialog');
    expect(dialog?.open).toBe(true);
    // jsdom does not implement Esc-triggers-cancel itself; a real browser
    // closes the dialog on Esc, firing the same 'close' event `close()` does.
    act(() => {
      dialog?.close();
    });
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(dialog?.open).toBe(false);
    expect(document.activeElement).toBe(opener);
  });

  it('closes via the header button', () => {
    render(<Harness />);
    fireEvent.click(screen.getByLabelText('Close'));
    const dialog = document.querySelector('dialog');
    expect(dialog?.open).toBe(false);
  });

  it('returns focus to the opener on close', () => {
    render(<Harness initialOpen={false} />);
    const opener = screen.getByText('open');
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(screen.getByLabelText('Close'));
    expect(document.activeElement).toBe(opener);
  });
});
