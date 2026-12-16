// @vitest-environment jsdom
// An act's card (_plans/mvp-rework/11-rogo-toolsets.md A1; 12-authorize-by-permissions B5): the
// call in words with its reason and the policy's word; Approve / Reject post to the conversation's
// card route; the request read on mount shows an expiry with no event; the log's decision stands;
// a person who may not make the call sees the buttons disabled; the decider is "you" or "a
// person", never their id.

import type { ApprovalRequestWire } from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { ApprovalCard, type ApprovalCardProps } from './ApprovalCard';
import type { ApprovalItem } from './projection';

const REQUEST = '00000000-0000-4000-8000-0000000000a1';
const CONVERSATION = '00000000-0000-4000-8000-0000000000c9';
const CR = '00000000-0000-4000-8000-0000000000c1';

const ITEM: ApprovalItem = {
  kind: 'approval',
  id: 'evt-1',
  seq: 3,
  turnId: 't1',
  ts: '2026-10-19T10:00:00.000Z',
  refId: REQUEST,
  requestId: REQUEST,
  toolset: 'rogo-cr',
  tool: 'cancel_cr',
  toolSays: `Cancel change request ${CR}.`,
  args: { changeRequestId: CR, reason: 'the person asked' },
  reason: 'The person asked to stop it.',
  policy: 'Asks first: cancelling is never done alone.',
  decided: null,
};

function wire(over: Partial<ApprovalRequestWire> = {}): ApprovalRequestWire {
  return {
    id: REQUEST,
    subject: { kind: 'change_request', id: CR },
    approveUrl: `http://web.test/approvals/${REQUEST}`,
    tool: 'cancel_cr',
    toolSays: ITEM.toolSays,
    args: ITEM.args,
    facts: { changeRequestId: CR },
    reason: ITEM.reason,
    requestedBy: `via:${CONVERSATION}:auth0|ada`,
    status: 'pending',
    decidedBy: null,
    decidedAt: null,
    claimedAt: null,
    executionId: null,
    result: null,
    expiresAt: '2026-10-20T10:00:00.000Z',
    createdAt: '2026-10-19T10:00:00.000Z',
    ...over,
  };
}

// The api: GET reads `read`; a POST to the card route answers `decided`.
function api(read: ApprovalRequestWire, decided?: ApprovalRequestWire) {
  const fetch = vi.fn((_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      return Promise.resolve(Response.json({ data: { request: decided ?? read, changed: true } }));
    }
    return Promise.resolve(Response.json({ data: read }));
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function renderCard(props: Partial<ApprovalCardProps> = {}) {
  render(
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <ApprovalCard item={ITEM} conversationId={CONVERSATION} {...props} />
    </BrowserApiProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ApprovalCard', () => {
  it('shows the call in words, the reason, the policy and the arguments, with Approve and Reject', async () => {
    const fetch = api(wire());
    renderCard({ mayDecide: true });
    expect(screen.getByTestId('approval-card-says').textContent).toBe(ITEM.toolSays);
    expect(screen.getByText(ITEM.reason)).toBeTruthy();
    expect(screen.getByText(`Policy: ${ITEM.policy}`)).toBeTruthy();
    expect(screen.getByText(/changeRequestId/)).toBeTruthy();
    expect(screen.getByTestId('approval-card-status').textContent).toBe('waiting for you');
    expect(screen.getByRole('button', { name: 'Approve' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: 'Reject' })).toHaveProperty('disabled', false);
    // It reads the request once on mount.
    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        `http://api.test/api/agent-approvals/${REQUEST}`,
        expect.anything(),
      );
    });
  });

  it('Approve posts to the conversation’s card route and shows what it came to, by "you"', async () => {
    const fetch = api(
      wire(),
      wire({
        status: 'approved',
        decidedBy: 'auth0|ada',
        result: { code: 'done', message: `Done: ${ITEM.toolSays}` },
      }),
    );
    renderCard({ mayDecide: true, viewer: 'auth0|ada' });
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(fetch).toHaveBeenCalledWith(
      `http://api.test/api/conversations/${CONVERSATION}/approvals/${REQUEST}/approve`,
      expect.objectContaining({ method: 'POST' }),
    );
    expect((await screen.findByTestId('approval-card-outcome')).textContent).toBe(
      'Approved by you, and done.',
    );
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(document.body.textContent).not.toContain('auth0|ada');
  });

  it('Reject posts the reject; someone else’s decision reads "a person"', async () => {
    const fetch = api(wire(), wire({ status: 'rejected', decidedBy: 'auth0|bob' }));
    renderCard({ mayDecide: true, viewer: 'auth0|ada' });
    await userEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(fetch).toHaveBeenCalledWith(
      `http://api.test/api/conversations/${CONVERSATION}/approvals/${REQUEST}/reject`,
      expect.objectContaining({ method: 'POST' }),
    );
    expect((await screen.findByTestId('approval-card-outcome')).textContent).toBe(
      'Rejected by a person. Nothing was done.',
    );
  });

  it('an expired request shows "expired" from the read on mount, with no event', async () => {
    api(wire({ status: 'expired' }));
    renderCard({ mayDecide: true });
    expect((await screen.findByTestId('approval-card-outcome')).textContent).toBe(
      'Expired before anyone decided. Nothing was done.',
    );
    expect(screen.getByTestId('approval-card-status').textContent).toBe('expired');
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('the log’s decision stands: a stale one says nothing was done', () => {
    api(wire());
    renderCard({
      item: {
        ...ITEM,
        decided: { status: 'failed', decidedBy: 'auth0|ada', resultCode: 'stale' },
      },
    });
    expect(screen.getByTestId('approval-card-outcome').textContent).toBe(
      'Not done: it changed since the assistant asked.',
    );
  });

  it('a person who may not make the call sees the buttons disabled, and why', () => {
    api(wire());
    renderCard({ mayDecide: false });
    expect(screen.getByRole('button', { name: 'Approve' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Reject' })).toHaveProperty('disabled', true);
    expect(screen.getByTestId('approval-card-needs')).toBeTruthy();
  });

  it('a reader sees the card and no buttons', () => {
    api(wire());
    renderCard({ mayDecide: true, locked: true });
    expect(screen.getByTestId('approval-card')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('a refused click says why and keeps the card open', async () => {
    const fetch = vi.fn((_url: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? Promise.resolve(
            Response.json(
              {
                error: { code: 'FORBIDDEN', message: 'You don’t have permission to do that here.' },
              },
              { status: 403 },
            ),
          )
        : Promise.resolve(Response.json({ data: wire() })),
    );
    vi.stubGlobal('fetch', fetch);
    renderCard({ mayDecide: true });
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect((await screen.findByTestId('approval-card-refusal')).textContent).toBe(
      'You don’t have permission to do that here.',
    );
    expect(screen.getByRole('button', { name: 'Approve' })).toHaveProperty('disabled', false);
  });
});

it('previews a text change in the approval card rather than exposing raw arguments', () => {
  api(wire());
  renderCard({
    item: { ...ITEM, preview: { before: 'The old description', after: 'The new description' } },
  });
  expect(screen.getByRole('deletion').textContent).toBe('old');
  expect(screen.getByRole('insertion').textContent).toBe('new');
  expect(screen.queryByText(/changeRequestId/)).toBeNull();
});
