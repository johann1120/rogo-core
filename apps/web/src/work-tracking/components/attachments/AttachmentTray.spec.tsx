// @vitest-environment jsdom

// `AttachmentTray` (target-chat-and-attachments, 2.1). Pinned: nothing at all when it holds
// nothing; an image is a thumbnail (`AttachmentImage`, its bytes read with the token) beside its
// name, anything else its name and size; Remove hands back the file's id; an upload still going
// is a pill; a refused one is an alert with the reason and Dismiss; a note replaces the size.

import type { AttachmentWire } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { AttachmentTray } from './AttachmentTray';
import type { PendingUpload } from './usePasteDrop';

const CUSTOMER = '00000000-0000-4000-8000-000000000002';
const IMG = '00000000-0000-4000-8000-0000000000d1';
const LOG = '00000000-0000-4000-8000-0000000000d2';
const PDF = '00000000-0000-4000-8000-0000000000d3';
const T0 = '2026-10-07T10:00:00.000Z';

function wire(
  id: string,
  filename: string,
  contentType: AttachmentWire['contentType'],
  bytes: number,
): AttachmentWire {
  return { id, customerId: CUSTOMER, filename, contentType, bytes, createdAt: T0 };
}

const SHOT = wire(IMG, 'shot.png', 'image/png', 9);
const ERRORS = wire(LOG, 'errors.log', 'text/plain', 2048);
const SPEC = wire(PDF, 'spec.pdf', 'application/pdf', 3.5 * 1024 * 1024);

const created: string[] = [];
beforeEach(() => {
  let n = 0;
  URL.createObjectURL = vi.fn(() => {
    n += 1;
    const url = `blob:http://web.test/${String(n)}`;
    created.push(url);
    return url;
  });
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  created.length = 0;
});

function stubFetch() {
  const fetch = vi.fn((_input: string | URL, _init: RequestInit = {}) =>
    Promise.resolve(new Response(new Blob(['png-bytes'], { type: 'image/png' }))),
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function authed(children: ReactNode) {
  return (
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      {children}
    </BrowserApiProvider>
  );
}

const tray = () => screen.getByRole('list', { name: 'Attachments' });

describe('AttachmentTray', () => {
  it('renders nothing when it holds no file and no upload', () => {
    const { container } = render(authed(<AttachmentTray files={[]} uploads={[]} />));
    expect(container.innerHTML).toBe('');
  });

  it('shows an image as a thumbnail and anything else by its name and size', async () => {
    const fetch = stubFetch();
    render(authed(<AttachmentTray files={[SHOT, ERRORS, SPEC]} />));

    const items = within(tray()).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    const [shot, log, pdf] = items;
    if (shot === undefined || log === undefined || pdf === undefined) throw new Error('no items');

    // The image: its bytes read with the token, shown from an object URL.
    const img = await within(shot).findByRole('img', { name: 'shot.png' });
    expect(img.getAttribute('src')).toBe(created[0]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0]?.[0])).toBe(
      `http://api.test/api/attachments/${IMG}?customerId=${CUSTOMER}`,
    );
    expect(within(shot).getByText('9 B')).toBeTruthy();

    // The others: no thumbnail, their name and size.
    expect(log.querySelector('[data-slot="attachment-image"]')).toBeNull();
    expect(within(log).getByText('errors.log')).toBeTruthy();
    expect(within(log).getByText('2 KB')).toBeTruthy();
    expect(pdf.querySelector('[data-slot="attachment-image"]')).toBeNull();
    expect(within(pdf).getByText('spec.pdf')).toBeTruthy();
    expect(within(pdf).getByText('3.5 MB')).toBeTruthy();
  });

  it('Remove hands back the file id; no Remove without onRemove', () => {
    stubFetch();
    const onRemove = vi.fn();
    render(authed(<AttachmentTray files={[ERRORS, SPEC]} onRemove={onRemove} />));
    fireEvent.click(screen.getByRole('button', { name: 'Remove spec.pdf' }));
    expect(onRemove).toHaveBeenCalledExactlyOnceWith(PDF);

    cleanup();
    render(authed(<AttachmentTray files={[ERRORS]} />));
    expect(screen.queryByRole('button', { name: 'Remove errors.log' })).toBeNull();
  });

  it('disables Remove while disabled', () => {
    stubFetch();
    render(authed(<AttachmentTray files={[ERRORS]} onRemove={vi.fn()} disabled />));
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Remove errors.log' }).disabled,
    ).toBe(true);
  });

  it('says an upload still going is uploading', () => {
    const uploads: PendingUpload[] = [{ key: 'upload-1', name: 'big.png', state: 'uploading' }];
    render(authed(<AttachmentTray files={[]} uploads={uploads} />));
    const item = within(tray()).getByRole('listitem');
    expect(within(item).getByText('big.png')).toBeTruthy();
    expect(within(item).getByText('uploading…')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a refused upload as an alert with its reason, and Dismiss hands back its key', () => {
    const onDismiss = vi.fn();
    const uploads: PendingUpload[] = [
      { key: 'upload-2', name: 'page.html', state: 'failed', error: 'That type is not allowed.' },
    ];
    render(authed(<AttachmentTray files={[]} uploads={uploads} onDismiss={onDismiss} />));
    const alert = screen.getByRole('alert');
    expect(within(alert).getByText('page.html')).toBeTruthy();
    expect(within(alert).getByText('That type is not allowed.')).toBeTruthy();
    expect(within(alert).queryByText('uploading…')).toBeNull();
    fireEvent.click(within(alert).getByRole('button', { name: 'Dismiss page.html' }));
    expect(onDismiss).toHaveBeenCalledExactlyOnceWith('upload-2');
  });

  it("puts a file's note where its size would be", () => {
    stubFetch();
    const notes = new Map([[LOG, 'used as a starting point']]);
    render(authed(<AttachmentTray files={[ERRORS, SPEC]} notes={notes} />));
    expect(screen.getByText('used as a starting point')).toBeTruthy();
    expect(screen.queryByText('2 KB')).toBeNull();
    expect(screen.getByText('3.5 MB')).toBeTruthy();
  });

  it('lists the files before the uploads', () => {
    stubFetch();
    const uploads: PendingUpload[] = [{ key: 'upload-1', name: 'next.log', state: 'uploading' }];
    render(authed(<AttachmentTray files={[ERRORS]} uploads={uploads} />));
    const items = within(tray()).getAllByRole('listitem');
    expect(items.map((li) => li.textContent)).toEqual([
      expect.stringContaining('errors.log'),
      expect.stringContaining('next.log'),
    ]);
  });
});
