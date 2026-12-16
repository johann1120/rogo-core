// @vitest-environment jsdom
// Before a person continues a waiting step (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 8, R16): the check is asked for fresh; nothing shows when nothing landed; otherwise what landed,
// the judgement's verdict and reason (or why there is none), what landed commit by commit behind a
// toggle, Update from main and redo (filled from the judgement) and Continue anyway (dismissed
// for the change request's customer). Past the fetch's deadline it says when the last fetch was.

import type { DispatchJudgement, InputsCheck as InputsCheckData } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DispatchLookups } from './dispatchWords';
import { InputsCheck } from './InputsCheck';

const api = { apiUrl: 'http://api.test', accessToken: 't' };
const CR_ID = '00000000-0000-4000-8000-000000000005';
const CR_9 = '00000000-0000-4000-8000-000000000009';
const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';
const REPO = '00000000-0000-4000-8000-0000000000a1';

const AREA_NAMES = new Map([
  ['payments-capture', 'Payments'],
  ['ledger', 'Ledger'],
]);

const lookups: DispatchLookups = {
  functionalAreaName: (_repositoryId, id) => AREA_NAMES.get(id) ?? id,
  repositoryName: () => 'ledgerly-api',
};

function judgement(over: Partial<DispatchJudgement> = {}): DispatchJudgement {
  return {
    id: '00000000-0000-4000-8000-0000000000f1',
    status: 'affects',
    reason: 'CR-9 stores captured amounts in minor units; CR-5’s plan reads the decimal column.',
    redo: 'plan',
    note: 'Take refund amounts in minor units.',
    at: '2026-09-29T10:31:00Z',
    ...over,
  };
}

function check(over: Partial<InputsCheckData> = {}): InputsCheckData {
  return {
    changeRequestId: CR_ID,
    customerId: CUSTOMER,
    fetchedAt: new Date(Date.now() + 60_000).toISOString(),
    finding: {
      kind: 'landed',
      key: `landed:${CR_ID}:0a9e5f1`,
      changeRequest: {
        kind: 'change_request',
        id: CR_ID,
        displayNumber: 'CR-5',
        title: 'Partial refunds in the refund API',
        repositoryId: REPO,
        repositoryName: 'ledgerly-api',
        workItemId: null,
        station: 'build',
        state: 'yours',
        started: true,
      },
      basis: { kind: 'base', sha: '3b18e55', at: '2026-09-28T09:00:00Z' },
      landed: [
        {
          repositoryId: REPO,
          sha: '3e9f0a6aa',
          at: '2026-09-29T08:40:00Z',
          subject: 'Merge CR-9: Store captured amounts in minor units',
          changeRequest: { id: CR_9, displayNumber: 'CR-9' },
          functionalAreas: [{ functionalAreaId: 'payments-capture', files: 3 }],
        },
        {
          repositoryId: REPO,
          sha: 'b71c2d4aa',
          at: '2026-09-29T09:12:00Z',
          subject: 'Fix the posting sign on reversals',
          changeRequest: null,
          functionalAreas: [{ functionalAreaId: 'ledger', files: 2 }],
        },
        {
          repositoryId: REPO,
          sha: '0a9e5f1aa',
          at: '2026-09-29T09:30:00Z',
          subject: 'Index postings by account',
          changeRequest: null,
          functionalAreas: [{ functionalAreaId: 'ledger', files: 1 }],
        },
      ],
      judgement: judgement(),
      proposes: null,
    },
    ...over,
  };
}

function withJudgement(over: Partial<DispatchJudgement>): InputsCheckData {
  const base = check();
  if (base.finding?.kind !== 'landed') throw new Error('not landed');
  return check({ finding: { ...base.finding, judgement: judgement(over) } });
}

