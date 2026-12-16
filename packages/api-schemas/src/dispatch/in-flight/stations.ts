import { z } from 'zod';

import type { CrStatus } from '../../change-requests/change-request.js';

// The line of stations the Dashboard draws, from intake to done
// (_plans/initiatives-and-epics/detailed-design-stage3.md, decision 4 and 6a
// "The stations"). The one place they are written: the api places each change
// request at one, the web draws one equal cell per station, in this order.
//
// A CR step's station is its `status_on_entry` (`core/pipeline/step-tables.ts`);
// every phase step is Build. A new step joins its station through its status
// without any change here.

export const STATION_IDS = [
  'intake',
  'queued',
  'design',
  'design_review',
  'plan',
  'plan_review',
  'build',
  'final_review',
  'done',
] as const;

export const stationIdSchema = z.enum(STATION_IDS);
export type StationId = z.infer<typeof stationIdSchema>;

export interface Station {
  readonly id: StationId;
  readonly label: string;
}

export const STATIONS: readonly Station[] = [
  { id: 'intake', label: 'Intake' },
  { id: 'queued', label: 'Queued' },
  { id: 'design', label: 'Design' },
  { id: 'design_review', label: 'Design review' },
  { id: 'plan', label: 'Plan' },
  { id: 'plan_review', label: 'Plan review' },
  { id: 'build', label: 'Build' },
  { id: 'final_review', label: 'Final review' },
  { id: 'done', label: 'Done' },
];

// A step's `status_on_entry`, or a CR's own status, → its station. Null for a
// status that says how a CR is (blocked, stepped in, paused, failed, cancelled) and not
// where: those are placed by the step they stopped at. `requirements`, a
// status only pre-4c drafts carry, is Design.
export function stationOfStatus(status: CrStatus): StationId | null {
  switch (status) {
    case 'draft': {
      return 'queued';
    }
    case 'requirements':
    case 'design': {
      return 'design';
    }
    case 'design_review': {
      return 'design_review';
    }
    case 'planning': {
      return 'plan';
    }
    case 'plan_review': {
      return 'plan_review';
    }
    case 'implementation': {
      return 'build';
    }
    case 'final_review': {
      return 'final_review';
    }
    case 'completed': {
      return 'done';
    }
    case 'blocked':
    case 'stepped_in':
    case 'paused':
    case 'failed':
    case 'cancelled': {
      return null;
    }
  }
}

// Its position on the line, from 0.
export function stationIndex(id: StationId): number {
  return STATION_IDS.indexOf(id);
}
