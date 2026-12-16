// @vitest-environment jsdom
// One intake on screen, kept current by push (_plans/mvp-rework/03-move-chats-onto-base.md, 1.3; it
// flips 02's B3 baseline): every new event in its conversation reads the record again; so does a
// `conversation.changed` (a transient, seq 0, that `lastSeq` never sees) and the room becoming ready
// again after the socket dropped. No interval poll, in either mode, and both modes follow the
// conversation under `cr-intake:<id>`.

import type { IntakeDetail, IntakeView, SessionEvent } from '@rogo/api-schemas';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { projectSession } from '@/agent-execution/components/agent-session/projection';
import type { SessionApi } from '@/agent-execution/components/agent-session/useSession';
import { liveStateOf } from '@/agent-execution/components/conversation/live-state';
import type {
  ConversationApi,
  UseConversationArgs,
} from '@/agent-execution/components/conversation/useConversation';

import { CUSTOMER, INTAKE_2, reworkDetail } from './__fixtures__/rework';
import { useIntake } from './useIntake';

const api = vi.hoisted(() => ({ apiUrl: 'http://api.test', accessToken: 't' }));
vi.mock('@/shared/lib/browserApi', () => ({ useBrowserApi: () => api }));

const client = vi.hoisted(() => ({
  fetchIntake: vi.fn(),
  fetchBehind: vi.fn(),
}));
vi.mock('@/change-requests/lib/crIntakeClient', () => client);

// The conversation hook is replaced: what is tested is what the intake does with it.
const hook = vi.hoisted(() => ({
  args: [] as unknown[],
  events: [] as unknown[],
  connected: true,
}));
vi.mock('@/agent-execution/components/conversation/useConversation', () => ({
  useConversation: (args: UseConversationArgs): ConversationApi => {
    hook.args.push(args);
    return conversationOver(hook.events as SessionEvent[], hook.connected);
  },
}));

function conversationOver(events: readonly SessionEvent[], connected: boolean): ConversationApi {
  const projection = projectSession(events);
  const session = { projection, events, connected } as unknown as SessionApi;
  return {
    id: INTAKE_2,
    sessionKey: `cr-intake:${INTAKE_2}`,
    state: null,
    session,
    projection,
    liveState: liveStateOf(projection, 'idle', connected),
    failed: new Map(),
    error: null,
    send: () => Promise.resolve(true),
    answer: () => Promise.resolve(true),
    retry: () => Promise.resolve(true),
  };
}

function detailOf(intake: Partial<IntakeView>): IntakeDetail {
  return reworkDetail({}, { mode: 'auto_session', status: 'drafting', ...intake });
}

function event(seq: number): SessionEvent {
  return {
    id: `evt-${String(seq)}`,
    seq,
    ticketId: `cr-intake:${INTAKE_2}`,
    turnId: 't1',
    ts: '2026-09-29T10:50:00.000Z',
    kind: 'agent.text',
    actor: 'agent',
    refId: `a-${String(seq)}`,
    text: `text ${String(seq)}`,
    state: 'done',
  };
}

// A record change pushed by the api: transient, seq 0.
function changed(n: number): SessionEvent {
  return {
    id: `chg-${String(n)}`,
    seq: 0,
    ticketId: `cr-intake:${INTAKE_2}`,
    turnId: 't1',
    ts: '2026-09-29T10:50:00.000Z',
    kind: 'conversation.changed',
    actor: 'system',
    conversationId: INTAKE_2,
    transient: true,
  } as unknown as SessionEvent;
}

