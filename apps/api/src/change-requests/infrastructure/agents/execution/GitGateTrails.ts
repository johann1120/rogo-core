// The gate trail of a change request, read from retained accepted records (`IGateTrails`,
// _plans/jev/jev-pilots-implementation.md 5.3): the change request's document scope
// resolved through durable state, then the same reader the gate history uses (`readGateTrail`).

import type { IGateTrails } from '../../../core/decide/ports/GateTrails.port.js';
import { crDocsDirRel, parsePhaseStepId } from '../../../core/deliverables/layout.js';
import type { GatePosition } from '../../../core/gate-history/gate.js';
import type { StepFolder } from '../../../core/gate-history/trail.js';
import { getChangeRequestService } from '../../../core/ports/ChangeRequestService.port.js';

import { getCrStateReader } from '../../../core/ports/CrStateReader.port.js';

import { readGateTrail } from './gate-history-builder.js';

export class GitGateTrails implements IGateTrails {
  async read(
    changeRequestId: string,
    position: GatePosition,
    withRoundInFlight: boolean,
  ): Promise<StepFolder[]> {
    const cr = await getChangeRequestService().findById(changeRequestId);
    if (cr === null) throw new Error(`change request ${changeRequestId} not found`);
    const phase = parsePhaseStepId(position.gateStepId);
    let phaseId: string | null = null;
    if (phase !== null) {
      const projection = await getCrStateReader().read(changeRequestId);
      const found = projection?.state.phases.find((entry) => entry.number === phase.phaseNumber);
      if (found === undefined) throw new Error('Gate history phase has no durable state identity');
      phaseId = found.id;
    }
    return readGateTrail(
      { changeRequestId, phaseId, crDocsDirRel: crDocsDirRel(cr.crNumber, cr.slug) },
      position,
      withRoundInFlight,
    );
  }
}
