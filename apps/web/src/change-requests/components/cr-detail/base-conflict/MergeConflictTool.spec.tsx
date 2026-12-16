// @vitest-environment jsdom
// The merge conflict tool (_plans/merge-conflict-with-main.md 4.4, 4.5), over a fake api, a fake
// socket and a fake target chat. Pinned: the header says decided k of n, and Merge and resume
// waits — saying why — until every conflict is decided; a decision posts what the button says
// and the list moves on to the next open conflict; Edit then approve posts the person's text;
// Merge and resume merges and says what it did; a refusal says why and reads the merge conflict
// again; Redo… opens the page's redo dialog with the update ticked; Cancel cancels and leads back;
// no open merge conflict says so. Assist: an accepted proposal fills its conflict's draft and opens
// it to edit — the only write is the chat's own record of the acceptance, and the conflict is
// decided when the person approves the edit; with no assistant it says so.

import type { BaseConflictView, TargetProposalWire } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changeRequest } from '@/shared/lib/__fixtures__/snapshot';
import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { redoPreview, redoSnapshot, redoStepsFor } from '../../__fixtures__/redo';
import { conflictView, withItem } from './__fixtures__/conflict';
import { MergeConflictTool } from './MergeConflictTool';

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/change-requests/cr-1/merge-conflict',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/shared/lib/socketClient', () => ({
  getSocket: () => ({
    connected: false,
    connect: vi.fn(),
    emit: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    onAny: vi.fn(),
    offAny: vi.fn(),
  }),
}));

// The target chat: what the test hands it, read on every render.
const chat = vi.hoisted(() => ({
  proposals: [] as unknown[],
  unavailable: false,
  decide: vi.fn(() => Promise.resolve(null)),
}));
vi.mock('@/work-tracking/components/target-chat/useTargetChat', () => ({
  useTargetChat: () => ({
    targetKey: 'merge_conflict',
    conversation: null,
    base: {
      // No conversation yet: the chat opens it on its first message.
      id: null,
      projection: { items: [], waitingOn: [], paused: false },
      session: { stopped: false, reconnecting: false },
      liveState: { state: 'none', label: '' },
      failed: new Map(),
      error: null,
    },
    session: { projection: { items: [] } },
    proposals: chat.proposals,
    customerId: null,
    sending: false,
    unavailable: chat.unavailable,
    unavailableReason: null,
    error: null,
    send: () => Promise.resolve(false),
    decide: chat.decide,
    close: () => Promise.resolve(),
  }),
}));

const API = 'http://api.test';
const MERGE_SHA = '9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b';

interface Call {
  readonly method: string;
  readonly path: string;
  readonly body: Record<string, unknown> | undefined;
}

interface Api {
  view: BaseConflictView | null;
  calls: Call[];
  refuse: { code: string; message: string } | null;
}

const api: Api = { view: null, calls: [], refuse: null };

function decided(view: BaseConflictView, itemId: string, body: Record<string, unknown>) {
  const items = view.items.map((i) =>
    i.id === itemId
      ? {
          ...i,
          decision: {
            outcome: body['outcome'] as 'left',
            text: typeof body['text'] === 'string' ? body['text'] : null,
            by: 'ada',
            at: '2026-10-08T10:00:00.000Z',
          },
        }
      : i,
  );
  return { ...view, items, decided: items.filter((i) => i.decision !== null).length };
}

function route(method: string, path: string, body: Call['body']): Response {
  if (api.refuse !== null && method === 'POST' && path.includes('/base-conflict/')) {
    return Response.json({ error: api.refuse }, { status: 409 });
  }
  const decision = /\/base-conflict\/items\/([^/]+)\/decision$/.exec(path);
  if (decision !== null && api.view !== null && body !== undefined) {
    api.view = decided(api.view, decision[1] ?? '', body);
    return Response.json({ data: api.view });
  }
  if (path.endsWith('/base-conflict/merge')) {
    return Response.json(
      { data: { mergeSha: MERGE_SHA, resumed: true, resumeError: null } },
      { status: 202 },
    );
  }
  if (path.endsWith('/base-conflict')) {
    return api.view === null
      ? Response.json({ error: { code: 'NOT_FOUND', message: 'none' } }, { status: 404 })
      : Response.json({ data: api.view });
  }
  if (path.endsWith('/redo/requests')) return Response.json({ data: [] });
  if (path.endsWith('/redo/steps')) return Response.json({ data: redoStepsFor(redoSnapshot()) });
  if (path.includes('/redo/preview')) return Response.json({ data: redoPreview() });
  if (path.endsWith('/cancel')) return Response.json({ data: {} }, { status: 202 });
  return Response.json({ data: { revision: 0 } });
}

