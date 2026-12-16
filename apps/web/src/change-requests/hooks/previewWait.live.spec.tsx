// @vitest-environment jsdom
// The wait for a preview slot, live (_plans/rogo-preview-cap-and-build.md,
// Phase 4 verification): the `preview_deploy` card as the CR page renders it —
// `useLiveCrSnapshot` folding the socket and adopting refetches, the card
// reading the result. The banner is right on first paint during an existing
// wait, after a refetch, after a reconnect, on a holder change, and gone after
// a redo or once the slot is taken.

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CrProvider } from '@/change-requests/components/CrContext';

import {
  activityStep,
  changeRequest,
  definition,
  snapshot,
} from '../../shared/lib/__fixtures__/snapshot';
import { ActivityDetailPanel } from '../components/cr-detail/ActivityDetailPanel';
import type { CrSnapshot, PreviewWait, WorkflowEventOnWire } from '../lib/snapshotTypes';

import { useLiveCrSnapshot } from './useLiveCrSnapshot';

const router = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

// The socket this spec drives, as in `useLiveCrSnapshot.spec.tsx`.
const handlers: {
  connect: (() => void) | null;
  disconnect: (() => void) | null;
  any: ((name: string, payload: unknown) => void) | null;
  joinAck: (() => void) | null;
} = { connect: null, disconnect: null, any: null, joinAck: null };

vi.mock('../../shared/lib/socketClient', () => {
  const socket = {
    connected: false,
    connect: vi.fn(),
    emit: vi.fn((event: string, _payload: unknown, ack?: () => void) => {
      if (event === 'join:cr' && ack !== undefined) handlers.joinAck = ack;
    }),
    on: vi.fn((event: string, fn: (...args: never[]) => void) => {
      if (event === 'connect') handlers.connect = fn;
      if (event === 'disconnect') handlers.disconnect = fn;
    }),
    off: vi.fn(),
    onAny: vi.fn((fn: (name: string, payload: unknown) => void) => {
      handlers.any = fn;
    }),
    offAny: vi.fn(),
  };
  return { getSocket: () => socket };
});

vi.mock('../../platform/lib/clientTelemetry', () => ({ reportClientEvent: vi.fn() }));

const DEBOUNCE_MAX = 400;

const H12 = { changeRequestId: 'cr-12', repositoryName: 'rogo-mvp', number: 12 };
const H14 = { changeRequestId: 'cr-14', repositoryName: 'rogo-mvp', number: 14 };
const SINCE = '2026-01-01T00:00:01Z';
const WAIT: PreviewWait = { holders: [H12, H14], max: 2, since: SINCE };

// The api: the cheap revision read, the full snapshot (scripted, the last one
// repeats), and empty step files for anything the card asks.
const api = { revision: 0, snapshots: [] as CrSnapshot[], snapshotCalls: 0 };

function installFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (url.endsWith('/snapshot')) {
        api.snapshotCalls += 1;
        const next = api.snapshots.length > 1 ? api.snapshots.shift() : api.snapshots[0];
        return Promise.resolve(Response.json({ data: next ?? atDeploy(0, null) }));
      }
      if (url.endsWith('/api/change-requests/cr-1')) {
        return Promise.resolve(Response.json({ data: { id: 'cr-1', revision: api.revision } }));
      }
      return Promise.resolve(Response.json({ data: { dir: 'x', files: [] } }));
    }),
  );
}

// The CR at `preview_deploy` (status `final_review`) at a revision.
function atDeploy(
  revision: number,
  previewWait: PreviewWait | null,
  status: CrSnapshot['changeRequest']['status'] = 'final_review',
): CrSnapshot {
  const result = snapshot({
    changeRequest: changeRequest({ status, revision }),
    workflowDefinition: definition([
      activityStep({ id: 's9', stepIndex: 9, activityType: 'preview_deploy' }),
    ]),
    activities: [{ activityType: 'preview_deploy', displayName: 'Preview deploy' }],
    previewWait,
  });
  return {
    ...result,
    projection: {
      ...result.projection,
      seq: revision + 1,
      state: { ...result.projection.state, seq: revision + 1 },
    },
  };
}

function wire(type: string, data: Record<string, unknown>): WorkflowEventOnWire {
  return {
    type,
    correlationId: 'corr-1',
    changeRequestId: 'cr-1',
    phaseId: null,
    occurredAt: '2026-01-01T00:00:05Z',
    data,
  };
}

