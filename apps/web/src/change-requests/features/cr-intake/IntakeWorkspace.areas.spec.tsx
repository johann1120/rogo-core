// @vitest-environment jsdom
// The intake names the functional areas the analyst chose (functional-area-hierarchy 4.5): the
// room reads the code maps of the repositories its proposal names through the one catalog route,
// and a restated draft's functional areas show by name; while the route cannot answer, the ids.
// The rest of the rework room is `IntakeWorkspace.rework.spec.tsx`'s. The room is rendered as the
// intake's page docks it (conversation-windows 3.4): intake's one view, by the conversation's id,
// reading the conversation, the work item and the repositories itself.

import type { FunctionalAreasResponse } from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { projectSession } from '@/agent-execution/components/agent-session/projection';
import type { SessionApi } from '@/agent-execution/components/agent-session/useSession';
import type { ConversationApi } from '@/agent-execution/components/conversation/useConversation';
import { clearFunctionalAreasCache } from '@/governance/components/functional-areas/useFunctionalAreas';
import { BrowserApiProvider } from '@/shared/lib/browserApi';

import {
  E3,
  EPIC_BEFORE,
  EPIC_ITEM,
  INTAKE_1,
  INTAKE_1_DETAIL,
  INTAKE_1_VIEW,
  INTAKE_2,
  intakeView,
  REPO,
  reworkDetail,
  viewRead,
} from './__fixtures__/rework';
import { IntakeView } from './IntakeView';

const nav = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => nav,
  usePathname: () => '/work-items/E-3/intake/2',
  useSearchParams: () => new URLSearchParams(),
}));

const session: SessionApi = {
  projection: projectSession([]),
  events: [],
  appendOptimistic: vi.fn(),
  started: false,
  connected: false,
  reconnecting: false,
  stopped: false,
  error: null,
  pace: 'idle',
  send: vi.fn(() => true),
  answerQuestion: vi.fn(),
  answerQuestions: vi.fn(),
  answerPermission: vi.fn(),
  interrupt: vi.fn(),
};
// The intake's conversation (03 1.3): the base's hook over the session above.
const conversation: ConversationApi = {
  id: null,
  sessionKey: null,
  state: null,
  session,
  projection: session.projection,
  liveState: { state: 'none', label: '' },
  failed: new Map(),
  error: null,
  send: vi.fn(() => Promise.resolve(true)),
  answer: vi.fn(() => Promise.resolve(true)),
  retry: vi.fn(() => Promise.resolve(true)),
};
vi.mock('@/agent-execution/components/conversation/useConversation', () => ({
  useConversation: () => conversation,
}));

const CATALOG: FunctionalAreasResponse = {
  repositories: [
    {
      repositoryId: REPO,
      repositoryName: 'ledgerly-api',
      hasCodeMap: true,
      areas: [
        {
          id: 'money',
          name: 'Money',
          purpose: '',
          features: [],
          dirs: [],
          parent: null,
          depth: 0,
          crossCutting: false,
          formerly: [],
        },
        {
          id: 'payments',
          name: 'Payments',
          purpose: 'Taking money',
          features: [],
          dirs: ['src/payments'],
          parent: 'money',
          depth: 1,
          crossCutting: false,
          formerly: [],
        },
      ],
      warnings: [],
      refreshedAt: '2026-10-10T00:00:00.000Z',
    },
  ],
  unknownRepositoryIds: [],
};

beforeEach(() => {
  clearFunctionalAreasCache();
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

// The rework's reads, and the catalog when `answers` says so.
function stub(answers: boolean) {
  const fetch = vi.fn((input: string | URL) => {
    const url = String(input);
    const json = (data: unknown) => Promise.resolve(Response.json({ data }));
    const read = viewRead(url, EPIC_ITEM);
    if (read !== undefined) return json(read);
    if (url.includes('/api/functional-areas?')) {
      return answers
        ? json(CATALOG)
        : Promise.resolve(Response.json({ error: { code: 'DOWN' } }, { status: 503 }));
    }
    if (url.includes(`/api/work-items/${E3}/change-requests?`)) return json(EPIC_BEFORE);
    if (url.includes('/api/cr-intake/intakes?')) return json([INTAKE_1_VIEW, intakeView()]);
    if (url.includes(`/intakes/${INTAKE_1}?`)) return json(INTAKE_1_DETAIL);
    if (url.includes(`/intakes/${INTAKE_2}/behind?`)) return json([]);
    if (url.includes(`/intakes/${INTAKE_2}?`)) return json(reworkDetail());
    return Promise.resolve(Response.json({ error: { code: 'NOT_STUBBED' } }, { status: 500 }));
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

// The intake's page: its one view, docked, by the conversation's id.
function renderView() {
  render(
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <IntakeView conversationId={INTAKE_2} placement="dock" />
    </BrowserApiProvider>,
  );
}

// A restated draft's "Functional areas" line.
async function restatedAreas(): Promise<string | null | undefined> {
  const proposal = await screen.findByRole('region', { name: 'Proposal' });
  const drafts = await within(proposal).findByRole('region', { name: 'Drafts' });
  const cr7 = await within(drafts).findByRole('article', { name: /CR-7/ });
  return within(cr7)
    .getAllByRole('term')
    .find((term) => term.textContent === 'Functional areas')?.nextElementSibling?.textContent;
}

describe('IntakeWorkspace — functional areas by name', () => {
  it('reads the code map of the repository the proposal names, and names its functional areas', async () => {
    const fetch = stub(true);
    renderView();
    expect(await screen.findByText('Payments, unchanged')).toBeTruthy();
    expect(await restatedAreas()).toBe('Payments, unchanged');
    const catalogReads = fetch.mock.calls.filter(([url]) =>
      String(url).includes('/api/functional-areas?'),
    );
    expect(catalogReads.map(([url]) => String(url))).toEqual([
      `http://api.test/api/functional-areas?repositoryIds=${REPO}`,
    ]);
  });

  it('keeps the ids while the code map cannot be read', async () => {
    stub(false);
    renderView();
    expect(await restatedAreas()).toBe('payments, unchanged');
  });
});
