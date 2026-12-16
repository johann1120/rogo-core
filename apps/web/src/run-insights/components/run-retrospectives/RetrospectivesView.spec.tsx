// @vitest-environment jsdom
// The retrospectives page (_plans/cr-retro/run-retrospective-service.md, Phase 7): each state a
// retrospective is in — queued, running, finished, failed, on a snapshot, no record — a finding's
// decisions, a filing that did not finish, the draft to copy, the follow-up thread with an answer
// streaming in, the offer, and a refetch when the room says something moved.

import type { RunRetrospectivesPageWire } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { CR, finding, followUp, page, retro } from './__fixtures__/page';
import { RetrospectivesView } from './RetrospectivesView';

// The room: what the hook subscribed, so a test can fire an event at it.
const handlers: ((name: string, payload: unknown) => void)[] = [];
const emitted: unknown[][] = [];
vi.mock('@/shared/lib/socketClient', () => ({
  getSocket: () => ({
    connected: true,
    connect: vi.fn(),
    emit: (...args: unknown[]) => {
      emitted.push(args);
    },
    on: vi.fn(),
    off: vi.fn(),
    onAny: (fn: (name: string, payload: unknown) => void) => {
      handlers.push(fn);
    },
    offAny: vi.fn(),
  }),
}));

// A person's conversation, as its transcript streams it (03 4.2: on the base conversation's hook,
// each turn's owner said before its text).
const streamed: Record<string, unknown>[] = [];
vi.mock('@/agent-execution/components/conversation/useConversation', () => ({
  useConversation: () => ({ session: { events: streamed } }),
}));

const STEPS: [string, string][] = [['act-1', 'developer']];

function view(initial: RunRetrospectivesPageWire, wrap = true) {
  const node = <RetrospectivesView crId={CR} initial={initial} steps={STEPS} />;
  const wrapped = (child: ReactNode) => (
    <BrowserApiProvider apiUrl="https://api" accessToken="t">
      {child}
    </BrowserApiProvider>
  );
  return render(wrap ? wrapped(node) : node);
}

