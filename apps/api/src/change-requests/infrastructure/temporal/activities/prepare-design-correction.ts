import type { WorkerPorts } from '../../../../shared/infrastructure/temporal/worker-ports.js';
import {
  type PrepareDesignCorrectionInput,
  prepareDesignCorrection,
} from '../../../core/pipeline/design-correction/prepare.js';
import { withActivity } from './_correlation.js';

export interface PrepareDesignCorrectionFnInput extends PrepareDesignCorrectionInput {
  correlationId: string;
}
export function makePrepareDesignCorrectionFn(ports: WorkerPorts) {
  return function prepareDesignCorrectionFn(input: PrepareDesignCorrectionFnInput) {
    return withActivity(input.correlationId, () => prepareDesignCorrection(input, ports));
  };
}
