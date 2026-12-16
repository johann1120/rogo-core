import type { WorkerPorts } from '../../../../shared/infrastructure/temporal/worker-ports.js';
import {
  type LoadDesignCorrectionInput,
  loadDesignCorrectionBatch,
} from '../../../core/pipeline/design-correction/load.js';
import { withActivity } from './_correlation.js';

export function makeLoadDesignCorrectionBatchFn(ports: WorkerPorts) {
  return function loadDesignCorrectionBatchFn(
    input: LoadDesignCorrectionInput & { correlationId: string },
  ) {
    return withActivity(input.correlationId, () => loadDesignCorrectionBatch(input, ports));
  };
}
