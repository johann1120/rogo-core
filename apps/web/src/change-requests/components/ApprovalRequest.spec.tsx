// @vitest-environment jsdom
// The approval page (_plans/change-request-agent-interface.md, 2.5): it shows what the agent
// asked for and why, approves or rejects it, and shows what the call came to; a decided request
// shows its outcome and no buttons.

import type { ApprovalRequestWire } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { ApprovalRequest } from './ApprovalRequest';

const ID = '00000000-0000-4000-8000-0000000000a1';
const CR = '00000000-0000-4000-8000-0000000000c1';

const PENDING: ApprovalRequestWire = {
  id: ID,
  subject: { kind: 'change_request', id: CR },
  approveUrl: `http://web.test/approvals/${ID}`,
  tool: 'approve_plan_review',
  toolSays: 'Approve the plan review of CR-12',
  args: { verdict: 'approved', note: 'plan reads clean' },
  facts: { displayNumber: 'CR-12', step: 'plan_review', gateCycle: 1 },
  reason: 'Both reviewers passed the plan; the gate waits on a person.',
  requestedBy: 'ops-bot',
  status: 'pending',
  decidedBy: null,
  decidedAt: null,
  claimedAt: null,
  executionId: null,
  result: null,
  expiresAt: '2026-10-16T12:00:00.000Z',
  createdAt: '2026-10-15T12:00:00.000Z',
};

function renderPage(request: ApprovalRequestWire = PENDING) {
  render(
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <ApprovalRequest initial={request} />
    </BrowserApiProvider>,
  );
}

// The request's offers (_plans/next-actions.md 7.4), the act and the request read again after it.
const SUBJECT = { type: 'approval', id: ID, version: `${ID}:pending` };
const OFFERS = [
  {
    subject: SUBJECT,
    kind: 'approve',
    mode: 'command',
    label: 'Approve',
    meaning: 'Runs it.',
    consequence: { keeps: 'k', drops: null },
    primary: true,
  },
  {
    subject: SUBJECT,
    kind: 'reject',
    mode: 'command',
    label: 'Reject',
    meaning: 'Declines it.',
    consequence: { keeps: 'k', drops: null },
    primary: false,
  },
];

// What the act endpoint answers unless a spec says otherwise.
const ACTED_DONE = { status: 'done', says: 'Sent.', output: null };

