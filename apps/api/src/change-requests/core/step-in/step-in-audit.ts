// A step-in on the record (_plans/mvp-rework/04-join-any-session.md, "Audit and run audit"): one
// `cr.stepped_in` fact per thing that happened to it — requested, stopped, too late, withdrawn,
// carried on, superseded, a copy opened, a note sent — or a note sent with no step-in, from whoever
// manages the change request (`note_to_run`). They land in `pnpm logs audit <crId>`
// beside `step.attempt_started` (whose trigger `carry_on` names the carried-on attempt). Emitting
// never fails the caller (`emitAudit` swallows its own errors).

import type { CrSteppedInPayload } from '@rogo/audit-events';

import { emitAudit } from '../../../platform/core/ports/AuditEmitter.port.js';
import type { StepInRow } from '../ports/StepIns.port.js';

export type SteppedInEvent = CrSteppedInPayload['event'];

// A note with no step-in (`note_to_run`) has no row: its id and mode are null, `requestedBy` the
// caller.
type StepInFacts = Pick<
  StepInRow,
  'changeRequestId' | 'activityRecordId' | 'stepKey' | 'phaseId' | 'requestedBy'
> & { readonly id: string | null; readonly mode: StepInRow['mode'] | null };

// `<stepId>--<activityType>/cycle-<n>` → the activity type; null when the key says none.
export function activityTypeOfSlot(stepKey: string): string | null {
  const step = stepKey.split('/cycle-')[0] ?? '';
  const cut = step.lastIndexOf('--');
  return cut === -1 ? null : step.slice(cut + 2) || null;
}

export function emitSteppedIn(
  row: StepInFacts,
  event: SteppedInEvent,
  extra: { by?: string; stopWaitMs?: number | null; activityRecordId?: string } = {},
): void {
  const activityRecordId = extra.activityRecordId ?? row.activityRecordId;
  const activityType = activityTypeOfSlot(row.stepKey);
  emitAudit({
    type: 'cr.stepped_in',
    subject: {
      changeRequestId: row.changeRequestId,
      activityRecordId,
      ...(activityType !== null && { activityType }),
      ...(row.phaseId !== null && { phaseId: row.phaseId }),
    },
    payload: {
      event,
      ...(row.id !== null && { stepInId: row.id }),
      ...(row.mode !== null && { mode: row.mode }),
      by: extra.by ?? row.requestedBy,
      activityRecordId,
      ...(extra.stopWaitMs != null && { stopWaitMs: extra.stopWaitMs }),
    },
  });
}
