// @vitest-environment jsdom
// `<OfferedActions>` (_plans/next-actions.md 2.2): offers in offer order, the primary first; a
// command is sent, a navigation offer is a link (an external one opens the editor); an offer that
// drops work says what, with its preview; one that asks to be confirmed asks first; one that needs
// input opens its registered form and sends what it submits; a refusal shows under its button.

import type { ActionOffer, ActResult, CommandOffer } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Button } from './button';
import { OfferedActions, type OfferFormProps, OfferFormsProvider } from './offered-actions';

const subject = { type: 'park', id: 'cr-21', version: 'v1' };
const keeps = { keeps: 'Keeps the branch.', drops: null };

const revise: CommandOffer = {
  subject,
  kind: 'resume',
  mode: 'command',
  label: 'Revise again',
  meaning: 'Runs another revise on the same branch.',
  consequence: keeps,
  primary: true,
};
const override: CommandOffer = {
  ...revise,
  kind: 'override',
  label: 'Override',
  meaning: 'Accepts the review as it stands.',
  primary: false,
  args: { form: 'override_reason', initial: { reason: '' } },
};
const redo: CommandOffer = {
  ...revise,
  kind: 'redo',
  label: 'Redo',
  meaning: 'Starts the step over.',
  primary: false,
  consequence: {
    keeps: 'Keeps the design.',
    drops: 'Drops 45 commits.',
    preview: { href: '/change-requests/cr-21?act=redo', label: 'preview' },
  },
  confirm: 'Redo from the developer and drop 45 commits?',
};
const editor: ActionOffer = {
  subject,
  kind: 'open_editor',
  mode: 'navigate',
  label: 'Open in VS Code',
  meaning: 'Opens the step in your editor.',
  consequence: keeps,
  primary: false,
  href: 'vscode://rogo/open?cr=cr-21',
  external: true,
};
const page: ActionOffer = {
  ...editor,
  kind: 'open',
  label: 'Open',
  href: '/change-requests/cr-21',
  external: false,
};

const done: ActResult = { status: 'done', says: 'Sent.', output: null };

function ReasonForm({ offer, onSubmit, onCancel }: OfferFormProps) {
  return (
    <div data-testid="reason-form">
      <span>{offer.label}: why?</span>
      <Button
        type="button"
        onClick={() => {
          onSubmit({ reason: 'the review is wrong' });
        }}
      >
        Send
      </Button>
      <Button type="button" onClick={onCancel}>
        Back
      </Button>
    </div>
  );
}

afterEach(() => {
  cleanup();
});

