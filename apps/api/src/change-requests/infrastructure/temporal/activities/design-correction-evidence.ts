import type { WorkerPorts } from '../../../../shared/infrastructure/temporal/worker-ports.js';
import {
  type DesignCorrectionEvidenceInput,
  readDesignCorrectionEvidence,
} from '../../../core/review-protocol/design-correction-evidence-read.js';
import { withActivity } from './_correlation.js';

// A design correction's evidence off the round's reviewer records (plan-review-on-the-shared-doer-
// reviewer-base 3.3), read when a plan round decides on a history that hands upstream by id — in
// place of the bundle `captureAcceptedDesignDeliveriesFn` saved before the review. Read-only.
export interface DesignCorrectionEvidenceFnInput extends DesignCorrectionEvidenceInput {
  correlationId: string;
}
export type { DesignCorrectionEvidenceResult as DesignCorrectionEvidenceFnResult } from '../../../core/review-protocol/design-correction-evidence-read.js';
export function makeDesignCorrectionEvidenceFn(
  ports: Pick<WorkerPorts, 'changeRequests' | 'activityRecords'>,
) {
  return function designCorrectionEvidenceFn(input: DesignCorrectionEvidenceFnInput) {
    return withActivity(input.correlationId, () => readDesignCorrectionEvidence(input, ports));
  };
}
