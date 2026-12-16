// @vitest-environment jsdom
// `/change-requests/[id]/plan` — the checklist in its `page` layout and
// nothing else from the old full variant: no PR line (that sentence lives on
// the CR page's secondary line), no stages, no step selection. The page has
// its own header, so it carries its own live dot from the hook's `connected`.

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  changeRequest,
  definition,
  phase,
  record,
  snapshot,
} from '../../shared/lib/__fixtures__/snapshot';

import { PlanPageView } from './PlanPageView';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

const handlers: { connect: (() => void) | null } = { connect: null };

vi.mock('../../shared/lib/socketClient', () => {
  const socket = {
    connected: false,
    connect: vi.fn(),
    emit: vi.fn(),
    on: vi.fn((event: string, fn: () => void) => {
      if (event === 'connect') handlers.connect = fn;
    }),
    off: vi.fn(),
    onAny: vi.fn(),
    offAny: vi.fn(),
  };
  return { getSocket: () => socket };
});

vi.mock('../../platform/lib/clientTelemetry', () => ({ reportClientEvent: vi.fn() }));

function releasePlannerRecord(phases: unknown[]) {
  return record({
    id: 'release-plan-rec',
    activityType: 'release_planner',
    outputData: {
      shape: 'structured',
      contractId: 'release_plan@1',
      payload: { summary: 'ship it', phases, deviations: [], documentConformance: [] },
      documents: [],
    },
  });
}

const planned = {
  id: 'P1',
  title: 'Invoice model',
  delivers: ['the model exists'],
  files: [{ path: 'src/invoices/model.ts', status: 'new' }],
  after: [],
  beyondCode: [],
  satisfies: ['R1'],
};

const closer = record({
  id: 'closer',
  activityType: 'cr_closer',
  outputData: { merged: true, prUrl: 'https://github.com/x/y/pull/12', mergeSha: 'abc1234567' },
});

function page() {
  return (
    <PlanPageView
      snapshot={snapshot({
        changeRequest: changeRequest({ status: 'completed' }),
        workflowDefinition: definition([]),
        phaseWorkflowDefinition: definition([]),
        crActivityRecords: [releasePlannerRecord([planned]), closer],
        phases: [
          {
            phase: phase({
              id: 'phase-1',
              phaseNumber: 1,
              phaseName: 'Invoice model',
              status: 'completed',
            }),
            activityRecords: [],
          },
        ],
      })}
      apiUrl="http://api.test"
      accessToken="t"
    />
  );
}

describe('PlanPageView', () => {
  afterEach(() => {
    cleanup();
    handlers.connect = null;
  });

  it('renders the checklist in its page layout', () => {
    render(page());
    const checklist = screen.getByTestId('plan-checklist');
    expect(checklist.className).toBe('text-sm');
    expect(screen.getAllByTestId('plan-checklist-phase')).toHaveLength(1);
    expect(checklist.textContent).toContain('Phase 1: Invoice model');
  });

  it('has no PR line and no stages — Open the pipeline, top right, is the only way to a step', () => {
    render(page());
    expect(screen.queryByRole('link', { name: /PR/ })).toBeNull();
    expect(screen.queryByText(/merged/)).toBeNull();
    expect(screen.queryByRole('list', { name: 'Stages' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Open the pipeline' })).toHaveProperty(
      'href',
      expect.stringContaining('/change-requests/cr-1?view=pipeline'),
    );
  });

  it('carries its own live dot: reconnecting until the socket connects, then live', () => {
    render(page());
    const dot = screen.getByTestId('plan-page-live');
    expect(dot.textContent).toBe('○ reconnecting…');
    expect(dot.className).toContain('text-warning');
    act(() => {
      handlers.connect?.();
    });
    expect(screen.getByTestId('plan-page-live').textContent).toBe('● live');
    expect(screen.getByTestId('plan-page-live').className).toContain('text-success');
  });
});
