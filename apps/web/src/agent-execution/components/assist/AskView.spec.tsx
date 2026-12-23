// @vitest-environment jsdom

// The `assist` view (intake-reruns-and-ask-about-intake 4.8; the `cr_assist` view before it,
// conversation-windows 4.3–4.5) with the `cr` start, on the real base: docked it says "Ask about
// CR-<n>" from its conversation's ref (a window's frame says it there); its empty thread says asking
// leaves the run alone; End closes the conversation and offers Start a new one, which opens the
// person's next Ask on the start and follows it; in a window it is named by its conversation, sits
// at its own address, and says which conversation it holds on the start's channel.

import type { AttachmentWire, ConversationViewWire } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { projectSession } from '@/agent-execution/components/agent-session/projection';
import type { SessionApi } from '@/agent-execution/components/agent-session/useSession';
import type { ConversationPlacement } from '@/agent-execution/components/conversation/conversationViews';
import { liveStateOf } from '@/agent-execution/components/conversation/live-state';
import type { ConversationApi } from '@/agent-execution/components/conversation/useConversation';
import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { AskView } from './AskView';

const CR_ASSIST_EMPTY =
  'Ask checks this CR when the conversation starts. Type /cr why to check again.';

const CR = '00000000-0000-4000-8000-0000000000c1';
const FIRST = '00000000-0000-4000-8000-0000000000c9';
const NEXT = '00000000-0000-4000-8000-0000000000ca';

// The conversation each id follows: quiet, open unless the test says closed.
const followed = vi.hoisted(() => ({
  ids: [] as string[],
  closed: new Set<string>(),
  sent: [] as { text: string; opts: unknown }[],
}));
vi.mock('@/agent-execution/components/conversation/useConversation', () => ({
  useConversation: ({ id }: { id: string }) => {
    followed.ids.push(id);
    return quiet(id, followed.closed.has(id) ? 'closed' : 'open');
  },
}));

function quiet(id: string, state: 'open' | 'closed'): ConversationApi {
  const projection = projectSession([]);
  const session = {
    projection,
    events: [],
    stopped: false,
    reconnecting: false,
    pace: 'idle',
    error: null,
    answerPermission: vi.fn(),
  } as unknown as SessionApi;
  return {
    id,
    sessionKey: `assist:${id}`,
    state,
    session,
    projection,
    liveState: liveStateOf(projection, 'idle', true),
    failed: new Map(),
    error: null,
    send: vi.fn((text: string, opts?: unknown) => {
      followed.sent.push({ text, opts });
      return Promise.resolve(true);
    }),
    answer: vi.fn(() => Promise.resolve(true)),
    retry: vi.fn(() => Promise.resolve(true)),
  };
}

const wire = (id: string, ref: unknown): ConversationViewWire => ({
  id,
  purpose: 'assist',
  type: 'change_request',
  ref,
  customerId: '00000000-0000-4000-8000-000000000002',
  openedBy: 'auth0|ada',
  state: 'open',
  sessionKey: `assist:${id}`,
  live: true,
});

const NUMBERED = { kind: 'cr', subjectId: CR, title: 'Ask about CR-7' };

const CUSTOMER = '00000000-0000-4000-8000-000000000002';
const SCREENSHOT: AttachmentWire = {
  id: '00000000-0000-4000-8000-0000000000d1',
  customerId: CUSTOMER,
  filename: 'screen.png',
  contentType: 'image/png',
  bytes: 9,
  createdAt: '2026-12-22T10:00:00.000Z',
};

