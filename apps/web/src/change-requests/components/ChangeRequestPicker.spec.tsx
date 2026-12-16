// @vitest-environment jsdom
// Linking a change request by hand: the api's search as the person types, a
// CR that has a work item shown and not offered, the "Done when" lines it
// delivers (sent in line order), what it comes after on an Epic (the plan's
// last wave to start with), and a refusal said in the dialog.

import type {
  ChangeRequestSearchResult,
  WorkItemChangeRequestsView,
  WorkItemLinkResponse,
} from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { ChangeRequestPicker, type ChangeRequestPickerProps } from './ChangeRequestPicker';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const CUSTOMER = '00000000-0000-4000-8000-000000000002';
const WORK_ITEM = '00000000-0000-4000-8000-000000000022';
const R1 = '00000000-0000-4000-8000-0000000000b1';
const CR51 = '00000000-0000-4000-8000-000000000051';
const CR12 = '00000000-0000-4000-8000-000000000012';
const CR41 = '00000000-0000-4000-8000-000000000041';

function result(
  id: string,
  number: number,
  title: string,
  over: Partial<ChangeRequestSearchResult> = {},
): ChangeRequestSearchResult {
  return {
    id,
    number,
    displayNumber: `CR-${String(number)}`,
    repositoryId: R1,
    repositoryName: 'rogo-mvp',
    title,
    status: 'implementation',
    state: 'moving',
    waitingForYou: false,
    prUrl: null,
    completedAt: null,
    projection: { generation: 0, seq: 1, updatedAt: '2026-09-27T10:00:00.000Z' },
    unreadable: null,
    updatedAt: '2026-09-27T10:00:00.000Z',
    workItem: null,
    ...over,
  };
}

const RESULTS = [
  result(CR51, 51, 'Reopen a closed change request'),
  result(CR12, 12, 'Reopen from the list', {
    workItem: {
      id: '00000000-0000-4000-8000-000000000003',
      kind: 'bug',
      number: 3,
      displayNumber: 'B-3',
      title: 'Reopen is missing',
      status: 'in_progress',
    },
  }),
];

const EMPTY_VIEW: WorkItemChangeRequestsView = {
  changeRequests: [],
  doneWhen: [],
  uncovered: [],
  plan: null,
  readyToClose: false,
};

function stub(link: (body: Record<string, unknown>) => Response) {
  const fetch = vi.fn((input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    if (url.includes('/change-requests/search')) {
      return Promise.resolve(Response.json({ data: RESULTS }));
    }
    if (url.endsWith('/change-requests/link')) {
      return Promise.resolve(link(JSON.parse(init.body as string) as Record<string, unknown>));
    }
    return Promise.resolve(Response.json({ error: { code: 'NOT_STUBBED' } }, { status: 500 }));
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function renderPicker(props: Partial<ChangeRequestPickerProps> = {}) {
  const onLinked = vi.fn();
  const onClose = vi.fn();
  render(
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <ChangeRequestPicker
        workItem={{
          id: WORK_ITEM,
          customerId: CUSTOMER,
          displayNumber: 'RQ-22',
          updatedAt: '2026-09-27T09:00:00.000Z',
        }}
        doneWhen={[
          { id: 'DW1', text: 'It reopens' },
          { id: 'DW2', text: 'Its history stays' },
        ]}
        onClose={onClose}
        onLinked={onLinked}
        {...props}
      />
    </BrowserApiProvider>,
  );
  return { onLinked, onClose };
}

const linked: WorkItemLinkResponse = {
  workItem: {
    id: WORK_ITEM,
    clientId: '00000000-0000-4000-8000-000000000001',
    customerId: CUSTOMER,
    number: 22,
    displayNumber: 'RQ-22',
    title: 'Reopen',
    description: 'Reopen it',
    acceptanceCriteria: null,
    guidance: null,
    status: 'in_progress',
    cancelReason: null,
    duplicateOfId: null,
    reporter: null,
    projectIds: [],
    functionalAreas: [],
    createdBy: null,
    createdAt: '2026-09-27T09:00:00.000Z',
    updatedAt: '2026-09-27T09:05:00.000Z',
    kind: 'request',
    requestType: null,
    why: null,
  },
  changeRequests: EMPTY_VIEW,
};

describe('ChangeRequestPicker', () => {
  it('searches the api as the person types, and shows a taken CR without offering it', async () => {
    const user = userEvent.setup();
    const fetch = stub(() => Response.json({ data: linked }));
    renderPicker();
    expect(
      await screen.findByRole('option', { name: /Reopen a closed change request/ }),
    ).toBeTruthy();
    const taken = screen.getByRole('option', { name: /Reopen from the list/ });
    expect(taken.getAttribute('aria-disabled')).toBe('true');
    expect(taken.textContent).toContain('B-3 has it');
    expect(String(fetch.mock.calls[0]?.[0])).toBe(
      `http://api.test/api/work-items/${WORK_ITEM}/change-requests/search?customerId=${CUSTOMER}&q=`,
    );

    await user.type(screen.getByRole('combobox', { name: 'Search change requests' }), 'CR-51');
    await waitFor(() => {
      expect(String(fetch.mock.calls.at(-1)?.[0])).toContain('q=CR-51');
    });
  });

  it('links the CR with the lines it delivers, in line order', async () => {
    const user = userEvent.setup();
    let sent: Record<string, unknown> = {};
    stub((body) => {
      sent = body;
      return Response.json({ data: linked });
    });
    const { onLinked } = renderPicker();
    await user.click(await screen.findByRole('option', { name: /Reopen a closed change request/ }));
    await user.click(screen.getByRole('checkbox', { name: /Its history stays/ }));
    await user.click(screen.getByRole('checkbox', { name: /It reopens/ }));
    await user.click(screen.getByRole('button', { name: 'Link CR-51' }));
    await waitFor(() => {
      expect(onLinked).toHaveBeenCalledWith(linked);
    });
    expect(sent).toEqual({
      customerId: CUSTOMER,
      changeRequestId: CR51,
      covers: ['DW1', 'DW2'],
      updatedAt: '2026-09-27T09:00:00.000Z',
    });
  });

  it('on an Epic, sends what it comes after, starting from the given ones', async () => {
    const user = userEvent.setup();
    let sent: Record<string, unknown> = {};
    stub((body) => {
      sent = body;
      return Response.json({ data: linked });
    });
    renderPicker({
      order: { choices: [{ id: CR41, label: 'CR-41 Emit events' }], defaultAfter: [CR41] },
    });
    await user.click(await screen.findByRole('option', { name: /Reopen a closed change request/ }));
    expect(
      screen.getByRole<HTMLInputElement>('checkbox', { name: 'CR-41 Emit events' }).checked,
    ).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Link CR-51' }));
    await waitFor(() => {
      expect(sent['after']).toEqual([CR41]);
    });
  });

  it('says why a link was refused, and links nothing', async () => {
    const user = userEvent.setup();
    stub(() =>
      Response.json(
        {
          error: {
            code: 'ALREADY_HAS_A_CHANGE_REQUEST',
            message:
              'A Request has one change request, and it has one that is not cancelled or failed.',
          },
        },
        { status: 409 },
      ),
    );
    const { onLinked } = renderPicker();
    await user.click(await screen.findByRole('option', { name: /Reopen a closed change request/ }));
    await user.click(screen.getByRole('button', { name: 'Link CR-51' }));
    expect((await screen.findByRole('alert')).textContent).toContain('has one change request');
    expect(onLinked).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Choose another' }));
    expect(screen.getByRole('combobox', { name: 'Search change requests' })).toBeTruthy();
  });
});
