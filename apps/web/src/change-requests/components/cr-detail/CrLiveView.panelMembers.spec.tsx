// @vitest-environment jsdom
// in-session-doer-validation 11.2 — a panel's members are findable on the CR
// page: the rail folds a panel step out into its members, a member row opens
// that member's own run in the detail panel (read-only), and the way back
// lands on the step, the consolidator's card.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  activityStep,
  changeRequest,
  gateStep,
  panelConsolidator,
  panelMember,
  record,
  snapshot,
} from '../../../shared/lib/__fixtures__/snapshot';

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

const m1 = panelMember('m1', 1, {
  outputData: { payload: { verdict: 'approve' }, decision: 'approved' },
});
const m2 = panelMember('m2', 1, {
  outputData: { payload: { verdict: 'revise' }, decision: 'rejected' },
});
const consolidator = panelConsolidator([m1, m2], 1, {
  outputData: { payload: { verdict: 'approve' }, decision: 'approved' },
});

function renderView() {
  render(
    <CrLiveView
      snapshot={snapshot({
        changeRequest: changeRequest({ status: 'design' }),
        workflowDefinition: {
          id: 'wf-1',
          name: 'default',
          kind: 'cr',
          version: 1,
          scopeLevel: 'global',
          scopeId: null,
          steps: [
            activityStep({ id: 's0', stepIndex: 0, activityType: 'design' }),
            gateStep({ id: 's1', stepIndex: 1 }),
          ],
        },
        crActivityRecords: [record({ id: 'd1', activityType: 'design' }), m1, m2, consolidator],
        activities: [{ activityType: 'design_review', displayName: 'Design Review' }],
      })}
      accessToken="t"
      apiUrl="http://api.test"
      executionData={null}
    />,
  );
}

function gateRow(): HTMLElement {
  const row = screen
    .getAllByTestId('step-rail-item')
    .find((el) => el.textContent.includes('Design Review'));
  if (row === undefined) throw new Error('no gate row');
  return row;
}

describe('CrLiveView — panel members', () => {
  beforeEach(() => {
    // The Steps view: the page opens on the overview when nothing is stored.
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === 'rogo.cr.view' ? 'rail' : null),
      setItem: vi.fn(),
    });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("opens a member's run from the rail, read-only, and goes back to the step", () => {
    renderView();
    fireEvent.click(gateRow());
    // The gate row selected the step: its card is the consolidator's.
    expect(screen.getByTestId('step-card')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'panel member m2' }));
    const card = screen.getByTestId('panel-member-card');
    expect(card.dataset['memberKey']).toBe('m2');
    expect(screen.getByTestId('panel-member-title').textContent).toBe(
      'Panel member m2 of Design Review',
    );
    expect(screen.queryByTestId('step-card')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'panel member m2' }).getAttribute('aria-current'),
    ).toBe('step');

    fireEvent.click(screen.getByTestId('panel-member-back'));
    expect(screen.queryByTestId('panel-member-card')).toBeNull();
    expect(screen.getByTestId('step-card')).toBeTruthy();
    // The selection is back on the row the member hangs off.
    expect(gateRow().getAttribute('aria-current')).toBe('step');
  });

  it("another step's click leaves the member's run", () => {
    renderView();
    fireEvent.click(gateRow());
    fireEvent.click(screen.getByRole('button', { name: 'panel member m1' }));
    expect(screen.getByTestId('panel-member-card')).toBeTruthy();
    fireEvent.click(gateRow());
    expect(screen.queryByTestId('panel-member-card')).toBeNull();
    expect(screen.getByTestId('step-card')).toBeTruthy();
  });
});
