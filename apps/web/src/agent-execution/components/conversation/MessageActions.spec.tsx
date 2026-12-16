// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BrowserApiProvider } from '@/shared/lib/browserApi';
import type { ActItem } from '../agent-session/projection';
import { ActMessage, CapturableMessage } from './MessageActions';

const item: ActItem = {
  kind: 'act',
  id: 'event',
  seq: 4,
  turnId: 'turn',
  ts: '',
  refId: 'action',
  toolset: 'rogo-work',
  tool: 'rename',
  summary: 'Renamed feature',
  undo: { tool: 'rename', args: { name: 'old' } },
  preview: { before: 'Old name', after: 'New name' },
};
const wrap = (child: React.ReactNode) => (
  <BrowserApiProvider apiUrl="http://api.test" accessToken="token">
    {child}
  </BrowserApiProvider>
);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it('shows tracked text and sends only a stored action reference; one Undo remains done', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ data: {} }, { status: 200 }));
  vi.stubGlobal('fetch', fetch);
  render(wrap(<ActMessage item={item} conversationId="conversation" locked={false} />));
  expect(screen.getByTitle('Removed text').textContent).toBe('Old');
  expect(screen.getByTitle('Added text').textContent).toBe('New');
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  await waitFor(() => {
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Undone' }).disabled).toBe(true);
  });
  expect(JSON.parse(String(fetch.mock.calls[0]?.[1].body))).toEqual({ refId: 'action', seq: 4 });
  expect(fetch.mock.calls[0]?.[0]).toContain('/acts/undo');
  expect(fetch).toHaveBeenCalledTimes(1);
});
it('keeps refused Undo retryable and restores done state from transcript after remount', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        Response.json(
          { error: { code: 'STALE', message: 'The feature changed.' } },
          { status: 409 },
        ),
      ),
  );
  const view = render(wrap(<ActMessage item={item} conversationId="c" locked={false} />));
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'The feature changed.');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Undo' }).disabled).toBe(false);
  view.unmount();
  render(
    wrap(<ActMessage item={{ ...item, undoneBy: 'inverse' }} conversationId="c" locked={false} />),
  );
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Undone' }).disabled).toBe(true);
});
it('captures through current named destinations using the stored message, preserving its text', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json(
        { data: [{ id: 'opaque', label: 'Note on checkout' }] },
        {
          status: 200,
        },
      ),
    )
    .mockResolvedValueOnce(Response.json({ data: {} }, { status: 200 }));
  vi.stubGlobal('fetch', fetch);
  render(
    wrap(
      <CapturableMessage conversationId="c" source={{ refId: 'message', seq: 2 }} locked={false}>
        <p>Message body</p>
      </CapturableMessage>,
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Capture' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Note on checkout' }));
  expect(await screen.findByRole('status')).toHaveProperty(
    'textContent',
    'Captured as Note on checkout',
  );
  expect(JSON.parse(String(fetch.mock.calls[1]?.[1].body))).toEqual({
    refId: 'message',
    seq: 2,
    destinationId: 'opaque',
  });
  expect(screen.getByText('Message body')).toBeTruthy();
});
it('provides no capture control to readers or unconfirmed messages', () => {
  render(
    wrap(
      <CapturableMessage conversationId="c" source={{ refId: 'local', seq: 0 }} locked={false}>
        Draft
      </CapturableMessage>,
    ),
  );
  expect(screen.queryByRole('button', { name: 'Capture' })).toBeNull();
});
