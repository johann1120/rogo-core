// @vitest-environment jsdom
// The checklist's rows are the PLAN's steps (Phase 4,
// `plan-phases-and-steps.md` Design §4): the planner's words, ticked by the
// developer's own reports, live off `snapshot.plan`.
//
// What these hold:
//   • the four glyph states (☐ pending, ◐ started, ☑ done, ⚠ blocked) and the
//     note that rides on the last two;
//   • a done CR — whose plan comes back from the produced document with every
//     step still `pending` — reads as ticked, reconciled against the phase ROW
//     (recommendation 2: never regress the done-CR checklist);
//   • a plan with no steps still renders its evidence rows, so a CR from
//     before this feature does not go blank.

import type { PlanFile } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { CrSnapshot } from '@/change-requests/lib/snapshotTypes';
import { phase, record, snapshot } from '@/shared/lib/__fixtures__/snapshot';

import { derivePlanProgress } from './derive';
import { PlanChecklist } from './PlanChecklist';

afterEach(cleanup);

type StepStatus = PlanFile['phases'][number]['steps'][number]['status'];

function step(id: string, title: string, status: StepStatus, note?: string) {
  return {
    id,
    title,
    does: [`Do ${id}`],
    files: [`src/${id}.ts`],
    doneMeans: [`${id} holds`],
    after: [],
    status,
    ...(note === undefined ? {} : { note }),
  };
}

function planFile(steps: ReturnType<typeof step>[]): PlanFile {
  return {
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
        steps,
      },
    ],
  };
}

function withPlan(
  plan: PlanFile | null,
  phaseStatus: 'in_progress' | 'completed' = 'in_progress',
): CrSnapshot {
  return snapshot({
    plan,
    phases: [
      {
        phase: phase({
          id: 'ph-1',
          phaseNumber: 1,
          phaseName: 'The phase',
          status: phaseStatus,
        }),
        activityRecords: [],
      },
    ],
  });
}

function rows(): HTMLElement[] {
  return screen.queryAllByTestId('plan-checklist-item');
}

describe('the checklist renders the plan’s steps', () => {
  it('gives each step its own row, id and title, in the plan’s order', () => {
    render(
      <PlanChecklist
        snapshot={withPlan(
          planFile([step('S1', 'First', 'done'), step('S2', 'Second', 'pending')]),
        )}
        layout="page"
      />,
    );
    expect(rows().map((r) => r.textContent)).toEqual([
      expect.stringContaining('S1 — First'),
      expect.stringContaining('S2 — Second'),
    ]);
  });

  it('maps the four step states onto the four ticks', () => {
    render(
      <PlanChecklist
        snapshot={withPlan(
          planFile([
            step('S1', 'Done', 'done'),
            step('S2', 'On it', 'in_progress'),
            step('S3', 'Waiting', 'pending'),
            step('S4', 'Stuck', 'blocked', 'vitest is not installed'),
          ]),
        )}
        layout="page"
      />,
    );
    expect(rows().map((r) => r.dataset['tick'])).toEqual(['done', 'started', 'pending', 'warning']);
  });

  it('carries a blocked step’s reason as its detail', () => {
    render(
      <PlanChecklist
        snapshot={withPlan(planFile([step('S1', 'Stuck', 'blocked', 'vitest is not installed')]))}
        layout="page"
      />,
    );
    expect(screen.getByText('blocked: vitest is not installed')).toBeTruthy();
  });

  it('carries a done step’s note as its detail', () => {
    render(
      <PlanChecklist
        snapshot={withPlan(planFile([step('S1', 'Did it', 'done', 'added as optional')]))}
        layout="page"
      />,
    );
    expect(screen.getByText('added as optional')).toBeTruthy();
  });

  // The done-CR case (recommendation 2). No worktree ⇒ the plan comes from
  // the release planner's produced document, which is the ORIGINAL submission
  // with every step `pending`. The phase ROW outlives the worktree, so it is
  // what says the work finished.
  it('ticks every step of a COMPLETED phase, even when the file still says pending', () => {
    const s = withPlan(
      planFile([step('S1', 'First', 'pending'), step('S2', 'Second', 'pending')]),
      'completed',
    );
    const progress = derivePlanProgress(s);
    expect(progress.phases[0]?.planSteps.map((r) => r.tick)).toEqual(['done', 'done']);
  });

  // failures-always-visible 2.7 — the api lays the developer's reports over
  // the submission; a reported `blocked` step keeps its warning and its note
  // once the phase completes, never ticked done.
  it('keeps a reported blocked step of a COMPLETED phase, with its reason', () => {
    const s = withPlan(
      planFile([step('S1', 'First', 'pending'), step('S2', 'Second', 'blocked', 'no index')]),
      'completed',
    );
    const progress = derivePlanProgress(s);
    expect(progress.phases[0]?.planSteps.map((r) => r.tick)).toEqual(['done', 'warning']);
    expect(progress.phases[0]?.planSteps[1]?.detail).toBe('blocked: no index');
  });

  it('leaves a running phase’s pending steps pending', () => {
    const progress = derivePlanProgress(
      withPlan(planFile([step('S1', 'First', 'done'), step('S2', 'Second', 'pending')])),
    );
    expect(progress.phases[0]?.planSteps.map((r) => r.tick)).toEqual(['done', 'pending']);
  });

  // A CR whose plan predates steps: the evidence rows are still the fallback,
  // so an old CR reads as a checklist rather than as an empty phase.
  it('falls back to the evidence rows when the plan carries no steps', () => {
    const s = snapshot({
      plan: null,
      phases: [
        {
          phase: phase({ id: 'ph-1', phaseNumber: 1, phaseName: 'The phase' }),
          activityRecords: [],
        },
      ],
      crActivityRecords: [
        record({
          activityType: 'release_planner',
          status: 'success',
          outputData: {
            shape: 'structured',
            contractId: 'release_plan@1',
            payload: {
              summary: 'One phase',
              phases: [
                {
                  id: 'P1',
                  title: 'The phase',
                  delivers: ['a thing'],
                  files: [{ path: 'src/a.ts', status: 'existing' }],
                  after: [],
                  beyondCode: [],
                  satisfies: ['R1'],
                  steps: [],
                },
              ],
              deviations: [],
              documentConformance: [],
            },
          },
        }),
      ],
    });
    render(<PlanChecklist snapshot={s} layout="page" />);
    expect(rows().length).toBeGreaterThan(0);
  });
});

describe('the checklist header', () => {
  it('links to the release planner’s card, not to a raw file', () => {
    render(
      <PlanChecklist snapshot={withPlan(planFile([step('S1', 'First', 'done')]))} layout="page" />,
    );
    const link = screen.getByTestId('plan-checklist-doc-link');
    expect(link.getAttribute('href')).toContain('view=pipeline&step=release_planner');
  });
});
