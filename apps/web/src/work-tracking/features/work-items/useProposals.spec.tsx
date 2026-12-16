// @vitest-environment jsdom

// The Work items page's proposals workspace (CR-9), every reply held until the spec answers it:
// the open list read once per load, the declined ones on their own, the selection read by its id
// only when no list holds it; replies from an ended visit or begun before a write dropped; a write
// claimed at once, its returned proposal laid over the lists, its outcome on its own entry; the
// proposal link opening and closing the dialog; Hide declined; and nothing kept past unmount.

import type { WorkItemProposalWire } from '@rogo/api-schemas';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { useProposals } from './useProposals';

const A = '00000000-0000-4000-8000-0000000000a1';
const B = '00000000-0000-4000-8000-0000000000a2';
const API = 'https://api.test';

function proposal(
  over: Partial<WorkItemProposalWire> & Pick<WorkItemProposalWire, 'id'>,
): WorkItemProposalWire {
  return {
    customerId: A,
    kind: 'tech_debt',
    key: `models/${over.id.slice(-2)}`,
    status: 'pending',
    draft: { title: `Proposal ${over.id.slice(-2)}`, description: 'It loops.', cost: 'Tokens' },
    rationale: 'Three runs hit the cap.',
    changeRequestId: '00000000-0000-4000-8000-0000000000e1',
    changeRequestRef: 'CR-12',
    proposer: { kind: 'system', id: '00000000-0000-4000-8000-0000000000c1', name: 'cr-reviewer' },
    proposedBy: null,
    decidedBy: null,
    decidedAt: null,
    note: null,
    projectId: null,
    workItemId: null,
    workItemRef: null,
    filingError: null,
    link: `http://web.test/work-item-proposals/${over.id}`,
    createdAt: '2026-10-07T10:00:00.000Z',
    updatedAt: '2026-10-07T10:00:00.000Z',
    ...over,
  };
}

const P1 = proposal({ id: '00000000-0000-4000-8000-0000000000f1' });
const P2 = proposal({ id: '00000000-0000-4000-8000-0000000000f2' });
const DECLINED = proposal({
  id: '00000000-0000-4000-8000-0000000000f4',
  status: 'declined',
  decidedBy: 'ada@example.com',
});
const FILED = proposal({
  id: '00000000-0000-4000-8000-0000000000f5',
  status: 'accepted',
  workItemId: '00000000-0000-4000-8000-0000000000d5',
  workItemRef: 'TD-5',
});

interface Call {
  readonly path: string;
  readonly method: string;
  done: boolean;
  readonly answer: (status: number, body: unknown) => void;
}

let calls: Call[] = [];