function answering(after: ApprovalRequestWire, acted: unknown = ACTED_DONE) {
  const fetch = vi.fn((url: string, _init?: RequestInit) => {
    if (url.includes('/api/next-actions/act'))
      return Promise.resolve(Response.json({ data: acted }));
    if (url.includes('/api/next-actions'))
      return Promise.resolve(Response.json({ data: { subject: SUBJECT, offers: OFFERS } }));
    return Promise.resolve(Response.json({ data: after }));
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function actOf(fetch: ReturnType<typeof answering>): unknown {
  const call = fetch.mock.calls.find(([url]) => url.includes('/api/next-actions/act'));
  return JSON.parse(call?.[1]?.body as string);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ApprovalRequest', () => {
  it('shows the call in words, its subject, the reason and the args', async () => {
    answering(PENDING);
    renderPage();
    expect(screen.getByRole('heading', { name: 'Approve the plan review of CR-12' })).toBeTruthy();
    expect(screen.getByTestId('approval-status').textContent).toBe('waiting for you');
    const subject = screen.getByRole('link', { name: 'Change request CR-12' });
    expect(subject.getAttribute('href')).toBe(`/delivery?cr=${CR}`);
    expect(screen.getByText(PENDING.reason)).toBeTruthy();
    expect(screen.getByText('approve_plan_review')).toBeTruthy();
    expect(screen.getByTestId('approval-args').textContent).toContain('"plan reads clean"');
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeTruthy();
  });

  it('names a System by its id, and a person through a model as "<person> via chat"', () => {
    renderPage();
    expect(screen.getByText(/Asked by ops-bot/)).toBeTruthy();
    cleanup();
    renderPage({
      ...PENDING,
      requestedBy: 'via:00000000-0000-4000-8000-0000000000d1:jana@ledgerly',
    });
    expect(screen.getByText(/Asked by jana@ledgerly via chat/)).toBeTruthy();
    expect(screen.queryByText(/via:/)).toBeNull();
  });

  it('approves, and shows what the call came to', async () => {
    const fetch = answering({
      ...PENDING,
      status: 'approved',
      decidedBy: 'jo@shyfox.ai',
      result: { code: 'done', message: 'The plan review of CR-12 is approved.' },
    });
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    expect(actOf(fetch)).toEqual({ subject: SUBJECT, kind: 'approve' });
    const outcome = await screen.findByTestId('approval-outcome');
    expect(outcome.textContent).toContain('Approved by jo@shyfox.ai, and done.');
    expect(outcome.textContent).toContain('The plan review of CR-12 is approved.');
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('rejects', async () => {
    const fetch = answering({ ...PENDING, status: 'rejected', decidedBy: 'jo@shyfox.ai' });
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Reject' }));
    expect(actOf(fetch)).toEqual({ subject: SUBJECT, kind: 'reject' });
    expect((await screen.findByTestId('approval-outcome')).textContent).toContain(
      'Rejected by jo@shyfox.ai. Nothing was done.',
    );
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
  });

  it('shows a refusal under the button and keeps the offers', async () => {
    answering(PENDING, {
      status: 'refused',
      code: 'caller',
      reason: 'Only a person decides an approval.',
      offers: OFFERS,
    });
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Only a person decides an approval.',
    );
    expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy();
  });

  it('a request decided meanwhile: refused with what it offers now, which is nothing', async () => {
    answering(PENDING, {
      status: 'refused',
      code: 'gone',
      reason: 'It waits on nothing now.',
      offers: [],
    });
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    expect((await screen.findByRole('alert')).textContent).toBe('It waits on nothing now.');
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('shows a decided request with its outcome and no buttons', () => {
    renderPage({ ...PENDING, status: 'withdrawn' });
    expect(screen.getByTestId('approval-outcome').textContent).toContain(
      'Withdrawn by the agent. Nothing was done.',
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows a STALE failure with its message', () => {
    renderPage({
      ...PENDING,
      status: 'failed',
      decidedBy: 'jo@shyfox.ai',
      result: {
        code: 'stale',
        message: 'CR-12 moved to implementation since the request was made; nothing was done.',
        expected: { step: 'plan_review' },
        actual: { step: 'implementation' },
      },
    });
    const outcome = screen.getByTestId('approval-outcome');
    expect(outcome.textContent).toContain('Not done: it changed since the request was made.');
    expect(outcome.textContent).toContain('CR-12 moved to implementation');
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('ApprovalRequest about a work item', () => {
  const WORK_ITEM = '00000000-0000-4000-8000-0000000000b7';
  const ON_A_WORK_ITEM: ApprovalRequestWire = {
    ...PENDING,
    subject: { kind: 'work_item', id: WORK_ITEM },
    tool: 'set_status',
    toolSays: 'Cancel B-17',
    args: { workItemId: WORK_ITEM, status: 'canceled', cancelReason: 'wont_do' },
    facts: { displayNumber: 'B-17', title: 'Login fails on Safari', status: 'in_progress' },
  };
  const OPEN = `/work-items/open/${WORK_ITEM}`;

  it('shows its number, title and status, linking it under its own customer', () => {
    renderPage(ON_A_WORK_ITEM);
    const link = screen.getByRole('link', { name: 'Work item B-17 Login fails on Safari' });
    expect(link.getAttribute('href')).toBe(OPEN);
    expect(screen.getByTestId('approval-work-item-status').textContent).toBe('In Progress');
  });

  it('shows what the facts carry, and still links when they carry nothing', () => {
    renderPage({ ...ON_A_WORK_ITEM, facts: { displayNumber: 'B-17' } });
    expect(screen.getByRole('link', { name: 'Work item B-17' }).getAttribute('href')).toBe(OPEN);
    expect(screen.queryByTestId('approval-work-item-status')).toBeNull();
    cleanup();
    renderPage({ ...ON_A_WORK_ITEM, facts: { title: 'Login fails on Safari', status: 'done' } });
    expect(
      screen.getByRole('link', { name: 'Work item Login fails on Safari' }).getAttribute('href'),
    ).toBe(OPEN);
    expect(screen.getByTestId('approval-work-item-status').textContent).toBe('Done');
    cleanup();
    renderPage({ ...ON_A_WORK_ITEM, facts: {} });
    expect(screen.getByRole('link', { name: 'Work item' }).getAttribute('href')).toBe(OPEN);
  });

  it('shows no status it does not know, nor one that is not a word', () => {
    renderPage({ ...ON_A_WORK_ITEM, facts: { ...ON_A_WORK_ITEM.facts, status: 'archived' } });
    expect(screen.queryByTestId('approval-work-item-status')).toBeNull();
    cleanup();
    renderPage({ ...ON_A_WORK_ITEM, facts: { ...ON_A_WORK_ITEM.facts, status: 3 } });
    expect(screen.queryByTestId('approval-work-item-status')).toBeNull();
  });
});

it.each([
  'product',
  'project',
  'feature',
  'area',
  'idea',
] as const)('shows a %s subject as text', (kind) => {
  renderPage({ ...PENDING, subject: { kind, id: CR }, facts: { name: 'Checkout' } });
  expect(screen.getByText('Checkout')).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Checkout' })).toBeNull();
});
it('falls back to the kind when a subject has no name', () => {
  renderPage({ ...PENDING, subject: { kind: 'feature', id: CR }, facts: {} });
  expect(screen.getByText('Feature')).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Feature' })).toBeNull();
});
