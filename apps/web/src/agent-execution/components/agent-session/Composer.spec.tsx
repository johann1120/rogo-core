// @vitest-environment jsdom

// The session composer, as it behaves today (target-chat-and-attachments,
// Phase 0 — characterization). Enter sends what was typed, trimmed, and empties
// the box; Shift+Enter is a newline; ⌥/Alt+Enter queues it as a chip that is
// sent, edited or removed from there; a send the session refuses keeps the
// draft; the draft lives in localStorage per ticket and survives a remount; the
// placeholder says what the next Enter does; a stopped session's note sits
// above the box. Send is disabled while the box holds only blanks. It takes no
// files: a pasted or dropped one does nothing, and there is no attach control.
// A later attachments opt-in must leave all of this as pinned when it is off.

import type { AttachmentWire } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { Composer } from './Composer';

const TICKET = 'ticket-1';
const DRAFT_KEY = `rogo.session.draft.${TICKET}`;

type OnSend = (text: string, priority?: 'now' | 'next') => boolean;

function renderComposer(
  overrides: {
    readonly onSend?: OnSend;
    readonly answering?: string | null;
    readonly note?: string | null;
    readonly noteAction?: string | null;
    readonly queueOnServer?: boolean;
    readonly ticketId?: string;
  } = {},
) {
  const onSend = vi.fn<OnSend>(overrides.onSend ?? (() => true));
  const view = render(
    <Composer
      ticketId={overrides.ticketId ?? TICKET}
      onSend={onSend}
      answering={overrides.answering ?? null}
      note={overrides.note ?? null}
      {...(overrides.noteAction !== undefined && { noteAction: overrides.noteAction })}
      {...(overrides.queueOnServer !== undefined && { queueOnServer: overrides.queueOnServer })}
      roleName="analyst"
    />,
  );
  return { onSend, ...view };
}

const input = () => screen.getByTestId<HTMLTextAreaElement>('composer-input');
const sendButton = () => screen.getByTestId<HTMLButtonElement>('composer-send');

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Composer — sending', () => {
  it('says whom it messages, and Send waits for words', async () => {
    const user = userEvent.setup();
    renderComposer();
    expect(input().placeholder).toBe('Message the analyst…');
    expect(sendButton().disabled).toBe(true);
    expect(sendButton().textContent).toBe('Send');

    await user.type(input(), '   ');
    expect(sendButton().disabled).toBe(true);
    await user.type(input(), 'hi');
    expect(sendButton().disabled).toBe(false);
  });

  it('Send sends the trimmed text now and empties the box', async () => {
    const user = userEvent.setup();
    const { onSend } = renderComposer();
    await user.type(input(), '  add a licence  ');
    await user.click(sendButton());
    expect(onSend.mock.calls).toEqual([['add a licence', 'now']]);
    expect(input().value).toBe('');
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
  });

  it('Enter sends now; Shift+Enter is a newline', async () => {
    const user = userEvent.setup();
    const { onSend } = renderComposer();
    await user.type(input(), 'one{Shift>}{Enter}{/Shift}two');
    expect(onSend).not.toHaveBeenCalled();
    expect(input().value).toBe('one\ntwo');

    await user.keyboard('{Enter}');
    expect(onSend.mock.calls).toEqual([['one\ntwo', 'now']]);
    expect(input().value).toBe('');
  });

  it('Enter on a blank box sends nothing', async () => {
    const user = userEvent.setup();
    const { onSend } = renderComposer();
    await user.click(input());
    await user.keyboard('{Enter}');
    await user.type(input(), '  {Enter}');
    expect(onSend).not.toHaveBeenCalled();
  });

  it('keeps the draft when the session refuses it', async () => {
    const user = userEvent.setup();
    const { onSend } = renderComposer({ onSend: () => false });
    await user.type(input(), 'MIT please{Enter}');
    expect(onSend.mock.calls).toEqual([['MIT please', 'now']]);
    expect(input().value).toBe('MIT please');
    expect(localStorage.getItem(DRAFT_KEY)).toBe('MIT please');
  });
});

