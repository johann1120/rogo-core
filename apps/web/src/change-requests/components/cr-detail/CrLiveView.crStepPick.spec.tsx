// @vitest-environment jsdom
// A change-request step whose activity type a phase runs too — `local_verification` checks the
// final review and each phase's code review — opens its own run when clicked, not the phase's
// (prod CR-12: the final review's check, running, showed phase 1's, done).

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  activityStep,
  changeRequest,
  gateStep,
  phase,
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

const PHASE_ID = 'phase-1';

function renderView() {
  render(
    <CrLiveView
      snapshot={snapshot({
        changeRequest: changeRequest({ status: 'final_review' }),
        workflowDefinition: {
          id: 'wf-1',
          name: 'default',
          kind: 'cr',
          version: 1,
          scopeLevel: 'global',
          scopeId: null,
          steps: [
            activityStep({ id: 's0', stepIndex: 0, activityType: 'design' }),
            gateStep({
              id: 's1',
              stepIndex: 1,
              config: {
                producerActivityType: 'developer',
                validatorActivityTypes: ['local_verification', 'cr_reviewer'],
                maxCycles: 5,
                approvalPolicy: 'all',
                onBlock: 'notify_human',
              },
            }),
          ],
        },
        crActivityRecords: [
          record({ id: 'd1', activityType: 'design' }),
          record({
            id: 'lv-final',
            activityType: 'local_verification',
            status: 'in_progress',
            completedAt: null,
          }),
          record({
            id: 'dev-final',
            activityType: 'developer',
            status: 'in_progress',
            completedAt: null,
          }),
        ],
        phases: [
          {
            phase: phase({ id: PHASE_ID }),
            activityRecords: [
              record({
                id: 'lv-phase',
                phaseId: PHASE_ID,
                activityType: 'local_verification',
                status: 'success',
                attemptNumber: 3,
              }),
              record({
                id: 'dev-phase',
                phaseId: PHASE_ID,
                activityType: 'developer',
                status: 'success',
                attemptNumber: 3,
              }),
            ],
          },
        ],
        activities: [
          { activityType: 'local_verification', displayName: 'Local Verification' },
          { activityType: 'developer', displayName: 'Developer' },
        ],
      })}
      accessToken="t"
      apiUrl="http://api.test"
      executionData={null}
    />,
  );
}

// A row's text after its state mark.
function titleOf(row: HTMLElement): string {
  return row.textContent.slice(1);
}

// The final review's rows, its fold opened: they hang under the gate's row.
function gateRows(): HTMLElement[] {
  const gate = screen
    .getAllByTestId('step-rail-item')
    .find((el) => el.querySelector('[aria-expanded]') !== null || el.hasAttribute('aria-expanded'));
  if (gate === undefined) throw new Error('no gate row');
  fireEvent.click(gate.querySelector('[aria-expanded]') ?? gate);
  return screen.getAllByTestId('step-rail-item').filter((el) => el !== gate);
}

function railRow(title: string): HTMLElement {
  const row = gateRows().find((el) => titleOf(el).startsWith(title));
  if (row === undefined) throw new Error(`no ${title} row`);
  return row;
}

describe('CrLiveView — a change-request step a phase runs too', () => {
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

  it.each([
    'Local Verification',
    'Developer',
  ])('the final review’s %s row opens its own run, not the phase’s', (title) => {
    renderView();
    fireEvent.click(railRow(title));

    const card = screen.getByTestId('step-card');
    // The phase's runs are third attempts; the final review's are first.
    expect(card.textContent).not.toContain('attempt 3');
    expect(card.textContent).toContain(title);
  });

  it('the developer fixing a final review has a row under it, before its reviewers', () => {
    renderView();
    const titles = gateRows().map((el) => titleOf(el));
    const developer = titles.findIndex((t) => t.startsWith('Developer'));
    const check = titles.findIndex((t) => t.startsWith('Local Verification'));
    expect(developer).toBeGreaterThan(-1);
    expect(developer).toBeLessThan(check);
  });
});
