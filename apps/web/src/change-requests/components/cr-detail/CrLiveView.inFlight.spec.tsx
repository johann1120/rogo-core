// @vitest-environment jsdom
// The CR page reads whether it waits for a person from PipelineView
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6a "One
// derivation, read everywhere"), as the Dashboard does: an open ticket on a
// CR that is yours says "waiting for you"; the same ticket on a paused CR, or
// one a closed CR left pending, does not.

import type { InFlightState } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { changeRequest, snapshot, ticket } from '../../../shared/lib/__fixtures__/snapshot';
import type { CrStatus } from '../../lib/snapshotTypes';

import { CrLiveView } from './CrLiveView';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

vi.mock('../../../shared/lib/socketClient', () => {
  const socket = {
    connected: false,
    connect: vi.fn(),
    emit: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    onAny: vi.fn(),
    offAny: vi.fn(),
  };
  return { getSocket: () => socket };
});

vi.mock('../../../platform/lib/clientTelemetry', () => ({ reportClientEvent: vi.fn() }));

function renderView(status: CrStatus, state: InFlightState | null) {
  render(
    <CrLiveView
      snapshot={snapshot({
        changeRequest: changeRequest({ status }),
        openTickets: [ticket({ kind: 'human', activityType: 'design_review' })],
        inFlight: { state, attention: null, since: null },
      })}
      accessToken="t"
      apiUrl="http://api.test"
      executionData={null}
    />,
  );
}

// The header's badge and the control bar's banner; a step's own card says
// its own state.
function waitingSaid(): boolean {
  const badge = [...document.querySelectorAll('[data-slot="pill"]')].some(
    (pill) => pill.textContent === 'waiting for you',
  );
  return badge || screen.queryByText(/Waiting for you — pick up/u) !== null;
}

describe('CrLiveView — waiting for you', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('says so when PipelineView says it is yours', () => {
    renderView('blocked', 'yours');
    expect(waitingSaid()).toBe(true);
  });

  it('does not for a paused CR with a ticket open', () => {
    renderView('paused', 'paused');
    expect(waitingSaid()).toBe(false);
    expect(screen.queryByRole('button', { name: 'Resume' })).not.toBeNull();
  });

  it('does not for a ticket a cancelled CR left pending', () => {
    renderView('cancelled', null);
    expect(waitingSaid()).toBe(false);
  });
});