function stub(data: InputsCheckData) {
  const fetchMock = vi.fn((_url: string, init?: RequestInit) =>
    Promise.resolve(
      init?.method === 'POST' ? new Response(null, { status: 204 }) : Response.json({ data }),
    ),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function view(over: Partial<Parameters<typeof InputsCheck>[0]> = {}) {
  return (
    <InputsCheck
      api={api}
      changeRequestId={CR_ID}
      lookups={lookups}
      judged={{ today: 12, max: 50 }}
      redoLabel={(step) => (step === 'plan' ? 'Release Planner' : null)}
      onRedo={vi.fn()}
      {...over}
    />
  );
}

describe('InputsCheck', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('asks for the check fresh, and shows nothing when nothing landed', async () => {
    const fetchMock = stub(check({ finding: null }));
    const { container } = render(view());
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        `http://api.test/api/dispatch/change-requests/${CR_ID}/check?fresh=1`,
        expect.anything(),
      );
    });
    await Promise.resolve();
    expect(container.innerHTML).toBe('');
  });

  it('says what landed since the base, and the judgement that it affects this step', async () => {
    stub(check());
    render(view());
    const box = await screen.findByTestId('inputs-check');
    expect(box.textContent).toContain(
      'Since this change request’s base: CR-9 landed in Payments (3 files), and 2 commits outside Rogo in Ledger.',
    );
    const line = screen.getByTestId('inputs-check-judgement');
    expect(line.textContent).toBe(
      'AffectsCR-9 stores captured amounts in minor units; CR-5’s plan reads the decimal column.',
    );
    expect(line.firstElementChild?.className).toContain('text-info');
    expect(
      screen.getByRole('button', { name: 'Update from main and redo from Release Planner' }),
    ).toBeTruthy();
    expect(screen.getByTestId('inputs-check-fetch').textContent).toBe(
      'ledgerly-api fetched just now.',
    );
  });

  it.each([
    ['unaffected', 'Unaffected', true],
    ['unsure', 'Unsure', true],
  ] as const)('a %s verdict is said in info, with its reason', async (status, label, judged) => {
    stub(withJudgement({ status, redo: null, reason: 'Because.' }));
    render(view());
    const line = await screen.findByTestId('inputs-check-judgement');
    expect(line.textContent).toBe(`${label}Because.`);
    expect(line.firstElementChild?.className.includes('text-info')).toBe(judged);
    expect(screen.getByRole('button', { name: 'Update from main and redo a step' })).toBeTruthy();
  });

  it.each([
    ['no_model', 'Not judged:no model is set for Ask.'],
    ['over_budget', 'Not judged:today’s limit (12 of 50).'],
    ['pending', 'Not judged yet:a model is judging what landed.'],
  ] as const)('without a verdict (%s) it says why, muted', async (status, text) => {
    stub(withJudgement({ status, redo: null, reason: null, id: null }));
    render(view());
    const line = await screen.findByTestId('inputs-check-judgement');
    expect(line.textContent).toBe(text);
    expect(line.firstElementChild?.className).not.toContain('text-info');
  });

  it('shows what landed, commit by commit, behind its toggle', async () => {
    stub(check());
    render(view());
    const toggle = await screen.findByRole('button', { name: 'Show what landed' });
    expect(screen.queryByRole('list', { name: 'What landed' })).toBeNull();
    fireEvent.click(toggle);
    const list = screen.getByRole('list', { name: 'What landed' });
    expect(list.textContent).toContain('Merge CR-9: Store captured amounts in minor units');
    expect(list.textContent).toContain('CR-9, a Rogo change request; Payments, 3 files');
    expect(list.textContent).toContain('outside Rogo; Ledger, 2 files');
    expect(
      screen.getByRole('button', { name: 'Hide what landed' }).getAttribute('aria-expanded'),
    ).toBe('true');
  });

  it('Update from main and redo hands the judgement’s step and note to the redo dialog', async () => {
    stub(check());
    const onRedo = vi.fn();
    render(view({ onRedo }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Update from main and redo from Release Planner' }),
    );
    expect(onRedo).toHaveBeenCalledWith({
      step: 'plan',
      note: 'Take refund amounts in minor units.',
      judgedAt: '2026-09-29T10:31:00Z',
      judgementId: '00000000-0000-4000-8000-0000000000f1',
    });
  });

  it('offers no redo when the change request cannot be redone now', async () => {
    stub(check());
    render(
      <InputsCheck
        api={api}
        changeRequestId={CR_ID}
        lookups={lookups}
        redoLabel={() => 'Release Planner'}
      />,
    );
    await screen.findByTestId('inputs-check');
    expect(screen.queryByRole('button', { name: /Update from main/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Continue anyway' })).toBeTruthy();
  });

  it('Continue anyway dismisses the finding for its customer and goes', async () => {
    const fetchMock = stub(check());
    const onDismissed = vi.fn();
    render(view({ onDismissed }));
    fireEvent.click(await screen.findByRole('button', { name: 'Continue anyway' }));
    await waitFor(() => {
      expect(onDismissed).toHaveBeenCalled();
    });
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(post?.[0]).toBe('http://api.test/api/dispatch/dismiss');
    const body = post?.[1]?.body;
    expect(typeof body === 'string' ? JSON.parse(body) : null).toEqual({
      customerId: CUSTOMER,
      findingKey: `landed:${CR_ID}:0a9e5f1`,
    });
    expect(screen.queryByTestId('inputs-check')).toBeNull();
  });

  it('a dismissal that fails says so and keeps the finding', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) =>
        Promise.resolve(
          init?.method === 'POST'
            ? Response.json({ error: { code: 'X', message: 'the api is down' } }, { status: 503 })
            : Response.json({ data: check() }),
        ),
      ),
    );
    render(view());
    fireEvent.click(await screen.findByRole('button', { name: 'Continue anyway' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The finding was not dismissed: the api is down',
    );
    expect(screen.getByTestId('inputs-check')).toBeTruthy();
  });

  it('past the fetch’s deadline it says when the last fetch was', async () => {
    stub(check({ fetchedAt: '2026-09-29T10:38:00Z' }));
    render(view());
    const fetchLine = await screen.findByTestId('inputs-check-fetch');
    expect(fetchLine.textContent).toMatch(
      /^ledgerly-api last fetched .+: the fetch did not finish in time\.$/,
    );
    expect(fetchLine.className).toContain('text-warning');
  });

  it('a check that cannot be read shows nothing and blocks nothing', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(Response.json({ error: { code: 'X', message: 'no' } }, { status: 500 })),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { container } = render(view());
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    expect(container.innerHTML).toBe('');
  });
});