describe('Composer — the queue', () => {
  it('⌥/Alt+Enter queues a chip and sends nothing yet', async () => {
    const user = userEvent.setup();
    const { onSend } = renderComposer();
    await user.type(input(), 'after this turn');
    await user.keyboard('{Alt>}{Enter}{/Alt}');
    expect(onSend).not.toHaveBeenCalled();
    expect(input().value).toBe('');
    const chips = screen.getAllByTestId('queued-message');
    expect(chips.map((chip) => chip.querySelector('span')?.textContent)).toEqual([
      'after this turn',
    ]);
  });

  it('a chip is sent now, put back in the box, or removed', async () => {
    const user = userEvent.setup();
    const { onSend } = renderComposer();
    for (const line of ['first', 'second', 'third']) {
      await user.type(input(), line);
      await user.keyboard('{Alt>}{Enter}{/Alt}');
    }
    const chip = (text: string) => {
      const found = screen
        .getAllByTestId('queued-message')
        .find((li) => li.querySelector('span')?.textContent === text);
      if (found === undefined) throw new Error(`no chip ${text}`);
      return within(found);
    };

    await user.click(chip('first').getByTestId('queued-send-now'));
    expect(onSend.mock.calls).toEqual([['first', 'now']]);

    await user.click(chip('second').getByTestId('queued-edit'));
    expect(input().value).toBe('second');

    await user.click(chip('third').getByTestId('queued-remove'));
    expect(screen.queryByTestId('composer-queue')).toBeNull();
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('a chip the session refuses stays queued', async () => {
    const user = userEvent.setup();
    const { onSend } = renderComposer({ onSend: () => false });
    await user.type(input(), 'later');
    await user.keyboard('{Alt>}{Enter}{/Alt}');
    await user.click(screen.getByTestId('queued-send-now'));
    expect(onSend.mock.calls).toEqual([['later', 'now']]);
    expect(screen.getAllByTestId('queued-message')).toHaveLength(1);
  });
});

describe('Composer — the queue kept by the server (02-base-conversation U1)', () => {
  it('⌥/Alt+Enter sends at once with priority next, and holds no chip', async () => {
    const user = userEvent.setup();
    const { onSend } = renderComposer({ queueOnServer: true });
    await user.type(input(), 'after this turn');
    await user.keyboard('{Alt>}{Enter}{/Alt}');
    expect(onSend.mock.calls).toEqual([['after this turn', 'next']]);
    expect(input().value).toBe('');
    expect(screen.queryByTestId('composer-queue')).toBeNull();
  });

  it('Enter still sends now, and a refused queued send keeps the draft', async () => {
    const user = userEvent.setup();
    const { onSend } = renderComposer({ queueOnServer: true, onSend: () => false });
    await user.type(input(), 'now please{Enter}');
    await user.keyboard('{Alt>}{Enter}{/Alt}');
    expect(onSend.mock.calls).toEqual([
      ['now please', 'now'],
      ['now please', 'next'],
    ]);
    expect(input().value).toBe('now please');
    expect(screen.queryByTestId('composer-queue')).toBeNull();
  });
});

describe('Composer — the draft and what it says', () => {
  it('keeps the draft per ticket across a remount', async () => {
    const user = userEvent.setup();
    const first = renderComposer();
    await user.type(input(), 'half written');
    expect(localStorage.getItem(DRAFT_KEY)).toBe('half written');
    first.unmount();

    renderComposer();
    expect(input().value).toBe('half written');
    cleanup();

    renderComposer({ ticketId: 'ticket-2' });
    expect(input().value).toBe('');
  });

  it('says it answers the open question in the placeholder', () => {
    renderComposer({ answering: 'Answer “Which licence?”…' });
    expect(input().placeholder).toBe('Answer “Which licence?”…');
  });

  it("shows a stopped session's note above the box, which stays usable", () => {
    renderComposer({ note: 'The session ended.' });
    expect(screen.getByTestId('composer-note').textContent).toBe(
      'The session ended. Type to start it again.',
    );
    expect(input().disabled).toBe(false);
  });

  it("the note's action is the host's to say, or to leave out", () => {
    const { unmount } = renderComposer({
      note: 'Parked.',
      noteAction: 'Your next message starts it again.',
    });
    expect(screen.getByTestId('composer-note').textContent).toBe(
      'Parked. Your next message starts it again.',
    );
    unmount();
    renderComposer({ note: 'Open the form to keep talking.', noteAction: null });
    expect(screen.getByTestId('composer-note').textContent).toBe('Open the form to keep talking.');
  });

  it('shows no note and no queue at rest', () => {
    renderComposer();
    expect(screen.queryByTestId('composer-note')).toBeNull();
    expect(screen.queryByTestId('composer-queue')).toBeNull();
  });
});

describe('Composer — files, today', () => {
  it('has no attach control, and a pasted or dropped file does nothing', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { onSend } = renderComposer();
    const file = new File(['png'], 'shot.png', { type: 'image/png' });
    const transfer = { files: [file], types: ['Files'], getData: () => '' };

    expect(fireEvent.paste(input(), { clipboardData: transfer })).toBe(true);
    expect(fireEvent.drop(input(), { dataTransfer: transfer })).toBe(true);
    expect(input().value).toBe('');
    expect(onSend).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    const composer = screen.getByTestId('composer');
    expect(composer.querySelector('input[type="file"]')).toBeNull();
    expect(
      within(composer)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Send']);
  });
});

// ── Files, opted in (target-chat-and-attachments, 5.1) ──────────────────────
//
// With `attachments` the composer takes a file pasted or dropped on its box, or picked with
// Attach: it is uploaded under the host's customer and handed to `onAdded`; the host's files
// show in a tray with Remove. Every pin above is the composer without the prop.

function log(): File {
  return new File(['log-bytes'], 'trace.log', { type: 'text/plain' });
}

describe('Composer — files, opted in', () => {
  const CUSTOMER = '00000000-0000-4000-8000-000000000002';
  const STORED: AttachmentWire = {
    id: '00000000-0000-4000-8000-0000000000d1',
    customerId: CUSTOMER,
    filename: 'trace.log',
    contentType: 'text/plain',
    bytes: 9,
    createdAt: '2026-10-07T10:00:00.000Z',
  };

  function renderWithFiles(
    overrides: { readonly customerId?: string | null; readonly files?: AttachmentWire[] } = {},
  ) {
    const onAdded = vi.fn();
    const onRemove = vi.fn();
    const fetch = vi.fn((_input: string | URL, _init: RequestInit = {}) =>
      Promise.resolve(Response.json({ data: STORED }, { status: 201 })),
    );
    vi.stubGlobal('fetch', fetch);
    render(
      <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
        <Composer
          ticketId={TICKET}
          onSend={() => true}
          answering={null}
          note={null}
          roleName="assistant"
          attachments={{
            customerId: overrides.customerId === undefined ? CUSTOMER : overrides.customerId,
            files: overrides.files ?? [],
            onAdded,
            onRemove,
          }}
        />
      </BrowserApiProvider>,
    );
    return { onAdded, onRemove, fetch };
  }

  it('a file pasted into the box is uploaded under the customer and handed to the host', async () => {
    const { onAdded, fetch } = renderWithFiles();
    const transfer = { files: [log()], types: ['Files'], getData: () => '' };
    expect(fireEvent.paste(input(), { clipboardData: transfer })).toBe(false);
    await waitFor(() => {
      expect(onAdded).toHaveBeenCalledWith(STORED);
    });
    const url = new URL(String(fetch.mock.calls[0]?.[0]));
    expect(url.pathname).toBe('/api/attachments');
    expect(url.searchParams.get('customerId')).toBe(CUSTOMER);
  });

  it('a file picked with Attach is uploaded too', async () => {
    const user = userEvent.setup();
    const { onAdded } = renderWithFiles();
    await user.upload(screen.getByLabelText<HTMLInputElement>('Attach a file'), log());
    await waitFor(() => {
      expect(onAdded).toHaveBeenCalledWith(STORED);
    });
    expect(screen.getByTestId('composer-attach').textContent).toBe('Attach');
  });

  it("shows the host's files with Remove", async () => {
    const user = userEvent.setup();
    const { onRemove } = renderWithFiles({ files: [STORED] });
    expect(screen.getByRole('list', { name: 'Attachments' }).textContent).toContain('trace.log');
    await user.click(screen.getByRole('button', { name: 'Remove trace.log' }));
    expect(onRemove).toHaveBeenCalledWith(STORED.id);
  });

  it('no customer yet: Attach is off and a pasted file is the box’s own', () => {
    const { fetch } = renderWithFiles({ customerId: null });
    expect(screen.getByTestId<HTMLButtonElement>('composer-attach').disabled).toBe(true);
    const transfer = { files: [log()], types: ['Files'], getData: () => '' };
    expect(fireEvent.paste(input(), { clipboardData: transfer })).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });
});

// 03 4.1: a host whose send goes to the api (the retro's follow-up) — the send waits on it, the
// draft goes only once it is taken, a refusal is said under the box; the box's label, the button's
// words and the draft's own key.
describe('Composer — an async send, a label, its own words and draft key (03 4.1)', () => {
  function renderAsync(onSend: (text: string) => Promise<boolean>) {
    return render(
      <Composer
        draftKey="retro:r-1"
        onSend={onSend}
        answering={null}
        note={null}
        roleName="analyst"
        label="Ask about this retrospective"
        sendLabel="Ask"
        sendingLabel="Asking…"
        maxLength={4000}
        queueOnServer
      />,
    );
  }

  it('waits on the send: Asking… and disabled, then the draft goes once it is taken', async () => {
    let take: ((taken: boolean) => void) | undefined;
    const onSend = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          take = resolve;
        }),
    );
    renderAsync(onSend);
    const box = screen.getByLabelText('Ask about this retrospective');
    await userEvent.type(box, 'Was it the same last time?');
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(onSend).toHaveBeenCalledWith('Was it the same last time?', 'now');
    const waiting = screen.getByRole<HTMLButtonElement>('button', { name: 'Asking…' });
    expect(waiting.disabled).toBe(true);
    expect(input().value).toBe('Was it the same last time?');
    take?.(true);
    await waitFor(() => {
      expect(input().value).toBe('');
    });
    expect(screen.getByRole('button', { name: 'Ask' })).toBeTruthy();
    expect(screen.queryByTestId('composer-error')).toBeNull();
  });

  it('a send not taken keeps the draft; a refused one keeps it and says why', async () => {
    const onSend = vi.fn(() => Promise.resolve(false));
    renderAsync(onSend);
    await userEvent.type(input(), 'Keep me');
    await userEvent.click(sendButton());
    await waitFor(() => {
      expect(sendButton().textContent).toBe('Ask');
    });
    expect(input().value).toBe('Keep me');
    cleanup();

    renderAsync(() => Promise.reject(new Error('The retrospective is not finished')));
    await userEvent.click(sendButton());
    const line = await screen.findByTestId('composer-error');
    expect(line.textContent).toBe('The retrospective is not finished');
    expect(line.getAttribute('role')).toBe('alert');
    expect(input().value).toBe('Keep me');
  });

  it('keeps the draft under its own key, and holds the box to its length', async () => {
    renderAsync(() => Promise.resolve(true));
    await userEvent.type(input(), 'half a question');
    expect(localStorage.getItem('rogo.session.draft.retro:r-1')).toBe('half a question');
    expect(input().maxLength).toBe(4000);
  });

  it('a chat keeps "Send" and no label', () => {
    renderComposer();
    expect(sendButton().textContent).toBe('Send');
    expect(screen.queryByLabelText('Ask about this retrospective')).toBeNull();
  });
});