function Page({ initial }: { readonly initial: CrSnapshot }) {
  const { state } = useLiveCrSnapshot(initial, 'https://api', 't');
  return (
    <CrProvider crId="cr-1" apiUrl="https://api" accessToken="t">
      <ActivityDetailPanel
        snapshot={state}
        activityType="preview_deploy"
        apiUrl="https://api"
        accessToken="t"
      />
    </CrProvider>
  );
}

async function tick(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function fire(ev: WorkflowEventOnWire): void {
  act(() => {
    handlers.any?.(ev.type, ev);
  });
}

function connectAndJoin(): void {
  act(() => {
    handlers.connect?.();
  });
  act(() => {
    handlers.joinAck?.();
  });
}

function bannerText(): string | null {
  return screen.queryByTestId('preview-wait')?.textContent ?? null;
}

describe('the wait for a preview slot, live', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    handlers.connect = null;
    handlers.disconnect = null;
    handlers.any = null;
    handlers.joinAck = null;
    api.revision = 0;
    api.snapshots = [];
    api.snapshotCalls = 0;
    router.refresh.mockReset();
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    installFetch();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('first paint during an existing wait: the banner, with no event yet', () => {
    render(<Page initial={atDeploy(3, WAIT)} />);
    expect(bannerText()).toBe(
      'Waiting for a preview slot — 2 of 2 in use (rogo-mvp CR-12, rogo-mvp CR-14)',
    );
    expect(screen.getByTestId('step-state').textContent).toBe('waiting for a preview slot');
  });

  it('a refetch brings the wait in, and a later one takes it away', async () => {
    render(<Page initial={atDeploy(0, null)} />);
    expect(bannerText()).toBeNull();

    // Entering the wait bumps the revision (`crChanges`): the refetch carries it.
    api.snapshots = [atDeploy(1, WAIT)];
    fire(wire('cr.changed', { revision: 1, reason: 'preview.waiting' }));
    await tick(DEBOUNCE_MAX);
    expect(api.snapshotCalls).toBe(1);
    expect(bannerText()).toContain('2 of 2 in use');

    api.snapshots = [atDeploy(2, null)];
    fire(wire('cr.changed', { revision: 2, reason: 'preview.slot_taken' }));
    await tick(DEBOUNCE_MAX);
    expect(bannerText()).toBeNull();
  });

  it('a reconnect reads what moved while the socket was down', async () => {
    render(<Page initial={atDeploy(3, WAIT)} />);
    connectAndJoin();
    await tick(DEBOUNCE_MAX);
    act(() => {
      handlers.disconnect?.();
    });
    // CR-12's preview went away while nobody was listening.
    api.revision = 4;
    api.snapshots = [atDeploy(4, { ...WAIT, holders: [H14] })];
    connectAndJoin();
    await tick(DEBOUNCE_MAX);
    expect(api.snapshotCalls).toBe(1);
    expect(bannerText()).toBe('Waiting for a preview slot — 1 of 2 in use (rogo-mvp CR-14)');
  });

  it('a holder notification refetches the authoritative checkpoint', async () => {
    render(<Page initial={atDeploy(3, WAIT)} />);
    api.snapshots = [atDeploy(4, { ...WAIT, holders: [H14] })];
    fire(wire('cr.preview.waiting', { holders: [H14], max: 2, since: SINCE }));
    expect(api.snapshotCalls).toBe(0);
    expect(bannerText()).toContain('2 of 2 in use');
    await tick(DEBOUNCE_MAX);
    expect(bannerText()).toBe('Waiting for a preview slot — 1 of 2 in use (rogo-mvp CR-14)');
  });

  it('the slot taken clears the banner when its checkpoint arrives', async () => {
    render(<Page initial={atDeploy(3, WAIT)} />);
    api.snapshots = [atDeploy(4, null)];
    fire(wire('cr.preview.slot_taken', {}));
    expect(bannerText()).toContain('2 of 2 in use');
    await tick(DEBOUNCE_MAX);
    expect(bannerText()).toBeNull();
    expect(screen.getByTestId('step-state').textContent).not.toBe('waiting for a preview slot');
  });

  it('a redo clears the banner: the status leaves final_review, and the refetch agrees', async () => {
    render(<Page initial={atDeploy(3, WAIT)} />);
    api.snapshots = [atDeploy(4, null, 'implementation')];
    fire(wire('cr.state.changed', { fromStatus: 'final_review', toStatus: 'implementation' }));
    expect(bannerText()).toContain('2 of 2 in use');
    fire(wire('cr.changed', { revision: 4, reason: 'redo.prepared' }));
    await tick(DEBOUNCE_MAX);
    expect(api.snapshotCalls).toBe(1);
    expect(bannerText()).toBeNull();
  });
});
