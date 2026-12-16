import type { WorkerPorts } from '../../../../shared/infrastructure/temporal/worker-ports.js';
import {
  type CaptureAcceptedDesignDeliveriesInput,
  captureAcceptedDesignDeliveries,
} from '../../../core/review-protocol/capture-design-deliveries.js';
import { withActivity } from './_correlation.js';

export interface CaptureAcceptedDesignDeliveriesFnInput
  extends CaptureAcceptedDesignDeliveriesInput {
  correlationId: string;
}
export type { CaptureAcceptedDesignDeliveriesResult as CaptureAcceptedDesignDeliveriesFnResult } from '../../../core/review-protocol/capture-design-deliveries.js';
export function makeCaptureAcceptedDesignDeliveriesFn(
  ports: Pick<WorkerPorts, 'changeRequests' | 'activityRecords'>,
) {
  return function captureAcceptedDesignDeliveriesFn(input: CaptureAcceptedDesignDeliveriesFnInput) {
    return withActivity(input.correlationId, () => captureAcceptedDesignDeliveries(input, ports));
  };
}