describe('shared Ask starter prompts', () => {
  it('lists registered slash starters, inserts one without sending, and sends its editable text', () => {
    const onSend = vi.fn<OnSend>(() => true);
    render(
      <Composer
        ticketId="starter"
        roleName="assistant"
        onSend={onSend}
        answering={null}
        note={null}
        starters
      />,
    );
    fireEvent.change(input(), { target: { value: '/feature' } });
    expect(screen.getByRole('listbox', { name: 'Ask starter prompts' })).toBeTruthy();
    fireEvent.click(screen.getByRole('option', { name: /feature-document/ }));
    expect(onSend).not.toHaveBeenCalled();
    expect(input().value).toContain('from its notes');
    fireEvent.click(sendButton());
    expect(onSend).toHaveBeenCalledWith(expect.stringContaining('from its notes'), 'now');
  });
  it('expands a typed slash command and retains the person’s extra instructions', () => {
    const onSend = vi.fn<OnSend>(() => true);
    render(
      <Composer
        ticketId="typed-starter"
        roleName="assistant"
        onSend={onSend}
        answering={null}
        note={null}
        starters
      />,
    );
    fireEvent.change(input(), { target: { value: '/summarise Only yesterday' } });
    fireEvent.click(sendButton());
    expect(onSend).toHaveBeenCalledWith(expect.stringContaining('Only yesterday'), 'now');
    expect(onSend.mock.calls[0]?.[0]).toContain('Summarise what we heard');
  });
});
