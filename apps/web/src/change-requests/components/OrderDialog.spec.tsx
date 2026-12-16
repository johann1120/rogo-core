// @vitest-environment jsdom
// The order dialog (stage 4, 7a): the earlier change request picked from the customer's search
// (`scope=customer`), grouped by work item; itself, what it comes after already and what would
// close a cycle refused before they can be picked; the note; what it will mean; Save through the
// order route, and the api's refusals in plain words. An edit keeps its earlier one, saves the
// note or removes the link. A link that picked the earlier one already (the Dispatcher's "Order
// them") opens with it picked. A work item's order picks from the customer's work items, an
// Initiative refused.

import type {
  ChangeRequestSearchResult,
  ChangeRequestSummary,
  WorkItemOrderView,
  WorkItemRef,
} from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { OrderDialog, type OrderDialogProps, refusalWords } from './OrderDialog';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const uid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T = '2026-09-29T10:00:00.000Z';
const CUSTOMER = uid(1);

const E3: WorkItemRef = {
  id: uid(3),
  kind: 'epic',
  number: 3,
  displayNumber: 'E-3',
  title: 'Partial refunds',
  status: 'in_progress',
};
const B7: WorkItemRef = {
  id: uid(7),
  kind: 'bug',
  number: 7,
  displayNumber: 'B-7',
  title: 'Refund rounding',
  status: 'in_progress',
};

function summary(n: number, over: Partial<ChangeRequestSummary> = {}): ChangeRequestSummary {
  return {
    id: uid(100 + n),
    number: n,
    displayNumber: `CR-${String(n)}`,
    repositoryId: uid(50),
    repositoryName: 'ledgerly-api',
    title: `Change ${String(n)}`,
    status: 'implementation',
    state: 'moving',
    waitingForYou: false,
    prUrl: null,
    completedAt: null,
    projection: { generation: 0, seq: 1, updatedAt: T },
    unreadable: null,
    updatedAt: T,
    ...over,
  };
}

const CR5 = summary(5, { status: 'completed', state: 'done' });
const CR8 = summary(8, { status: 'draft', state: 'queued' });
const CR9 = summary(9);
const CR10 = summary(10, { status: 'draft', state: 'queued' });
const CR11 = summary(11, { status: 'cancelled', state: null });

const found = (
  s: ChangeRequestSummary,
  workItem: WorkItemRef | null,
): ChangeRequestSearchResult => ({
  ...s,
  workItem,
});

// E-3's order: CR-8 comes after CR-5 (the plan's); CR-10 comes after CR-8.
function order(withCr9 = false): WorkItemOrderView {
  const after = [
    {
      changeRequest: CR5,
      workItem: E3,
      note: null,
      source: 'plan' as const,
      createdBy: null,
      updatedAt: T,
    },
    ...(withCr9
      ? [
          {
            changeRequest: CR9,
            workItem: B7,
            note: 'Read what CR-9 changed',
            source: 'manual' as const,
            createdBy: null,
            updatedAt: T,
          },
        ]
      : []),
  ];
  return {
    changeRequests: [
      {
        changeRequestId: CR8.id,
        comesAfter: after,
        comesBefore: [
          {
            changeRequest: CR10,
            workItem: E3,
            note: null,
            source: 'plan',
            createdBy: null,
            updatedAt: T,
          },
        ],
        readiness: { kind: 'ready', since: T },
      },
      {
        changeRequestId: CR10.id,
        comesAfter: [
          {
            changeRequest: CR8,
            workItem: E3,
            note: null,
            source: 'plan',
            createdBy: null,
            updatedAt: T,
          },
        ],
        comesBefore: [],
        readiness: {
          kind: 'waits',
          on: [{ kind: 'change_request', id: CR8.id, displayNumber: 'CR-8', status: 'draft' }],
        },
      },
    ],
    comesAfter: [],
    comesBefore: [],
  };
}