function api(ref: unknown = NUMBERED) {
  const fetch = vi.fn((url: string, _init?: RequestInit) => {
    if (url.includes('/api/attachments')) {
      return Promise.resolve(Response.json({ data: SCREENSHOT }, { status: 201 }));
    }
    if (url.endsWith('/api/assist')) {
      return Promise.resolve(Response.json({ data: wire(NEXT, ref) }, { status: 201 }));
    }
    if (url.endsWith('/close')) return Promise.resolve(Response.json({ data: { closed: true } }));
    const id = /\/api\/conversations\/([^/]+)$/.exec(url)?.[1] ?? FIRST;
    return Promise.resolve(Response.json({ data: wire(decodeURIComponent(id), ref) }));
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function renderView(placement: ConversationPlacement) {
  render(
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <AskView conversationId={FIRST} placement={placement} />
    </BrowserApiProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  followed.ids = [];
  followed.closed.clear();
  followed.sent = [];
});

describe('AskView (the cr start)', () => {
  it('docked, says "Ask about CR-<n>" from its ref; an older ref says "this CR"', async () => {
    api();
    renderView('dock');
    expect((await screen.findByText('Ask about CR-7')).dataset['testid']).toBe('ask-title');
    cleanup();
    // A CR assistant's ref from before the Ask framework, with no number: still a cr start.
    api({ changeRequestId: CR });
    renderView('dock');
    expect(await screen.findByText('Ask about this CR')).toBeTruthy();
  });

  it('explains the automatic diagnosis and how to refresh it', async () => {
    api();
    renderView('dialog');
    expect(await screen.findByText(CR_ASSIST_EMPTY)).toBeTruthy();
    expect(CR_ASSIST_EMPTY).toContain('/cr why');
  });

  it('shows how to diagnose a numbered CR without a selection', async () => {
    api({ kind: 'ask' });
    renderView('dock');
    expect(await screen.findByText(/Type \/cr why 7/)).toBeTruthy();
  });

  it('End closes it, the composer says so, and Start a new one follows the next', async () => {
    const user = userEvent.setup();
    const fetch = api();
    renderView('dialog');
    const status = await screen.findByTestId('conversation-status');
    await user.click(within(status).getByRole('button', { name: 'End the conversation' }));
    expect(fetch).toHaveBeenCalledWith(
      `http://api.test/api/conversations/${FIRST}/close`,
      expect.objectContaining({ method: 'POST' }),
    );
    expect(await screen.findByText('This conversation has ended.')).toBeTruthy();
    expect(screen.queryByTestId('composer')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Start a new one' }));
    expect(fetch).toHaveBeenCalledWith(
      'http://api.test/api/assist',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ kind: 'cr', subjectId: CR }),
      }),
    );
    await vi.waitFor(() => {
      expect(followed.ids.at(-1)).toBe(NEXT);
    });
    expect(screen.getByTestId('composer')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'End the conversation' })).toBeTruthy();
  });

  it('a pasted screenshot is stored under the Ask’s customer and goes with the next message', async () => {
    const user = userEvent.setup();
    const fetch = api();
    renderView('dock');
    await waitFor(() => {
      expect(screen.getByTestId<HTMLButtonElement>('composer-attach').disabled).toBe(false);
    });
    const box = screen.getByTestId<HTMLTextAreaElement>('composer-input');
    const image = new File(['png-bytes'], 'screen.png', { type: 'image/png' });
    const transfer = { files: [image], types: ['Files'], getData: () => '' };
    expect(fireEvent.paste(box, { clipboardData: transfer })).toBe(false);
    const tray = await screen.findByRole('list', { name: 'Attachments' });
    expect(tray.textContent).toContain('screen.png');
    const upload = fetch.mock.calls.find(([url]) => url.includes('/api/attachments'));
    expect(new URL(String(upload?.[0])).searchParams.get('customerId')).toBe(CUSTOMER);

    await user.type(box, 'what is wrong here?{Enter}');
    await waitFor(() => {
      expect(followed.sent).toEqual([
        {
          text: 'what is wrong here?',
          opts: { attachmentIds: [SCREENSHOT.id], priority: 'now' },
        },
      ]);
    });
    await waitFor(() => {
      expect(screen.queryByRole('list', { name: 'Attachments' })).toBeNull();
    });
  });

  it('an assistant already closed offers Start a new one', async () => {
    api();
    followed.closed.add(FIRST);
    renderView('dock');
    expect(await screen.findByRole('button', { name: 'Start a new one' })).toBeTruthy();
  });

  it('in a window: named by its conversation, at its address, and saying so on the CR’s channel', async () => {
    api();
    const heard: unknown[] = [];
    const channel = new BroadcastChannel(`rogo-assist-cr-${CR}`);
    channel.addEventListener('message', (event: MessageEvent<unknown>) => {
      heard.push(event.data);
    });
    renderView('window');
    await vi.waitFor(() => {
      expect(heard).toContainEqual({ kind: 'assistant', conversationId: FIRST });
    });
    expect(globalThis.window.name).toBe(`rogo-conversation-${FIRST}`);
    expect(globalThis.location.pathname).toBe(`/conversations/${FIRST}`);
    // A page that loads later asks; the window answers again.
    heard.length = 0;
    channel.postMessage({ kind: 'who' });
    await vi.waitFor(() => {
      expect(heard).toContainEqual({ kind: 'assistant', conversationId: FIRST });
    });
    // No title of its own in a window: the window's frame says it.
    expect(screen.queryByTestId('ask-title')).toBeNull();
    channel.close();
  });
});