describe('<OfferedActions>', () => {
  it('renders nothing for no offers', () => {
    const { container } = render(<OfferedActions offers={[]} onAct={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });

  it('keeps the offers in their order, the primary first and outlined', () => {
    render(<OfferedActions offers={[revise, override, redo]} onAct={vi.fn()} />);
    const labels = screen.getAllByRole('button').map((b) => b.textContent);
    expect(labels).toEqual(['Revise again', 'Override', 'Redo']);
    expect(screen.getByRole('button', { name: 'Revise again' }).className).toContain('border');
  });

  it('sends a command on its click and tells the page it is done', async () => {
    const onAct = vi.fn(() => Promise.resolve(done));
    const onDone = vi.fn();
    render(<OfferedActions offers={[revise]} onAct={onAct} onDone={onDone} />);
    fireEvent.click(screen.getByRole('button', { name: 'Revise again' }));
    await waitFor(() => {
      expect(onDone).toHaveBeenCalledWith(revise, done);
    });
    expect(onAct).toHaveBeenCalledWith(revise, undefined);
  });

  it('says what an offer drops, with its preview, under it', () => {
    render(<OfferedActions offers={[revise, redo]} onAct={vi.fn()} />);
    const line = screen.getByText(/Drops 45 commits\./);
    expect(within(line).getByRole('link', { name: 'preview' }).getAttribute('href')).toBe(
      '/change-requests/cr-21?act=redo',
    );
    expect(screen.getByRole('button', { name: 'Redo' }).getAttribute('aria-describedby')).toBe(
      line.id,
    );
  });

  it('asks before an offer that asks to be confirmed, and sends only on yes', async () => {
    const onAct = vi.fn(() => Promise.resolve(done));
    render(<OfferedActions offers={[redo]} onAct={onAct} />);
    fireEvent.click(screen.getByRole('button', { name: 'Redo' }));
    expect(screen.getByText('Redo from the developer and drop 45 commits?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Keep it as it is', hidden: true }));
    expect(onAct).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Redo' }));
    // The dialog's own Redo, after the row's (jsdom shows a modal `<dialog>` as hidden).
    const yes = screen.getAllByRole('button', { name: 'Redo', hidden: true }).at(-1);
    if (yes === undefined) throw new Error('no confirm button');
    fireEvent.click(yes);
    await waitFor(() => {
      expect(onAct).toHaveBeenCalledWith(redo, undefined);
    });
  });

  it('opens the form registered for an offer that needs input, and sends what it submits', async () => {
    const onAct = vi.fn(() => Promise.resolve(done));
    render(
      <OfferFormsProvider forms={{ override_reason: (props) => <ReasonForm {...props} /> }}>
        <OfferedActions offers={[revise, override]} onAct={onAct} />
      </OfferFormsProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Override' }));
    expect(screen.getByTestId('reason-form')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(onAct).toHaveBeenCalledWith(override, { reason: 'the review is wrong' });
    });
    await waitFor(() => {
      expect(screen.queryByTestId('reason-form')).toBeNull();
    });
  });

  it('says so when no form is registered for an offer that needs one', () => {
    render(<OfferedActions offers={[override]} onAct={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Override' }));
    expect(screen.getByRole('alert').textContent).toMatch(/needs a form/);
  });

  it('shows a refusal under the button that was pressed', async () => {
    const onAct = vi.fn(() =>
      Promise.resolve<ActResult>({
        status: 'refused',
        code: 'stale',
        reason: 'It changed since this was offered.',
        offers: [],
      }),
    );
    const onDone = vi.fn();
    render(<OfferedActions offers={[revise, override]} onAct={onAct} onDone={onDone} />);
    fireEvent.click(screen.getByRole('button', { name: 'Revise again' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('It changed since this was offered.');
    expect(alert.closest('li')?.textContent).toContain('Revise again');
    expect(onDone).not.toHaveBeenCalled();
  });

  it('shows a thrown failure beside its button, describes it accessibly, and permits a retry', async () => {
    const onAct = vi
      .fn<() => Promise<ActResult>>()
      .mockRejectedValueOnce(new Error('Request failed (500)'))
      .mockResolvedValueOnce(done);
    const onDone = vi.fn();
    render(<OfferedActions offers={[revise]} onAct={onAct} onDone={onDone} />);
    const button = screen.getByRole('button', { name: 'Revise again' });
    fireEvent.click(button);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Request failed (500)');
    expect(alert.closest('li')?.contains(button)).toBe(true);
    expect(button.getAttribute('aria-describedby')).toBe(alert.id);
    expect(button).toHaveProperty('disabled', false);
    expect(onDone).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => {
      expect(onDone).toHaveBeenCalledWith(revise, done);
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    '',
    '   ',
  ])('provides a visible fallback for a blank thrown error (%j)', async (message) => {
    render(<OfferedActions offers={[revise]} onAct={() => Promise.reject(new Error(message))} />);
    fireEvent.click(screen.getByRole('button', { name: 'Revise again' }));
    expect((await screen.findByRole('alert')).textContent).toBe('It could not be sent.');
  });

  it('renders a navigation offer as a link, an external one opening outside the page', () => {
    render(<OfferedActions offers={[page, editor]} onAct={vi.fn()} />);
    const open = screen.getByRole('link', { name: 'Open' });
    expect(open.getAttribute('href')).toBe('/change-requests/cr-21');
    expect(open.getAttribute('target')).toBeNull();
    const vscode = screen.getByRole('link', { name: 'Open in VS Code' });
    expect(vscode.getAttribute('href')).toBe('vscode://rogo/open?cr=cr-21');
    expect(vscode.getAttribute('target')).toBe('_blank');
  });
});
