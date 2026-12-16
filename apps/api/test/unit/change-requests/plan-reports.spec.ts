// failures-always-visible 2.7 — a done CR's plan keeps what its developers
// reported: the produced submission says `pending`, the reports say otherwise.

import type { PlanFile } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { overlayStepReports } from '../../../src/change-requests/core/domain/plan-reports.js';
import type { EventLogRow } from '../../../src/shared/core/domain/event-log.js';

function report(at: string, data: Record<string, unknown>): EventLogRow {
  return {
    id: `r-${at}`,
    eventType: 'cr.step.reported',
    changeRequestId: 'cr-1',
    correlationId: '',
    occurredAt: new Date(at),
    entityType: 'change_request',
    entityId: 'phase-row-1',
    eventData: data,
    createdAt: new Date(at),
  };
}

const plan = {
  phases: [
    {
      id: 'P1',
      steps: [
        { id: 'S1', title: 'Add the column', status: 'pending' },
        { id: 'S2', title: 'Backfill', status: 'pending' },
      ],
    },
  ],
} as unknown as PlanFile;

describe('overlayStepReports', () => {
  it('keeps a reported blocked step and its note; the latest report wins', () => {
    const out = overlayStepReports(plan, [
      report('2026-10-08T01:00:02Z', {
        planPhaseId: 'P1',
        stepId: 'S2',
        status: 'blocked',
        note: 'no index',
      }),
      report('2026-10-08T01:00:00Z', { planPhaseId: 'P1', stepId: 'S1', status: 'in_progress' }),
      report('2026-10-08T01:00:01Z', { planPhaseId: 'P1', stepId: 'S1', status: 'done' }),
    ]);
    expect(out.phases[0]?.steps).toEqual([
      { id: 'S1', title: 'Add the column', status: 'done' },
      { id: 'S2', title: 'Backfill', status: 'blocked', note: 'no index' },
    ]);
  });

  it('leaves the plan as submitted with no reports, and ignores unknown steps', () => {
    expect(overlayStepReports(plan, [])).toBe(plan);
    const out = overlayStepReports(plan, [
      report('2026-10-08T01:00:00Z', { planPhaseId: 'P9', stepId: 'S1', status: 'done' }),
    ]);
    expect(out.phases[0]?.steps.map((s) => s.status)).toEqual(['pending', 'pending']);
  });
});
