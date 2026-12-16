// The two checkpoints' text a gate that does not converge asks the person with
// (verified-review-cycle 8.2, `core/review-protocol/convergence-checkpoints.ts`). Read-only and
// retry-safe; scheduled only behind the `gate-convergence-ask` marker.

import type { WorkerPorts } from '../../../../shared/infrastructure/temporal/worker-ports.js';
import {
  type ConvergenceCheckpointsInput,
  type ConvergenceCheckpointsResult,
  convergenceCheckpoints,
} from '../../../core/review-protocol/convergence-checkpoints.js';
import { protocolContractLookup } from '../../../core/structured-contract/protocol-lookup.js';
import { withActivity } from './_correlation.js';

export type { ConvergenceCheckpointsResult as ConvergenceCheckpointsFnResult } from '../../../core/review-protocol/convergence-checkpoints.js';

export interface ConvergenceCheckpointsFnInput extends ConvergenceCheckpointsInput {
  correlationId: string;
}

export function makeConvergenceCheckpointsFn(
  ports: Pick<WorkerPorts, 'changeRequests' | 'activityRecords'>,
) {
  return function convergenceCheckpointsFn(
    input: ConvergenceCheckpointsFnInput,
  ): Promise<ConvergenceCheckpointsResult> {
    return withActivity(input.correlationId, () =>
      convergenceCheckpoints(
        { changeRequestId: input.changeRequestId, recordId: input.recordId },
        {
          changeRequests: ports.changeRequests,
          activityRecords: ports.activityRecords,
          lookup: protocolContractLookup,
        },
      ),
    );
  };
}