beforeEach(() => {
  api.view = conflictView();
  api.calls = [];
  api.refuse = null;
  chat.proposals = [];
  chat.unavailable = false;
  chat.decide.mockClear();
  router.push.mockClear();
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init?: RequestInit) => {
      const url = new URL(input);
      const method = init?.method ?? 'GET';
      const body =
        typeof init?.body === 'string'
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined;
      api.calls.push({ method, path: url.pathname, body });
      return Promise.resolve(route(method, url.pathname, body));
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function tool(initial: BaseConflictView | null = api.view) {
  const snapshot = redoSnapshot({
    changeRequest: changeRequest({ status: 'blocked', crNumber: 5, title: 'Rename the picker' }),
  });
  render(
    <BrowserApiProvider apiUrl={API} accessToken="t">
      <MergeConflictTool snapshot={snapshot} initial={initial} apiUrl={API} accessToken="t" />
    </BrowserApiProvider>,
  );
}

function posts(): Call[] {
  return api.calls.filter((c) => c.method === 'POST' && c.path.includes('/base-conflict'));
}

function mergeButton(): HTMLButtonElement {
  return screen.getByTestId<HTMLButtonElement>('merge-and-resume');
}

describe('MergeConflictTool', () => {
  it('Merge and resume waits until every conflict is decided; a decision moves the list on', async () => {
    tool();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Merge conflict with develop',
    );
    expect(screen.getByTestId('decided-of').textContent).toBe('Decided 0 of 3');
    expect(mergeButton().disabled).toBe(true);
    expect(screen.getByTestId('merge-blocked').textContent).toBe(
      'Decide every conflict first: 3 conflicts left.',
    );
    // The first open conflict is open.
    expect(screen.getByTestId('conflict-pane').getAttribute('aria-label')).toBe('Conflict c1');

    fireEvent.click(screen.getByRole('button', { name: 'Use left' }));

    await waitFor(() => {
      expect(screen.getByTestId('decided-of').textContent).toBe('Decided 1 of 3');
    });
    expect(posts()).toEqual([
      {
        method: 'POST',
        path: '/api/change-requests/cr-1/base-conflict/items/item-1/decision',
        body: { baseConflictId: 'bc-1', outcome: 'left' },
      },
    ]);
    expect(screen.getByTestId('conflict-pane').getAttribute('aria-label')).toBe('Conflict c2');
    expect(mergeButton().disabled).toBe(true);
  });

  it('every conflict decided: Merge and resume merges and says what it did', async () => {
    let view = conflictView();
    for (const item of view.items) view = decided(view, item.id, { outcome: 'right' });
    api.view = view;
    tool(view);
    expect(screen.queryByTestId('merge-blocked')).toBeNull();
    expect(mergeButton().disabled).toBe(false);

    fireEvent.click(mergeButton());

    expect(await screen.findByTestId('merged')).toHaveProperty(
      'textContent',
      'Merged as 9a8b7c6; the step runs again on the merged branch. Back to CR-5',
    );
    expect(posts()).toEqual([
      {
        method: 'POST',
        path: '/api/change-requests/cr-1/base-conflict/merge',
        body: { baseConflictId: 'bc-1' },
      },
    ]);
  });

  it('not parked on it: Merge and resume waits and says why', () => {
    let view = conflictView({ parked: false });
    for (const item of view.items) view = decided(view, item.id, { outcome: 'right' });
    tool(view);
    expect(mergeButton().disabled).toBe(true);
    expect(screen.getByTestId('merge-blocked').textContent).toContain('not parked');
  });

  it('Edit then approve posts the person’s text', async () => {
    tool();
    fireEvent.click(screen.getByRole('button', { name: 'Edit then approve' }));
    const box = screen.getByLabelText<HTMLTextAreaElement>('The lines to keep');
    // Nothing proposed yet: the edit starts from this change request's side.
    expect(box.value).toBe("this CR's line 1\n");
    fireEvent.change(box, { target: { value: 'both, by hand\n' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve this edit' }));

    await waitFor(() => {
      expect(posts()).toHaveLength(1);
    });
    expect(posts()[0]?.body).toEqual({
      baseConflictId: 'bc-1',
      outcome: 'edited',
      text: 'both, by hand\n',
    });
  });

  it('a refusal says why and reads the merge conflict again', async () => {
    tool();
    api.refuse = {
      code: 'BASE_CONFLICT_CHANGED',
      message: 'A newer check replaced this merge conflict with another one. Read it again.',
    };
    fireEvent.click(screen.getByRole('button', { name: 'Use right' }));

    expect((await screen.findByTestId('conflict-error')).textContent).toBe(
      'A newer check replaced this merge conflict with another one. Read it again.',
    );
    await waitFor(() => {
      expect(
        api.calls.some(
          (c) => c.method === 'GET' && c.path === '/api/change-requests/cr-1/base-conflict',
        ),
      ).toBe(true);
    });
  });

  it('Redo… opens the page’s redo dialog with the update ticked', async () => {
    tool();
    fireEvent.click(await screen.findByRole('button', { name: 'Redo…' }));
    await screen.findByTestId('redo-dialog');
    expect(screen.getByRole('checkbox', { name: 'Update from main first' })).toHaveProperty(
      'checked',
      true,
    );
  });

  it('Cancel cancels the change request and leads back to it', async () => {
    tool();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith('/delivery?cr=cr-1');
    });
    expect(api.calls.some((c) => c.method === 'POST' && c.path.endsWith('/cr-1/cancel'))).toBe(
      true,
    );
  });

  it('no open merge conflict: says so and leads back', () => {
    api.view = null;
    tool(null);
    expect(screen.getByTestId('no-conflict').textContent).toContain(
      'There is no merge conflict to resolve on this change request',
    );
    expect(screen.queryByTestId('merge-and-resume')).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to CR-5' }).getAttribute('href')).toBe(
      '/delivery?cr=cr-1',
    );
  });

  describe('Assist beside the pane', () => {
    const proposal: TargetProposalWire = {
      id: 'p-1',
      conversationId: 'chat-1',
      changes: { c1: 'the assistant’s merge\n' },
      rationale: 'Keeps develop’s rename and this change request’s value.',
      descriptorVersion: 1,
      seen: { c1: null },
      decisions: [],
      status: 'pending',
      createdAt: '2026-10-08T10:00:00.000Z',
    };

    it('an accepted proposal fills the draft and opens it to edit; nothing is decided until Approve', async () => {
      chat.proposals = [proposal];
      tool();
      const field = document.querySelector('[data-field="c1"]');
      expect(field?.textContent).toContain('the assistant’s merge');

      fireEvent.click(
        screen.getByRole('button', { name: 'Accept the suggested resolution of c1' }),
      );

      const box = await screen.findByLabelText<HTMLTextAreaElement>('The lines to keep');
      expect(box.value).toBe('the assistant’s merge\n');
      // The chat records the acceptance; the merge conflict is not touched.
      expect(chat.decide).toHaveBeenCalledWith('p-1', 'c1', 'accepted', 'the assistant’s merge\n');
      expect(posts()).toEqual([]);

      fireEvent.click(screen.getByRole('button', { name: 'Approve this edit' }));
      await waitFor(() => {
        expect(posts()).toHaveLength(1);
      });
      expect(posts()[0]?.body).toEqual({
        baseConflictId: 'bc-1',
        outcome: 'edited',
        text: 'the assistant’s merge\n',
      });
    });

    it('Ask Claude opens it; with no assistant assigned it says so', () => {
      chat.unavailable = true;
      tool(withItem(conflictView(), 'c1', {}));
      fireEvent.click(screen.getByRole('button', { name: 'Ask Claude' }));
      expect(screen.getByTestId('conflict-assist').textContent).toContain(
        'No assistant is assigned',
      );
    });
  });
});
