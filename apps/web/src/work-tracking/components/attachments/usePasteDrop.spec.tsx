// @vitest-environment jsdom

// `usePasteDrop` (target-chat-and-attachments, 2.1), through a small harness that spreads `bind`
// on a box and lists `uploads`. Pinned: a pasted file goes to `POST /api/attachments` with the
// customer, name and type in the query and its bytes as octet-stream, and `onAdded` gets the
// parsed wire; pasted text is the field's (the paste is not prevented); `dragging` only while a
// drag carries files, and a drop of files is taken; an upload the api refused stays listed with
// the api's message until dismissed; a file over 10 MB, or one `accept` turns down, is refused
// without a request; disabled, no customer or no browser api takes nothing; an upload in flight
// when the component goes is aborted and never reported.

import type { AttachmentWire } from '@rogo/api-schemas';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Button } from '@/shared/components/ui/button';
import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { type PasteDropOptions, usePasteDrop } from './usePasteDrop';

const CUSTOMER = '00000000-0000-4000-8000-000000000002';
const STORED = '00000000-0000-4000-8000-0000000000d1';
const T0 = '2026-10-07T10:00:00.000Z';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Harness(props: PasteDropOptions) {
  const drop = usePasteDrop(props);
  return (
    <div data-testid="box" data-dragging={drop.dragging ? '' : undefined} {...drop.bind}>
      <ul aria-label="Uploads">
        {drop.uploads.map((u) => (
          <li key={u.key} data-state={u.state}>
            {u.name}
            {u.error === undefined ? null : <span>{u.error}</span>}
            <Button
              type="button"
              onClick={() => {
                drop.dismiss(u.key);
              }}
            >
              Dismiss {u.name}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function renderHarness(
  props: Omit<PasteDropOptions, 'onAdded'> & { readonly onAdded?: PasteDropOptions['onAdded'] },
  { provider = true } = {},
) {
  const harness = <Harness onAdded={vi.fn()} {...props} />;
  return render(
    provider ? (
      <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
        {harness}
      </BrowserApiProvider>
    ) : (
      harness
    ),
  );
}

const box = () => screen.getByTestId('box');
const uploadRows = () => screen.queryAllByRole('listitem');

function screenshot(name = 'shot.png'): File {
  return new File(['png-bytes'], name, { type: 'image/png' });
}

function wire(overrides: Partial<AttachmentWire> = {}): AttachmentWire {
  return {
    id: STORED,
    customerId: CUSTOMER,
    filename: 'shot.png',
    contentType: 'image/png',
    bytes: 9,
    createdAt: T0,
    ...overrides,
  };
}

function stubFetch(
  answer: () => Response | Promise<Response> = () =>
    Response.json({ data: wire() }, { status: 201 }),
) {
  const fetch = vi.fn((_input: string | URL, _init: RequestInit = {}) => Promise.resolve(answer()));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function paste(target: HTMLElement, files: readonly File[], text = ''): boolean {
  return fireEvent.paste(target, {
    clipboardData: {
      files,
      types: files.length > 0 ? ['Files'] : ['text/plain'],
      getData: () => text,
    },
  });
}

function dataTransfer(
  files: readonly File[],
  types: readonly string[] = files.length > 0 ? ['Files'] : [],
) {
  return { files, types, getData: () => '' };
}

describe('usePasteDrop — paste', () => {
  it('uploads a pasted file as octet-stream with its customer, name and type in the query', async () => {
    const fetch = stubFetch();
    const onAdded = vi.fn();
    renderHarness({ customerId: CUSTOMER, onAdded });
    const file = screenshot();

    expect(paste(box(), [file])).toBe(false);
    // Listed at once, while it uploads.
    expect(uploadRows()).toHaveLength(1);
    expect(uploadRows()[0]?.dataset['state']).toBe('uploading');

    await waitFor(() => {
      expect(onAdded).toHaveBeenCalledTimes(1);
    });
    expect(onAdded).toHaveBeenCalledWith(wire(), file);
    expect(uploadRows()).toHaveLength(0);

    expect(fetch).toHaveBeenCalledTimes(1);
    const [input, init] = fetch.mock.calls[0] ?? [];
    const url = new URL(String(input));
    expect(url.origin).toBe('http://api.test');
    expect(url.pathname).toBe('/api/attachments');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      customerId: CUSTOMER,
      filename: 'shot.png',
      contentType: 'image/png',
    });
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(file);
    const headers = new Headers(init?.headers);
    expect(headers.get('content-type')).toBe('application/octet-stream');
    expect(headers.get('authorization')).toBe('Bearer t');
  });

  it('leaves pasted text to the field: not prevented, nothing sent', () => {
    const fetch = stubFetch();
    const onAdded = vi.fn();
    renderHarness({ customerId: CUSTOMER, onAdded });
    expect(paste(box(), [], 'just words')).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
    expect(onAdded).not.toHaveBeenCalled();
    expect(uploadRows()).toHaveLength(0);
  });
});

describe('usePasteDrop — drag and drop', () => {
  it('shows dragging only while the drag carries files, and clears it on leave', () => {
    stubFetch();
    renderHarness({ customerId: CUSTOMER });

    // Dragged text is not ours: nothing shown, the browser's default left alone.
    expect(fireEvent.dragOver(box(), { dataTransfer: dataTransfer([], ['text/plain']) })).toBe(
      true,
    );
    expect(box().dataset['dragging']).toBeUndefined();

    expect(fireEvent.dragOver(box(), { dataTransfer: dataTransfer([screenshot()]) })).toBe(false);
    expect(box().dataset['dragging']).toBe('');

    fireEvent.dragLeave(box(), { dataTransfer: dataTransfer([screenshot()]) });
    expect(box().dataset['dragging']).toBeUndefined();
  });

  it('takes the files of a drop, and stops dragging', async () => {
    const fetch = stubFetch();
    const onAdded = vi.fn();
    renderHarness({ customerId: CUSTOMER, onAdded });
    const file = screenshot();

    fireEvent.dragOver(box(), { dataTransfer: dataTransfer([file]) });
    expect(fireEvent.drop(box(), { dataTransfer: dataTransfer([file]) })).toBe(false);
    expect(box().dataset['dragging']).toBeUndefined();

    await waitFor(() => {
      expect(onAdded).toHaveBeenCalledWith(wire(), file);
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('a drop with no files is left alone', () => {
    const fetch = stubFetch();
    renderHarness({ customerId: CUSTOMER });
    expect(fireEvent.drop(box(), { dataTransfer: dataTransfer([], ['text/plain']) })).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('usePasteDrop — refusals', () => {
  it("keeps a refused upload listed with the api's message until it is dismissed", async () => {
    stubFetch(() =>
      Response.json(
        { error: { code: 'UNSUPPORTED_TYPE', message: 'shot.png is not a PNG.' } },
        { status: 422 },
      ),
    );
    const onAdded = vi.fn();
    renderHarness({ customerId: CUSTOMER, onAdded });
    paste(box(), [screenshot()]);

    expect(await screen.findByText('shot.png is not a PNG.')).toBeTruthy();
    expect(uploadRows()[0]?.dataset['state']).toBe('failed');
    expect(onAdded).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss shot.png' }));
    expect(uploadRows()).toHaveLength(0);
  });

  it('refuses a file over 10 MB without a request', () => {
    const fetch = stubFetch();
    const onAdded = vi.fn();
    renderHarness({ customerId: CUSTOMER, onAdded });
    const big = screenshot('huge.png');
    Object.defineProperty(big, 'size', { value: 10 * 1024 * 1024 + 1 });

    paste(box(), [big]);
    expect(uploadRows()[0]?.dataset['state']).toBe('failed');
    expect(screen.getByText('huge.png is over the 10 MB limit.')).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
    expect(onAdded).not.toHaveBeenCalled();
  });

  it('takes a file of exactly 10 MB', async () => {
    const fetch = stubFetch();
    const onAdded = vi.fn();
    renderHarness({ customerId: CUSTOMER, onAdded });
    const edge = screenshot();
    Object.defineProperty(edge, 'size', { value: 10 * 1024 * 1024 });
    paste(box(), [edge]);
    await waitFor(() => {
      expect(onAdded).toHaveBeenCalledTimes(1);
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('refuses with the reason `accept` gives, without a request', () => {
    const fetch = stubFetch();
    const accept = vi.fn((file: File) =>
      file.type.startsWith('image/') ? (true as const) : 'Only images here.',
    );
    renderHarness({ customerId: CUSTOMER, accept });

    paste(box(), [new File(['x'], 'notes.txt', { type: 'text/plain' })]);
    expect(accept).toHaveBeenCalledTimes(1);
    expect(uploadRows()[0]?.dataset['state']).toBe('failed');
    expect(screen.getByText('Only images here.')).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('usePasteDrop — off', () => {
  const cases: [string, Omit<PasteDropOptions, 'onAdded'>, { provider?: boolean }][] = [
    ['disabled', { customerId: CUSTOMER, disabled: true }, {}],
    ['no customer', { customerId: null }, {}],
    ['no browser api', { customerId: CUSTOMER }, { provider: false }],
  ];
  for (const [name, props, options] of cases) {
    it(`${name}: a paste, a drag and a drop take nothing`, () => {
      const fetch = stubFetch();
      const onAdded = vi.fn();
      renderHarness({ ...props, onAdded }, options);

      expect(paste(box(), [screenshot()])).toBe(true);
      expect(fireEvent.dragOver(box(), { dataTransfer: dataTransfer([screenshot()]) })).toBe(true);
      expect(box().dataset['dragging']).toBeUndefined();
      expect(fireEvent.drop(box(), { dataTransfer: dataTransfer([screenshot()]) })).toBe(true);

      expect(fetch).not.toHaveBeenCalled();
      expect(onAdded).not.toHaveBeenCalled();
      expect(uploadRows()).toHaveLength(0);
    });
  }
});

describe('usePasteDrop — unmount', () => {
  it('aborts an upload still going, and never reports it', async () => {
    const signals: AbortSignal[] = [];
    const fetch = vi.fn(
      (_input: string | URL, init: RequestInit = {}) =>
        new Promise<Response>((_resolve, reject) => {
          const { signal } = init;
          if (signal === null || signal === undefined) return;
          signals.push(signal);
          signal.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
    );
    vi.stubGlobal('fetch', fetch);
    const onAdded = vi.fn();
    const view = renderHarness({ customerId: CUSTOMER, onAdded });

    paste(box(), [screenshot()]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);

    view.unmount();
    expect(signals[0]?.aborted).toBe(true);
    // Let the rejection settle: nothing is reported, nothing throws.
    await act(async () => {
      await Promise.resolve();
    });
    expect(onAdded).not.toHaveBeenCalled();
  });
});
