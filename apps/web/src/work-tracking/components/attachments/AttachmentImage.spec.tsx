// @vitest-environment jsdom

// `AttachmentImage` (target-chat-and-attachments, 2.2). An `<img src>` cannot carry the bearer,
// so pinned: the bytes are read from `/api/attachments/<id>` with `Authorization: Bearer <token>`
// and shown from an object URL, which is revoked when the image goes and when its id changes;
// the alt stands in while it loads, and "(could not be shown)" follows it when the read fails;
// outside a `BrowserApiProvider` it is the alt alone and reads nothing.

import { ATTACHMENT_MOCKUP_MAX_BYTES } from '@rogo/api-schemas';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { AttachmentCustomerProvider } from './AttachmentCustomer';
import { AttachmentImage } from './AttachmentImage';

const CUSTOMER = '00000000-0000-4000-8000-000000000002';
const A = '00000000-0000-4000-8000-0000000000d1';
const B = '00000000-0000-4000-8000-0000000000d2';

let created: string[] = [];
let createObjectURL: ReturnType<typeof vi.fn<(blob: Blob) => string>>;
let revokeObjectURL: ReturnType<typeof vi.fn<(url: string) => void>>;

beforeEach(() => {
  created = [];
  createObjectURL = vi.fn(() => {
    const url = `blob:http://web.test/${String(created.length + 1)}`;
    created.push(url);
    return url;
  });
  revokeObjectURL = vi.fn();
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function png(): Response {
  return new Response(new Blob(['png-bytes'], { type: 'image/png' }));
}

function stubFetch(answer: (url: string) => Response | Promise<Response> = () => png()) {
  const fetch = vi.fn((input: string | URL, _init: RequestInit = {}) =>
    Promise.resolve(answer(String(input))),
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function authed(children: ReactNode) {
  return (
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <AttachmentCustomerProvider customerId={CUSTOMER}>{children}</AttachmentCustomerProvider>
    </BrowserApiProvider>
  );
}

const slot = () => {
  const el = document.querySelector<HTMLElement>('[data-slot="attachment-image"]');
  if (el === null) throw new Error('no [data-slot="attachment-image"]');
  return el;
};

const page = (bytes: number): Response =>
  new Response('a'.repeat(bytes), { headers: { 'content-type': 'text/html' } });

describe('AttachmentImage', () => {
  it('shows a page up to the inline limit and offers a larger one as a download', async () => {
    stubFetch((url) => page(url.includes(A) ? ATTACHMENT_MOCKUP_MAX_BYTES : 310 * 1024));
    const { rerender } = render(authed(<AttachmentImage id={A} alt="page.html" />));
    expect(await screen.findByTitle('page.html')).toBeDefined();
    expect(createObjectURL).not.toHaveBeenCalled();

    rerender(authed(<AttachmentImage id={B} alt="page.html" />));
    const link = await screen.findByRole('link', { name: 'Download page.html' });
    expect(link.getAttribute('href')).toBe('blob:http://web.test/1');
    expect(link.getAttribute('download')).toBe('page.html');
    expect(createObjectURL.mock.calls[0]?.[0].type).toBe('application/octet-stream');
    expect(screen.queryByTitle('page.html')).toBeNull();
  });

  it("reads the bytes with the caller's token and shows them from an object URL", async () => {
    const fetch = stubFetch();
    render(authed(<AttachmentImage id={A} alt="shot.png" />));

    const img = await screen.findByRole('img', { name: 'shot.png' });
    expect(img.getAttribute('src')).toBe('blob:http://web.test/1');
    expect(img.dataset['slot']).toBe('attachment-image');

    expect(fetch).toHaveBeenCalledTimes(1);
    const [input, init] = fetch.mock.calls[0] ?? [];
    expect(String(input)).toBe(`http://api.test/api/attachments/${A}?customerId=${CUSTOMER}`);
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer t');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(createObjectURL.mock.calls[0]?.[0]).toBeInstanceOf(Blob);
  });

  it('reads HTML as text and draws it only inside the sandbox, without an object URL', async () => {
    const html = '<!doctype html><html><body><p>Before and after</p></body></html>';
    const fetch = stubFetch(
      () => new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } }),
    );
    render(authed(<AttachmentImage id={A} alt="Mockup: Picker" />));
    const frame = await screen.findByTitle('Mockup: Picker');
    expect(frame.tagName).toBe('IFRAME');
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.getAttribute('srcdoc')).toContain('Before and after');
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(screen.queryByRole('img')).toBeNull();
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get('authorization')).toBe('Bearer t');
  });

  it('shows the alt while it loads', () => {
    // A read that never answers.
    stubFetch(() => new Promise<Response>(() => null));
    render(authed(<AttachmentImage id={A} alt="shot.png" />));
    expect(screen.queryByRole('img')).toBeNull();
    expect(slot().dataset['state']).toBe('loading');
    expect(slot().textContent).toBe('shot.png');
  });

  it('says it could not be shown when the read fails', async () => {
    stubFetch(() =>
      Response.json({ error: { code: 'NOT_FOUND', message: 'No such file.' } }, { status: 404 }),
    );
    render(authed(<AttachmentImage id={A} alt="shot.png" />));
    expect(await screen.findByText('shot.png (could not be shown)')).toBeTruthy();
    expect(slot().dataset['state']).toBe('failed');
    expect(screen.queryByRole('img')).toBeNull();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('revokes its object URL when it goes', async () => {
    stubFetch();
    const view = render(authed(<AttachmentImage id={A} alt="shot.png" />));
    await screen.findByRole('img', { name: 'shot.png' });
    expect(revokeObjectURL).not.toHaveBeenCalled();
    view.unmount();
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:http://web.test/1');
  });

  it('revokes the old URL and reads the new file when its id changes', async () => {
    const fetch = stubFetch();
    const view = render(authed(<AttachmentImage id={A} alt="shot.png" />));
    await screen.findByRole('img', { name: 'shot.png' });

    view.rerender(authed(<AttachmentImage id={B} alt="shot.png" />));
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:http://web.test/1');
    // The old image is not shown for the new id while it loads.
    expect(screen.queryByRole('img')).toBeNull();
    await waitFor(() => {
      expect(screen.getByRole('img', { name: 'shot.png' }).getAttribute('src')).toBe(
        'blob:http://web.test/2',
      );
    });
    expect(fetch.mock.calls.map(([input]) => String(input))).toEqual([
      `http://api.test/api/attachments/${A}?customerId=${CUSTOMER}`,
      `http://api.test/api/attachments/${B}?customerId=${CUSTOMER}`,
    ]);
  });

  it('aborts a read still going when it goes, and makes no URL', async () => {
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
    const view = render(authed(<AttachmentImage id={A} alt="shot.png" />));
    expect(signals).toHaveLength(1);
    view.unmount();
    expect(signals[0]?.aborted).toBe(true);
    await act(async () => {
      await Promise.resolve();
    });
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(revokeObjectURL).not.toHaveBeenCalled();
  });

  it('outside a BrowserApiProvider shows the alt and reads nothing', () => {
    const fetch = stubFetch();
    render(<AttachmentImage id={A} alt="shot.png" />);
    expect(slot().textContent).toBe('shot.png');
    expect(screen.queryByRole('img')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
  it('requires a customer scope even inside the browser API provider', () => {
    const fetch = stubFetch();
    render(
      <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
        <AttachmentImage id={A} alt="preview.png" />
      </BrowserApiProvider>,
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.getByText('preview.png')).toBeTruthy();
  });
  it('clears the old image and reads under the new customer when its scope changes', async () => {
    const other = '00000000-0000-4000-8000-000000000003';
    const fetch = stubFetch((url) =>
      url.includes(other)
        ? Response.json({ error: { code: 'NOT_FOUND', message: 'No attachment' } }, { status: 404 })
        : png(),
    );
    const view = render(authed(<AttachmentImage id={A} alt="shot.png" />));
    await screen.findByRole('img', { name: 'shot.png' });
    view.rerender(authed(<AttachmentImage id={A} customerId={other} alt="shot.png" />));
    expect(screen.queryByRole('img', { name: 'shot.png' })).toBeNull();
    await screen.findByText('shot.png (could not be shown)');
    expect(String(fetch.mock.calls.at(-1)?.[0])).toBe(
      `http://api.test/api/attachments/${A}?customerId=${other}`,
    );
    expect(revokeObjectURL).toHaveBeenCalled();
  });
});
