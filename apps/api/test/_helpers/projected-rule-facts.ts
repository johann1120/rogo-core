// Explicit translation at rule-scenario setup. Current readers never infer a checkpoint.
import type { ChangeRequestFacts } from '../../src/change-requests/core/pipeline/in-flight/facts.js';
import { materializeCrFixture } from './projected-cr-fixture.js';

export function projectRuleFacts(cr: ChangeRequestFacts, currentRecordIds?: readonly string[]) {
  const fixture = materializeCrFixture({
    crId: cr.id,
    status: cr.status,
    definition: cr.definition,
    records: cr.records,
    phases: cr.phases,
    tickets: cr.tickets,
    events: cr.parks,
    stepIn: cr.stepIn,
    stop: cr.stop,
    updatedAt: cr.pausedAt ?? cr.startedAt ?? cr.createdAt,
    completedAt: cr.completedAt,
    prUrl: cr.prUrl,
  });
  if (currentRecordIds !== undefined) {
    const selected = new Set(currentRecordIds);
    for (const step of Object.values(fixture.projection.state.steps))
      step.recordIds = step.recordIds.filter((id) => selected.has(id));
    for (const gate of Object.values(fixture.projection.state.gates))
      gate.recordIds = gate.recordIds.filter((id) => selected.has(id));
    fixture.view.currentRecordIds = currentRecordIds;
  }
  return { cr: { ...cr, projection: fixture.projection }, view: fixture.view };
}
