// @vitest-environment jsdom

// `MarkdownEditor`, both variants. The default keeps its toolbar above the
// text, as every existing screen has it. `inline` puts the text first and the
// toolbar under it, shown by CSS only while focus is inside — jsdom has no
// stylesheet, so that is pinned as the classes it hangs on — except in
// Preview, where the toolbar is the only way back to Write.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { Label } from './label';
import { MarkdownEditor } from './markdown-editor';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Harness({
  variant = 'default',
  initial = '',
  readOnly = false,
  onChange,
}: {
  readonly variant?: 'default' | 'inline';
  readonly initial?: string;
  readonly readOnly?: boolean;
  readonly onChange?: (next: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <Label htmlFor="what">What happened</Label>
      <MarkdownEditor
        id="what"
        variant={variant}
        value={value}
        readOnly={readOnly}
        onChange={(next) => {
          onChange?.(next);
          setValue(next);
        }}
      />
    </>
  );
}

function slot(name: string): HTMLElement {
  const el = document.querySelector(`[data-slot="${name}"]`);
  if (el === null) throw new Error(`no [data-slot="${name}"]`);
  return el as HTMLElement;
}

function textarea(): HTMLTextAreaElement {
  return screen.getByLabelText<HTMLTextAreaElement>('What happened');
}

describe('MarkdownEditor', () => {
  it('keeps the toolbar above the text by default', () => {
    render(<Harness />);
    const editor = slot('markdown-editor');
    expect(editor.dataset['variant']).toBeUndefined();
    expect(editor.firstElementChild).toBe(slot('markdown-toolbar'));
    expect(slot('markdown-toolbar').classList).not.toContain('hidden');
  });

  it('inline: text first, the toolbar under it and shown only on focus', () => {
    render(<Harness variant="inline" />);
    const editor = slot('markdown-editor');
    expect(editor.dataset['variant']).toBe('inline');
    expect(editor.firstElementChild).toBe(textarea());
    expect(editor.lastElementChild).toBe(slot('markdown-toolbar'));
    expect(editor.classList).toContain('group/md');
    expect(slot('markdown-toolbar').classList).toContain('hidden');
    expect(slot('markdown-toolbar').classList).toContain('group-focus-within/md:flex');
    expect(textarea().classList).toContain('field-sizing-content');
  });

  it('inline: labelled by its Label, and formats by toolbar and by key', async () => {
    const user = userEvent.setup();
    render(<Harness variant="inline" initial="lost" />);
    await user.click(screen.getByText('What happened'));
    expect(document.activeElement).toBe(textarea());

    textarea().setSelectionRange(0, 4);
    await user.click(screen.getByRole('button', { name: 'Bold (⌘B)' }));
    expect(textarea().value).toBe('**lost**');
    expect(document.activeElement).toBe(textarea());

    textarea().setSelectionRange(2, 6);
    await user.keyboard('{Control>}i{/Control}');
    expect(textarea().value).toBe('**_lost_**');
  });

  it('inline: keeps the toolbar showing in Preview, the way back to Write', async () => {
    const user = userEvent.setup();
    render(<Harness variant="inline" initial="**lost**" />);
    await user.click(screen.getByRole('button', { name: 'preview' }));
    expect(screen.getByTestId('markdown-preview').textContent).toBe('lost');
    expect(slot('markdown-toolbar').classList).not.toContain('hidden');

    await user.click(screen.getByRole('button', { name: 'write' }));
    expect(textarea().value).toBe('**lost**');
  });
});

// ── Today's behaviour, pinned (target-chat-and-attachments, Phase 0) ────────
//
// Characterization: before the editor takes a pasted or dropped file, a file
// on the clipboard or dropped on the text does nothing at all — no upload, no
// change to the value, and the browser's own default is left alone. A later
// phase adds the upload; it must leave typing, list continuation and the
// read-only toolbar exactly as here.

const TOOLBAR_ACTIONS = [
  'Bold (⌘B)',
  'Italic (⌘I)',
  'Code',
  'Heading',
  'Bulleted list',
  'Numbered list',
  'Quote',
  'Link (⌘K)',
];

function screenshot(): File {
  return new File(['png-bytes'], 'shot.png', { type: 'image/png' });
}

describe('MarkdownEditor — files, today (characterization)', () => {
  it('a pasted clipboard file leaves the value alone and sends nothing', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const onChange = vi.fn();
    render(<Harness initial="before" onChange={onChange} />);

    const notPrevented = fireEvent.paste(textarea(), {
      clipboardData: { files: [screenshot()], types: ['Files'], getData: () => '' },
    });
    expect(notPrevented).toBe(true);
    expect(textarea().value).toBe('before');
    expect(onChange).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a dropped file leaves the value alone and sends nothing', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const onChange = vi.fn();
    render(<Harness variant="inline" initial="before" onChange={onChange} />);

    const dataTransfer = { files: [screenshot()], types: ['Files'], getData: () => '' };
    fireEvent.dragOver(textarea(), { dataTransfer });
    const notPrevented = fireEvent.drop(textarea(), { dataTransfer });
    expect(notPrevented).toBe(true);
    expect(textarea().value).toBe('before');
    expect(onChange).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('MarkdownEditor — lists and read-only, today (characterization)', () => {
  it('Enter continues a bulleted list, and a numbered one with the next number', async () => {
    const user = userEvent.setup();
    render(<Harness initial="- one" />);
    await user.click(textarea());
    textarea().setSelectionRange(5, 5);
    await user.keyboard('{Enter}');
    expect(textarea().value).toBe('- one\n- ');
    expect(textarea().selectionStart).toBe(8);

    cleanup();
    render(<Harness initial="1. one" />);
    await user.click(textarea());
    textarea().setSelectionRange(6, 6);
    await user.keyboard('{Enter}');
    expect(textarea().value).toBe('1. one\n2. ');
  });

  it('Enter on an empty item ends the list, and Shift+Enter is a plain newline', async () => {
    const user = userEvent.setup();
    render(<Harness initial={'- one\n- '} />);
    await user.click(textarea());
    textarea().setSelectionRange(8, 8);
    await user.keyboard('{Enter}');
    expect(textarea().value).toBe('- one\n');

    cleanup();
    render(<Harness initial="- one" />);
    await user.click(textarea());
    textarea().setSelectionRange(5, 5);
    await user.keyboard('{Shift>}{Enter}{/Shift}');
    expect(textarea().value).toBe('- one\n');
  });

  it('Enter outside a list is a plain newline', async () => {
    const user = userEvent.setup();
    render(<Harness initial="plain" />);
    await user.click(textarea());
    textarea().setSelectionRange(5, 5);
    await user.keyboard('{Enter}');
    expect(textarea().value).toBe('plain\n');
  });

  it('shows every formatting button when editable', () => {
    render(<Harness />);
    for (const name of TOOLBAR_ACTIONS) {
      expect(screen.getByRole('button', { name })).toBeTruthy();
    }
  });

  it('read-only hides the formatting buttons, keeps Write|Preview, and ignores shortcuts', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial="- lost" readOnly onChange={onChange} />);
    for (const name of TOOLBAR_ACTIONS) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(screen.getByRole('button', { name: 'write' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'preview' })).toBeTruthy();
    expect(textarea().readOnly).toBe(true);

    await user.click(textarea());
    textarea().setSelectionRange(0, 6);
    await user.keyboard('{Control>}b{/Control}');
    textarea().setSelectionRange(6, 6);
    await user.keyboard('{Enter}');
    expect(textarea().value).toBe('- lost');
    expect(onChange).not.toHaveBeenCalled();
  });
});

// ── Files, with `attachments` (target-chat-and-attachments, 2.3) ─────────────
//
// With the prop, a pasted or dropped file is uploaded: an image is written into the text at the
// caret as `![name](attachment:<id>)` on a line of its own, and every file goes to `onAdded`; a
// pasted non-image leaves the text alone. A drag of files marks the editor `data-dragging`; an
// upload still going, or refused, shows under the text. Read-only takes nothing. Without the
// prop the Phase 0 pins above hold unchanged.

const CUSTOMER = '00000000-0000-4000-8000-000000000002';
const SHOT_ID = '00000000-0000-4000-8000-0000000000d1';
const LOG_ID = '00000000-0000-4000-8000-0000000000d2';
const SHOT_REF = `![shot.png](attachment:${SHOT_ID})`;

function storedAs(id: string, filename: string, contentType: string): Response {
  return Response.json(
    {
      data: {
        id,
        customerId: CUSTOMER,
        filename,
        contentType,
        bytes: 9,
        createdAt: '2026-10-07T10:00:00.000Z',
      },
    },
    { status: 201 },
  );
}

// The upload answers as the file it was sent; `hold` keeps it until `release`.
function stubUpload({ hold = false } = {}) {
  const pending: (() => void)[] = [];
  const fetch = vi.fn((input: string | URL, _init: RequestInit = {}) => {
    const query = new URL(String(input)).searchParams;
    const contentType = query.get('contentType') ?? '';
    const filename = query.get('filename') ?? '';
    const answer = storedAs(
      contentType.startsWith('image/') ? SHOT_ID : LOG_ID,
      filename,
      contentType,
    );
    if (!hold) return Promise.resolve(answer);
    return new Promise<Response>((resolve) => {
      pending.push(() => {
        resolve(answer);
      });
    });
  });
  vi.stubGlobal('fetch', fetch);
  return {
    fetch,
    release: () => {
      for (const go of pending.splice(0)) go();
    },
  };
}

function AttachingHarness({
  initial = '',
  readOnly = false,
  variant = 'default',
  onAdded,
}: {
  readonly initial?: string;
  readonly readOnly?: boolean;
  readonly variant?: 'default' | 'inline';
  readonly onAdded: (file: unknown) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <Label htmlFor="what">What happened</Label>
      <MarkdownEditor
        id="what"
        variant={variant}
        value={value}
        readOnly={readOnly}
        attachments={{ customerId: CUSTOMER, onAdded }}
        onChange={setValue}
      />
    </BrowserApiProvider>
  );
}

function pasteFile(file: File): boolean {
  return fireEvent.paste(textarea(), {
    clipboardData: { files: [file], types: ['Files'], getData: () => '' },
  });
}

describe('MarkdownEditor — files, with attachments', () => {
  it('a pasted image is uploaded and written at the caret on a line of its own', async () => {
    const { fetch } = stubUpload();
    const onAdded = vi.fn();
    render(<AttachingHarness initial="abcdef" onAdded={onAdded} />);
    textarea().setSelectionRange(3, 3);

    expect(pasteFile(screenshot())).toBe(false);
    await waitFor(() => {
      expect(textarea().value).toBe(`abc\n${SHOT_REF}\ndef`);
    });
    expect(textarea().selectionStart).toBe(`abc\n${SHOT_REF}\n`.length);
    expect(onAdded).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: SHOT_ID, filename: 'shot.png', contentType: 'image/png' }),
    );
    const url = new URL(String(fetch.mock.calls[0]?.[0]));
    expect(url.pathname).toBe('/api/attachments');
    expect(url.searchParams.get('customerId')).toBe(CUSTOMER);
  });

  it('adds no extra newline where the caret already sits on a line of its own', async () => {
    stubUpload();
    render(<AttachingHarness initial={'before\n\nafter'} onAdded={vi.fn()} />);
    textarea().setSelectionRange(7, 7);
    pasteFile(screenshot());
    await waitFor(() => {
      expect(textarea().value).toBe(`before\n${SHOT_REF}\nafter`);
    });

    cleanup();
    render(<AttachingHarness onAdded={vi.fn()} />);
    pasteFile(screenshot());
    await waitFor(() => {
      expect(textarea().value).toBe(SHOT_REF);
    });
  });

  it('writes the image into the text as it is when the upload lands, not as it was', async () => {
    const { release } = stubUpload({ hold: true });
    const user = userEvent.setup();
    render(<AttachingHarness onAdded={vi.fn()} />);
    await user.click(textarea());
    pasteFile(screenshot());
    // Shown under the text while it uploads.
    expect(screen.getByText('uploading…')).toBeTruthy();

    await user.type(textarea(), 'Login fails');
    release();
    await waitFor(() => {
      expect(textarea().value).toBe(`Login fails\n${SHOT_REF}`);
    });
    expect(screen.queryByText('uploading…')).toBeNull();
  });

  it('a pasted non-image goes to onAdded and leaves the text alone', async () => {
    stubUpload();
    const onAdded = vi.fn();
    render(<AttachingHarness initial="before" onAdded={onAdded} />);

    pasteFile(new File(['boom'], 'errors.log', { type: 'text/plain' }));
    await waitFor(() => {
      expect(onAdded).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: LOG_ID, filename: 'errors.log', contentType: 'text/plain' }),
      );
    });
    expect(textarea().value).toBe('before');
  });

  it('pasted text is typed as ever: not prevented, nothing sent', () => {
    const { fetch } = stubUpload();
    render(<AttachingHarness initial="before" onAdded={vi.fn()} />);
    const notPrevented = fireEvent.paste(textarea(), {
      clipboardData: { files: [], types: ['text/plain'], getData: () => 'words' },
    });
    expect(notPrevented).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a dropped image is taken like a pasted one', async () => {
    stubUpload();
    const onAdded = vi.fn();
    render(<AttachingHarness variant="inline" onAdded={onAdded} />);
    const dataTransfer = { files: [screenshot()], types: ['Files'], getData: () => '' };
    fireEvent.dragOver(textarea(), { dataTransfer });
    expect(fireEvent.drop(textarea(), { dataTransfer })).toBe(false);
    await waitFor(() => {
      expect(textarea().value).toBe(SHOT_REF);
    });
    expect(onAdded).toHaveBeenCalledTimes(1);
  });

  it('marks the editor data-dragging while files are dragged over it, either variant', () => {
    stubUpload();
    for (const variant of ['default', 'inline'] as const) {
      render(<AttachingHarness variant={variant} onAdded={vi.fn()} />);
      expect(slot('markdown-editor').dataset['dragging']).toBeUndefined();
      fireEvent.dragOver(textarea(), {
        dataTransfer: { files: [], types: ['text/plain'], getData: () => '' },
      });
      expect(slot('markdown-editor').dataset['dragging']).toBeUndefined();
      fireEvent.dragOver(textarea(), {
        dataTransfer: { files: [screenshot()], types: ['Files'], getData: () => '' },
      });
      expect(slot('markdown-editor').dataset['dragging']).toBe('');
      fireEvent.dragLeave(textarea());
      expect(slot('markdown-editor').dataset['dragging']).toBeUndefined();
      cleanup();
    }
  });

  it('shows a refused upload under the text until it is dismissed, the text untouched', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          Response.json(
            { error: { code: 'UNSUPPORTED_TYPE', message: 'shot.png is not a PNG.' } },
            { status: 422 },
          ),
        ),
      ),
    );
    const user = userEvent.setup();
    const onAdded = vi.fn();
    render(<AttachingHarness initial="before" onAdded={onAdded} />);
    pasteFile(screenshot());
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('shot.png is not a PNG.');
    await user.click(screen.getByRole('button', { name: 'Dismiss shot.png' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(textarea().value).toBe('before');
    expect(onAdded).not.toHaveBeenCalled();
  });

  it('read-only takes no file', () => {
    const { fetch } = stubUpload();
    const onAdded = vi.fn();
    render(<AttachingHarness initial="before" readOnly onAdded={onAdded} />);
    expect(pasteFile(screenshot())).toBe(true);
    fireEvent.dragOver(textarea(), {
      dataTransfer: { files: [screenshot()], types: ['Files'], getData: () => '' },
    });
    expect(slot('markdown-editor').dataset['dragging']).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
    expect(onAdded).not.toHaveBeenCalled();
  });
});