function stubFetch(respond: (url: string, init?: RequestInit) => unknown) {
  const fetchMock = vi.fn((url: string, init?: RequestInit) =>
    Promise.resolve(Response.json({ data: respond(url, init) })),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const costCard = () => screen.getByRole('region', { name: 'Cost' });

// A usage summary, as the api derives it from an analysis (tokens-and-cost-everywhere 5.2).
const usage = (over: Record<string, unknown> = {}) => ({
  chargedUsd: 0,
  estimatedUsd: 0.4,
  records: 1,
  unpricedRecords: 0,
  lowerBound: null,
  running: false,
  tokens: { in: 1000, cached: 250, out: 100 },
  unknownCachedSessions: 0,
  ...over,
});

describe('RetrospectivesView', () => {
  beforeEach(() => {
    handlers.length = 0;
    emitted.length = 0;
    streamed.length = 0;
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows a finished retrospective: synopsis, cost, findings with evidence linked to their step', () => {
    stubFetch(() => page());
    view(page({ retrospectives: [retro()] }));
    const card = costCard();
    expect(within(card).getByText('finished')).toBeTruthy();
    expect(
      within(card).getByText('Most of the cost was one failed developer attempt.'),
    ).toBeTruthy();
    expect(within(card).getByText(/\$0\.40/)).toBeTruthy();
    const link = within(card).getByRole('link', { name: 'act-1#1' });
    expect(link.getAttribute('href')).toBe(`/change-requests/${CR}?step=developer`);
    expect(within(card).getByRole('button', { name: 'Run again' })).toBeTruthy();
    // The CR's room is joined.
    expect(emitted).toContainEqual(['join:cr', { crId: CR }]);
  });

  // tokens-and-cost-everywhere 5.2: the analysis's cost in the shared wording.
  it('shows the cost with ~ and its tokens, the split and cache in its tooltip', () => {
    stubFetch(() => page());
    const { cost: base } = retro();
    if (base === null) throw new Error('the fixture has a cost');
    view(page({ retrospectives: [retro({ cost: { ...base, usage: usage() } })] }));
    const cost = within(costCard()).getByTestId('retrospective-cost');
    expect(cost.textContent).toContain('~$0.40 · 1.1k tokens (100 out)');
    expect(cost.textContent).toContain('claude-opus-5-5');
    expect(cost.getAttribute('title')).toContain('estimated ~$0.40');
    expect(cost.getAttribute('title')).toContain('250 cached');
  });

  it('an older reply with no usage reads tokens not recorded, never ~', () => {
    stubFetch(() => page());
    view(page({ retrospectives: [retro()] }));
    const cost = within(costCard()).getByTestId('retrospective-cost');
    expect(cost.textContent).toContain('$0.40 · tokens not recorded');
    expect(cost.textContent).not.toContain('~');
  });

  it('shows a System name and a person subject on their finding proposals', () => {
    stubFetch(() => page());
    view(
      page({
        retrospectives: [
          retro({
            findings: [
              finding({
                proposals: [
                  {
                    id: 'p-system',
                    proposer: { kind: 'system', id: 'system-id', name: 'Postmortems' },
                    rationale: 'System rationale',
                    draft: {},
                    createdAt: '2026-10-21T12:00:00Z',
                  },
                  {
                    id: 'p-person',
                    proposer: { kind: 'person', sub: 'ada@example.com' },
                    rationale: 'Person rationale',
                    draft: {},
                    createdAt: '2026-10-21T12:00:00Z',
                  },
                ],
              }),
            ],
          }),
        ],
      }),
    );
    expect(screen.getByText('Postmortems proposes: System rationale')).toBeTruthy();
    expect(screen.getByText('ada@example.com proposes: Person rationale')).toBeTruthy();
  });

  it('shows queued, running and failed, with no run button while one is moving', () => {
    stubFetch(() => page());
    const { unmount } = view(page({ retrospectives: [retro({ state: 'queued', findings: [] })] }));
    expect(within(costCard()).getByText(/Queued/)).toBeTruthy();
    expect(within(costCard()).queryByRole('button', { name: /Run/ })).toBeNull();
    unmount();
    const running = view(page({ retrospectives: [retro({ state: 'running', findings: [] })] }));
    expect(within(costCard()).getByText(/Running/)).toBeTruthy();
    running.unmount();
    view(
      page({
        retrospectives: [retro({ state: 'failed', failure: 'the model refused', findings: [] })],
      }),
    );
    expect(within(costCard()).getByText('It did not finish: the model refused')).toBeTruthy();
    expect(within(costCard()).getByRole('button', { name: 'Run again' })).toBeTruthy();
  });

  it('says when it read a snapshot, and when there is no record', () => {
    stubFetch(() => page());
    const { unmount } = view(
      page({
        crStatus: 'implementation',
        retrospectives: [retro({ onSnapshot: true, trigger: 'manual' })],
      }),
    );
    expect(screen.getByText(/on a snapshot of the unfinished change request/)).toBeTruthy();
    unmount();
    view(page({ record: 'none' }));
    expect(screen.getByTestId('no-record').textContent).toMatch(/ran before runs were recorded/);
  });

  it('accepts a finding, and refetches', async () => {
    const fetchMock = stubFetch((url) =>
      url.endsWith('/decision')
        ? {
            findingId: 'f-1',
            decision: 'accepted',
            decidedBy: 'ada',
            decidedAt: '',
            workItemId: 'w-1',
            workItemRef: 'TD-1',
            filed: true,
            filingError: null,
          }
        : page({
            retrospectives: [
              retro({
                findings: [
                  finding({
                    decision: 'accepted',
                    decidedBy: 'ada',
                    workItemId: 'w-1',
                    workItemRef: 'TD-1',
                    filing: 'filed',
                  }),
                ],
              }),
            ],
          }),
    );
    view(page({ retrospectives: [retro()] }));
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    expect(await screen.findByRole('link', { name: 'TD-1' })).toBeTruthy();
    const decision = fetchMock.mock.calls.find(([url]) => url.endsWith('/decision'));
    expect(decision?.[1]?.body).toBe(JSON.stringify({ decision: 'accepted' }));
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
  });

  it('offers File it when filing did not finish', async () => {
    const fetchMock = stubFetch((url) =>
      url.endsWith('/decision/file')
        ? {
            findingId: 'f-1',
            decision: 'accepted',
            decidedBy: 'ada',
            decidedAt: '',
            workItemId: 'w-1',
            workItemRef: 'TD-1',
            filed: true,
            filingError: null,
          }
        : page(),
    );
    view(
      page({
        retrospectives: [
          retro({
            findings: [
              finding({
                decision: 'accepted',
                decidedBy: 'ada',
                filing: 'did_not_finish',
                filingError: 'the work item store is down',
              }),
            ],
          }),
        ],
      }),
    );
    // The stored reason, on a fresh render (failures-always-visible 2.6).
    expect(screen.getByTestId('finding-filing-error').textContent).toBe(
      'Filing did not finish: the work item store is down.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'File it' }));
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url]) => url.endsWith('/decision/file'))).toBe(true);
    });
  });

  it('shows the draft to copy, not Accept, for a rogo_* finding where Rogo has no repository', () => {
    stubFetch(() => page());
    view(
      page({
        retrospectives: [
          retro({ findings: [finding({ target: 'rogo_prompt', canAccept: false })] }),
        ],
      }),
    );
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(screen.getByTestId('finding-draft').textContent).toMatch(
      /Title: The developer ran out of turns/,
    );
    expect(screen.getByRole('button', { name: 'Not now' })).toBeTruthy();
  });

  it('shows "not now" from an earlier run, and an item filed for an earlier run', () => {
    stubFetch(() => page());
    view(
      page({
        retrospectives: [
          retro({
            findings: [
              finding({
                id: 'f-1',
                scopeDecision: 'not_now',
                scopeDecisionAt: '2026-10-01T00:00:00.000Z',
                seenInCrs: 3,
              }),
              finding({
                id: 'f-2',
                scopeDecision: 'accepted',
                scopeWorkItemRef: 'TD-4',
                seenInCrs: 2,
              }),
            ],
          }),
        ],
      }),
    );
    expect(screen.getByText(/Not now in an earlier run/)).toBeTruthy();
    expect(screen.getByText('seen in 3 runs')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Accept and link' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'TD-4' })).toBeTruthy();
  });

  it('shows the follow-up thread, the answer streaming in, and asks', async () => {
    streamed.push(
      {
        kind: 'purpose.event',
        name: 'turn.owner',
        purpose: 'run_conversation',
        payload: { analysisId: 'an-q3' },
      },
      {
        kind: 'agent.text',
        refId: 'r-1',
        ts: '2026-10-05T10:05:00.000Z',
        text: 'Yes, with room to spare.',
        state: 'done',
      },
    );
    const fetchMock = stubFetch((url) =>
      url.endsWith('/follow-ups')
        ? {
            retrospectiveId: 'r-1',
            seq: 3,
            analysisId: 'an-q3',
            conversationId: 'conv-1',
            sessionKey: 'run-analysis:conv-1',
          }
        : page({ retrospectives: [retro()] }),
    );
    view(
      page({
        retrospectives: [
          retro({
            followUps: [
              followUp(),
              followUp({
                seq: 2,
                askedBy: { kind: 'system', id: 'sys-1' },
                conversationId: null,
                citationsChecked: true,
                question: 'Same in CR-11?',
                answer: 'Yes.',
              }),
              followUp({
                seq: 3,
                analysisId: 'an-q3',
                question: 'Would 400 do?',
                state: 'running',
                answer: null,
                createdAt: '2026-10-05T10:04:00.000Z',
              }),
            ],
          }),
        ],
      }),
    );
    const [first, second, third] = screen.getAllByTestId('follow-up');
    expect(third).toBeTruthy();
    if (first === undefined || second === undefined) throw new Error('three follow-ups');
    expect(within(first).getByText('It read the same files again.')).toBeTruthy();
    expect(within(second).getByText(/A bot asked/)).toBeTruthy();
    expect(screen.getByTestId('live-answer').textContent).toBe('Yes, with room to spare.');

    fireEvent.change(screen.getByLabelText('Ask about this retrospective'), {
      target: { value: 'And the reviewer?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url]) => url.endsWith('/r-1/follow-ups'))).toBe(true);
    });
  });

  it('refetches when the room says a retrospective ended', async () => {
    const fetchMock = stubFetch(() => page({ retrospectives: [retro()] }));
    view(page({ retrospectives: [retro({ state: 'running', findings: [] })] }));
    for (const handler of handlers) {
      handler('cr.retrospective.finished', {
        changeRequestId: CR,
        data: { retrospectiveId: 'r-1' },
      });
    }
    expect(
      await screen.findByText('Most of the cost was one failed developer attempt.'),
    ).toBeTruthy();
    expect(fetchMock).toHaveBeenCalled();
  });

  it('offers the types on a failed CR and runs one from the offer', async () => {
    const fetchMock = stubFetch((_url, init) => (init?.method === 'POST' ? retro() : page()));
    view(page({ crStatus: 'failed', offer: ['workflow_improvement@1', 'cost@1'] }));
    const offer = screen.getByTestId('retrospectives-offer');
    fireEvent.click(within(offer).getByRole('button', { name: 'Cost' }));
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
      expect(post?.[1]?.body).toBe(JSON.stringify({ typeId: 'cost@1', offered: true }));
    });
  });
  // _plans/retro-findings-tool.md, 2.7 — a finding marked fixed, one fixed in an earlier run, one
  // raised again after a fix, and "Mark fixed".
  it('marks a finding fixed with where, and refetches', async () => {
    const fetchMock = stubFetch((url) =>
      url.endsWith('/decision')
        ? {
            findingId: 'f-1',
            decision: 'fixed',
            decidedBy: 'ada',
            decidedAt: '2026-11-16T10:00:00Z',
            fixedIn: 'abc1234',
            workItemId: null,
            workItemRef: null,
            filed: null,
            filingError: null,
          }
        : page({
            retrospectives: [
              retro({
                findings: [
                  finding({
                    decision: 'fixed',
                    decidedBy: 'ada',
                    decidedAt: '2026-11-16T10:00:00Z',
                    fixedIn: 'abc1234',
                  }),
                ],
              }),
            ],
          }),
    );
    view(page({ retrospectives: [retro()] }));
    fireEvent.click(screen.getByRole('button', { name: 'Mark fixed' }));
    const save = screen.getByRole('button', { name: 'Save' });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Fixed in (a commit or a change request)'), {
      target: { value: ' abc1234 ' },
    });
    fireEvent.click(save);
    expect((await screen.findByTestId('finding-fixed')).textContent).toMatch(
      /Fixed in abc1234, by ada/,
    );
    const decision = fetchMock.mock.calls.find(([url]) => url.endsWith('/decision'));
    expect(decision?.[1]?.body).toBe(JSON.stringify({ decision: 'fixed', fixedIn: 'abc1234' }));
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mark fixed' })).toBeNull();
  });

  it('an accepted finding marked fixed keeps its work item and offers no Accept or Not now', () => {
    stubFetch(() => page());
    view(
      page({
        retrospectives: [
          retro({
            findings: [
              finding({
                decision: 'fixed',
                accepted: true,
                decidedBy: 'ada',
                fixedIn: 'CR-23',
                workItemId: 'w-1',
                workItemRef: 'TD-1',
                filing: 'filed',
              }),
            ],
          }),
        ],
      }),
    );
    expect(screen.getByTestId('finding-fixed').textContent).toMatch(/Fixed in CR-23, by ada/);
    expect(screen.getByRole('link', { name: 'TD-1' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull();
  });

  it('shows a fix from an earlier run, and a finding raised again after a fix', () => {
    stubFetch(() => page());
    view(
      page({
        retrospectives: [
          retro({
            findings: [
              finding({
                id: 'f-1',
                scopeDecision: 'fixed',
                scopeFixedIn: 'abc1234',
                scopeFixedAt: '2026-11-10T10:00:00Z',
              }),
              finding({
                id: 'f-2',
                scopeDecision: 'fixed',
                scopeFixedIn: 'def5678',
                scopeFixedAt: '2026-11-10T10:00:00Z',
                raisedAfterFix: true,
              }),
            ],
          }),
        ],
      }),
    );
    expect(screen.getByTestId('finding-fixed-earlier').textContent).toMatch(
      /Fixed in an earlier run, in abc1234/,
    );
    expect(screen.getByTestId('finding-raised-after-fix').textContent).toBe(
      'Raised again after a fix (in def5678)',
    );
    // Only the one raised again lacks the earlier-fix line; both stay open to decide.
    expect(screen.getAllByTestId('finding-fixed-earlier')).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Mark fixed' })).toHaveLength(2);
  });
});
