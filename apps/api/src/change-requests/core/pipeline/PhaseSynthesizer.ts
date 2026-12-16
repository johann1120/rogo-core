// Same logic as FakePhaseSynthesizer — the only port-side dependency is
// IPhaseService, which is already wired by the time `synthesize` runs.

import { RELEASE_PLAN_DELIVERY } from '@rogo/api-schemas';

import type { PlannerDelivery } from '../doer-reviewer/contract.js';
import { readDoerDelivery } from '../doer-reviewer/delivery.js';
import type { PhaseRow } from '../domain/workflow.js';
import { getPhaseService } from '../ports/PhaseService.port.js';
import type { IPhaseSynthesizer } from '../ports/PhaseSynthesizer.port.js';
import { getRunHistory } from '../ports/RunHistory.port.js';

interface PhaseSpec {
  name: string;
  description?: string;
}

function isPhaseSpecArray(value: unknown): value is PhaseSpec[] {
  if (!Array.isArray(value)) return false;
  return value.every(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      'name' in entry &&
      typeof (entry as { name: unknown }).name === 'string',
  );
}

export class PhaseSynthesizer implements IPhaseSynthesizer {
  async synthesize(
    crId: string,
    producerOutput: Record<string, unknown> | null,
    opts?: { reset?: boolean },
  ): Promise<PhaseRow[]> {
    const service = getPhaseService();
    // Re-entry after a redo (Phase 7): the phases already run are archived
    // (`superseded_at`, next generation) and a fresh set is created below.
    if (opts?.reset === true) await service.supersedeAll(crId);
    const existing = await service.findByCrId(crId);
    const byNumber = new Map(existing.map((row) => [row.phaseNumber, row]));
    // A phase belongs to the run it was made in (_plans/activity-data-model.md 3.3); a CR started
    // before run history has none, and its phases none either.
    const run = await getRunHistory().currentRun(crId);
    const runId = run?.id ?? null;

    // The planner's phase specs (its extension part), either layout; a producer with none — the
    // Null pipeline's — gets one default phase.
    const plan: Pick<PlannerDelivery, 'phases'> | null =
      producerOutput === null
        ? null
        : readDoerDelivery(producerOutput, { extension: RELEASE_PLAN_DELIVERY, side: 'doer' });
    const phasesField: unknown = plan?.phases ?? null;
    const specs: PhaseSpec[] = isPhaseSpecArray(phasesField)
      ? phasesField
      : [{ name: 'default', description: 'auto-synthesized for Null-pipeline demo' }];

    // Per-phase, not per-CR: spec index i owns phaseNumber i + 1. A row that
    // already exists is reused, a missing one is created, so a crash between
    // two creates yields the full set on repeat and never a duplicate — the
    // `@@unique([changeRequestId, phaseNumber])` index refuses one anyway.
    for (const [i, spec] of specs.entries()) {
      const phaseNumber = i + 1;
      if (byNumber.has(phaseNumber)) continue;
      const row = await service.create({
        changeRequestId: crId,
        phaseNumber,
        phaseName: spec.name,
        runId,
        ...(spec.description !== undefined && { description: spec.description }),
      });
      byNumber.set(phaseNumber, row);
    }
    return [...byNumber.values()].toSorted((a, b) => a.phaseNumber - b.phaseNumber);
  }
}
