// @vitest-environment jsdom
// The whole live-evidence path in one spec: a `cr.activity.completed` off the
// wire → `foldCrEvent` → `derivePlanProgress` → the rendered row. Nothing here
// is new machinery — Phase 3 of `plan-progress-all-phases-live` is the proof
// that the pieces already line up, so a file row ticks the moment the
// developer step completes, with no refetch and no reload.
//
// The negative is the one that matters: a path the plan never named must show
// as an unplanned warning row and must NOT move `itemsDone`/`itemsPlanned`.
// That is the counting model Phase 0 fixed, and the only test that would have
// caught the old one.

import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { CrProvider } from '@/change-requests/components/CrContext';

import {
  changeRequest,
  definition,
  phase,
  record,
  snapshot,
} from '../../../shared/lib/__fixtures__/snapshot';
import { foldCrEvent } from '../../lib/crReducer';
import type { CrSnapshot, WorkflowEventOnWire } from '../../lib/snapshotTypes';
import { phaseFingerprint } from '../changes/api';
import { derivePlanProgress } from './derive';
import { PlanChecklist } from './PlanChecklist';

// A CR mid-phase: the plan names two files, the phase row exists, and nothing
// has run yet. Seeded EXPLICITLY — `upsertActivityRecord` silently drops a
// record whose `phaseId` names a phase not already in `state.phases` (its
// `.map` matches nothing), so a spec that leans on the fold to create the
// phase would assert on an empty snapshot and pass for the wrong reason.
function running(): CrSnapshot {
  return snapshot({
    changeRequest: changeRequest({ status: 'implementation' }),
    workflowDefinition: definition([]),
    phaseWorkflowDefinition: definition([]),
    crActivityRecords: [
      record({
        id: 'release-plan-rec',
        activityType: 'release_planner',
        outputData: {
          shape: 'structured',
          contractId: 'release_plan@1',
          payload: {
            summary: 'ship it',
            phases: [
              {
                id: 'P1',
                title: 'Rate limiting',
                delivers: ['a 429 past the limit'],
                files: [
                  { path: 'src/limiter.ts', status: 'new' },
                  { path: 'src/routes.ts', status: 'existing' },
                ],
                after: [],
                beyondCode: [],
                satisfies: ['R1'],
              },
            ],
            deviations: [],
            documentConformance: [],
          },
          documents: [],
        },
      }),
    ],
    phases: [
      {
        phase: phase({ id: 'phase-1', phaseNumber: 1, status: 'in_progress' }),
        activityRecords: [],
      },
    ],
  });
}

// A developer's changed files: the payload holds them, a legacy record's top level a copy.
function changed(paths: string[]) {
  return paths.map((filePath) => ({
    filePath,
    operation: 'modify',
    isTest: false,
    summary: ['x'],
  }));
}

// What the developer step puts on the wire — `activity-executor.ts` copies
// `result.outputData` onto `cr.activity.completed` verbatim.
function developerCompleted(paths: string[]): WorkflowEventOnWire {
  return {
    type: 'cr.activity.completed',
    correlationId: 'corr-1',
    changeRequestId: 'cr-1',
    phaseId: 'phase-1',
    occurredAt: '2026-01-01T00:05:00Z',
    data: {
      activityRecordId: 'dev-rec',
      activityType: 'developer',
      phaseId: 'phase-1',
      status: 'success',
      outputData: {
        shape: 'structured',
        contractId: 'developer@1',
        payload: { fileChanges: changed(paths) },
        documents: [],
        fileChanges: changed(paths),
      },
    },
  };
}

// The one phase row on screen, re-queried after each render.
function phaseRow(): Element | null {
  return screen.getByTestId('plan-checklist-phase');
}

// How many item rows under that phase currently show the given tick.
function itemsTicked(el: Element | null, tick: 'done' | 'pending' | 'warning'): number {
  return el === null
    ? 0
    : el.querySelectorAll(`[data-testid="plan-checklist-item"][data-tick="${tick}"]`).length;
}

function withCr(children: ReactNode) {
  return (
    <CrProvider crId="cr-1" apiUrl="http://api.test" accessToken="token">
      {children}
    </CrProvider>
  );
}

describe('live item evidence', () => {
  afterEach(cleanup);

  it('leaves every planned file pending before the developer completes', () => {
    const before = derivePlanProgress(running()).phases[0];
    expect(before?.itemsDone).toBe(0);
    expect(before?.itemsPlanned).toBe(3);
    expect(before?.itemsFlagged).toBe(0);
  });

  it('ticks a file row the moment the developer step completes — no refetch', () => {
    const folded = foldCrEvent(running(), developerCompleted(['src/limiter.ts', 'src/routes.ts']));
    const derived = derivePlanProgress(folded).phases[0];
    const files = derived?.itemGroups.find((g) => g.kind === 'files');
    expect(files?.items.map((i) => i.tick)).toEqual(['done', 'done']);
    // The phase is still running, so its requirement row is untouched — the
    // file ticks are real evidence, not "the phase ended".
    expect(derived?.itemsDone).toBe(2);
    expect(derived?.itemsPlanned).toBe(3);
  });

  it('the negative: an unplanned path is flagged and never moves the count', () => {
    const folded = foldCrEvent(
      running(),
      developerCompleted(['src/limiter.ts', 'src/routes.ts', 'src/shared-types.ts']),
    );
    const derived = derivePlanProgress(folded).phases[0];
    const files = derived?.itemGroups.find((g) => g.kind === 'files');
    const extra = files?.items.find((i) => i.id === 'src/shared-types.ts');
    expect(extra?.tick).toBe('warning');
    expect(extra?.detail).toBe('not in plan');
    expect(extra?.planned).toBe(false);
    // The count is exactly what it was without the extra.
    expect(derived?.itemsDone).toBe(2);
    expect(derived?.itemsPlanned).toBe(3);
    expect(derived?.itemsFlagged).toBe(1);
  });

  it('drops the record when the phase row was never seeded — hence the explicit seed', () => {
    const orphan: WorkflowEventOnWire = {
      ...developerCompleted(['src/limiter.ts']),
      data: { ...developerCompleted(['src/limiter.ts']).data, phaseId: 'phase-nope' },
    };
    const folded = foldCrEvent(running(), orphan);
    expect(folded.phases[0]?.activityRecords).toHaveLength(0);
    expect(derivePlanProgress(folded).phases[0]?.itemsDone).toBe(0);
  });

  it('moves the phase fingerprint, so usePhaseChanges refetches the running phase', () => {
    const before = running();
    const after = foldCrEvent(before, developerCompleted(['src/limiter.ts']));
    // `phaseFingerprint` hashes each record's status + completedAt, both of
    // which the same fold writes — so the line counts follow the ticks.
    expect(phaseFingerprint(after, 'phase-1')).not.toBe(phaseFingerprint(before, 'phase-1'));
    expect(phaseFingerprint(after, 'phase-1')).toContain('success');
  });

  it('re-renders the ticked row: PlanChecklist re-derives on the folded snapshot', () => {
    const { rerender } = render(withCr(<PlanChecklist snapshot={running()} layout="page" />));
    expect(itemsTicked(phaseRow(), 'done')).toBe(0);
    expect(itemsTicked(phaseRow(), 'pending')).toBe(3);

    rerender(
      withCr(
        <PlanChecklist
          snapshot={foldCrEvent(running(), developerCompleted(['src/limiter.ts']))}
          layout="page"
        />,
      ),
    );
    expect(itemsTicked(phaseRow(), 'done')).toBe(1);
    expect(itemsTicked(phaseRow(), 'pending')).toBe(2);
  });
});
