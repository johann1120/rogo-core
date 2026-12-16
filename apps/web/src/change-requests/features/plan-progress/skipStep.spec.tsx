// @vitest-environment jsdom
// A skipped plan step on the CR page (_plans/agent-cr-wait-note-and-step-handoff.md 5.1, 5.2):
// the snapshot's `planSkips` mark a step "Skipped: <reason> — <who>" and it is no longer owed; an
// open step — not done, not skipped, in a phase not closed — offers Skip where the host asks for it
// (the CR page), which asks for the reason and sends it to the api's skip route, then says what
// Rogo did. Without a skip, every row is as before (`planSteps.spec.tsx`).

import type { PlanFile } from '@rogo/api-schemas';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CrSnapshot } from '@/change-requests/lib/snapshotTypes';
import { phase, snapshot } from '@/shared/lib/__fixtures__/snapshot';

import { renderWithApi, type StubApi, stubApi } from '../../../../test/test-kit/stub-api';
import { derivePlanProgress } from './derive';
import { PlanChecklist } from './PlanChecklist';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

type StepStatus = PlanFile['phases'][number]['steps'][number]['status'];

function step(id: string, status: StepStatus) {
  return {
    id,
    title: `Step ${id}`,
    does: [`Do ${id}`],
    files: [`src/${id}.ts`],
    doneMeans: [`${id} holds`],
    after: [],
    status,
  };
}

function withPlan(
  skips?: CrSnapshot['planSkips'],
  phaseStatus: 'in_progress' | 'completed' = 'in_progress',
): CrSnapshot {
  const plan: PlanFile = {
    version: 1,
    cr: 'CR-1',
    summary: 'One phase',
    status: 'in_progress',
    phases: [
      {
        id: 'P1',
        title: 'The phase',
        status: 'in_progress',
        satisfies: ['R1'],
        files: ['src/S1.ts'],
        beyondCode: [],
        steps: [step('S1', 'done'), step('S2', 'in_progress'), step('S5', 'pending')],
      },
    ],
  };
  return snapshot({
    plan,
    ...(skips === undefined ? {} : { planSkips: skips }),
    phases: [
      {
        phase: phase({ id: 'ph-1', phaseNumber: 1, phaseName: 'The phase', status: phaseStatus }),
        activityRecords: [],
      },
    ],
  });
}

const SKIP_S5 = [
  {
    planPhaseId: 'P1',
    stepId: 'S5',
    reason: 'S2 covers it.',
    by: 'Rogo ops bots',
    at: '2026-11-17T10:00:00.000Z',
  },
];

function rowsOf(snap: CrSnapshot) {
  return derivePlanProgress(snap).phases[0]?.planSteps ?? [];
}

describe('derivePlanProgress — skipped steps', () => {
  it('marks the skipped step with its reason and who, and offers Skip only on open steps', () => {
    const rows = rowsOf(withPlan(SKIP_S5));
    expect(rows.map((row) => [row.label, row.tick, row.skippable?.stepId ?? null])).toEqual([
      ['S1 — Step S1', 'done', null],
      ['S2 — Step S2', 'started', 'S2'],
      ['S5 — Step S5', 'skipped', null],
    ]);
    expect(rows[2]?.detail).toBe('Skipped: S2 covers it. — Rogo ops bots');
  });

  it('with no skip, no row is skipped; a closed phase offers no Skip', () => {
    expect(rowsOf(withPlan()).map((row) => row.tick)).toEqual(['done', 'started', 'pending']);
    expect(rowsOf(withPlan([], 'completed')).every((row) => row.skippable === undefined)).toBe(
      true,
    );
  });
});

function rowOf(stepId: string): HTMLElement {
  const row = screen
    .getAllByTestId('plan-checklist-item')
    .find((item) => item.textContent.includes(`${stepId} — `));
  if (row === undefined) throw new Error(`no row for ${stepId}`);
  return row;
}

describe('<PlanChecklist skippable> — the Skip action', () => {
  it('shows the skipped step and offers Skip on the open ones only', () => {
    renderWithApi(<PlanChecklist snapshot={withPlan(SKIP_S5)} layout="top" skippable />);
    expect(within(rowOf('S5')).getByText('Skipped: S2 covers it. — Rogo ops bots')).toBeDefined();
    expect(within(rowOf('S5')).queryByTestId('plan-step-skip')).toBeNull();
    expect(within(rowOf('S1')).queryByTestId('plan-step-skip')).toBeNull();
    expect(within(rowOf('S2')).getByTestId('plan-step-skip')).toBeDefined();
  });

  it('offers no Skip where the host does not ask for it', () => {
    renderWithApi(<PlanChecklist snapshot={withPlan()} layout="top" />);
    expect(screen.queryByTestId('plan-step-skip')).toBeNull();
  });

  it('asks for the reason, sends it to the skip route, and says what Rogo did', async () => {
    const api: StubApi = stubApi()
      .on('POST /api/change-requests/:id/skip-step', {
        did: 'noted_run',
        says: 'Step S2 of P1 is skipped. The running developer was told.',
      })
      .install();
    const snap = withPlan();
    renderWithApi(<PlanChecklist snapshot={snap} layout="top" skippable />);
    const user = userEvent.setup();
    await user.click(within(rowOf('S2')).getByTestId('plan-step-skip'));
    const form = screen.getByTestId('plan-step-skip-form');
    const send = within(form).getByRole('button', { name: 'Skip step' });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    await user.type(within(form).getByLabelText('Why skip S2?'), 'Not needed any more.');
    await user.click(send);
    await waitFor(() => {
      expect(screen.getByTestId('plan-step-skip-said').textContent).toContain(
        'The running developer was told.',
      );
    });
    const call = api.last('POST /api/change-requests/:id/skip-step');
    expect(call?.params['id']).toBe(snap.changeRequest.id);
    expect(call?.body).toEqual({ planPhaseId: 'P1', stepId: 'S2', reason: 'Not needed any more.' });
  });

  it('says the api’s refusal', async () => {
    stubApi()
      .refuse(
        'POST /api/change-requests/:id/skip-step',
        409,
        'STEP_DONE',
        'Step S2 is done already.',
      )
      .install();
    renderWithApi(<PlanChecklist snapshot={withPlan()} layout="top" skippable />);
    const user = userEvent.setup();
    await user.click(within(rowOf('S2')).getByTestId('plan-step-skip'));
    const form = screen.getByTestId('plan-step-skip-form');
    await user.type(within(form).getByLabelText('Why skip S2?'), 'r');
    await user.click(within(form).getByRole('button', { name: 'Skip step' }));
    await waitFor(() => {
      expect(screen.getByTestId('plan-step-skip-said').textContent).toBe(
        'Step S2 is done already.',
      );
    });
  });
});
