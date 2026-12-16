// The CR assistant's old opener address (moved from the web e2e `cr-assist.spec.ts`, "the old
// opener address lands on the person's Ask on the CR"): `/conversations/cr-assist/<crId>` redirects
// to the Ask framework's `cr` start, `/conversations/assist/cr/<crId>`; that opener opens (or finds
// again) the person's Ask on the CR — `POST /api/assist` with the start — and shows that
// conversation in the window, named "Ask about CR-<n>".

import type { ConversationViewWire } from '@rogo/api-schemas';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { stubApi } from '../../../../../test/test-kit/stub-api';
import AskOpener from '../../assist/[kind]/[[...subjectId]]/page';
import OldOpener from './page';

const { api } = vi.hoisted(() => ({ api: { current: null as ReturnType<typeof stubApi> | null } }));

vi.mock('next/navigation', () => ({
  // Next's redirect throws; the address it names is what the page decided.
  redirect: (to: string) => {
    throw Object.assign(new Error('NEXT_REDIRECT'), { to });
  },
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  unstable_rethrow: vi.fn(),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/env', () => ({ env: { authBypass: true, apiUrl: 'http://api.test' } }));
vi.mock('@/organization/lib/auth0', () => ({ auth0: { getSession: () => Promise.resolve(null) } }));
vi.mock('@/organization/lib/pageAccessToken', () => ({
  pageAccessToken: () => Promise.resolve('bypass:dev'),
}));
vi.mock('@/shared/lib/serverFetch', () => ({
  serverFetch: (path: string, init?: RequestInit) => {
    if (api.current === null) throw new Error('no stub api');
    return api.current.serverFetch(path, init);
  },
}));

const CR = '00000000-0000-4000-8000-000000000001';
const CONVERSATION = '00000000-0000-4000-8000-0000000000c7';

const ASK: ConversationViewWire = {
  id: CONVERSATION,
  purpose: 'assist',
  type: 'cr',
  ref: { kind: 'cr', subjectId: CR, title: 'Ask about CR-12' },
  customerId: '00000000-0000-4000-8000-000000000002',
  openedBy: 'dev-bypass-user',
  state: 'open',
  sessionKey: `assist:${CONVERSATION}`,
  live: true,
};

afterEach(() => {
  api.current = null;
});

describe('/conversations/cr-assist/<crId> — the old opener', () => {
  it('redirects to the Ask on the CR', async () => {
    const landed = await OldOpener({ params: Promise.resolve({ crId: CR }) }).catch(
      (error: unknown) => error,
    );
    expect(landed).toMatchObject({
      message: 'NEXT_REDIRECT',
      to: `/conversations/assist/cr/${CR}`,
    });
  });

  it('lands on the person’s Ask on the CR: opened by its start, shown in the window', async () => {
    api.current = stubApi().on('POST /api/assist', ASK);
    const page = (await AskOpener({
      params: Promise.resolve({ kind: 'cr', subjectId: [CR] }),
      searchParams: Promise.resolve({}),
    })) as ReactElement<{ accessToken: string; children: ReactElement<Record<string, unknown>> }>;

    expect(api.current.callsTo('POST /api/assist').map((c) => c.body)).toEqual([
      { kind: 'cr', subjectId: CR },
    ]);
    expect(page.props.accessToken).toBe('bypass:dev');
    expect(page.props.children.props).toMatchObject({
      conversationId: CONVERSATION,
      purpose: 'assist',
      placement: 'window',
      title: 'Ask about CR-12',
    });
  });
});