const SUBJECT: OrderDialogProps['subject'] = {
  kind: 'change_request',
  id: CR8.id,
  displayNumber: 'CR-8',
  title: CR8.title,
  status: 'draft',
  context: 'E-3, ledgerly-api',
  readiness: { kind: 'ready', since: T },
};

type Answer = (url: string, init: RequestInit) => Response | null;

function stub(answer: Answer = () => null) {
  const fetch = vi.fn((input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    const given = answer(url, init);
    if (given !== null) return Promise.resolve(given);
    if (url.includes('/change-requests/search?')) {
      return Promise.resolve(
        Response.json({
          data: [found(CR5, E3), found(CR8, E3), found(CR10, E3), found(CR11, E3), found(CR9, B7)],
        }),
      );
    }
    return Promise.resolve(Response.json({ error: { code: 'NOT_STUBBED' } }, { status: 500 }));
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function renderDialog(over: Partial<OrderDialogProps> = {}) {
  const onSaved = vi.fn();
  const onClose = vi.fn();
  render(
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <OrderDialog
        customerId={CUSTOMER}
        workItemId={E3.id}
        subject={SUBJECT}
        order={order()}
        start={{ kind: 'add' }}
        onClose={onClose}
        onSaved={onSaved}
        {...over}
      />
    </BrowserApiProvider>,
  );
  return { onSaved, onClose };
}

const dialog = () => screen.getByRole('dialog');

// An option shown and not offered, with why.
function refused(name: RegExp, why: string): void {
  const option = screen.getByRole('option', { name });
  expect(option.getAttribute('aria-disabled')).toBe('true');
  expect(option.textContent).toContain(why);
}
const writes = (fetch: ReturnType<typeof stub>, method: string) =>
  fetch.mock.calls.filter(([, init]) => init?.method === method);

describe('OrderDialog — a change request', () => {
  it('searches the whole customer, grouped by work item, and refuses what it cannot come after', async () => {
    const fetch = stub();
    renderDialog();
    expect(within(dialog()).getByRole('heading', { name: 'What CR-8 comes after' })).toBeTruthy();
    expect(dialog().textContent).toContain('E-3, ledgerly-api');
    const nine = await screen.findByRole('option', { name: /Change 9/ });
    expect(nine.getAttribute('aria-disabled')).not.toBe('true');
    expect(nine.textContent).toContain('Implementation, ledgerly-api');
    expect(fetch.mock.calls.some(([url]) => String(url).includes('scope=customer'))).toBe(true);
    expect(screen.getByRole('group', { name: 'E-3 Partial refunds' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'B-7 Refund rounding' })).toBeTruthy();
    refused(/Change 8/, 'this change request');
    refused(/Change 5/, 'already before it');
    refused(/Change 10/, 'would make a cycle');
    // A cancelled one is not offered at all.
    expect(screen.queryByRole('option', { name: /Change 11/ })).toBeNull();
  });

  it('saves the earlier one with the note, and says so', async () => {
    const user = userEvent.setup();
    const answered = order(true);
    const fetch = stub((_url, init) =>
      init.method === 'PUT' ? Response.json({ data: answered }) : null,
    );
    const { onSaved } = renderDialog();
    await user.click(await screen.findByRole('option', { name: /Change 9/ }));
    expect(dialog().textContent).toContain('Then CR-8 waits on CR-9, and starts when it finishes.');
    await user.type(screen.getByLabelText('Note to CR-8'), 'Read what CR-9 changed');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledWith({ said: 'CR-8 now comes after CR-9.', view: answered });
    });
    const [put] = writes(fetch, 'PUT');
    expect(String(put?.[0])).toBe(
      `http://api.test/api/work-items/change-requests/${CR8.id}/after/${CR9.id}`,
    );
    expect(JSON.parse(put?.[1]?.body as string)).toEqual({
      customerId: CUSTOMER,
      note: 'Read what CR-9 changed',
    });
  });

  it('foretells ready when everything before it is done', async () => {
    const user = userEvent.setup();
    stub();
    renderDialog({ order: { ...order(), changeRequests: [] } });
    await user.click(await screen.findByRole('option', { name: /Change 5/ }));
    expect(dialog().textContent).toContain('Then CR-8 is ready: everything before it is done.');
  });

  it('asks for the earlier one before it saves', async () => {
    const user = userEvent.setup();
    const fetch = stub();
    const { onSaved } = renderDialog();
    await screen.findByRole('option', { name: /Change 9/ });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert').textContent).toBe('Pick what CR-8 comes after.');
    expect(writes(fetch, 'PUT')).toHaveLength(0);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("says the api's refusal in plain words: a cycle, a started one", async () => {
    const user = userEvent.setup();
    let code = 'ORDER_CYCLE';
    stub((_url, init) =>
      init.method === 'PUT'
        ? Response.json(
            { error: { code, message: 'That order would go round in a circle.' } },
            { status: 409 },
          )
        : null,
    );
    const { onSaved } = renderDialog();
    await user.click(await screen.findByRole('option', { name: /Change 9/ }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'That would go round in a circle: CR-9 already comes after CR-8, directly or through its work item. Pick another, or remove that link first.',
    );
    code = 'NOT_A_DRAFT';
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(
        'CR-8 has started, so what it comes after is history now. Only a draft can gain or lose what it comes after.',
      );
    });
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('edits the note of a link, keeping its earlier one', async () => {
    const user = userEvent.setup();
    const fetch = stub((_url, init) =>
      init.method === 'PUT' ? Response.json({ data: order(true) }) : null,
    );
    const { onSaved } = renderDialog({
      order: order(true),
      start: { kind: 'edit', afterId: CR9.id },
    });
    expect(
      within(dialog()).getByRole('heading', { name: 'Edit what CR-8 comes after' }),
    ).toBeTruthy();
    const note = screen.getByLabelText<HTMLTextAreaElement>('Note to CR-8');
    expect(note.value).toBe('Read what CR-9 changed');
    expect(document.activeElement).toBe(note);
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(dialog().textContent).toContain('Change 9');
    await user.type(note, ' and adapt');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledWith({
        said: 'Note saved. CR-8 reads it when it starts.',
        view: order(true),
      });
    });
    const [put] = writes(fetch, 'PUT');
    expect(JSON.parse(put?.[1]?.body as string)).toEqual({
      customerId: CUSTOMER,
      note: 'Read what CR-9 changed and adapt',
    });
  });

  it('removes a link', async () => {
    const user = userEvent.setup();
    const fetch = stub((_url, init) =>
      init.method === 'DELETE' ? new Response(null, { status: 204 }) : null,
    );
    const { onSaved } = renderDialog({
      order: order(true),
      start: { kind: 'edit', afterId: CR9.id },
    });
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledWith({
        said: 'CR-8 no longer comes after CR-9.',
        view: null,
      });
    });
    const [del] = writes(fetch, 'DELETE');
    expect(String(del?.[0])).toBe(
      `http://api.test/api/work-items/change-requests/${CR8.id}/after/${CR9.id}?customerId=${CUSTOMER}`,
    );
  });

  it('opens with the earlier one a link picked already, and saves it with the note', async () => {
    const user = userEvent.setup();
    const fetch = stub((url, init) => {
      if (url.endsWith(`/api/change-requests/${CR9.id}`)) {
        return Response.json({ data: { id: CR9.id, crNumber: 9 } });
      }
      if (url.includes('/change-requests/search?') && url.includes('q=9&')) {
        return Response.json({ data: [found(CR9, B7)] });
      }
      if (url.includes('/change-requests/search?')) return Response.json({ data: [] });
      return init.method === 'PUT' ? Response.json({ data: order(true) }) : null;
    });
    const { onSaved } = renderDialog({ start: { kind: 'add', pick: CR9.id } });
    const note = screen.getByLabelText('Note to CR-8');
    expect(document.activeElement).toBe(note);
    const nine = await screen.findByRole('option', { name: /Change 9/ });
    expect(nine.getAttribute('aria-selected')).toBe('true');
    await user.type(note, 'Both change the refund amounts');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledWith({
        said: 'CR-8 now comes after CR-9.',
        view: order(true),
      });
    });
    expect(String(writes(fetch, 'PUT')[0]?.[0])).toContain(`/after/${CR9.id}`);
  });
});