async function tick(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  hook.args = [];
  hook.events = [];
  hook.connected = true;
  client.fetchIntake.mockReset();
  client.fetchBehind.mockReset();
  client.fetchBehind.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useIntake on the base conversation (03 1.3)', () => {
  it('reads the record again on every new lastSeq, and only then', async () => {
    const detail = detailOf({});
    client.fetchIntake.mockResolvedValue(detail);
    const { rerender } = renderHook(() => useIntake(CUSTOMER, detail));
    await tick(0);
    expect(client.fetchIntake).not.toHaveBeenCalled();

    hook.events = [event(1)];
    rerender();
    await tick(0);
    expect(client.fetchIntake).toHaveBeenCalledTimes(1);
    expect(client.fetchIntake).toHaveBeenCalledWith(api, CUSTOMER, INTAKE_2);

    rerender();
    await tick(0);
    expect(client.fetchIntake).toHaveBeenCalledTimes(1);

    hook.events = [event(1), event(2)];
    rerender();
    await tick(0);
    expect(client.fetchIntake).toHaveBeenCalledTimes(2);
  });

  it('reads it again on each conversation.changed, which has seq 0', async () => {
    const detail = detailOf({ mode: 'headless' });
    client.fetchIntake.mockResolvedValue(detail);
    const { rerender } = renderHook(() => useIntake(CUSTOMER, detail));
    hook.events = [changed(1)];
    rerender();
    await tick(0);
    expect(client.fetchIntake).toHaveBeenCalledTimes(1);
    hook.events = [changed(1), changed(2)];
    rerender();
    await tick(0);
    expect(client.fetchIntake).toHaveBeenCalledTimes(2);
  });

  it('reads it again when the room is ready after the socket dropped', async () => {
    const detail = detailOf({});
    client.fetchIntake.mockResolvedValue(detail);
    hook.connected = false;
    const { rerender } = renderHook(() => useIntake(CUSTOMER, detail));
    await tick(0);
    expect(client.fetchIntake).not.toHaveBeenCalled();
    hook.connected = true;
    rerender();
    await tick(0);
    expect(client.fetchIntake).toHaveBeenCalledTimes(1);
    hook.connected = false;
    rerender();
    hook.connected = true;
    rerender();
    await tick(0);
    expect(client.fetchIntake).toHaveBeenCalledTimes(2);
  });

  // _plans/intake-reruns-and-ask-about-intake.md 2.5: a worker lost mid-run pushes nothing, so
  // while the run is live the record is read on an interval — and only then.
  it('while a run is live, reads the record on an interval; once it is not, stops', async () => {
    const live = detailOf({
      mode: 'headless',
      status: 'drafting',
      run: { live: true, state: 'running', lastOutcome: 'none', lastFailure: null },
    });
    const stopped = detailOf({
      mode: 'headless',
      status: 'drafting',
      run: { live: false, state: 'unresponsive', lastOutcome: 'none', lastFailure: null },
    });
    client.fetchIntake.mockResolvedValue(stopped);
    renderHook(() => useIntake(CUSTOMER, live));
    await tick(15_000);
    expect(client.fetchIntake).toHaveBeenCalledTimes(1);
    await tick(60_000);
    expect(client.fetchIntake).toHaveBeenCalledTimes(1);
  });

  it('does not poll, in either mode, with no live run', async () => {
    for (const mode of ['auto_session', 'headless'] as const) {
      const detail = detailOf({ mode, status: 'drafting' });
      client.fetchIntake.mockResolvedValue(detail);
      const { unmount } = renderHook(() => useIntake(CUSTOMER, detail));
      await tick(30_000);
      expect(client.fetchIntake).not.toHaveBeenCalled();
      unmount();
    }
  });

  it('follows the conversation under its key in both modes', () => {
    client.fetchIntake.mockResolvedValue(detailOf({}));
    renderHook(() => useIntake(CUSTOMER, detailOf({ mode: 'auto_session' })));
    expect(hook.args.at(-1)).toEqual({
      id: INTAKE_2,
      sessionKey: `cr-intake:${INTAKE_2}`,
      roleName: 'analyst',
    });

    cleanup();
    hook.args = [];
    const headless = renderHook(() => useIntake(CUSTOMER, detailOf({ mode: 'headless' })));
    expect(hook.args.at(-1)).toEqual({
      id: INTAKE_2,
      sessionKey: `cr-intake:${INTAKE_2}`,
      roleName: 'analyst',
    });
    expect(headless.result.current.hosted).toBe(false);
  });
});