beforeEach(() => {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (url: string, init: RequestInit = {}) =>
        new Promise<Response>((resolve) => {
          calls.push({
            path: url.replace(API, ''),
            method: init.method ?? 'GET',
            done: false,
            answer: (status, body) => {
              resolve(Response.json(body, { status }));
            },
          });
        }),
    ),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const openPath = (customer: string) =>
  `/api/work-item-proposals?customerId=${customer}&status=open`;
const declinedPath = (customer: string) =>
  `/api/work-item-proposals?customerId=${customer}&status=declined`;
const byIdPath = (id: string, customer = A) =>
  `/api/work-item-proposals/${id}?customerId=${customer}`;

function callsTo(path: string, method = 'GET'): Call[] {
  return calls.filter((call) => call.path === path && call.method === method);
}

// The oldest unanswered request to the path, once it has been sent.
async function pendingTo(path: string, method = 'GET'): Promise<Call> {
  return waitFor(() => {
    const found = callsTo(path, method).find((call) => !call.done);
    if (found === undefined) throw new Error(`no request to ${path} yet`);
    return found;
  });
}

async function answer(call: Call, data: unknown, status = 200): Promise<void> {
  call.done = true;
  await act(async () => {
    call.answer(
      status,
      status < 300 ? { data } : { error: { code: 'X', message: `Failed (${String(status)})` } },
    );
    await Promise.resolve();
  });
}

function wrapper({ children }: { readonly children: ReactNode }) {
  return (
    <BrowserApiProvider apiUrl={API} accessToken="t">
      {children}
    </BrowserApiProvider>
  );
}

function renderWorkspace(customerId = A, arrival: string | null = null) {
  return renderHook(
    (props: { customerId: string; arrival: string | null }) =>
      useProposals(props.customerId, props.arrival),
    { wrapper, initialProps: { customerId, arrival } },
  );
}

const filedReply = (row: WorkItemProposalWire, ref: string | null) => ({
  proposal: {
    ...row,
    status: 'accepted',
    workItemRef: ref,
    updatedAt: '2026-10-07T12:00:00.000Z',
  },
  workItem:
    ref === null ? null : { id: '00000000-0000-4000-8000-0000000000d9', displayNumber: ref },
  filingError: ref === null ? 'the database went away' : null,
});

describe('useProposals — reads', () => {
  it('reads the open list once, and reads no listed selection by its id', async () => {
    const { result } = renderWorkspace();
    await answer(await pendingTo(openPath(A)), [P1, P2]);
    expect(result.current.count).toBe(2);
    act(() => {
      result.current.open();
    });
    expect(result.current.selectedId).toBe(P1.id);
    act(() => {
      result.current.select(P2.id);
    });
    expect(result.current.selected?.state).toBe('shown');
    expect(callsTo(openPath(A))).toHaveLength(1);
    expect(calls.filter((call) => call.path.startsWith(`/api/work-item-proposals/`))).toEqual([]);
  });

  it('reads a linked proposal no list holds by its id, and the list not again for it', async () => {
    const { result } = renderWorkspace(A, FILED.id);
    expect(result.current.dialogOpen).toBe(true);
    expect(result.current.selected?.state).toBe('loading');
    await answer(await pendingTo(openPath(A)), []);
    await answer(await pendingTo(byIdPath(FILED.id)), FILED);
    // The count is the open ones: a link opens the dialog at zero.
    expect(result.current.count).toBe(0);
    expect(result.current.selected).toEqual({ id: FILED.id, state: 'shown', proposal: FILED });
    expect(result.current.rows.map((row) => row.id)).toEqual([FILED.id]);
    expect(callsTo(openPath(A))).toHaveLength(1);
  });

  it('reads the declined ones on their own, and keeps the open ones when that read fails', async () => {
    const { result } = renderWorkspace();
    await answer(await pendingTo(openPath(A)), [P1]);
    act(() => {
      result.current.showDeclined(true);
    });
    await answer(await pendingTo(declinedPath(A)), null, 500);
    expect(result.current.failed).toEqual({ open: false, declined: true, selected: false });
    expect(result.current.rows.map((row) => row.id)).toEqual([P1.id]);
    act(() => {
      result.current.retry('declined');
    });
    await answer(await pendingTo(declinedPath(A)), [DECLINED]);
    expect(result.current.rows.map((row) => row.id)).toEqual([P1.id, DECLINED.id]);
    expect(callsTo(openPath(A))).toHaveLength(1);
  });

  it('says missing only for the selected id’s own 404, and failed with a retry otherwise', async () => {
    const { result, rerender } = renderWorkspace(A, P2.id);
    await answer(await pendingTo(openPath(A)), [P1]);
    await answer(await pendingTo(byIdPath(P2.id)), null, 500);
    expect(result.current.selected?.state).toBe('failed');
    expect(result.current.failed.selected).toBe(true);
    act(() => {
      result.current.retry('selected');
    });
    await answer(await pendingTo(byIdPath(P2.id)), null, 404);
    expect(result.current.selected?.state).toBe('missing');
    // A failed list read never says a link is missing: it is read by its id.
    rerender({ customerId: A, arrival: FILED.id });
    expect(result.current.selected?.state).toBe('loading');
  });

  it('keeps what a visit read when a reread fails, and retries only that list', async () => {
    const { result } = renderWorkspace();
    await answer(await pendingTo(openPath(A)), [P1, P2]);
    act(() => {
      result.current.retry('open');
    });
    await answer(await pendingTo(openPath(A)), null, 503);
    expect(result.current.failed.open).toBe(true);
    expect(result.current.count).toBe(2);
    expect(callsTo(declinedPath(A))).toEqual([]);
  });
});

describe('useProposals — visits and writes', () => {
  it('drops replies from an ended visit, across A → B → A', async () => {
    const { result, rerender } = renderWorkspace(A);
    const firstA = await pendingTo(openPath(A));
    rerender({ customerId: B, arrival: null });
    const toB = await pendingTo(openPath(B));
    rerender({ customerId: A, arrival: null });
    const secondA = callsTo(openPath(A)).find((call) => call !== firstA && !call.done);
    if (secondA === undefined) throw new Error('A was not read again');
    await answer(firstA, [P1, P2]);
    await answer(toB, [proposal({ id: '00000000-0000-4000-8000-0000000000b9', customerId: B })]);
    expect(result.current.loading).toBe(true);
    expect(result.current.rows).toEqual([]);
    await answer(secondA, [P1]);
    expect(result.current.rows.map((row) => row.id)).toEqual([P1.id]);
  });

  it('drops a write’s reply from an ended visit, and its entry with it', async () => {
    const { result, rerender } = renderWorkspace(A);
    await answer(await pendingTo(openPath(A)), [P1]);
    let accepted: unknown = 'unset';
    act(() => {
      void result.current.accept(P1.id).then((value) => {
        accepted = value;
      });
    });
    const post = await pendingTo(`/api/work-item-proposals/${P1.id}/accept`, 'POST');
    rerender({ customerId: B, arrival: null });
    await answer(post, filedReply(P1, 'TD-1'));
    expect(accepted).toBeNull();
    expect(result.current.entry(P1.id).filed).toBeNull();
  });

  it('drops a read begun before a write, and lays the returned proposal over the lists', async () => {
    const { result } = renderWorkspace(A);
    await answer(await pendingTo(openPath(A)), [P1]);
    act(() => {
      result.current.retry('open');
    });
    const before = await pendingTo(openPath(A));
    act(() => {
      result.current.open();
      void result.current.decline(P1.id);
    });
    await answer(await pendingTo(`/api/work-item-proposals/${P1.id}/decline`, 'POST'), {
      ...P1,
      status: 'declined',
      updatedAt: '2026-10-07T12:00:00.000Z',
    });
    // Begun before the decline: it would bring a proposal back that this visit never had.
    await answer(before, [P1, P2]);
    expect(result.current.rows.map((row) => row.id)).toEqual([P1.id]);
    expect(result.current.selected?.proposal?.status).toBe('declined');
    // Declined here, it stays selected and shown, though the open list drops it.
    await answer(await pendingTo(openPath(A)), [P2]);
    expect(result.current.selected?.proposal?.status).toBe('declined');
    expect(result.current.rows.map((row) => row.id)).toEqual([P2.id, P1.id]);
    expect(result.current.count).toBe(1);
  });

  it('claims a proposal at once: a second click sends nothing', async () => {
    const { result } = renderWorkspace(A);
    await answer(await pendingTo(openPath(A)), [P1]);
    act(() => {
      void result.current.accept(P1.id);
      void result.current.accept(P1.id);
    });
    expect(result.current.entry(P1.id).busy).toBe(true);
    await waitFor(() => {
      expect(callsTo(`/api/work-item-proposals/${P1.id}/accept`, 'POST')).toHaveLength(1);
    });
    // Another proposal stays free.
    act(() => {
      void result.current.accept(P2.id);
    });
    await waitFor(() => {
      expect(callsTo(`/api/work-item-proposals/${P2.id}/accept`, 'POST')).toHaveLength(1);
    });
  });

  it('keeps a filed link when the reread drops the proposal or fails', async () => {
    const { result } = renderWorkspace(A);
    await answer(await pendingTo(openPath(A)), [P1]);
    act(() => {
      result.current.open();
    });
    let filed: unknown;
    act(() => {
      void result.current.accept(P1.id).then((value) => {
        filed = value;
      });
    });
    await answer(
      await pendingTo(`/api/work-item-proposals/${P1.id}/accept`, 'POST'),
      filedReply(P1, 'TD-7'),
    );
    expect(filed).toMatchObject({ workItem: { displayNumber: 'TD-7' } });
    expect(result.current.entry(P1.id)).toMatchObject({ filed: 'TD-7', busy: false, error: null });
    expect(result.current.selected?.proposal?.workItemRef).toBe('TD-7');
    await answer(await pendingTo(openPath(A)), null, 500);
    expect(result.current.selected?.proposal?.workItemRef).toBe('TD-7');
    expect(result.current.count).toBe(0);
  });

  it('says an accept whose filing did not finish on its own entry', async () => {
    const { result } = renderWorkspace(A);
    await answer(await pendingTo(openPath(A)), [P1]);
    act(() => {
      void result.current.accept(P1.id);
    });
    await answer(
      await pendingTo(`/api/work-item-proposals/${P1.id}/accept`, 'POST'),
      filedReply(P1, null),
    );
    expect(result.current.entry(P1.id).error).toBe(
      'Accepted, but the work item was not filed: the database went away. File it to try again.',
    );
    expect(result.current.entry(P1.id).filed).toBeNull();
  });

  it('opens the project picker when the api says the change request gives none', async () => {
    const { result } = renderWorkspace(A);
    await answer(await pendingTo(openPath(A)), [P1]);
    act(() => {
      void result.current.accept(P1.id);
    });
    const post = await pendingTo(`/api/work-item-proposals/${P1.id}/accept`, 'POST');
    post.done = true;
    await act(async () => {
      post.answer(422, {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'The work item is not valid.',
          details: { problems: [{ field: 'projectIds', message: 'Pick the project.' }] },
        },
      });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(result.current.entry(P1.id)).toMatchObject({
        mode: 'accepting',
        projectProblem: 'Pick the project.',
        error: null,
        busy: false,
      });
    });
  });

  it('keeps a form across selection and close, and resets it on Cancel or a write', async () => {
    const { result } = renderWorkspace(A);
    await answer(await pendingTo(openPath(A)), [P1, P2]);
    act(() => {
      result.current.open();
      result.current.editEntry(P1.id, { mode: 'declining', note: 'Not now.' });
    });
    act(() => {
      result.current.select(P2.id);
    });
    act(() => {
      result.current.close();
    });
    act(() => {
      result.current.open();
    });
    expect(result.current.selectedId).toBe(P2.id);
    expect(result.current.entry(P1.id)).toMatchObject({ mode: 'declining', note: 'Not now.' });
    act(() => {
      result.current.cancelEntry(P1.id);
    });
    expect(result.current.entry(P1.id)).toMatchObject({ mode: 'idle', note: '' });
    act(() => {
      result.current.editEntry(P2.id, { mode: 'declining', note: 'Later.' });
      void result.current.decline(P2.id);
    });
    await answer(await pendingTo(`/api/work-item-proposals/${P2.id}/decline`, 'POST'), {
      ...P2,
      status: 'declined',
    });
    expect(result.current.entry(P2.id)).toMatchObject({ mode: 'idle', note: '', busy: false });
  });
});