describe('OrderDialog — a work item', () => {
  const I1: WorkItemRef = {
    id: uid(21),
    kind: 'initiative',
    number: 1,
    displayNumber: 'I-1',
    title: 'Refunds everywhere',
    status: 'in_progress',
  };
  const B11 = {
    ...B7,
    id: uid(11),
    number: 11,
    displayNumber: 'B-11',
    title: 'Ledger drift',
    changeRequestIds: [],
  };
  const RQ4 = {
    ...B7,
    id: uid(4),
    kind: 'request' as const,
    number: 4,
    displayNumber: 'RQ-4',
    title: 'Refund export',
  };
  const items = [
    { ...E3, changeRequestIds: [CR5.id] },
    { ...B7, changeRequestIds: [CR9.id] },
    B11,
    RQ4,
    I1,
  ];
  const wiOrder: WorkItemOrderView = {
    changeRequests: [],
    comesAfter: [{ workItem: B11, note: 'Settle the ledger first', createdBy: null, updatedAt: T }],
    comesBefore: [{ workItem: RQ4, note: null, createdBy: null, updatedAt: T }],
  };

  it('picks from the customer’s work items and refuses itself, an Initiative and a cycle', async () => {
    const user = userEvent.setup();
    const fetch = stub((_url, init) =>
      init.method === 'PUT' ? Response.json({ data: wiOrder }) : null,
    );
    const { onSaved } = renderDialog({
      subject: {
        kind: 'work_item',
        id: E3.id,
        displayNumber: 'E-3',
        title: E3.title,
        workItemKind: 'epic',
      },
      order: wiOrder,
      workItems: items,
    });
    refused(/Partial refunds/, 'this work item');
    refused(/Refunds everywhere/, 'an Initiative takes no order');
    refused(/Refund export/, 'would make a cycle');
    refused(/Ledger drift/, 'already before it');
    await user.click(screen.getByRole('option', { name: /Refund rounding/ }));
    expect(dialog().textContent).toContain(
      'Then E-3’s first change requests wait until all of B-11 and B-7’s are done; one with no change request yet counts as waiting.',
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledWith({ said: 'E-3 now comes after B-7.', view: wiOrder });
    });
    const [put] = writes(fetch, 'PUT');
    expect(String(put?.[0])).toBe(`http://api.test/api/work-items/${E3.id}/after/${B7.id}`);
    expect(JSON.parse(put?.[1]?.body as string)).toEqual({ customerId: CUSTOMER, note: null });
  });
});

describe('refusalWords', () => {
  it('says what each refusal means and what to do', () => {
    expect(refusalWords('OUTSIDE_CUSTOMER', 'CR-8', 'CR-9', false)).toBe(
      "CR-9 belongs to another customer. Pick one of this customer's.",
    );
    expect(refusalWords('NOT_A_SOURCE', 'E-3', 'I-1', false)).toBe(
      'An Initiative takes no order: its Epics do. Pick one of its Epics instead.',
    );
    expect(refusalWords('NOT_LINKED', 'CR-8', 'CR-9', false)).toBe(
      'CR-8 has no work item, and what comes after what is kept on work items. Link it to one first.',
    );
    expect(refusalWords('NO_SUCH_ORDER', 'CR-8', 'CR-9', true)).toBe(
      'CR-8 no longer comes after CR-9: someone removed it already. Close this to see the order as it is now.',
    );
  });
});
