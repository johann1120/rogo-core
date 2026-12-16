// A running headless step's thread on the CR page, in a real browser (test/e2e/.../run-thread.spec.ts,
// "the run’s box stays at or under its cap while the run runs", the measured half): a run whose
// thread is far longer than the window sits in the step card's Detail pane, and its box stays at
// or under its cap — 75% of the window and its border — while the thread scrolls inside it. The
// regression it guards is a thread that grows with its content and pushes the step's other panels
// off the screen. `RunThread.spec.tsx` asserts the box's class; this measures it. The page is the
// real CR page; its step card is the run's thread alone.

import type { SessionEvent } from '@rogo/api-schemas';
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

import { projectSession } from '@/agent-execution/components/agent-session/projection';
import { liveStateOf } from '@/agent-execution/components/conversation/live-state';
import type { ConversationApi } from '@/agent-execution/components/conversation/useConversation';

import { TestShell, waitForSteadyHeight } from '../../../../../test/browser/layout';
import { ApiProviders, stubApi } from '../../../../../test/test-kit/stub-api';
import {
  activityStep,
  changeRequest,
  definition,
  record,
  snapshot,
} from '../../../../shared/lib/__fixtures__/snapshot';
import { CrLiveView } from '../CrLiveView';
import { VIEW_STORAGE_KEY } from '../ViewSwitch';

import type { StepInConversation } from './useStepInConversation';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/change-requests/cr-1',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock(
  '@/shared/lib/socketClient',
  async () => (await import('../../../../../test/test-kit/stub-api')).socketClientMock,
);
vi.mock('@/platform/lib/clientTelemetry', () => ({ reportClientEvent: vi.fn() }));
// The step card shows the running run's thread: what the card renders for a live headless run.
vi.mock('../ActivityDetailPanel', async (importOriginal) => {
  const original = await importOriginal<typeof import('../ActivityDetailPanel')>();
  const { RunThread } = await import('./RunThread');
  return {
    ...original,
    ActivityDetailPanel: () => (
      <RunThread run={longRun()} roleName="Solution architect" placement="dock" />
    ),
  };
});

const KEY = 'step:conv-1';

// 120 turns of a run thinking aloud: far taller than any window.
function events(): SessionEvent[] {
  return Array.from({ length: 120 }, (_, n) => ({
    id: `e-${String(n + 1)}`,
    seq: n + 1,
    ticketId: KEY,
    turnId: 'run-rec-1',
    ts: '2026-10-19T00:00:00.000Z',
    kind: 'agent.text',
    actor: 'agent',
    refId: `turn-${String(n)}`,
    text: `Line ${String(n)} of the design: the ledger table, its keys and who writes it.`,
    state: 'done',
  }));
}

function longRun(): StepInConversation & { readonly conversationId: string } {
  const list = events();
  const projection = projectSession(list);
  const conversation = {
    id: 'conv-1',
    sessionKey: KEY,
    state: null,
    access: null,
    session: {
      projection,
      events: list,
      stopped: false,
      reconnecting: false,
      connected: true,
      pace: 'working',
      error: null,
      answerPermission: vi.fn(),
    },
    projection,
    liveState: liveStateOf(projection, 'working', true),
    failed: new Map(),
    error: null,
    send: vi.fn(() => Promise.resolve(true)),
    answer: vi.fn(() => Promise.resolve(true)),
    retry: vi.fn(() => Promise.resolve(true)),
  } as unknown as ConversationApi;
  return {
    state: { kind: 'offer' },
    offer: null,
    conversationId: 'conv-1',
    conversation,
    mode: 'read_only',
    outbox: null,
    pending: false,
    copies: [],
    busy: false,
    error: null,
    send: vi.fn(() => true),
    askCopy: vi.fn(),
    withdraw: vi.fn(),
    carryOn: vi.fn(),
    note: vi.fn(() => Promise.resolve()),
    closeCopy: vi.fn(() => Promise.resolve()),
  } as StepInConversation & { readonly conversationId: string };
}

// `RUN_BOX_CLASS`'s cap (`DOCKED_MAX_HEIGHT`): 75% of the window's height, plus its 1px border on
// each side.
function capPx(windowHeight: number): number {
  return Math.ceil(windowHeight * 0.75) + 2;
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(VIEW_STORAGE_KEY, 'rail');
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('/change-requests/:id — a running headless step’s thread', () => {
  it('the run’s box stays at or under its cap while the run runs', async () => {
    await page.viewport(1440, 900);
    stubApi().install();
    render(
      <ApiProviders>
        <TestShell>
          <CrLiveView
            snapshot={snapshot({
              changeRequest: changeRequest({ status: 'design' }),
              workflowDefinition: definition([
                activityStep({ id: 's0', stepIndex: 0, activityType: 'solution_architect' }),
              ]),
              crActivityRecords: [
                record({
                  id: 'rec-arch',
                  activityType: 'solution_architect',
                  status: 'in_progress',
                  completedAt: null,
                }),
              ],
            })}
            initialStep="solution_architect"
            accessToken="t"
            apiUrl="http://api.test"
            executionData={null}
          />
        </TestShell>
      </ApiProviders>,
    );
    const thread = await screen.findByTestId('run-thread');
    expect(thread.textContent).toContain('Live');
    await waitFor(() => {
      expect(thread.textContent).toContain('Line 119 of the design');
    });
    await waitForSteadyHeight();
    const box = thread.getBoundingClientRect();
    expect(box.height).toBeGreaterThan(0);
    expect(box.height).toBeLessThanOrEqual(capPx(window.innerHeight));
    // Bounded, not short: the thread is longer than its box, and scrolls inside it.
    const scroller = [thread, ...thread.querySelectorAll<HTMLElement>('*')].find(
      (el) => el.scrollHeight > el.clientHeight + 1 && getComputedStyle(el).overflowY !== 'visible',
    );
    expect(scroller).toBeDefined();
  });
});
