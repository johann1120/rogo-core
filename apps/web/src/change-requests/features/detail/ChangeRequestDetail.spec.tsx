// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CrLiveView } from '@/change-requests/components/cr-detail/CrLiveView';
import { changeRequest, snapshot } from '@/shared/lib/__fixtures__/snapshot';
import { ApiProviders, stubApi } from '../../../../test/test-kit/stub-api';
import { ChangeRequestDetail } from './ChangeRequestDetail';

const view = vi.hoisted(() => ({ render: vi.fn() }));
const nav = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => nav }));
vi.mock('@/change-requests/components/cr-detail/CrLiveView', () => ({
  CrLiveView: (props: ComponentProps<typeof CrLiveView>) => {
    view.render(props);
    return <article aria-label="Full CR">{props.snapshot.changeRequest.title}</article>;
  },
}));
const current = snapshot({ changeRequest: changeRequest({ id: 'first', title: 'First CR' }) });
function apiFor() {
  return stubApi()
    .on('GET /api/change-requests/:id/snapshot', current)
    .on('GET /api/activities', [])
    .on('GET /api/agents', [])
    .on('GET /api/agents/execution-profiles', [])
    .on('GET /api/activity-assignments/effective', [])
    .on('GET /api/work-items/by-change-request/:id', null)
    .install();
}
function ui(id = 'first') {
  return (
    <ApiProviders>
      <ChangeRequestDetail id={id} />
    </ApiProviders>
  );
}
beforeEach(() => {
  view.render.mockClear();
  nav.refresh.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it('loads the same full CR component with execution data and its linked work item', async () => {
  const api = apiFor().on('GET /api/work-items/by-change-request/:id', {
    id: 'work',
    displayNumber: 'RQ-23',
  });
  render(ui());
  expect(await screen.findByRole('article', { name: 'Full CR' })).toHaveProperty(
    'textContent',
    'First CR',
  );
  expect(view.render).toHaveBeenLastCalledWith(
    expect.objectContaining({
      snapshot: current,
      executionData: expect.objectContaining({
        repositoryId: current.changeRequest.repositoryId,
        lockedRuns: expect.any(Map),
      }),
      workItem: { id: 'work', displayNumber: 'RQ-23' },
      accessToken: expect.any(String),
      apiUrl: expect.any(String),
    }),
  );
  expect(api.callsTo('GET /api/change-requests/:id/snapshot')).toHaveLength(1);
});
it('still renders the full CR if optional execution and work reads fail', async () => {
  apiFor()
    .refuse('GET /api/agents', 503, 'UNAVAILABLE')
    .refuse('GET /api/work-items/by-change-request/:id', 503, 'UNAVAILABLE');
  render(ui());
  await screen.findByRole('article', { name: 'Full CR' });
  expect(view.render).toHaveBeenLastCalledWith(
    expect.objectContaining({ executionData: null, workItem: null }),
  );
});
it('shows a failed snapshot read and retries without leaving the workspace', async () => {
  const api = apiFor().refuse(
    'GET /api/change-requests/:id/snapshot',
    503,
    'UNAVAILABLE',
    'Try again',
  );
  render(ui());
  expect((await screen.findByRole('alert')).textContent).toContain('Try again');
  api.on('GET /api/change-requests/:id/snapshot', current);
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await screen.findByRole('article', { name: 'Full CR' });
});
it('ignores a late read after a different sidebar CR was selected', async () => {
  const api = apiFor().on(
    'GET /api/change-requests/second/snapshot',
    snapshot({ changeRequest: changeRequest({ id: 'second', title: 'Second CR' }) }),
  );
  let finish: ((reply: Response) => void) | undefined;
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    let href: string;
    if (typeof input === 'string') href = input;
    else if (input instanceof URL) href = input.href;
    else href = input.url;
    if (href.endsWith('/api/change-requests/first/snapshot')) {
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    }
    return api.fetch(input, init);
  });
  const rendered = render(ui());
  await waitFor(() => {
    expect(finish).toBeTypeOf('function');
  });
  rendered.rerender(ui('second'));
  expect((await screen.findByRole('article', { name: 'Full CR' })).textContent).toBe('Second CR');
  await act(async () => {
    finish?.(Response.json({ data: current }));
    await Promise.resolve();
  });
  await waitFor(() => {
    expect(view.render).toHaveBeenLastCalledWith(
      expect.objectContaining({
        snapshot: expect.objectContaining({
          changeRequest: expect.objectContaining({ id: 'second' }),
        }),
      }),
    );
  });
});
it('requests a fresh page token on an unauthorized initial read', async () => {
  apiFor().refuse('GET /api/change-requests/:id/snapshot', 401, 'UNAUTHORIZED');
  render(ui());
  await screen.findByRole('alert');
  expect(nav.refresh).toHaveBeenCalledTimes(1);
});
