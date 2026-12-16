// What a work item's form settled, handed to the intake as decisions with
// source 'carried' (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e, "The kinds"): a Request's type, a Bug's severity, an Epic's
// Initiative. The analyst does not ask what the person already decided on
// the form, and every CR the intake makes carries it.

import type { RecordDecisionInput } from '@rogo/api-schemas';
import { truncate } from '@rogo/api-schemas/primitives';

import type { WorkItemForIntake } from '../../../../work-tracking/core/ports/WorkItemReader.port.js';

// `wording` says, per settled field as the reader names it, what was decided.
// The ids are `F1`, `F2`… ("from the form"), apart from the analyst's `D<n>`,
// and stable for the same work item, so the same fact carried twice is one
// decision.
export function settledDecisions(
  workItem: WorkItemForIntake,
  wording: ReadonlyMap<string, string>,
): RecordDecisionInput[] {
  return workItem.settled.map((fact, index) => ({
    id: `F${String(index + 1)}`,
    decision: truncate(wording.get(fact.name) ?? `${fact.name} of ${workItem.displayNumber}`, 200),
    chosen: truncate(fact.value, 200),
    reason: truncate(`Settled on the form of ${workItem.displayNumber}.`, 400),
    source: 'carried',
    derivedFrom: truncate(`${workItem.displayNumber}/${fact.name}`, 200),
  }));
}