describe('useProposals — the proposal link and the declined', () => {
  it('opens on a link, closes when the link is taken away, and not when it took it away itself', async () => {
    const { result, rerender } = renderWorkspace(A, null);
    await answer(await pendingTo(openPath(A)), [P1, P2]);
    expect(result.current.dialogOpen).toBe(false);
    rerender({ customerId: A, arrival: P2.id });
    expect(result.current.dialogOpen).toBe(true);
    expect(result.current.selectedId).toBe(P2.id);
    act(() => {
      result.current.select(P1.id);
      result.current.releaseArrival();
    });
    rerender({ customerId: A, arrival: null });
    expect(result.current.dialogOpen).toBe(true);
    expect(result.current.selectedId).toBe(P1.id);
    // Back: the link again; Forward: taken away by the browser.
    rerender({ customerId: A, arrival: P2.id });
    expect(result.current.selectedId).toBe(P2.id);
    rerender({ customerId: A, arrival: null });
    expect(result.current.dialogOpen).toBe(false);
  });

  it('opens on a declined link, and Hide declined drops it for the first open one', async () => {
    const { result } = renderWorkspace(A, DECLINED.id);
    await answer(await pendingTo(openPath(A)), [P1]);
    await answer(await pendingTo(byIdPath(DECLINED.id)), DECLINED);
    expect(result.current.rows.map((row) => row.id)).toEqual([P1.id, DECLINED.id]);
    act(() => {
      result.current.showDeclined(true);
    });
    await answer(await pendingTo(declinedPath(A)), [DECLINED]);
    act(() => {
      result.current.showDeclined(false);
    });
    expect(result.current.selectedId).toBe(P1.id);
    expect(result.current.rows.map((row) => row.id)).toEqual([P1.id]);
  });

  it('keeps the selection and the list shown through a refresh', async () => {
    const { result } = renderWorkspace(A);
    await answer(await pendingTo(openPath(A)), [P1]);
    act(() => {
      result.current.open();
      result.current.showList();
    });
    act(() => {
      result.current.retry('open');
    });
    await answer(await pendingTo(openPath(A)), [P2, P1]);
    expect(result.current.selectedId).toBe(P1.id);
    expect(result.current.listShown).toBe(true);
  });

  it('is over once unmounted', async () => {
    const { result, unmount } = renderWorkspace(A);
    await answer(await pendingTo(openPath(A)), [P1]);
    const visit = result.current.visit;
    expect(result.current.isCurrent(visit)).toBe(true);
    unmount();
    expect(result.current.isCurrent(visit)).toBe(false);
  });
});
